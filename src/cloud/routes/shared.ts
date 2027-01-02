import type { RunnerAvailability } from "../../routing.js";
import { getAccessibleWorkspaceSlugs, isInternalSuperAdmin, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  downloadDriveFileStream,
  getDriveFileMeta,
  isDriveItemUnderRoot,
  parseServiceAccount,
} from "../gdrive.js";
import type { CatalogAssetRow } from "../planning-tools.js";

export interface JobRow {
  job_id: string;
  client_slug: string;
  content_task_id: string | null;
  spec_json: string;
  render_status: string;
  render_target: string;
  resolved_provider: string | null;
  resolved_tier: string | null;
  hold_reason: string | null;
  render_logs_json: string;
  render_error: string | null;
  qc_report_json: string | null;
  approved: number;
  approved_at: string | null;
  approved_note: string | null;
  reporting_media_id: string | null;
  webhook_url?: string | null;
  upload_ticket_json?: string | null;
  mp4_r2_key: string | null;
  contact_sheet_r2_key: string | null;
  vo_r2_key: string | null;
  vo_alignment_r2_key: string | null;
  vo_text_hash: string | null;
  active_run_id?: string | null;
  updated_at: string;
}

export interface BrandRow {
  slug: string;
  name: string;
  google_drive_folder_id: string | null;
  brand_json: string;
  audit_rules_json?: string | null;
  updated_at: string;
}

export interface AssetCacheRow {
  cache_key: string;
  client_slug: string;
  source_type: string;
  source_ref: string;
  file_name: string;
  mime_type: string;
  r2_key: string;
  size_bytes: number | null;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  contact_sheet_r2_key: string | null;
  updated_at: string;
}

export interface RunnerRow {
  runner_id: string;
  runner_type: string;
  hostname: string;
  capabilities_json: string;
  last_heartbeat_at: string;
  active_job_id: string | null;
}

export interface RenderRunRow {
  run_id: string;
  job_id: string;
  kind: string;
  target_provider: string;
  status: string;
  payload_json: string;
  claimed_by: string | null;
  claimed_at: string | null;
  finished_at: string | null;
  error: string | null;
  created_at: string;
}

