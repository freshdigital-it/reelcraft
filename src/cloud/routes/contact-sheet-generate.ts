import { z } from "zod";
import { VideoSpecSchema } from "../../types.js";
import { normalizeScenes } from "../../validator-core.js";
import { canAccessTenant, hasCapability, mintRunCallbackToken, type AuthContext } from "../auth.js";
import type { CloudEnv, ContainerRenderResponse } from "../env.js";
import {
  buildResetGateStatement,
  isOwnedR2Ref,
  readGateRecord,
  runAtomicBatch,
  sha256HexBytes,
  toGateRecord,
} from "./gate-artifact-helpers.js";
import { jsonResponse, safeJsonParse, type JobRow } from "./shared.js";

const GenerateContactSheetBodySchema = z
  .object({
    sceneId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
    cellWidth: z.number().int().min(128).max(1024).optional(),
  })
  .strict();

export async function handleContactSheetGenerateRoute(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
  const csMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/contact-sheet\/generate$/);
  if (request.method !== "POST" || !csMatch) return null;
  const jobId = csMatch[1];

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
      { error: "Cannot regenerate contact sheet while job is queued or actively rendering", code: "JOB_RENDERING" },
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
      { error: "Cannot regenerate contact sheet while a render run is active", code: "JOB_RENDER_ACTIVE" },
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
  const parsedBody = GenerateContactSheetBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonResponse(
      { error: "Validation failed", code: "VALIDATION_ERROR", details: parsedBody.error.flatten() },
      400,
    );
  }

  const parsedSpec = VideoSpecSchema.safeParse(safeJsonParse<unknown>(job.spec_json, null));
  if (!parsedSpec.success) {
    return jsonResponse({ error: "Stored job spec is invalid", code: "INVALID_JOB_SPEC" }, 400);
  }
  const scenes3d = normalizeScenes(parsedSpec.data).filter((s) => s.type === "blender-3d");
  if (scenes3d.length === 0) {
    return jsonResponse(
      { error: "At least one blender-3d scene is required to generate a contact sheet", code: "NO_BLENDER_SCENE" },
      400,
    );
  }

  const requestedSceneId = parsedBody.data.sceneId;
  const targetScene = requestedSceneId
    ? scenes3d.find((s) => s.id === requestedSceneId)
    : scenes3d[0];
  if (!targetScene) {
    return jsonResponse(
      { error: `Scene "${requestedSceneId}" is not a blender-3d scene in this job`, code: "INVALID_BLENDER_SCENE" },
      400,
    );
  }

  if (!env.BLENDER_RENDERER || typeof env.BLENDER_RENDERER.get !== "function") {
    return jsonResponse(
      { error: "Blender renderer container is not configured in this environment", code: "BLENDER_PROVIDER_NOT_CONFIGURED" },
      503,
    );
  }

  const cellWidth = parsedBody.data.cellWidth ?? 512;
  const blenderSpec = targetScene.blender ?? {
    preset: "turntable" as const,
    colorTransform: "AgX" as const,
    engine: "EEVEE" as const,
    samples: 32,
    durationSec: targetScene.durationSec,
    fps: parsedSpec.data.fps || 30,
    width: parsedSpec.data.width || 1080,
    height: parsedSpec.data.height || 1920,
    outputKind: "mp4" as const,
    transparentBg: false,
  };

  const toCallbackAssetUrl = (src?: string): string | undefined => {
    if (!src || !src.startsWith("r2:")) return undefined;
    const key = src.slice(3);
    return isOwnedR2Ref(key, job.client_slug, jobId)
      ? `${origin}/media/${encodeURIComponent(key)}`
      : undefined;
  };

  // P0-1 & P2-7: Atomically register render_runs ONLY if job is idle and no active run exists.
  // Never store callback tokens or secrets inside render_runs.payload_json!
  const runId = `cs_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const startedAt = new Date().toISOString();
  const insertRes = await env.REELCRAFT_DB.prepare(
    `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
     SELECT ?, ?, 'blender', 'cloudflare', 'running', ?, ?
     WHERE EXISTS (
       SELECT 1 FROM jobs WHERE job_id = ? AND render_status NOT IN ('rendering', 'queued')
     )
     AND NOT EXISTS (
       SELECT 1 FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running', 'claimed')
     )`,
  )
    .bind(
      runId,
      jobId,
      JSON.stringify({ mode: "contact_sheet", sceneId: targetScene.id, cellWidth }),
      startedAt,
      jobId,
      jobId,
    )
    .run();
  if ((insertRes.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      { error: "Cannot regenerate contact sheet while job is queued or actively rendering", code: "JOB_RENDER_ACTIVE" },
      409,
    );
  }

  const finalizeRun = async (status: "done" | "error", errorMsg: string | null) => {
    try {
      await env.REELCRAFT_DB.prepare(
        `UPDATE render_runs SET status = ?, error = ?, finished_at = ? WHERE run_id = ?`,
      )
        .bind(status, errorMsg, new Date().toISOString(), runId)
        .run();
    } catch (err) {
      console.error(JSON.stringify({ event: "contact_sheet.run_finalize_error", runId, error: err instanceof Error ? err.message : String(err) }));
    }
  };

  const callbackToken = env.REELCRAFT_API_TOKEN
    ? await mintRunCallbackToken(env.REELCRAFT_API_TOKEN, runId, 1800)
    : "";

  let renderRes: ContainerRenderResponse;
  let runStatus: "done" | "error" = "error";
  let runError: string | null = null;
  try {
    const stub = env.BLENDER_RENDERER.get(env.BLENDER_RENDERER.idFromName(`${runId}-${targetScene.id}`));
    if (typeof stub.renderContactSheet !== "function") {
      runError = "BLENDER_PROVIDER_NOT_CONFIGURED";
      return jsonResponse(
        { error: "Blender renderer binding does not expose renderContactSheet", code: "BLENDER_PROVIDER_NOT_CONFIGURED" },
        503,
      );
    }
    renderRes = await stub.renderContactSheet({
      runId,
      jobId,
      sceneId: targetScene.id,
      blenderJson: JSON.stringify(blenderSpec),
      cellWidth,
      sceneAssetUrl: toCallbackAssetUrl(blenderSpec.sceneSrc),
      modelAssetUrl: toCallbackAssetUrl(blenderSpec.modelSrc),
      scriptAssetUrl: toCallbackAssetUrl(blenderSpec.scriptSrc),
      callbackBaseUrl: origin,
      callbackToken,
    });

    if (!renderRes.ok || !renderRes.r2Key) {
      const msg = renderRes.error || "Blender contact sheet render failed";
      runError = msg;
      console.error(JSON.stringify({ event: "contact_sheet.render_failed", runId, jobId, error: msg }));
      if (msg.includes("BLENDER_CONTAINER_NOT_CONFIGURED")) {
        return jsonResponse(
          { error: "Blender container runtime is not configured in this environment", code: "BLENDER_PROVIDER_NOT_CONFIGURED" },
          503,
        );
      }
      return jsonResponse({ error: "Blender contact sheet render failed", code: "BLENDER_RENDER_ERROR" }, 502);
    }

    if (!isOwnedR2Ref(renderRes.r2Key, job.client_slug, jobId)) {
      runError = "INVALID_ARTIFACT_KEY";
      return jsonResponse({ error: "Contact sheet artifact key outside job scope", code: "INVALID_ARTIFACT_KEY" }, 502);
    }

    const storedObj = await env.REELCRAFT_BUCKET.get(renderRes.r2Key);
    if (!storedObj) {
      runError = "ARTIFACT_MISSING";
      return jsonResponse({ error: "Rendered contact sheet artifact missing from R2", code: "ARTIFACT_MISSING" }, 502);
    }
    const pngBytes = new Uint8Array(await storedObj.arrayBuffer());
    if (pngBytes.byteLength === 0) {
      runError = "ARTIFACT_EMPTY";
      return jsonResponse({ error: "Rendered contact sheet artifact is empty", code: "ARTIFACT_EMPTY" }, 502);
    }
    const artifactHash = (await sha256HexBytes(pngBytes)).slice(0, 24);
    const now = new Date().toISOString();

    await runAtomicBatch(env.REELCRAFT_DB, [
      env.REELCRAFT_DB.prepare(`UPDATE jobs SET contact_sheet_r2_key = ?, updated_at = ? WHERE job_id = ?`).bind(
        renderRes.r2Key,
        now,
        jobId,
      ),
      buildResetGateStatement(env.REELCRAFT_DB, jobId, "contact_sheet", renderRes.r2Key, artifactHash, now),
    ]);
    const updatedGate = await readGateRecord(env.REELCRAFT_DB, jobId, "contact_sheet");
    runStatus = "done";

    return jsonResponse({
      ok: true,
      jobId,
      sceneId: targetScene.id,
      cellWidth,
      contactSheetUrl: `/media/${encodeURIComponent(renderRes.r2Key)}`,
      artifactR2Key: renderRes.r2Key,
      artifactHash,
      gate: updatedGate
        ? toGateRecord(updatedGate)
        : {
            jobId,
            gateKey: "contact_sheet" as const,
            status: "in_review" as const,
            artifactR2Key: renderRes.r2Key,
            artifactHash,
            reviewerUserId: null,
            reviewerEmail: null,
            note: null,
            decidedAt: null,
            updatedAt: now,
          },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    runError = msg;
    console.error(JSON.stringify({ event: "contact_sheet.exception", runId, jobId, error: msg }));
    if (msg.includes("BLENDER_CONTAINER_NOT_CONFIGURED")) {
      return jsonResponse(
        { error: "Blender container runtime is not configured in this environment", code: "BLENDER_PROVIDER_NOT_CONFIGURED" },
        503,
      );
    }
    return jsonResponse({ error: "Blender contact sheet render failed", code: "BLENDER_RENDER_ERROR" }, 502);
  } finally {
    await finalizeRun(runStatus, runError);
  }
}
