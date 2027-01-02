import { z } from "zod";
import {
  extractAudioDurationFromAlignment,
  parseElevenLabsUsageHeaders,
  reportElevenLabsUsageSafe,
} from "../../ledger-hook.js";
import { VideoSpecSchema, type VideoSpec } from "../../types.js";
import { normalizeScenes } from "../../validator-core.js";
import { buildDualLayerVoScript } from "../../vo-normalizer.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  normalizeLangPrefix,
  readGateRecord,
  resolveBrandKit,
  runAtomicBatch,
  sha256HexString,
  toGateRecord,
  validateElevenLabsBaseUrl,
} from "./gate-artifact-helpers.js";
import { jsonResponse, safeJsonParse, type BrandRow, type JobRow } from "./shared.js";

const DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM";
const DEFAULT_MODEL_ID = "eleven_turbo_v2_5";
const TTS_TIMEOUT_MS = 30_000;

const GenerateVoBodySchema = z
  .object({
    text: z.string().trim().min(1).max(10_000).optional(),
    voiceId: z.string().trim().min(1).max(120).optional(),
    languageCode: z.string().trim().min(2).max(16).optional(),
    modelId: z.string().trim().min(1).max(100).optional(),
    sceneBeats: z
      .array(
        z.object({
          sceneId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
          voText: z.string().trim().min(1).max(2_000),
        }),
      )
      .min(1)
      .max(50)
      .optional(),
  })
  .strict();

interface LexiconEntryRow {
  term: string;
  spoken: string;
  language_code: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countAppliedLexiconEntries(displayText: string, lexicon: Record<string, string>): number {
  let count = 0;
  for (const rawTerm of Object.keys(lexicon)) {
    const term = rawTerm.trim();
    if (!term) continue;
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(term)}([^\\p{L}\\p{N}]|$)`, "iu");
    if (pattern.test(displayText)) count += 1;
  }
  return count;
}

function decodeBase64Safe(b64: string): Uint8Array | null {
  try {
    const clean = b64.trim();
    if (!clean) return new Uint8Array(0);
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export async function handleVoGenerateRoute(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
): Promise<Response | null> {
  const voMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/vo\/generate$/);
  if (request.method !== "POST" || !voMatch) return null;
  const jobId = voMatch[1];

  const job = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ? LIMIT 1`)
    .bind(jobId)
    .first<JobRow>();
  if (!job) return jsonResponse({ error: "Job not found", code: "JOB_NOT_FOUND" }, 404);
  if (!canAccessTenant(auth, job.client_slug)) {
    return jsonResponse({ error: "Forbidden", reason: "Workspace access denied" }, 403);
  }
  if (!hasCapability(auth, "canUseReelcraftStudio", job.client_slug)) {
    return jsonResponse({ error: "Forbidden", reason: "canUseReelcraftStudio capability required" }, 403);
  }
  if (job.render_status === "rendering" || job.render_status === "queued") {
    return jsonResponse(
      { error: "Cannot regenerate VO while job is queued or actively rendering", code: "JOB_RENDERING" },
      409,
    );
  }
  const activeRun = await env.REELCRAFT_DB.prepare(
    `SELECT run_id FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running', 'claimed') LIMIT 1`,
  )
    .bind(jobId)
    .first<{ run_id: string }>();
  if (activeRun) {
    return jsonResponse(
      { error: "Cannot regenerate VO while a render run is active", code: "JOB_RENDER_ACTIVE" },
      409,
    );
  }

