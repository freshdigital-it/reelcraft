import { BrandKitSchema, type AuditRule, type BrandKit } from "../types.js";
import { mintRunCallbackToken } from "./auth.js";
import type { CloudEnv, DeepIndexContainerResponse } from "./env.js";
import {
  getDriveAccessToken,
  listDriveTreeRecursive,
  parseServiceAccount,
  type DriveTreeFile,
} from "./gdrive.js";

const VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
const EMBEDDING_MODEL = "@cf/baai/bge-m3";

export interface VisionSegmentAnalysis {
  startSec: number;
  endSec: number;
  shotType: string;
  description: string;
  audioNotes?: string;
  qualityScore: number;
  defects: string[];
  usable: boolean;
}

export interface VisionAssetAnalysis {
  summary: string;
  tags: string[];
  defects: string[];
  usableForOutro: boolean;
  usableForFormats: string[];
  audioType: "speech" | "asmr" | "music" | "ambient" | "silent";
  segments: VisionSegmentAnalysis[];
}

export interface ExistingCatalogChecksum {
  asset_id: string;
  drive_md5: string | null;
  drive_modified_time: string | null;
  index_status: string;
}

/**
 * Pure incremental diff helper: skips Drive files whose md5 or modifiedTime
 * has not changed since the last successful index.
 */
export function selectFilesToIndex(
  driveFiles: DriveTreeFile[],
  existingRows: ExistingCatalogChecksum[],
  force = false,
): DriveTreeFile[] {
  if (force) return driveFiles;
  const byId = new Map(existingRows.map((r) => [r.asset_id, r]));
  return driveFiles.filter((f) => {
    const existing = byId.get(`gdrive:${f.id}`);
    if (!existing || existing.index_status !== "indexed") return true;
    if (f.md5Checksum && existing.drive_md5 && f.md5Checksum !== existing.drive_md5) return true;
    if (f.modifiedTime && existing.drive_modified_time && f.modifiedTime !== existing.drive_modified_time) {
      return true;
    }
    return false;
  });
}