export function logEvent(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ts: new Date().toISOString(), ...data }));
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function forbiddenResponse(reason = "Forbidden"): Response {
  return jsonResponse({ error: "Forbidden", reason }, 403);
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mimeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".glb")) return "model/gltf-binary";
  if (lower.endsWith(".gltf")) return "model/gltf+json";
  if (lower.endsWith(".fbx") || lower.endsWith(".blend")) return "application/octet-stream";
  if (lower.endsWith(".obj")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

const ATTACHMENT_3D_EXT_RE = /\.(glb|gltf|fbx|blend|obj)$/i;

export function isSafeR2Key(r2Key: string): boolean {
  if (!r2Key || r2Key.includes("\0") || r2Key.startsWith("/") || r2Key.includes("\\") || r2Key.includes("//")) {
    return false;
  }
  return !r2Key.split("/").some((segment) => segment === "..");
}

function build3dDownloadHeaders(r2Key: string): Record<string, string> {
  const out: Record<string, string> = { "X-Content-Type-Options": "nosniff" };
  if (r2Key.startsWith("assets3d/") && ATTACHMENT_3D_EXT_RE.test(r2Key)) {
    const base = r2Key.split("/").pop() ?? "asset";
    const safeBase = base.replace(/[^a-zA-Z0-9._-]/g, "_");
    out["Content-Disposition"] = `attachment; filename="${safeBase}"`;
  }
  return out;
}

export function formatCatalogRow(row: CatalogAssetRow, semanticScore?: number) {
  return {
    assetId: row.asset_id,
    clientSlug: row.client_slug,
    fileId: row.drive_file_id,
    folderPath: row.folder_path,
    projectCluster: row.project_cluster,
    fileName: row.file_name,
    mediaKind: row.media_kind,
    mimeType: row.mime_type,
    durationSec: row.duration_sec,
    width: row.width,
    height: row.height,
    orientation: row.orientation,
    fps: row.fps,
    hasAudio: Boolean(row.has_audio),
    audioType: row.audio_type,
    audioRmsDb: row.audio_rms_db,
    transcript: row.transcript,
    summary: row.summary,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    defects: safeJsonParse<string[]>(row.defects_json, []),
    usableForOutro: Boolean(row.usable_for_outro),
    usableForFormats: safeJsonParse<string[]>(row.usable_for_formats_json, []),
    proxyUrl: row.proxy_r2_key ? `/media/${encodeURIComponent(row.proxy_r2_key)}` : null,
    contactSheetUrl: row.contact_sheet_r2_key
      ? `/media/${encodeURIComponent(row.contact_sheet_r2_key)}`
      : null,
    approvedForAds: Boolean(row.approved_for_ads),
    sensitiveFlag: row.sensitive_flag,
    embargoUntil: row.embargo_until,
    curationStatus: row.curation_status,
    indexStatus: row.index_status,
    usedCount: row.used_count,
    lastUsedAt: row.last_used_at,
    updatedAt: row.updated_at,
    ...(semanticScore !== undefined ? { semanticScore: Number(semanticScore.toFixed(4)) } : {}),
  };
}

/**
 * Safely writes a Response/Request body to R2.
 * Uses FixedLengthStream when byte length is known (streamed without buffering),
 * or falls back to arrayBuffer() when chunked transfer omits Content-Length.
 */
export async function putResponseBodyToR2(
  bucket: R2Bucket,
  r2Key: string,
  source: Request | Response,
  contentType: string,
  knownSizeBytes?: number | null,
): Promise<void> {
  const headerLen = source.headers.get("Content-Length");
  const size =
    knownSizeBytes && knownSizeBytes > 0
      ? knownSizeBytes
      : headerLen
        ? Number.parseInt(headerLen, 10)
        : 0;

  if (source.body && Number.isFinite(size) && size > 0 && typeof FixedLengthStream === "function") {
    const fixed = new FixedLengthStream(size);
    const pipePromise = source.body.pipeTo(fixed.writable);
    await bucket.put(r2Key, fixed.readable, {
      httpMetadata: { contentType },
    });
    await pipePromise;
    return;
  }

  const buf = await source.arrayBuffer();
  await bucket.put(r2Key, buf, {
    httpMetadata: { contentType },
  });
}

export async function canAccessR2Key(
  env: CloudEnv,
  auth: AuthContext,
  r2Key: string,
): Promise<boolean> {
  if (!isSafeR2Key(r2Key)) return false;
  if (isInternalSuperAdmin(auth)) return true;
  if (auth.kind === "run-token") {
    if (!auth.scopedRunId) return false;
    if (auth.scopedRunId.startsWith("inspect-")) {
      const fileId = auth.scopedRunId.slice("inspect-".length);
      if (!fileId) return false;
      const cacheRow = await env.REELCRAFT_DB.prepare(
        `SELECT 1 AS ok FROM asset_cache WHERE source_ref = ? AND r2_key = ? LIMIT 1`,
      )
        .bind(fileId, r2Key)
        .first<{ ok: number }>();
      return Boolean(cacheRow);
    }
    const runRow = await env.REELCRAFT_DB.prepare(
      `SELECT r.job_id, j.client_slug
       FROM render_runs r
       JOIN jobs j ON j.job_id = r.job_id
       WHERE r.run_id = ? LIMIT 1`,
    )
      .bind(auth.scopedRunId)
      .first<{ job_id: string; client_slug: string }>();
    if (!runRow) return false;
    if (
      r2Key.startsWith(`proxies/${runRow.client_slug}/`) ||
      r2Key.startsWith(`brands/${runRow.client_slug}/`) ||
      r2Key.startsWith(`cache/${runRow.client_slug}/`) ||
      r2Key.startsWith(`assets3d/${runRow.client_slug}/`)
    ) {
      return true;
    }
    return r2Key.startsWith(`jobs/${runRow.job_id}/`);
  }
  const allowedSlugs = getAccessibleWorkspaceSlugs(auth);
  if (!allowedSlugs || allowedSlugs.length === 0) return false;
  for (const tenant of allowedSlugs) {
    if (
      r2Key.startsWith(`proxies/${tenant}/`) ||
      r2Key.startsWith(`brands/${tenant}/`) ||
      r2Key.startsWith(`cache/${tenant}/`) ||
      r2Key.startsWith(`assets3d/${tenant}/`)
    ) {
      return true;
    }
  }
  const jobMatch = r2Key.match(/^jobs\/([^/]+)\//);
  if (jobMatch) {
    const jobRow = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobMatch[1])
      .first<{ client_slug: string }>();
    return Boolean(jobRow && allowedSlugs.includes(jobRow.client_slug));
  }
  return false;
}

export async function serveR2WithRange(
  request: Request,
  env: CloudEnv,
  r2Key: string,
): Promise<Response> {
  const rangeHeader = request.headers.get("Range");
  let obj: R2ObjectBody | null = null;

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      const head = await env.REELCRAFT_BUCKET.head(r2Key);
      if (!head) return new Response("Not found", { status: 404 });
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), head.size - 1) : head.size - 1;
      if (start > end || start >= head.size) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${head.size}` },
        });
      }
      const length = end - start + 1;
      obj = await env.REELCRAFT_BUCKET.get(r2Key, { range: { offset: start, length } });
      if (!obj || !obj.body) return new Response("Not found", { status: 404 });
      return new Response(obj.body as unknown as BodyInit, {
        status: 206,
        headers: {
          "Content-Type": head.httpMetadata?.contentType || mimeFromKey(r2Key),
          "Content-Length": String(length),
          "Content-Range": `bytes ${start}-${end}/${head.size}`,
          "Accept-Ranges": "bytes",
          ...build3dDownloadHeaders(r2Key),
        },
      });
    }
  }

  obj = await env.REELCRAFT_BUCKET.get(r2Key);
  if (!obj || !obj.body) {
    return new Response("Not found", { status: 404 });
  }
  return new Response(obj.body as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || mimeFromKey(r2Key),
      "Content-Length": String(obj.size),
      "Accept-Ranges": "bytes",
      ...build3dDownloadHeaders(r2Key),
    },
  });
}

export async function getRunnerAvailability(env: CloudEnv): Promise<RunnerAvailability> {
  const ttlSec = Number.parseInt(env.RUNNER_HEARTBEAT_TTL_SEC ?? "90", 10);
  const cutoffIso = new Date(Date.now() - ttlSec * 1000).toISOString();
  const row = await env.REELCRAFT_DB.prepare(
    `SELECT runner_id, last_heartbeat_at FROM runners
     WHERE runner_type = 'local-mac' AND last_heartbeat_at >= ?
     ORDER BY last_heartbeat_at DESC LIMIT 1`,
  )
    .bind(cutoffIso)
    .first<{ runner_id: string; last_heartbeat_at: string }>();

  return {
    localMacOnline: Boolean(row),
    localMacRunnerId: row?.runner_id,
    localMacLastHeartbeatAt: row?.last_heartbeat_at,
    runpodConfigured: Boolean(env.RUNPOD_API_KEY && env.RUNPOD_ENDPOINT_ID),
  };
}

export async function verifyTenantDriveOwnership(
  env: CloudEnv,
  auth: AuthContext,
  clientSlug: string,
  itemId: string,
): Promise<boolean> {
  if (isInternalSuperAdmin(auth)) return true;
  if (!clientSlug || !itemId) return false;

  // Fast path: already indexed in asset_catalog under this tenant
  const catRow = await env.REELCRAFT_DB.prepare(
    `SELECT asset_id FROM asset_catalog WHERE client_slug = ? AND (drive_file_id = ? OR asset_id = ?) LIMIT 1`,
  )
    .bind(clientSlug, itemId, `gdrive:${itemId}`)
    .first<{ asset_id: string }>();
  if (catRow) return true;

  const brandRow = await env.REELCRAFT_DB.prepare(
    `SELECT google_drive_folder_id FROM brand_kits WHERE slug = ?`,
  )
    .bind(clientSlug)
    .first<{ google_drive_folder_id: string | null }>();
  const rootFolderId = brandRow?.google_drive_folder_id;
  if (!rootFolderId) return false;
  if (itemId === rootFolderId) return true;
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) return false;

  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return isDriveItemUnderRoot(sa, itemId, rootFolderId);
}

export async function ensureDriveAssetCached(
  env: CloudEnv,
  clientSlug: string,
  fileId: string,
): Promise<AssetCacheRow> {
  const cacheKey = `gdrive:${clientSlug}:${fileId}`;
  const existing = await env.REELCRAFT_DB.prepare(
    `SELECT * FROM asset_cache WHERE (cache_key = ? OR cache_key = ?) AND client_slug = ? LIMIT 1`,
  )
    .bind(cacheKey, `gdrive:${fileId}`, clientSlug)
    .first<AssetCacheRow>();

  if (existing && existing.client_slug === clientSlug) {
    const head = await env.REELCRAFT_BUCKET.head(existing.r2_key);
    if (head) return existing;
  }

  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const meta = await getDriveFileMeta(sa, fileId);
  const safeName = meta.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const r2Key = `cache/${clientSlug}/gdrive-${fileId}-${safeName}`;
  const streamResp = await downloadDriveFileStream(sa, fileId);
  const sizeBytes = meta.size ? Number.parseInt(meta.size, 10) : null;

  await putResponseBodyToR2(
    env.REELCRAFT_BUCKET,
    r2Key,
    streamResp,
    meta.mimeType || mimeFromKey(safeName),
    sizeBytes,
  );

  const now = new Date().toISOString();
  await env.REELCRAFT_DB.prepare(
    `INSERT OR REPLACE INTO asset_cache
      (cache_key, client_slug, source_type, source_ref, file_name, mime_type, r2_key, size_bytes, updated_at)
     VALUES (?, ?, 'gdrive', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(cacheKey, clientSlug, fileId, meta.name, meta.mimeType, r2Key, sizeBytes, now)
    .run();

  return {
    cache_key: cacheKey,
    client_slug: clientSlug,
    source_type: "gdrive",
    source_ref: fileId,
    file_name: meta.name,
    mime_type: meta.mimeType,
    r2_key: r2Key,
    size_bytes: sizeBytes,
    duration_sec: null,
    width: null,
    height: null,
    contact_sheet_r2_key: null,
    updated_at: now,
  };
}
