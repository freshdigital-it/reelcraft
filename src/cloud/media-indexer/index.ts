import { BrandKitSchema } from "../../types.js";
import { mintRunCallbackToken } from "../auth.js";
import type { CloudEnv, DeepIndexContainerResponse } from "../env.js";
import {
  getDriveAccessToken,
  listDriveTreeRecursive,
  parseServiceAccount,
} from "../gdrive.js";
import { runAtomicBatch } from "../routes/gate-artifact-helpers.js";
import { embedTextBgeM3, runWorkersAiAnalysis } from "./metadata.js";
import { selectFilesToIndex, type ExistingCatalogChecksum } from "./scan.js";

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

  // Mark all queued files as indexing in a single batch without overwriting existing drive_md5/modified_time/size_bytes
  const startNow = new Date().toISOString();
  const markIndexingStmts = toProcess.map((file) =>
    env.REELCRAFT_DB.prepare(
      `INSERT INTO asset_catalog (
        asset_id, client_slug, drive_file_id, folder_path, project_cluster,
        file_name, media_kind, mime_type, drive_md5, drive_modified_time,
        size_bytes, index_status, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'indexing', ?)
      ON CONFLICT(asset_id) DO UPDATE SET
        folder_path = excluded.folder_path,
        project_cluster = excluded.project_cluster,
        file_name = excluded.file_name,
        index_status = 'indexing',
        index_error = NULL,
        updated_at = excluded.updated_at`,
    ).bind(
      `gdrive:${file.id}`,
      clientSlug,
      file.id,
      file.folderPath,
      file.projectCluster,
      file.name,
      file.mediaKind ?? "video",
      file.mimeType,
      startNow,
    ),
  );
  if (markIndexingStmts.length > 0) {
    await runAtomicBatch(env.REELCRAFT_DB, markIndexingStmts);
  }

  for (const file of toProcess) {
    const assetId = `gdrive:${file.id}`;
    try {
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

      // fd-be-allow: no-loop-db-query (per-file atomic batch commit for partial-failure isolation per DATA-CONTRACT.md §1)
      const fileWriteStmts: D1PreparedStatement[] = [
        // fd-be-allow: no-loop-db-query (per-file partial-failure isolation per DATA-CONTRACT.md §1)
        env.REELCRAFT_DB.prepare(
          `UPDATE asset_catalog SET
            drive_md5 = ?,
            drive_modified_time = ?,
            size_bytes = ?,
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
        ).bind(
          file.md5Checksum ?? null,
          file.modifiedTime ?? null,
          file.size ? Number.parseInt(file.size, 10) : null,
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
        ),
        // fd-be-allow: no-loop-db-query (per-file partial-failure isolation per DATA-CONTRACT.md §1)
        env.REELCRAFT_DB.prepare(`DELETE FROM asset_segments WHERE asset_id = ?`).bind(assetId),
        ...analysis.segments.map((seg, idx) => {
          const segId = `${assetId}#s${idx}`;
          const hasDark = containerRes.blackIntervals.some(
            (b) => b.startSec < seg.endSec && b.endSec > seg.startSec,
          );
          // fd-be-allow: no-loop-db-query (per-file partial-failure isolation per DATA-CONTRACT.md §1)
          return env.REELCRAFT_DB.prepare(
            `INSERT INTO asset_segments (
              segment_id, asset_id, client_slug, start_sec, end_sec, shot_type,
              description, audio_notes, quality_score, has_dark_frame, defects_json, usable
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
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
          );
        }),
      ];
      await runAtomicBatch(env.REELCRAFT_DB, fileWriteStmts);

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
      // fd-be-allow: no-loop-db-query (per-file error state commit for partial-failure isolation per DATA-CONTRACT.md §1)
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