  let rawBody: unknown = {};
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return jsonResponse({ error: "Invalid JSON body", code: "INVALID_JSON" }, 400);
    }
  }
  const parsedBody = GenerateVoBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonResponse(
      { error: "Validation failed", code: "VALIDATION_ERROR", details: parsedBody.error.flatten() },
      400,
    );
  }
  const input = parsedBody.data;
  if (input.text && input.sceneBeats) {
    return jsonResponse(
      { error: "Provide either text or sceneBeats, not both", code: "CONFLICTING_VO_SOURCE" },
      400,
    );
  }

  const parsedSpec = VideoSpecSchema.safeParse(safeJsonParse<unknown>(job.spec_json, null));
  if (!parsedSpec.success) {
    return jsonResponse({ error: "Stored job spec is invalid", code: "INVALID_JOB_SPEC" }, 400);
  }
  const spec: VideoSpec = parsedSpec.data;
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ? LIMIT 1`)
    .bind(job.client_slug)
    .first<BrandRow>();
  const brand = resolveBrandKit(brandRow, job.client_slug);

  const languageCode = input.languageCode ?? spec.vo.languageCode ?? brand.locale ?? "id";
  const locale = normalizeLangPrefix(languageCode);
  const voicePreset =
    (spec.vo.preset && brand.voicePresets?.[spec.vo.preset]) ||
    (spec.format && brand.voicePresets?.[spec.format]) ||
    (brand.defaultVoicePreset ? brand.voicePresets?.[brand.defaultVoicePreset] : undefined);
  const voiceId =
    input.voiceId ?? spec.vo.voiceId ?? voicePreset?.voiceId ?? env.ELEVENLABS_VOICE_ID ?? DEFAULT_VOICE_ID;
  const modelId = input.modelId ?? spec.vo.modelId ?? voicePreset?.modelId ?? DEFAULT_MODEL_ID;

  // Fail-closed: never silently bypass pronunciation lexicon when D1 fails (P1-5).
  let dbLexiconRows: LexiconEntryRow[];
  try {
    const lexRes = await env.REELCRAFT_DB.prepare(
      `SELECT term, spoken, language_code FROM workspace_lexicon_entries WHERE workspace_slug = ? ORDER BY term ASC`,
    )
      .bind(job.client_slug)
      .all<LexiconEntryRow>();
    dbLexiconRows = lexRes.results ?? [];
  } catch (err) {
    console.error(JSON.stringify({ event: "vo.lexicon_read_error", jobId, error: err instanceof Error ? err.message : String(err) }));
    return jsonResponse({ error: "Failed to load pronunciation lexicon", code: "LEXICON_READ_ERROR" }, 503);
  }

  const mergedLexicon: Record<string, string> = { ...(brand.pronunciationLexicon ?? {}) };
  for (const row of dbLexiconRows) {
    if (normalizeLangPrefix(row.language_code) === locale) {
      mergedLexicon[row.term] = row.spoken;
    }
  }

  const specScenes = normalizeScenes(spec);
  const storedBeats = specScenes
    .filter((s) => typeof s.voText === "string" && s.voText.trim().length > 0)
    .map((s) => ({ sceneId: s.id, voText: s.voText!.trim() }));
  const useSceneBeats = Boolean(input.sceneBeats) || (!input.text && !spec.vo.text.trim() && storedBeats.length > 0);
  const sceneBeats = input.sceneBeats ?? (useSceneBeats ? storedBeats : []);
  const displayInputText = (input.text ?? spec.vo.text ?? "").trim();

  if ((useSceneBeats && sceneBeats.length === 0) || (!useSceneBeats && !displayInputText)) {
    return jsonResponse({ error: "VO script text or per-scene voText is required", code: "EMPTY_VO_SCRIPT" }, 400);
  }

  const dual = buildDualLayerVoScript(
    useSceneBeats ? { sceneBeats } : { displayText: displayInputText },
    { locale, lexicon: mergedLexicon },
  );
  const appliedLexiconCount = countAppliedLexiconEntries(dual.displayText, mergedLexicon);
  const sortedLexicon = Object.entries(mergedLexicon).sort(([a], [b]) => a.localeCompare(b));
  const voHash = (
    await sha256HexString(
      JSON.stringify({
        displayText: dual.displayText,
        ttsText: dual.ttsText,
        voiceId,
        modelId,
        languageCode: modelId === "eleven_multilingual_v2" ? null : languageCode,
        lexicon: sortedLexicon,
      }),
    )
  ).slice(0, 24);

  const audioR2Key = `jobs/${jobId}/vo-cache/${voHash}.mp3`;
  const alignR2Key = `jobs/${jobId}/vo-cache/${voHash}-alignment.json`;
  const existingAudio = await env.REELCRAFT_BUCKET.get(audioR2Key);
  let cached = false;
  let storedAlignmentKey: string | null = null;

  if (existingAudio) {
    cached = true;
    const existingAlign = await env.REELCRAFT_BUCKET.get(alignR2Key);
    if (existingAlign) storedAlignmentKey = alignR2Key;
  } else {
    const apiKey = env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      return jsonResponse(
        { error: "ElevenLabs API key is not configured for voice-over generation", code: "VO_PROVIDER_NOT_CONFIGURED" },
        503,
      );
    }
    const apiBase = validateElevenLabsBaseUrl(env.ELEVENLABS_API_BASE, env);
    if (!apiBase) {
      return jsonResponse({ error: "ELEVENLABS_API_BASE configuration is invalid", code: "VO_PROVIDER_MISCONFIGURED" }, 503);
    }

    const reqBody: Record<string, unknown> = {
      text: dual.ttsText,
      model_id: modelId,
      voice_settings: {
        stability: voicePreset?.stability ?? 0.35,
        similarity_boost: voicePreset?.similarityBoost ?? 0.82,
        style: voicePreset?.style ?? 0,
        use_speaker_boost: voicePreset?.useSpeakerBoost ?? true,
        speed: voicePreset?.speed ?? 1.04,
      },
    };
    if (modelId !== "eleven_multilingual_v2") reqBody.language_code = languageCode;

    let upstream: Response;
    try {
      upstream = await fetch(`${apiBase}/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
    } catch (err) {
      console.error(JSON.stringify({ event: "vo.provider_fetch_error", jobId, error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse({ error: "VO provider request failed", code: "VO_PROVIDER_ERROR" }, 502);
    }

    if (!upstream.ok) {
      console.error(JSON.stringify({ event: "vo.provider_http_error", jobId, status: upstream.status }));
      return jsonResponse({ error: `VO provider returned HTTP ${upstream.status}`, code: "VO_PROVIDER_ERROR" }, 502);
    }

    const contentType = (upstream.headers.get("Content-Type") ?? "").toLowerCase();
    let audioBytes: Uint8Array;
    let alignmentPayload: unknown = null;

    if (contentType.includes("application/json")) {
      const payload = (await upstream.json().catch(() => null)) as { audio_base64?: unknown; alignment?: unknown } | null;
      if (!payload || typeof payload.audio_base64 !== "string") {
        return jsonResponse({ error: "VO provider response missing audio_base64", code: "VO_PROVIDER_ERROR" }, 502);
      }
      const decoded = decodeBase64Safe(payload.audio_base64);
      if (!decoded) {
        return jsonResponse({ error: "VO provider returned invalid base64 audio", code: "VO_PROVIDER_ERROR" }, 502);
      }
      audioBytes = decoded;
      alignmentPayload = payload.alignment ?? null;
    } else {
      audioBytes = new Uint8Array(await upstream.arrayBuffer());
    }

    // Validate non-empty audio BEFORE writing MP3 or alignment JSON (P1-4).
    if (audioBytes.byteLength === 0) {
      return jsonResponse({ error: "VO provider returned empty audio payload", code: "VO_PROVIDER_ERROR" }, 502);
    }

    await env.REELCRAFT_BUCKET.put(audioR2Key, audioBytes, { httpMetadata: { contentType: "audio/mpeg" } });
    if (alignmentPayload) {
      await env.REELCRAFT_BUCKET.put(alignR2Key, JSON.stringify(alignmentPayload), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      storedAlignmentKey = alignR2Key;
    }

    const { requestId, characterCost } = parseElevenLabsUsageHeaders(upstream.headers, dual.ttsText.length);
    await reportElevenLabsUsageSafe(
      {
        requestId,
        fallbackRequestId: `vo_${jobId}_${voHash}`,
        modelId,
        voiceId,
        characterCount: dual.ttsText.length,
        characterCost,
        billableUnits: characterCost,
        audioDurationSec: extractAudioDurationFromAlignment(alignmentPayload),
        unitType: "credits",
        jobId,
        artifactRef: audioR2Key,
        client: job.client_slug,
        workType: "client",
      },
      {
        ledgerUrl: env.AI_USAGE_LEDGER_URL,
        ingestToken: env.AI_USAGE_LEDGER_INGEST_TOKEN,
        allowLoopback: env.ALLOW_DEV_NO_AUTH === "true",
      },
    );
  }

  const now = new Date().toISOString();
  const updatedScenes = input.sceneBeats
    ? specScenes.map((sc) => {
        const match = input.sceneBeats?.find((b) => b.sceneId === sc.id);
        return match ? { ...sc, voText: match.voText } : sc;
      })
    : spec.scenes;
  const updatedSpec: VideoSpec = {
    ...spec,
    ...(updatedScenes ? { scenes: updatedScenes } : {}),
    vo: {
      ...spec.vo,
      text: input.sceneBeats ? dual.displayText : (input.text ?? spec.vo.text),
      voiceId,
      languageCode,
      modelId,
      audioSrc: `r2:${audioR2Key}`,
    },
  };

  // P1-1: Preserve approved gate when cache hits on the exact same artifact hash.
  const existingGate = await readGateRecord(env.REELCRAFT_DB, jobId, "vo");
  const preserveApproved =
    cached && existingGate?.status === "approved" && existingGate.artifact_hash === voHash;

  const updateJobStmt = env.REELCRAFT_DB.prepare(
    `UPDATE jobs
     SET spec_json = ?, vo_r2_key = ?, vo_alignment_r2_key = COALESCE(?, vo_alignment_r2_key), vo_text_hash = ?, updated_at = ?
     WHERE job_id = ?
       AND render_status NOT IN ('rendering', 'queued')
       AND NOT EXISTS (
         SELECT 1 FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running', 'claimed')
       )`,
  ).bind(JSON.stringify(updatedSpec), audioR2Key, storedAlignmentKey, voHash, now, jobId, jobId);

  if (preserveApproved && existingGate) {
    const updRes = await updateJobStmt.run();
    if ((updRes.meta?.changes ?? 0) === 0) {
      return jsonResponse(
        { error: "Cannot regenerate VO while job is queued or actively rendering", code: "JOB_RENDER_ACTIVE" },
        409,
      );
    }
    return jsonResponse({
      ok: true,
      jobId,
      cached,
      appliedLexiconCount,
      voAudioSrc: `/media/${encodeURIComponent(audioR2Key)}`,
      artifactR2Key: audioR2Key,
      artifactHash: voHash,
      ttsTextPreview: dual.ttsText,
      gate: toGateRecord(existingGate),
    });
  }

  const guardedResetStmt = env.REELCRAFT_DB.prepare(
    `INSERT INTO job_gates (
       job_id, gate_key, status, artifact_r2_key, artifact_hash,
       reviewer_user_id, reviewer_email, note, decided_at, updated_at
     )
     SELECT ?, 'vo', 'in_review', ?, ?, NULL, NULL, NULL, NULL, ?
     WHERE EXISTS (
       SELECT 1 FROM jobs WHERE job_id = ? AND render_status NOT IN ('rendering', 'queued')
     )
     AND NOT EXISTS (
       SELECT 1 FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running', 'claimed')
     )
     ON CONFLICT(job_id, gate_key) DO UPDATE SET
       status = 'in_review',
       artifact_r2_key = excluded.artifact_r2_key,
       artifact_hash = excluded.artifact_hash,
       reviewer_user_id = NULL,
       reviewer_email = NULL,
       note = NULL,
       decided_at = NULL,
       updated_at = excluded.updated_at`,
  ).bind(jobId, audioR2Key, voHash, now, jobId, jobId);

  const batchRes = await runAtomicBatch(env.REELCRAFT_DB, [updateJobStmt, guardedResetStmt]);
  if ((batchRes[0]?.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      { error: "Cannot regenerate VO while job is queued or actively rendering", code: "JOB_RENDER_ACTIVE" },
      409,
    );
  }
  const updatedGate = await readGateRecord(env.REELCRAFT_DB, jobId, "vo");

  return jsonResponse({
    ok: true,
    jobId,
    cached,
    appliedLexiconCount,
    voAudioSrc: `/media/${encodeURIComponent(audioR2Key)}`,
    artifactR2Key: audioR2Key,
    artifactHash: voHash,
    ttsTextPreview: dual.ttsText,
    gate: updatedGate
      ? toGateRecord(updatedGate)
      : {
          jobId,
          gateKey: "vo" as const,
          status: "in_review" as const,
          artifactR2Key: audioR2Key,
          artifactHash: voHash,
          reviewerUserId: null,
          reviewerEmail: null,
          note: null,
          decidedAt: null,
          updatedAt: now,
        },
  });
}