function buildVisionPrompt(
  file: DriveTreeFile,
  brand: BrandKit,
  durationSec: number,
  blackIntervals: Array<{ startSec: number; endSec: number }>,
  transcript: string,
): string {
  const customRulesText = (brand.auditRules ?? [])
    .map((r: AuditRule) => `- ${r.id} (${r.severity}): ${r.description}`)
    .join("\n");

  return [
    `Analyze this client ${file.mediaKind} asset for social media production (${brand.name}).`,
    `Folder/Project context: "${file.folderPath}" (file: "${file.name}", duration: ${durationSec}s).`,
    transcript ? `Detected speech transcript: "${transcript.slice(0, 400)}"` : "No speech detected.",
    blackIntervals.length > 0
      ? `FFmpeg detected dark/black frames at: ${JSON.stringify(blackIntervals)}`
      : "No black frames detected.",
    "Built-in defect codes: dark_intro, dark_outro, blur, shaky, low_light, cluttered_bg.",
    customRulesText ? `Client-specific audit defect rules:\n${customRulesText}` : "",
    "Respond ONLY with valid JSON matching this shape:",
    `{"summary":"concise 1-2 sentence Indonesian description","tags":["subject","action","angle"],"defects":["code"],"usableForOutro":true,"usableForFormats":["reels","story","carousel","feed","ads"],"audioType":"asmr|speech|music|ambient|silent","segments":[{"startSec":0,"endSec":3.5,"shotType":"close-up|wide|detail|before-after|reveal|action","description":"Indonesian shot summary","qualityScore":0.85,"defects":[],"usable":true}]}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function safeParseVisionJson(rawText: string, durationSec: number, mediaKind: string): VisionAssetAnalysis {
  const fallback: VisionAssetAnalysis = {
    summary: `Aset ${mediaKind} siap review visual`,
    tags: [mediaKind],
    defects: [],
    usableForOutro: mediaKind === "photo",
    usableForFormats: mediaKind === "photo" ? ["carousel", "feed", "story"] : ["reels", "story"],
    audioType: "silent",
    segments:
      mediaKind === "video" && durationSec > 0
        ? [
            {
              startSec: 0,
              endSec: Math.min(durationSec, 4),
              shotType: "action",
              description: "Segmen pembuka video",
              qualityScore: 0.7,
              defects: [],
              usable: true,
            },
          ]
        : [],
  };

  try {
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]) as Partial<VisionAssetAnalysis>;
    return {
      summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 16) : fallback.tags,
      defects: Array.isArray(parsed.defects) ? parsed.defects.map(String) : [],
      usableForOutro: Boolean(parsed.usableForOutro),
      usableForFormats: Array.isArray(parsed.usableForFormats)
        ? parsed.usableForFormats.map(String)
        : fallback.usableForFormats,
      audioType:
        parsed.audioType && ["speech", "asmr", "music", "ambient", "silent"].includes(parsed.audioType)
          ? parsed.audioType
          : fallback.audioType,
      segments: Array.isArray(parsed.segments) && parsed.segments.length > 0
        ? parsed.segments.map((s) => ({
            startSec: Math.max(0, Number(s.startSec ?? 0)),
            endSec: Math.max(0.5, Number(s.endSec ?? Math.min(durationSec || 4, 4))),
            shotType: String(s.shotType || "action"),
            description: String(s.description || fallback.summary),
            audioNotes: s.audioNotes ? String(s.audioNotes) : undefined,
            qualityScore: Math.min(1, Math.max(0, Number(s.qualityScore ?? 0.75))),
            defects: Array.isArray(s.defects) ? s.defects.map(String) : [],
            usable: s.usable !== false,
          }))
        : fallback.segments,
    };
  } catch {
    return fallback;
  }
}

export async function embedTextBgeM3(env: CloudEnv, text: string): Promise<number[] | null> {
  if (!env.AI) return null;
  const ai = env.AI as { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  const res = (await ai.run(EMBEDDING_MODEL, { text: [text.slice(0, 3500)] })) as {
    data?: number[][];
  };
  return res?.data?.[0] ?? null;
}

async function runWorkersAiAnalysis(
  env: CloudEnv,
  file: DriveTreeFile,
  brand: BrandKit,
  containerData: DeepIndexContainerResponse,
): Promise<{ transcript: string; analysis: VisionAssetAnalysis }> {
  const ai = env.AI as
    | { run(model: string, input: Record<string, unknown>): Promise<unknown> }
    | undefined;

  let transcript = "";
  if (ai && containerData.audioSampleBase64) {
    try {
      const whisperRes = (await ai.run(WHISPER_MODEL, {
        audio: containerData.audioSampleBase64,
      })) as { text?: string };
      transcript = (whisperRes?.text ?? "").trim();
    } catch {
      transcript = "";
    }
  }

  let rawVision = "";
  if (ai && containerData.keyframeBase64List.length > 0) {
    try {
      const prompt = buildVisionPrompt(
        file,
        brand,
        containerData.durationSec,
        containerData.blackIntervals,
        transcript,
      );
      const imageContent = containerData.keyframeBase64List.slice(0, 4).map((kf) => ({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${kf.base64}` },
      }));
      const visionRes = (await ai.run(VISION_MODEL, {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }, ...imageContent],
          },
        ],
        max_tokens: 700,
      })) as { response?: string; choices?: Array<{ message?: { content?: string } }> };
      rawVision = visionRes?.response ?? visionRes?.choices?.[0]?.message?.content ?? "";
    } catch {
      rawVision = "";
    }
  }

  const analysis = safeParseVisionJson(rawVision, containerData.durationSec, file.mediaKind || "video");

  // Merge objective FFmpeg blackdetect & audio facts into AI analysis
  const defects = new Set(analysis.defects);
  for (const iv of containerData.blackIntervals) {
    if (iv.startSec < 1.0) defects.add("dark_intro");
    if (containerData.durationSec > 2 && iv.endSec >= containerData.durationSec - 1.0) {
      defects.add("dark_outro");
    }
  }
  analysis.defects = [...defects];

  if (!containerData.hasAudio || (containerData.audioRmsDb !== null && containerData.audioRmsDb < -52)) {
    analysis.audioType = "silent";
  } else if (transcript.split(/\s+/).filter(Boolean).length >= 5) {
    analysis.audioType = "speech";
  } else if (analysis.audioType === "silent") {
    analysis.audioType = "asmr";
  }

  return { transcript, analysis };
}

export async function runIncrementalDriveIndex(
  env: CloudEnv,
  clientSlug: string,
  origin: string,
  opts: { maxFiles?: number; force?: boolean } = {},
  deepIndexRunner: (payload: {
    clientSlug: string;
    fileId: string;
    fileName: string;
    mimeType: string;
    mediaKind: "video" | "photo" | "audio";
    driveAccessToken: string;
    callbackBaseUrl: string;
    callbackToken: string;
  }) => Promise<DeepIndexContainerResponse>,
): Promise<{
  ok: boolean;
  scanned: number;
  queued: number;
  indexed: number;
  errors: Array<{ fileId: string; error: string }>;
}> {
  const brandRow = await env.REELCRAFT_DB.prepare(
    `SELECT slug, google_drive_folder_id, brand_json, audit_rules_json FROM brand_kits WHERE slug = ?`,
  )
    .bind(clientSlug)
    .first<{
      slug: string;
      google_drive_folder_id: string | null;
      brand_json: string;
      audit_rules_json?: string;
    }>();

  if (!brandRow || !brandRow.google_drive_folder_id) {
    return { ok: false, scanned: 0, queued: 0, indexed: 0, errors: [{ fileId: "root", error: "Brand kit or googleDriveFolderId not configured" }] };
  }

  const brandRaw = JSON.parse(brandRow.brand_json);
  const auditRules = brandRow.audit_rules_json ? JSON.parse(brandRow.audit_rules_json) : undefined;
  const brand = BrandKitSchema.parse({
    ...brandRaw,
    ...(Array.isArray(auditRules) && auditRules.length > 0 ? { auditRules } : {}),
  });

  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const driveFiles = await listDriveTreeRecursive(sa, brandRow.google_drive_folder_id);

  const existing = await env.REELCRAFT_DB.prepare(
    `SELECT asset_id, drive_md5, drive_modified_time, index_status FROM asset_catalog WHERE client_slug = ?`,
  )
    .bind(clientSlug)
    .all<ExistingCatalogChecksum>();

  const toProcess = selectFilesToIndex(driveFiles, existing.results ?? [], opts.force).slice(
    0,
    opts.maxFiles ?? 20,
  );

  const driveToken = await getDriveAccessToken(sa);
  const errors: Array<{ fileId: string; error: string }> = [];
  let indexed = 0;

  for (const file of toProcess) {
    const assetId = `gdrive:${file.id}`;
    const now = new Date().toISOString();
    try {
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO asset_catalog (
          asset_id, client_slug, drive_file_id, folder_path, project_cluster,
          file_name, media_kind, mime_type, drive_md5, drive_modified_time,
          size_bytes, index_status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexing', ?)
        ON CONFLICT(asset_id) DO UPDATE SET
          folder_path = excluded.folder_path,
          project_cluster = excluded.project_cluster,
          file_name = excluded.file_name,
          drive_md5 = excluded.drive_md5,
          drive_modified_time = excluded.drive_modified_time,
          size_bytes = excluded.size_bytes,
          index_status = 'indexing',
          index_error = NULL,
          updated_at = excluded.updated_at`,
      )
        .bind(
          assetId,
          clientSlug,
          file.id,
          file.folderPath,
          file.projectCluster,
          file.name,
          file.mediaKind ?? "video",
          file.mimeType,
          file.md5Checksum ?? null,
          file.modifiedTime ?? null,
          file.size ? Number.parseInt(file.size, 10) : null,
          now,
        )
        .run();

      const callbackToken = env.REELCRAFT_API_TOKEN
        ? await mintRunCallbackToken(env.REELCRAFT_API_TOKEN, `idx-${file.id}`, 1200)
        : "";

      const containerRes = await deepIndexRunner({
        clientSlug,
        fileId: file.id,
        fileName: file.name,
        mimeType: file.mimeType,
        mediaKind: file.mediaKind ?? "video",
        driveAccessToken: driveToken,
        callbackBaseUrl: origin,
        callbackToken,
      });

      if (!containerRes.ok) {
        throw new Error(containerRes.error || "Container deep-index failed");
      }

      const { transcript, analysis } = await runWorkersAiAnalysis(env, file, brand, containerRes);
      const doneAt = new Date().toISOString();

      await env.REELCRAFT_DB.prepare(
        `UPDATE asset_catalog SET
          duration_sec = ?,
          width = ?,
          height = ?,
          orientation = ?,
          fps = ?,
          has_audio = ?,
          audio_type = ?,
          audio_rms_db = ?,
          transcript = ?,
          summary = ?,
          tags_json = ?,
          defects_json = ?,
          usable_for_outro = ?,
          usable_for_formats_json = ?,
          proxy_r2_key = ?,
          contact_sheet_r2_key = ?,
          index_status = 'indexed',
          index_error = NULL,
          indexed_at = ?,
          updated_at = ?
        WHERE asset_id = ?`,
      )
        .bind(
          containerRes.durationSec,
          containerRes.width,
          containerRes.height,
          containerRes.orientation,
          containerRes.fps,
          containerRes.hasAudio ? 1 : 0,
          analysis.audioType,
          containerRes.audioRmsDb,
          transcript || null,
          analysis.summary,
          JSON.stringify(analysis.tags),
          JSON.stringify(analysis.defects),
          analysis.usableForOutro ? 1 : 0,
          JSON.stringify(analysis.usableForFormats),
          containerRes.proxyR2Key ?? null,
          containerRes.contactSheetR2Key ?? null,
          doneAt,
          doneAt,
          assetId,
        )
        .run();

      // Replace segments cleanly
      await env.REELCRAFT_DB.prepare(`DELETE FROM asset_segments WHERE asset_id = ?`)
        .bind(assetId)
        .run();

      for (const [idx, seg] of analysis.segments.entries()) {
        const segId = `${assetId}#s${idx}`;
        const hasDark = containerRes.blackIntervals.some(
          (b) => b.startSec < seg.endSec && b.endSec > seg.startSec,
        );
        await env.REELCRAFT_DB.prepare(
          `INSERT INTO asset_segments (
            segment_id, asset_id, client_slug, start_sec, end_sec, shot_type,
            description, audio_notes, quality_score, has_dark_frame, defects_json, usable
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            segId,
            assetId,
            clientSlug,
            seg.startSec,
            seg.endSec,
            seg.shotType,
            seg.description,
            seg.audioNotes ?? null,
            seg.qualityScore,
            hasDark ? 1 : 0,
            JSON.stringify(seg.defects),
            seg.usable && !hasDark ? 1 : 0,
          )
          .run();
      }

      // Upsert multilingual BGE-M3 embedding into Cloudflare Vectorize
      if (env.ASSET_VECTOR_INDEX) {
        const docText = [
          file.projectCluster,
          file.folderPath,
          analysis.summary,
          analysis.tags.join(", "),
          transcript,
          analysis.segments.map((s) => `${s.shotType}: ${s.description}`).join(" | "),
        ]
          .filter(Boolean)
          .join("\n");
        const vector = await embedTextBgeM3(env, docText);
        if (vector) {
          await env.ASSET_VECTOR_INDEX.upsert([
            {
              id: assetId,
              values: vector,
              metadata: {
                client_slug: clientSlug,
                asset_id: assetId,
                media_kind: file.mediaKind ?? "video",
                project_cluster: file.projectCluster,
                audio_type: analysis.audioType,
                usable_for_outro: analysis.usableForOutro ? 1 : 0,
              },
            },
          ]);
        }
      }

      indexed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({ fileId: file.id, error: msg });
      await env.REELCRAFT_DB.prepare(
        `UPDATE asset_catalog SET index_status = 'error', index_error = ?, updated_at = ? WHERE asset_id = ?`,
      )
        .bind(msg.slice(0, 500), new Date().toISOString(), assetId)
        .run();
    }
  }

  return {
    ok: errors.length === 0,
    scanned: driveFiles.length,
    queued: toProcess.length,
    indexed,
    errors,
  };
}
