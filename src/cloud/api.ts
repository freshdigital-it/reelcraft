import { RunPodServerlessAdapter, type RenderDispatchRequest } from "../adapters/render-worker.js";
import { classifyRenderWorkload, resolveRenderDispatch, type RunnerAvailability } from "../routing.js";
import { searchAllStock, type StockMediaKind } from "../stock.js";
import { parseAlignmentToChunks } from "../subtitle-core.js";
import {
  AssetCurationPatchSchema,
  AutoDraftRequestSchema,
  BrandKitSchema,
  CreativeDnaSchema,
  RenderTargetSchema,
  VideoSpecSchema,
  type BrandKit,
  type RenderTarget,
  type VideoSpec,
} from "../types.js";
import { normalizeScenes, validateVideoSpecObject } from "../validator-core.js";
import {
  getAgencyPlaybook,
  getClientCreativeInsights,
  ingestClientPerformanceRows,
  recordJobUsageAndCreativeDna,
  syncClientPerformance,
  upsertCreativeDna,
  type ReportingCreativeMetricRow,
} from "./attribution.js";
import {
  STUDIO_CONTRACT_VERSION,
  authenticateRequest,
  canAccessTenant,
  getAccessibleWorkspaceSlugs,
  getEnabledAuthModes,
  hasApiKeyReadScope,
  hasCapability,
  isCookieAuthenticated,
  isInternalSuperAdmin,
  mintRunCallbackToken,
  verifyCsrfForCookieMutation,
  type AuthContext,
} from "./auth.js";
import { handleAuthRoutes } from "./auth-routes.js";
import type { CloudEnv } from "./env.js";
import { validateSafeOutboundHttpsUrl } from "./url-guard.js";
import {
  downloadDriveFileStream,
  getDriveFileMeta,
  isDriveItemUnderRoot,
  listDriveFolder,
  parseServiceAccount,
} from "./gdrive.js";
import { embedTextBgeM3, runIncrementalDriveIndex } from "./media-indexer.js";
import {
  generateAutoDraftStoryboard,
  getClientCoverageGaps,
  type CatalogAssetRow,
} from "./planning-tools.js";
import { deliverMp4AndNotifyWebhook, type UploadTicketSpec } from "./webhooks.js";

interface JobRow {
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
  updated_at: string;
}

interface BrandRow {
  slug: string;
  name: string;
  google_drive_folder_id: string | null;
  brand_json: string;
  audit_rules_json?: string | null;
  updated_at: string;
}

function forbiddenResponse(reason = "Forbidden"): Response {
  return jsonResponse({ error: "Forbidden", reason }, 403);
}

function formatCatalogRow(row: CatalogAssetRow, semanticScore?: number) {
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

async function canAccessR2Key(
  env: CloudEnv,
  auth: AuthContext,
  r2Key: string,
): Promise<boolean> {
  if (isInternalSuperAdmin(auth) || auth.kind === "run-token") return true;
  const allowedSlugs = getAccessibleWorkspaceSlugs(auth);
  if (!allowedSlugs || allowedSlugs.length === 0) return false;
  for (const tenant of allowedSlugs) {
    if (
      r2Key.startsWith(`proxies/${tenant}/`) ||
      r2Key.startsWith(`brands/${tenant}/`) ||
      r2Key.startsWith(`cache/${tenant}/`)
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

interface AssetCacheRow {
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

interface RunnerRow {
  runner_id: string;
  runner_type: string;
  hostname: string;
  capabilities_json: string;
  last_heartbeat_at: string;
  active_job_id: string | null;
}

interface RenderRunRow {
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

const ALLOWED_STOCK_HOST_RE = /(^|\.)(pexels\.com|pixabay\.com|vimeocdn\.com)$/i;

function logEvent(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ts: new Date().toISOString(), ...data }));
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mimeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

export function validateStockDownloadUrl(rawUrl: string): { ok: true; url: URL; ext: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid stock URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Stock download URL must use HTTPS" };
  }
  if (!ALLOWED_STOCK_HOST_RE.test(parsed.hostname)) {
    return { ok: false, reason: `Disallowed stock host: ${parsed.hostname}` };
  }
  const baseName = parsed.pathname.split("/").pop() ?? "";
  const extMatch = baseName.match(/\.([a-z0-9]{2,5})$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "mp4";
  return { ok: true, url: parsed, ext };
}

/**
 * Safely writes a Response/Request body to R2.
 * Uses FixedLengthStream when byte length is known (streamed without buffering),
 * or falls back to arrayBuffer() when chunked transfer omits Content-Length.
 */
async function putResponseBodyToR2(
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

async function serveR2WithRange(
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
    },
  });
}

async function getRunnerAvailability(env: CloudEnv): Promise<RunnerAvailability> {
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

async function verifyTenantDriveOwnership(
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

async function ensureDriveAssetCached(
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

function collectSpecRemoteRefs(spec: VideoSpec, brand: BrandKit): string[] {
  const refs = new Set<string>();
  const add = (v?: string) => {
    if (v && (v.startsWith("gdrive:") || v.startsWith("r2:"))) {
      refs.add(v);
    }
  };
  for (const sc of normalizeScenes(spec)) {
    add(sc.mediaSrc);
    add(sc.secondarySrc);
    add(sc.blender?.sceneSrc);
    add(sc.blender?.scriptSrc);
  }
  for (const ov of spec.overlays) add(ov.mediaSrc);
  add(spec.outro.bgImage);
  add(spec.vo.audioSrc);
  add(spec.audio?.bgm?.src);
  for (const sfx of spec.audio?.sfx ?? []) add(sfx.src);
  add(brand.logoSrc);
  return [...refs];
}

async function isR2KeyOwnedByWorkspace(
  env: CloudEnv,
  workspaceSlug: string,
  r2Key: string,
): Promise<boolean> {
  if (r2Key.includes("..")) return false;
  if (
    r2Key.startsWith(`proxies/${workspaceSlug}/`) ||
    r2Key.startsWith(`brands/${workspaceSlug}/`) ||
    r2Key.startsWith(`cache/${workspaceSlug}/`)
  ) {
    return true;
  }
  const jobMatch = r2Key.match(/^jobs\/([^/]+)\//);
  if (jobMatch) {
    const jobRow = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobMatch[1])
      .first<{ client_slug: string }>();
    return Boolean(jobRow && jobRow.client_slug === workspaceSlug);
  }
  return false;
}

async function resolveAssetUrlsForRender(
  env: CloudEnv,
  auth: AuthContext,
  origin: string,
  spec: VideoSpec,
  brand: BrandKit,
): Promise<{ ok: true; urlMap: Record<string, string> } | { ok: false; reason: string }> {
  const refs = collectSpecRemoteRefs(spec, brand);
  const urlMap: Record<string, string> = {};
  for (const ref of refs) {
    if (ref.startsWith("gdrive:")) {
      const fileId = ref.slice("gdrive:".length);
      if (!(await verifyTenantDriveOwnership(env, auth, spec.client, fileId))) {
        return { ok: false, reason: `Drive asset ${fileId} does not belong to workspace ${spec.client}` };
      }
      const cached = await ensureDriveAssetCached(env, spec.client, fileId);
      urlMap[ref] = `${origin}/media/${encodeURIComponent(cached.r2_key)}`;
    } else if (ref.startsWith("r2:")) {
      const key = ref.slice("r2:".length);
      const ownedByWorkspace = await isR2KeyOwnedByWorkspace(env, spec.client, key);
      if (!ownedByWorkspace && !isInternalSuperAdmin(auth)) {
        return { ok: false, reason: `R2 asset ${key} does not belong to workspace ${spec.client}` };
      }
      urlMap[ref] = `${origin}/media/${encodeURIComponent(key)}`;
    }
  }
  return { ok: true, urlMap };
}

function formatJobSummary(row: JobRow) {
  return {
    jobId: row.job_id,
    spec: safeJsonParse<VideoSpec | null>(row.spec_json, null),
    qcReport: safeJsonParse<Record<string, unknown> | null>(row.qc_report_json, null),
    approved: Boolean(row.approved),
    hasMp4: Boolean(row.mp4_r2_key),
    hasContactSheet: Boolean(row.contact_sheet_r2_key),
    reportingMediaId: row.reporting_media_id,
    renderState: {
      status: row.render_status,
      provider: row.resolved_provider,
      tier: row.resolved_tier,
      holdReason: row.hold_reason,
      logs: safeJsonParse<string[]>(row.render_logs_json, []),
      error: row.render_error ?? undefined,
      updatedAt: row.updated_at,
    },
  };
}

async function formatJobDetail(env: CloudEnv, row: JobRow) {
  const spec = VideoSpecSchema.parse(JSON.parse(row.spec_json));
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
    .bind(spec.client)
    .first<BrandRow>();
  if (!brandRow) {
    throw new Error(`Brand Kit not found in D1: ${spec.client}`);
  }
  const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
  const scenes = normalizeScenes(spec);

  const cacheRows = await env.REELCRAFT_DB.prepare(
    `SELECT cache_key, r2_key FROM asset_cache WHERE client_slug = ?`,
  )
    .bind(spec.client)
    .all<{ cache_key: string; r2_key: string }>();
  const cacheMap = new Map((cacheRows.results ?? []).map((r) => [r.cache_key, r.r2_key]));

  const toBrowserUrl = (src: string | undefined): string | undefined => {
    if (!src) return undefined;
    if (src.startsWith("http://") || src.startsWith("https://")) return src;
    if (src.startsWith("r2:")) return `/media/${encodeURIComponent(src.slice(3))}`;
    if (src.startsWith("gdrive:")) {
      const r2Key = cacheMap.get(src);
      return r2Key
        ? `/media/${encodeURIComponent(r2Key)}`
        : `/api/assets/stream?client=${encodeURIComponent(spec.client)}&fileId=${encodeURIComponent(src.slice(7))}`;
    }
    return src;
  };

  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};
  for (const sc of scenes) {
    sceneMediaMap[sc.id] = {
      primary: toBrowserUrl(sc.mediaSrc),
      secondary: toBrowserUrl(sc.secondarySrc),
    };
  }
  const overlayMediaMap: Record<string, string> = {};
  for (const ov of spec.overlays) {
    const u = toBrowserUrl(ov.mediaSrc);
    if (u) overlayMediaMap[ov.id] = u;
  }

  let chunks: ReturnType<typeof parseAlignmentToChunks> = [];
  if (row.vo_alignment_r2_key) {
    const alignObj = await env.REELCRAFT_BUCKET.get(row.vo_alignment_r2_key);
    if (alignObj) {
      const parsedAlign = safeJsonParse<unknown>(await alignObj.text(), null);
      chunks = parseAlignmentToChunks(
        parsedAlign,
        spec.subtitle?.maxWordsPerChunk ?? 5,
        spec.vo.pronunciationFixes ?? {},
      );
    }
  }

  const workload = classifyRenderWorkload(spec);
  const runners = await getRunnerAvailability(env);

  return {
    jobId: row.job_id,
    spec,
    brand,
    scenes,
    chunks,
    sceneMediaMap,
    overlayMediaMap,
    logoSrc: toBrowserUrl(brand.logoSrc) ?? brand.logoSrc,
    outroBgSrc: toBrowserUrl(spec.outro.bgImage) ?? spec.outro.bgImage,
    voAudioSrc: row.vo_r2_key ? `/media/${encodeURIComponent(row.vo_r2_key)}` : undefined,
    qcReport: safeJsonParse<Record<string, unknown> | null>(row.qc_report_json, null),
    approved: Boolean(row.approved),
    reportingMediaId: row.reporting_media_id,
    mp4Url: row.mp4_r2_key ? `/media/${encodeURIComponent(row.mp4_r2_key)}` : null,
    contactSheetUrl: row.contact_sheet_r2_key
      ? `/media/${encodeURIComponent(row.contact_sheet_r2_key)}`
      : null,
    workload,
    runnerAvailability: runners,
    renderState: {
      status: row.render_status,
      provider: row.resolved_provider,
      tier: row.resolved_tier,
      holdReason: row.hold_reason,
      logs: safeJsonParse<string[]>(row.render_logs_json, []),
      error: row.render_error ?? undefined,
      updatedAt: row.updated_at,
    },
  };
}

async function dispatchJobRender(
  env: CloudEnv,
  auth: AuthContext,
  origin: string,
  jobRow: JobRow,
  requestedTarget?: RenderTarget,
): Promise<Response> {
  const spec = VideoSpecSchema.parse(JSON.parse(jobRow.spec_json));
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
    .bind(spec.client)
    .first<BrandRow>();
  if (!brandRow) {
    return jsonResponse({ error: `Brand Kit not found: ${spec.client}` }, 400);
  }
  const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
  const validation = validateVideoSpecObject(spec, brand);
  if (validation.errors.length > 0) {
    return jsonResponse({ error: "Validation failed", errors: validation.errors }, 400);
  }

  const availability = await getRunnerAvailability(env);
  const decision = resolveRenderDispatch(spec, availability, requestedTarget);
  const now = new Date().toISOString();

  if (decision.action === "hold") {
    const logs = [
      `[${now}] HOLD (waiting_for_runner): ${decision.holdReason}`,
      ...decision.reasons.map((r) => `  - ${r}`),
    ];
    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET
        render_status = 'waiting_for_runner',
        render_target = ?,
        resolved_provider = NULL,
        resolved_tier = ?,
        hold_reason = ?,
        render_logs_json = ?,
        render_error = NULL,
        updated_at = ?
       WHERE job_id = ?`,
    )
      .bind(
        requestedTarget ?? spec.renderTarget ?? "auto",
        decision.tier,
        decision.holdReason,
        JSON.stringify(logs),
        now,
        spec.jobId,
      )
      .run();

    logEvent("render.hold", { jobId: spec.jobId, tier: decision.tier, reasons: decision.reasons });
    return jsonResponse(
      {
        started: false,
        status: "waiting_for_runner",
        jobId: spec.jobId,
        holdReason: decision.holdReason,
        reasons: decision.reasons,
        manualOverrideTarget: decision.manualOverrideTarget,
      },
      202,
    );
  }

  const runId = `run_${crypto.randomUUID()}`;
  const assetResolution = await resolveAssetUrlsForRender(env, auth, origin, spec, brand);
  if (!assetResolution.ok) {
    return forbiddenResponse(assetResolution.reason);
  }
  const assetUrlMap = assetResolution.urlMap;

  // IMPORTANT: Never persist any auth/callback token into D1 render_runs.payload_json!
  const storedPayload: RenderDispatchRequest = {
    runId,
    jobId: spec.jobId,
    spec,
    brandJson: brandRow.brand_json,
    callbackBaseUrl: origin,
    cachedVoUrl: jobRow.vo_r2_key ? `${origin}/media/${encodeURIComponent(jobRow.vo_r2_key)}` : undefined,
    cachedAlignmentUrl: jobRow.vo_alignment_r2_key
      ? `${origin}/media/${encodeURIComponent(jobRow.vo_alignment_r2_key)}`
      : undefined,
    cachedVoTextHash: jobRow.vo_text_hash ?? undefined,
    assetUrlMap,
  };

  const initialLogs = [
    `[${now}] Dispatched run ${runId} to ${decision.provider} (tier=${decision.tier})`,
  ];
  const initialStatus = decision.provider === "local-mac" ? "queued" : "rendering";

  await env.REELCRAFT_DB.prepare(
    `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      runId,
      spec.jobId,
      decision.requiresBlender ? "blender" : "video",
      decision.provider,
      decision.provider === "local-mac" ? "queued" : "running",
      JSON.stringify(storedPayload),
      now,
    )
    .run();

  await env.REELCRAFT_DB.prepare(
    `UPDATE jobs SET
      render_status = ?,
      render_target = ?,
      resolved_provider = ?,
      resolved_tier = ?,
      hold_reason = NULL,
      render_logs_json = ?,
      render_error = NULL,
      updated_at = ?
     WHERE job_id = ?`,
  )
    .bind(
      initialStatus,
      requestedTarget ?? spec.renderTarget ?? "auto",
      decision.provider,
      decision.tier,
      JSON.stringify(initialLogs),
      now,
      spec.jobId,
    )
    .run();

  if (decision.provider === "runpod") {
    try {
      // Mint short-lived, runId-scoped HMAC callback token (never send master REELCRAFT_API_TOKEN to RunPod!)
      const scopedToken = env.REELCRAFT_API_TOKEN
        ? await mintRunCallbackToken(env.REELCRAFT_API_TOKEN, runId, 3600)
        : undefined;
      const adapter = new RunPodServerlessAdapter({
        apiKey: env.RUNPOD_API_KEY,
        endpointId: env.RUNPOD_ENDPOINT_ID,
      });
      const receipt = await adapter.dispatchVideoRender({
        ...storedPayload,
        callbackToken: scopedToken,
      });
      logEvent("render.dispatched", { jobId: spec.jobId, runId, provider: "runpod" });
      return jsonResponse({ started: true, runId, jobId: spec.jobId, receipt }, 202);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failTime = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `UPDATE render_runs SET status = 'error', error = ?, finished_at = ? WHERE run_id = ?`,
      )
        .bind(msg, failTime, runId)
        .run();
      await env.REELCRAFT_DB.prepare(
        `UPDATE jobs SET render_status = 'error', render_error = ?, render_logs_json = ?, updated_at = ? WHERE job_id = ?`,
      )
        .bind(msg, JSON.stringify([...initialLogs, `[${failTime}] Error: ${msg}`]), failTime, spec.jobId)
        .run();
      return jsonResponse({ started: false, error: msg, runId, jobId: spec.jobId }, 502);
    }
  }

  if (decision.provider === "local-mac") {
    logEvent("render.queued_local_mac", { jobId: spec.jobId, runId });
    return jsonResponse(
      {
        started: true,
        status: "queued",
        provider: "local-mac",
        runId,
        jobId: spec.jobId,
      },
      202,
    );
  }

  // decision.provider === "cloudflare" -> enqueue onto Durable Object alarm (avoids 30s Worker waitUntil limit!)
  const rStub = env.REMOTION_RENDERER.get(env.REMOTION_RENDERER.idFromName(runId));
  await rStub.enqueueRenderWorkflow({
    runId,
    jobId: spec.jobId,
    origin,
    specJson: JSON.stringify(spec),
    brandJson: brandRow.brand_json,
    assetUrlMap,
    cachedVoUrl: storedPayload.cachedVoUrl,
    cachedAlignmentUrl: storedPayload.cachedAlignmentUrl,
    cachedVoTextHash: storedPayload.cachedVoTextHash,
    initialLogs,
  });

  logEvent("render.dispatched", { jobId: spec.jobId, runId, provider: "cloudflare" });
  return jsonResponse(
    {
      started: true,
      status: "rendering",
      provider: "cloudflare",
      tier: decision.tier,
      runId,
      jobId: spec.jobId,
    },
    202,
  );
}

export async function handleApiRequest(
  request: Request,
  env: CloudEnv,
  _ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return jsonResponse({ error: "Malformed URL path encoding" }, 400);
  }
  const rawPathname = pathname;
  if (pathname.startsWith("/api/v1/")) {
    pathname = `/api/${pathname.slice("/api/v1/".length)}`;
  }
  const origin = (env.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, "");

  // Minimal public health & contract handshake (no secrets or private infra metadata leaked)
  if (pathname === "/api/health") {
    const modes = [...getEnabledAuthModes(env)];
    return jsonResponse({
      ok: true,
      service: "reelcraft",
      contractVersion: STUDIO_CONTRACT_VERSION,
      appVersion: "1.0.0",
      authModes: modes,
      features: {
        standaloneAuth: modes.includes("standalone"),
        trustedProxy: modes.includes("trusted_proxy") && Boolean(env.STUDIO_PROXY_SECRET),
        googleOAuth: Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET),
        totp2fa: true,
      },
    });
  }

  // Standalone Auth Routes (/api/auth/* and /api/v1/auth/*)
  if (pathname.startsWith("/api/auth/")) {
    const authResp = await handleAuthRoutes(request, env, pathname, origin);
    if (authResp) return authResp;
  }

  const auth = await authenticateRequest(request, env);
  if (!auth.authenticated) {
    return jsonResponse({ error: "Unauthorized", reason: auth.reason }, 401);
  }

  // Enforce server-side CSRF validation on all state-changing cookie-authenticated requests
  if (isCookieAuthenticated(request, auth)) {
    const csrf = verifyCsrfForCookieMutation(request, origin);
    if (!csrf.valid) {
      return jsonResponse({ error: "CSRF validation failed", reason: csrf.reason }, 403);
    }
  }

  // --- Caller Identity & RBAC Capabilities (returns requires2fa flag before gating) ---
  if (request.method === "GET" && pathname === "/api/me") {
    const superAdmin = isInternalSuperAdmin(auth);
    const activeSlug = auth.activeWorkspaceSlug ?? null;
    return jsonResponse({
      authenticated: true,
      kind: auth.kind,
      identity: auth.identity ?? "unknown",
      userId: auth.userId ?? null,
      displayName: auth.displayName ?? null,
      tenantSlug: activeSlug,
      workspaceSlug: activeSlug,
      isSuperAdmin: superAdmin,
      isPlatformAdmin: superAdmin,
      requires2fa: Boolean(auth.requires2fa),
      totpEnabled: Boolean(auth.totpEnabled),
      workspaces: (auth.memberships ?? []).map((m) => ({
        slug: m.workspace_slug,
        role: m.role,
      })),
      capabilities: {
        canUseReelcraftStudio: hasCapability(auth, "canUseReelcraftStudio"),
        canManageMediaLibrary: hasCapability(auth, "canManageMediaLibrary"),
        canOverrideCloudGpu: hasCapability(auth, "canOverrideCloudGpu"),
        canApproveMedia: hasCapability(auth, "canApproveMedia"),
      },
    });
  }

  // Fail-closed: sessions with 2FA enabled must verify TOTP before accessing any studio API
  if (auth.requires2fa) {
    return jsonResponse({ error: "2FA verification required", requires2fa: true }, 403);
  }

  // --- Generic Contract v1: Workspace Integration Config (Webhook & Optional Metrics Pull) ---
  const integrationMatch = pathname.match(/^\/api\/workspaces\/([a-z0-9-]+)\/integration$/);
  if (integrationMatch) {
    const slug = integrationMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing workspace access or canManageMediaLibrary capability");
    }
    if (request.method === "GET") {
      const row = await env.REELCRAFT_DB.prepare(
        `SELECT workspace_slug, webhook_url, metrics_pull_url, updated_at,
                CASE WHEN webhook_secret IS NOT NULL AND webhook_secret != '' THEN 1 ELSE 0 END AS has_webhook_secret,
                CASE WHEN metrics_pull_token IS NOT NULL AND metrics_pull_token != '' THEN 1 ELSE 0 END AS has_metrics_token
         FROM workspace_integrations WHERE workspace_slug = ?`,
      )
        .bind(slug)
        .first();
      return jsonResponse({ integration: row ?? null });
    }
    if (request.method === "PUT") {
      const body = (await request.json().catch(() => ({}))) as {
        webhookUrl?: string | null;
        webhookSecret?: string | null;
        metricsPullUrl?: string | null;
        metricsPullToken?: string | null;
      };
      if (body.webhookUrl) {
        const check = validateSafeOutboundHttpsUrl(body.webhookUrl);
        if (!check.valid) return jsonResponse({ error: `Invalid webhookUrl: ${check.reason}` }, 400);
      }
      if (body.metricsPullUrl) {
        const check = validateSafeOutboundHttpsUrl(body.metricsPullUrl);
        if (!check.valid) return jsonResponse({ error: `Invalid metricsPullUrl: ${check.reason}` }, 400);
      }
      const now = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO workspace_integrations (
          workspace_slug, webhook_url, webhook_secret, metrics_pull_url, metrics_pull_token, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_slug) DO UPDATE SET
          webhook_url = excluded.webhook_url,
          webhook_secret = COALESCE(excluded.webhook_secret, workspace_integrations.webhook_secret),
          metrics_pull_url = excluded.metrics_pull_url,
          metrics_pull_token = COALESCE(excluded.metrics_pull_token, workspace_integrations.metrics_pull_token),
          updated_at = excluded.updated_at`,
      )
        .bind(
          slug,
          body.webhookUrl ?? null,
          body.webhookSecret ?? null,
          body.metricsPullUrl ?? null,
          body.metricsPullToken ?? null,
          now,
        )
        .run();
      return jsonResponse({ ok: true, workspaceSlug: slug, updatedAt: now });
    }
  }

  // --- Generic Contract v1: Push Daily Creative Metrics ---
  const pushMetricsMatch = pathname.match(/^\/api\/(?:workspaces|clients)\/([a-z0-9-]+)\/creative-metrics$/);
  if (request.method === "POST" && pushMetricsMatch) {
    const slug = pushMetricsMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing workspace access or canManageMediaLibrary capability");
    }
    const body = (await request.json().catch(() => ({}))) as { items?: ReportingCreativeMetricRow[] };
    const items = Array.isArray(body.items) ? body.items : [];
    const result = await ingestClientPerformanceRows(env, slug, items, "push");
    return jsonResponse(result);
  }

  // --- Generic Contract v1: Insights Alias (/api/v1/workspaces/:slug/insights) ---
  const workspaceInsightsMatch = pathname.match(/^\/api\/workspaces\/([a-z0-9-]+)\/insights$/);
  if (request.method === "GET" && workspaceInsightsMatch) {
    const slug = workspaceInsightsMatch[1];
    if (!canAccessTenant(auth, slug) || !hasApiKeyReadScope(auth, "insights", slug)) {
      return forbiddenResponse("Workspace access or insights scope denied");
    }
    const days = Math.min(180, Math.max(7, Number.parseInt(url.searchParams.get("days") ?? "90", 10) || 90));
    const insights = await getClientCreativeInsights(env, slug, days);
    return jsonResponse(insights);
  }

  // --- Generic Contract v1: Trigger External Render Job with Optional Callback & Upload Ticket ---
  if (request.method === "POST" && pathname === "/api/render-jobs") {
    const body = (await request.json().catch(() => ({}))) as {
      jobId?: string;
      workspaceSlug?: string;
      externalTaskId?: string | null;
      spec?: Record<string, unknown>;
      callbackUrl?: string | null;
      uploadTicket?: UploadTicketSpec | null;
      target?: RenderTarget;
      autoDispatch?: boolean;
    };
    const workspaceSlug = (body.workspaceSlug || (body.spec?.client as string | undefined) || "").trim();
    if (!workspaceSlug || !/^[a-z0-9-]+$/.test(workspaceSlug)) {
      return jsonResponse({ error: "Valid workspaceSlug is required" }, 400);
    }
    if (!canAccessTenant(auth, workspaceSlug) || !hasCapability(auth, "canUseReelcraftStudio", workspaceSlug)) {
      return forbiddenResponse("Missing workspace access or studio capability");
    }
    if (body.callbackUrl) {
      const cbCheck = validateSafeOutboundHttpsUrl(body.callbackUrl);
      if (!cbCheck.valid) return jsonResponse({ error: `Invalid callbackUrl: ${cbCheck.reason}` }, 400);
    }
    if (body.uploadTicket?.uploadUrl) {
      const utCheck = validateSafeOutboundHttpsUrl(body.uploadTicket.uploadUrl);
      if (!utCheck.valid) return jsonResponse({ error: `Invalid uploadTicket.uploadUrl: ${utCheck.reason}` }, 400);
    }
    const jobId = (body.jobId || `job_${crypto.randomUUID().slice(0, 12)}`).trim();
    const existingJob = await env.REELCRAFT_DB.prepare(`SELECT client_slug FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<{ client_slug: string }>();
    if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
      return forbiddenResponse("Cannot overwrite job owned by another workspace");
    }
    const spec = VideoSpecSchema.parse({
      ...(body.spec ?? {}),
      jobId,
      client: workspaceSlug,
      contentTaskId: body.externalTaskId ?? body.spec?.contentTaskId,
    });
    const workload = classifyRenderWorkload(spec);
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO jobs (
        job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier,
        webhook_url, upload_ticket_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        client_slug = excluded.client_slug,
        content_task_id = excluded.content_task_id,
        spec_json = excluded.spec_json,
        render_target = excluded.render_target,
        resolved_tier = excluded.resolved_tier,
        webhook_url = excluded.webhook_url,
        upload_ticket_json = excluded.upload_ticket_json,
        updated_at = excluded.updated_at`,
    )
      .bind(
        jobId,
        workspaceSlug,
        spec.contentTaskId ?? null,
        JSON.stringify(spec),
        body.target ?? spec.renderTarget ?? "auto",
        workload.tier,
        body.callbackUrl ?? null,
        body.uploadTicket ? JSON.stringify(body.uploadTicket) : null,
        now,
      )
      .run();

    await recordJobUsageAndCreativeDna(env, spec);

    if (body.autoDispatch === false) {
      return jsonResponse({ ok: true, jobId, workspaceSlug, status: "idle", workload }, 201);
    }
    const savedRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!savedRow) return jsonResponse({ error: "Failed to persist render job" }, 500);
    const requestedTarget = body.target ? RenderTargetSchema.parse(body.target) : undefined;
    if (requestedTarget === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", workspaceSlug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, savedRow, requestedTarget);
  }
  void rawPathname;

  // --- Internal Proxy Upload (Container Deep Indexer -> R2) ---
  if (request.method === "PUT" && pathname === "/api/internal/proxy-upload") {
    const allowed =
      (auth.kind === "run-token" && Boolean(auth.scopedRunId?.startsWith("idx-"))) ||
      isInternalSuperAdmin(auth);
    if (!allowed) {
      return forbiddenResponse("Proxy upload requires indexer token");
    }
    const r2Key = (url.searchParams.get("key") ?? "").trim();
    if (!r2Key.startsWith("proxies/") || r2Key.includes("..")) {
      return jsonResponse({ error: "Invalid proxy R2 key" }, 400);
    }
    if (auth.kind === "run-token" && auth.scopedRunId) {
      const scopedFileId = auth.scopedRunId.slice("idx-".length);
      const safeFilePattern = new RegExp(
        `^proxies/[a-z0-9-]+/${scopedFileId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(480p\\.mp4|sheet\\.png|preview\\.jpg)$`,
      );
      if (!safeFilePattern.test(r2Key)) {
        return forbiddenResponse("Proxy upload key does not match scoped indexer fileId");
      }
    }
    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      request,
      request.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, r2Key });
  }

  // --- Brand Kits ---
  if (request.method === "GET" && pathname === "/api/clients") {
    const allowedSlugs = getAccessibleWorkspaceSlugs(auth);
    let rows: BrandRow[] = [];
    if (allowedSlugs === null) {
      const res = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits ORDER BY slug ASC`).all<BrandRow>();
      rows = res.results ?? [];
    } else if (allowedSlugs.length > 0) {
      const placeholders = allowedSlugs.map(() => "?").join(", ");
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM brand_kits WHERE slug IN (${placeholders}) ORDER BY slug ASC`,
      )
        .bind(...allowedSlugs)
        .all<BrandRow>();
      rows = res.results ?? [];
    }
    const brands = rows.map((r) => {
      const parsed = JSON.parse(r.brand_json);
      const rules = safeJsonParse<unknown[]>(r.audit_rules_json, []);
      return rules.length > 0 && !parsed.auditRules ? { ...parsed, auditRules: rules } : parsed;
    });
    return jsonResponse({ brands });
  }

  const clientPutMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)$/);
  if (request.method === "PUT" && clientPutMatch) {
    const slug = clientPutMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const body = (await request.json()) as Record<string, unknown>;
    const brand = BrandKitSchema.parse({ ...body, slug });
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `INSERT OR REPLACE INTO brand_kits (slug, name, google_drive_folder_id, brand_json, audit_rules_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        brand.slug,
        brand.name,
        brand.googleDriveFolderId ?? null,
        JSON.stringify(brand),
        JSON.stringify(brand.auditRules ?? []),
        now,
      )
      .run();
    return jsonResponse({ ok: true, brand });
  }

  const clientLogoMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/logo$/);
  if (request.method === "PUT" && clientLogoMatch) {
    const slug = clientLogoMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const ext = (url.searchParams.get("ext") || "png").replace(/[^a-z0-9]/gi, "") || "png";
    const r2Key = `brands/${slug}/logo.${ext}`;
    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      request,
      request.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, r2Ref: `r2:${r2Key}`, r2Key });
  }

  // --- Phase 2: Incremental Google Drive Sync ---
  const syncDriveMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/sync-drive$/);
  if (request.method === "POST" && syncDriveMatch) {
    const slug = syncDriveMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const body = safeJsonParse<{ maxFiles?: number; force?: boolean; sync?: boolean }>(
      await request.text(),
      {},
    );
    const maxFiles = Math.min(100, Math.max(1, Number(body.maxFiles ?? 25)));
    const force = Boolean(body.force);

    if (body.sync || !env.REMOTION_RENDERER) {
      const result = await runIncrementalDriveIndex(
        env,
        slug,
        origin,
        { maxFiles, force },
        async (payload) => {
          const stub = env.REMOTION_RENDERER.get(
            env.REMOTION_RENDERER.idFromName(`idx-${payload.fileId}`),
          );
          return stub.deepIndexAsset(payload);
        },
      );
      return jsonResponse(result, result.ok ? 200 : 400);
    }

    const runId = `sync_${slug}_${Date.now()}`;
    const stub = env.REMOTION_RENDERER.get(env.REMOTION_RENDERER.idFromName(runId));
    await stub.enqueueDriveIndexWorkflow({
      clientSlug: slug,
      origin,
      maxFiles,
      force,
    });
    logEvent("drive.sync_queued", { clientSlug: slug, runId, maxFiles, force });
    return jsonResponse({ ok: true, queued: true, runId, clientSlug: slug, maxFiles, force }, 202);
  }

  // --- Phase 2: Media Intelligence Catalog (Semantic + Filter Search) ---
  const catalogListMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/catalog$/);
  if (request.method === "GET" && catalogListMatch) {
    const slug = catalogListMatch[1];
    if (!canAccessTenant(auth, slug) || !hasApiKeyReadScope(auth, "media", slug)) {
      return forbiddenResponse("Tenant access or media scope denied");
    }
    const q = (url.searchParams.get("q") ?? "").trim();
    const mediaKind = url.searchParams.get("mediaKind") ?? "";
    const unusedOnly = url.searchParams.get("unusedOnly") === "1" || url.searchParams.get("unusedOnly") === "true";
    const approvedForAds =
      url.searchParams.get("approvedForAds") === "1" || url.searchParams.get("approvedForAds") === "true";
    const usableForOutro =
      url.searchParams.get("usableForOutro") === "1" || url.searchParams.get("usableForOutro") === "true";
    const excludeDefects =
      url.searchParams.get("excludeDefects") === "1" || url.searchParams.get("excludeDefects") === "true";
    const curationStatus = url.searchParams.get("curationStatus") ?? "default";
    const projectCluster = (url.searchParams.get("projectCluster") ?? "").trim();
    const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "60", 10) || 60));

    const vectorScores = new Map<string, number>();
    if (q && env.ASSET_VECTOR_INDEX && env.AI) {
      try {
        const vec = await embedTextBgeM3(env, q);
        if (vec) {
          const matches = await env.ASSET_VECTOR_INDEX.query(vec, {
            topK: 40,
            filter: { client_slug: slug },
          });
          for (const m of matches.matches ?? []) {
            vectorScores.set(m.id, m.score);
          }
        }
      } catch {
        // Fallback to lexical scoring below
      }
    }

    const res = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM asset_catalog WHERE client_slug = ? ORDER BY used_count ASC, updated_at DESC LIMIT 300`,
    )
      .bind(slug)
      .all<CatalogAssetRow>();
    const allRows = res.results ?? [];

    const qTerms = q
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const filtered = allRows
      .filter((r) => {
        if (curationStatus === "default") {
          if (r.curation_status === "rejected" || r.curation_status === "archived") return false;
        } else if (curationStatus !== "all" && r.curation_status !== curationStatus) {
          return false;
        }
        if (mediaKind && r.media_kind !== mediaKind) return false;
        if (unusedOnly && r.used_count > 0) return false;
        if (approvedForAds && r.approved_for_ads !== 1) return false;
        if (usableForOutro && r.usable_for_outro !== 1) return false;
        if (projectCluster && r.project_cluster !== projectCluster) return false;
        if (excludeDefects) {
          const defects = safeJsonParse<string[]>(r.defects_json, []);
          if (defects.length > 0) return false;
        }
        if (q && vectorScores.size === 0) {
          const hay = `${r.file_name} ${r.folder_path} ${r.project_cluster} ${r.summary ?? ""} ${r.tags_json} ${r.transcript ?? ""}`.toLowerCase();
          return qTerms.every((t) => hay.includes(t));
        }
        return true;
      })
      .map((r) => {
        let score = vectorScores.get(r.asset_id);
        if (q && score === undefined) {
          const hay = `${r.file_name} ${r.folder_path} ${r.summary ?? ""} ${r.tags_json}`.toLowerCase();
          const hits = qTerms.filter((t) => hay.includes(t)).length;
          if (hits > 0) score = Number((hits / Math.max(qTerms.length, 1) * 0.5).toFixed(4));
        }
        return { row: r, score };
      });

    if (q) {
      filtered.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.row.used_count - b.row.used_count);
    }

    const activeRows = allRows.filter((r) => r.curation_status !== "rejected" && r.curation_status !== "archived");
    return jsonResponse({
      clientSlug: slug,
      query: q || null,
      stats: {
        totalCataloged: allRows.length,
        totalIndexed: allRows.filter((r) => r.index_status === "indexed").length,
        unusedCount: activeRows.filter((r) => r.used_count === 0).length,
        approvedAdsCount: activeRows.filter((r) => r.approved_for_ads === 1).length,
        videoCount: activeRows.filter((r) => r.media_kind === "video").length,
        photoCount: activeRows.filter((r) => r.media_kind === "photo").length,
      },
      items: filtered.slice(0, limit).map(({ row, score }) => formatCatalogRow(row, score)),
    });
  }

  // --- Phase 2: Single Asset Detail + Segments + Usage History ---
  const catalogItemMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/catalog\/([^/]+)$/);
  if (request.method === "GET" && catalogItemMatch) {
    const [, slug, rawFileId] = catalogItemMatch;
    if (!canAccessTenant(auth, slug) || !hasApiKeyReadScope(auth, "media", slug)) {
      return forbiddenResponse("Tenant access or media scope denied");
    }
    const assetId = rawFileId.startsWith("gdrive:") ? rawFileId : `gdrive:${rawFileId}`;
    const row = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM asset_catalog WHERE client_slug = ? AND (asset_id = ? OR drive_file_id = ?)`,
    )
      .bind(slug, assetId, rawFileId)
      .first<CatalogAssetRow>();
    if (!row) return jsonResponse({ error: `Asset not found: ${rawFileId}` }, 404);

    const segmentsRes = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM asset_segments WHERE asset_id = ? ORDER BY start_sec ASC`,
    )
      .bind(row.asset_id)
      .all<Record<string, unknown>>();
    const usageRes = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM asset_usage WHERE asset_id = ? ORDER BY used_at DESC LIMIT 50`,
    )
      .bind(row.asset_id)
      .all<Record<string, unknown>>();

    return jsonResponse({
      asset: formatCatalogRow(row),
      segments: (segmentsRes.results ?? []).map((s) => ({
        segmentId: s.segment_id,
        startSec: s.start_sec,
        endSec: s.end_sec,
        shotType: s.shot_type,
        description: s.description,
        audioNotes: s.audio_notes,
        qualityScore: s.quality_score,
        hasDarkFrame: Boolean(s.has_dark_frame),
        defects: safeJsonParse<string[]>(String(s.defects_json ?? "[]"), []),
        usable: Boolean(s.usable),
        usedCount: s.used_count,
        lastUsedAt: s.last_used_at,
      })),
      usageHistory: (usageRes.results ?? []).map((u) => ({
        usageId: u.usage_id,
        jobId: u.job_id,
        contentTaskId: u.content_task_id,
        contentFormat: u.content_format,
        clipStartSec: u.clip_start_sec,
        clipEndSec: u.clip_end_sec,
        usedAt: u.used_at,
      })),
    });
  }

  // --- Phase 2: Asset Curation & Rights Patch ---
  if (request.method === "PATCH" && catalogItemMatch) {
    const [, slug, rawFileId] = catalogItemMatch;
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const patch = AssetCurationPatchSchema.parse(await request.json());
    const assetId = rawFileId.startsWith("gdrive:") ? rawFileId : `gdrive:${rawFileId}`;
    const existing = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM asset_catalog WHERE client_slug = ? AND (asset_id = ? OR drive_file_id = ?)`,
    )
      .bind(slug, assetId, rawFileId)
      .first<CatalogAssetRow>();
    if (!existing) return jsonResponse({ error: `Asset not found: ${rawFileId}` }, 404);

    const now = new Date().toISOString();
    const nextApprovedForAds =
      patch.approvedForAds !== undefined ? (patch.approvedForAds ? 1 : 0) : existing.approved_for_ads;
    const nextSensitiveFlag =
      patch.sensitiveFlag !== undefined ? patch.sensitiveFlag : existing.sensitive_flag;
    const nextEmbargoUntil =
      patch.embargoUntil !== undefined ? patch.embargoUntil : existing.embargo_until;
    const nextCurationStatus =
      patch.curationStatus !== undefined ? patch.curationStatus : existing.curation_status;
    const nextUsableForOutro =
      patch.usableForOutro !== undefined ? (patch.usableForOutro ? 1 : 0) : existing.usable_for_outro;
    const nextTagsJson =
      patch.tags !== undefined ? JSON.stringify(patch.tags) : existing.tags_json;

    await env.REELCRAFT_DB.prepare(
      `UPDATE asset_catalog SET
        approved_for_ads = ?,
        sensitive_flag = ?,
        embargo_until = ?,
        curation_status = ?,
        usable_for_outro = ?,
        tags_json = ?,
        updated_at = ?
       WHERE asset_id = ?`,
    )
      .bind(
        nextApprovedForAds,
        nextSensitiveFlag,
        nextEmbargoUntil,
        nextCurationStatus,
        nextUsableForOutro,
        nextTagsJson,
        now,
        existing.asset_id,
      )
      .run();

    const updated = await env.REELCRAFT_DB.prepare(`SELECT * FROM asset_catalog WHERE asset_id = ?`)
      .bind(existing.asset_id)
      .first<CatalogAssetRow>();
    return jsonResponse({ ok: true, asset: updated ? formatCatalogRow(updated) : null });
  }

  // --- Phase 2: Unified Creative DNA Upsert (Carousel/Feed/Story/Meta Ads) ---
  const creativePutMatch = pathname.match(/^\/api\/creatives\/([a-zA-Z0-9_-]+)$/);
  if (request.method === "PUT" && creativePutMatch) {
    const creativeId = creativePutMatch[1];
    const body = (await request.json()) as Record<string, unknown>;
    const parsed = CreativeDnaSchema.parse({ ...body, creativeId });
    if (!canAccessTenant(auth, parsed.client) || !hasCapability(auth, "canManageMediaLibrary", parsed.client)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const existingCreative = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM creative_items WHERE creative_id = ?`,
    )
      .bind(creativeId)
      .first<{ client_slug: string }>();
    if (existingCreative && !canAccessTenant(auth, existingCreative.client_slug)) {
      return forbiddenResponse("Cannot overwrite creative owned by another tenant");
    }
    const saved = await upsertCreativeDna(env, parsed);
    return jsonResponse({ ok: true, creative: saved });
  }

  // --- Phase 2: Sync Performance (via configured workspace pull URL or fallback env) ---
  const syncPerfMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/sync-performance$/);
  if (request.method === "POST" && syncPerfMatch) {
    const slug = syncPerfMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const days = Math.min(180, Math.max(7, Number.parseInt(url.searchParams.get("days") ?? "90", 10) || 90));
    const result = await syncClientPerformance(env, slug, days);
    return jsonResponse(result, result.ok ? 200 : 502);
  }

  // --- Phase 2: Creative Attribution Insights (Rolling 90d) ---
  const insightsMatch = pathname.match(/^\/api\/insights\/([a-z0-9-]+)$/);
  if (request.method === "GET" && insightsMatch) {
    const slug = insightsMatch[1];
    if (!canAccessTenant(auth, slug) || !hasApiKeyReadScope(auth, "insights", slug)) {
      return forbiddenResponse("Tenant access or insights scope denied");
    }
    const days = Math.min(180, Math.max(7, Number.parseInt(url.searchParams.get("days") ?? "90", 10) || 90));
    const insights = await getClientCreativeInsights(env, slug, days);
    return jsonResponse(insights);
  }

  // --- Phase 2: Anonymized Agency Playbook (HARD-LOCKED Super-Admin Only) ---
  if (request.method === "GET" && pathname === "/api/agency/playbook") {
    if (!isInternalSuperAdmin(auth)) {
      return forbiddenResponse("Agency Playbook is restricted to internal super-admins");
    }
    const days = Math.min(180, Math.max(7, Number.parseInt(url.searchParams.get("days") ?? "90", 10) || 90));
    const playbook = await getAgencyPlaybook(env, days);
    return jsonResponse(playbook);
  }

  // --- Phase 2: Footage Coverage Gaps & Shot-List Generator ---
  const gapsMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/coverage-gaps$/);
  if (request.method === "GET" && gapsMatch) {
    const slug = gapsMatch[1];
    if (!canAccessTenant(auth, slug)) {
      return forbiddenResponse("Tenant access denied");
    }
    const result = await getClientCoverageGaps(env, slug);
    return jsonResponse(result);
  }

  // --- Phase 2: Auto-Draft Storyboard from Indexed Catalog + Insights ---
  if (request.method === "POST" && pathname === "/api/jobs/auto-draft") {
    const body = (await request.json()) as Record<string, unknown>;
    const parsedReq = AutoDraftRequestSchema.parse(body);
    if (!canAccessTenant(auth, parsedReq.client) || !hasCapability(auth, "canUseReelcraftStudio", parsedReq.client)) {
      return forbiddenResponse("Missing tenant access or canUseReelcraftStudio capability");
    }
    const draft = await generateAutoDraftStoryboard(env, parsedReq);
    if (body.save === true) {
      const existingJob = await env.REELCRAFT_DB.prepare(
        `SELECT client_slug FROM jobs WHERE job_id = ?`,
      )
        .bind(draft.spec.jobId)
        .first<{ client_slug: string }>();
      if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
        return forbiddenResponse("Cannot overwrite job owned by another tenant");
      }
      const workload = classifyRenderWorkload(draft.spec);
      const now = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO jobs (job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET
           spec_json = excluded.spec_json,
           resolved_tier = excluded.resolved_tier,
           updated_at = excluded.updated_at`,
      )
        .bind(
          draft.spec.jobId,
          draft.spec.client,
          draft.spec.contentTaskId ?? null,
          JSON.stringify(draft.spec),
          draft.spec.renderTarget ?? "auto",
          workload.tier,
          now,
        )
        .run();
      await recordJobUsageAndCreativeDna(env, draft.spec);
    }
    return jsonResponse({ ...draft, saved: body.save === true });
  }

  // --- Jobs List & Detail ---
  if (request.method === "GET" && pathname === "/api/jobs") {
    if (!hasApiKeyReadScope(auth, "studio")) {
      return forbiddenResponse("Studio read scope required");
    }
    const clientParam = url.searchParams.get("client")?.trim();
    if (clientParam && !canAccessTenant(auth, clientParam)) {
      return forbiddenResponse("Tenant access denied");
    }
    const allowedSlugs = getAccessibleWorkspaceSlugs(auth);
    let rows: JobRow[] = [];
    if (clientParam) {
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE client_slug = ? ORDER BY updated_at DESC LIMIT 200`,
      )
        .bind(clientParam)
        .all<JobRow>();
      rows = res.results ?? [];
    } else if (allowedSlugs === null) {
      const res = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs ORDER BY updated_at DESC LIMIT 200`).all<JobRow>();
      rows = res.results ?? [];
    } else if (allowedSlugs.length > 0) {
      const placeholders = allowedSlugs.map(() => "?").join(", ");
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE client_slug IN (${placeholders}) ORDER BY updated_at DESC LIMIT 200`,
      )
        .bind(...allowedSlugs)
        .all<JobRow>();
      rows = res.results ?? [];
    }
    return jsonResponse({ jobs: rows.map(formatJobSummary) });
  }

  const jobDetailMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
  if (request.method === "GET" && jobDetailMatch) {
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobDetailMatch[1])
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobDetailMatch[1]}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasApiKeyReadScope(auth, "studio", row.client_slug)) {
      return forbiddenResponse("Tenant access or studio scope denied");
    }
    return jsonResponse(await formatJobDetail(env, row));
  }

  // --- Upsert & Validate Spec ---
  const specPutMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/spec$/);
  if (request.method === "PUT" && specPutMatch) {
    const jobId = specPutMatch[1];
    const body = (await request.json()) as Record<string, unknown>;
    const spec = VideoSpecSchema.parse({ ...body, jobId });
    if (!canAccessTenant(auth, spec.client) || !hasCapability(auth, "canUseReelcraftStudio", spec.client)) {
      return forbiddenResponse("Missing tenant access or canUseReelcraftStudio capability");
    }
    const existingJob = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobId)
      .first<{ client_slug: string }>();
    if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
      return forbiddenResponse("Cannot overwrite job owned by another tenant");
    }
    const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
      .bind(spec.client)
      .first<BrandRow>();
    if (!brandRow) {
      return jsonResponse({ ok: false, errors: [`Brand Kit not found: ${spec.client}`] }, 400);
    }
    const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
    const { errors } = validateVideoSpecObject(spec, brand);
    const workload = classifyRenderWorkload(spec);
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO jobs (job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         client_slug = excluded.client_slug,
         content_task_id = excluded.content_task_id,
         spec_json = excluded.spec_json,
         render_target = excluded.render_target,
         resolved_tier = excluded.resolved_tier,
         updated_at = excluded.updated_at`,
    )
      .bind(
        jobId,
        spec.client,
        spec.contentTaskId ?? null,
        JSON.stringify(spec),
        spec.renderTarget ?? "auto",
        workload.tier,
        now,
      )
      .run();

    await recordJobUsageAndCreativeDna(env, spec);

    return jsonResponse({ ok: errors.length === 0, errors, spec, workload });
  }

  // --- Trigger Single Render ---
  const renderMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/render$/);
  if (request.method === "POST" && renderMatch) {
    const jobId = renderMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canUseReelcraftStudio", row.client_slug)) {
      return forbiddenResponse("Tenant access or studio capability denied");
    }
    const body = safeJsonParse<{ target?: RenderTarget }>(await request.text(), {});
    const target = body.target ? RenderTargetSchema.parse(body.target) : undefined;
    if (target === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, row, target);
  }

  // --- Manual Override to RunPod Cloud GPU ---
  const overrideGpuMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/override-gpu$/);
  if (request.method === "POST" && overrideGpuMatch) {
    const jobId = overrideGpuMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, row, "cloud-gpu");
  }

  // --- Batch Render ---
  if (request.method === "POST" && pathname === "/api/jobs/batch-render") {
    const body = (await request.json()) as { jobIds: string[]; target?: RenderTarget };
    const results: Array<{ jobId: string; status: number; result: unknown }> = [];
    for (const jobId of body.jobIds ?? []) {
      const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
        .bind(jobId)
        .first<JobRow>();
      if (!row) {
        results.push({ jobId, status: 404, result: { error: "Not found" } });
        continue;
      }
      if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canUseReelcraftStudio", row.client_slug)) {
        results.push({ jobId, status: 403, result: { error: "Forbidden" } });
        continue;
      }
      if (body.target === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
        results.push({ jobId, status: 403, result: { error: "Cloud GPU override requires canOverrideCloudGpu capability" } });
        continue;
      }
      const res = await dispatchJobRender(env, auth, origin, row, body.target);
      results.push({ jobId, status: res.status, result: await res.json() });
    }
    return jsonResponse({ ok: true, count: results.length, results }, 202);
  }

  // --- Approve + Optional Webhook/Upload-Ticket Delivery ---
  const approveMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/approve$/);
  if (request.method === "POST" && approveMatch) {
    const jobId = approveMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canApproveMedia", row.client_slug)) {
      return forbiddenResponse("Approve & Push requires canApproveMedia capability");
    }

    const qc = safeJsonParse<{ passed?: boolean } | null>(row.qc_report_json, null);
    if (!qc || qc.passed !== true) {
      return jsonResponse(
        { ok: false, error: "Cannot approve job: QC report missing or not passed" },
        400,
      );
    }

    const body = safeJsonParse<{
      note?: string;
      pushToReporting?: boolean;
      deliverWebhook?: boolean;
      uploadTicket?: UploadTicketSpec;
    }>(await request.text(), {});
    if (body.uploadTicket?.uploadUrl) {
      const utCheck = validateSafeOutboundHttpsUrl(body.uploadTicket.uploadUrl);
      if (!utCheck.valid) {
        return jsonResponse({ ok: false, error: `Invalid uploadTicket.uploadUrl: ${utCheck.reason}` }, 400);
      }
    }
    const now = new Date().toISOString();
    let deliveryResult: Awaited<ReturnType<typeof deliverMp4AndNotifyWebhook>> | null = null;
    let externalMediaId = row.reporting_media_id;

    const shouldDeliver =
      (body.deliverWebhook ?? body.pushToReporting ?? true) && Boolean(row.mp4_r2_key);

    if (shouldDeliver && row.mp4_r2_key) {
      let wsWebhookUrl: string | null = null;
      let wsWebhookSecret: string | null = null;
      try {
        const integ = await env.REELCRAFT_DB.prepare(
          `SELECT webhook_url, webhook_secret FROM workspace_integrations WHERE workspace_slug = ?`,
        )
          .bind(row.client_slug)
          .first<{ webhook_url: string | null; webhook_secret: string | null }>();
        wsWebhookUrl = integ?.webhook_url ?? null;
        wsWebhookSecret = integ?.webhook_secret ?? null;
      } catch {
        // Optional migration 0003 table
      }

      // Only deliver to stored trusted webhook_url (job-level or workspace-configured), never an ad-hoc request URL
      const callbackUrl = row.webhook_url || wsWebhookUrl;
      const uploadTicket =
        body.uploadTicket || safeJsonParse<UploadTicketSpec | null>(row.upload_ticket_json ?? null, null);
      const webhookSecret = wsWebhookSecret || (callbackUrl ? env.STUDIO_WEBHOOK_SECRET : null) || null;

      if (callbackUrl || uploadTicket) {
        deliveryResult = await deliverMp4AndNotifyWebhook({
          sourceBucket: env.REELCRAFT_BUCKET,
          mp4R2Key: row.mp4_r2_key,
          jobId,
          workspaceSlug: row.client_slug,
          externalTaskId: row.content_task_id,
          fileName: `${jobId}.mp4`,
          durationSec: safeJsonParse<{ durationSec?: number } | null>(row.qc_report_json, null)?.durationSec ?? null,
          notes: body.note || "Approved via ReelCraft Studio",
          callbackUrl,
          webhookSecret,
          uploadTicket,
          signedDownloadUrl: `${origin}/media/${encodeURIComponent(row.mp4_r2_key)}`,
        });
        if (!deliveryResult.ok) {
          return jsonResponse(
            {
              ok: false,
              approved: false,
              error: deliveryResult.reason || "Webhook delivery failed",
              delivery: deliveryResult,
              reporting: deliveryResult,
            },
            502,
          );
        }
        if (deliveryResult.externalMediaId) {
          externalMediaId = deliveryResult.externalMediaId;
        }
      } else {
        deliveryResult = {
          ok: true,
          skipped: true,
          reason: "No callbackUrl or uploadTicket configured",
        };
      }
    }

    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET approved = 1, approved_at = ?, approved_note = ?, reporting_media_id = ?, updated_at = ? WHERE job_id = ?`,
    )
      .bind(now, body.note ?? "", externalMediaId, now, jobId)
      .run();

    try {
      const approvedSpec = VideoSpecSchema.parse(JSON.parse(row.spec_json));
      await recordJobUsageAndCreativeDna(env, approvedSpec, now);
    } catch {
      // Non-fatal if spec JSON is legacy
    }

    return jsonResponse({
      ok: true,
      approved: true,
      delivery: deliveryResult,
      reporting: deliveryResult,
    });
  }

  // --- Client Google Drive Browser ---
  if (request.method === "GET" && (pathname === "/api/local-media" || pathname === "/api/drive/assets")) {
    const clientSlug = url.searchParams.get("client") ?? auth.activeWorkspaceSlug ?? "";
    if (!clientSlug && !isInternalSuperAdmin(auth)) {
      return forbiddenResponse("Tenant context required");
    }
    if (clientSlug && !canAccessTenant(auth, clientSlug)) {
      return forbiddenResponse("Tenant access denied");
    }
    let folderId = url.searchParams.get("dir") || url.searchParams.get("folderId") || "";

    if (!folderId && clientSlug) {
      const brandRow = await env.REELCRAFT_DB.prepare(
        `SELECT google_drive_folder_id FROM brand_kits WHERE slug = ?`,
      )
        .bind(clientSlug)
        .first<{ google_drive_folder_id: string | null }>();
      folderId = brandRow?.google_drive_folder_id ?? "";
    }

    if (!folderId || !env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      return jsonResponse({
        dir: folderId,
        source: "gdrive",
        rootAvailable: Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON && folderId),
        items: [],
      });
    }

    if (!(await verifyTenantDriveOwnership(env, auth, clientSlug, folderId))) {
      return forbiddenResponse("Drive folder is outside tenant root");
    }

    const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    const driveItems = await listDriveFolder(sa, folderId);
    const items = driveItems.map((d) => ({
      id: d.id,
      name: d.name,
      mimeType: d.mimeType,
      isDir: d.isDir,
      isMedia: d.isMedia,
      path: d.isDir ? d.id : `gdrive:${d.id}`,
      relPath: d.id,
      size: d.size,
    }));
    return jsonResponse({ dir: folderId, source: "gdrive", rootAvailable: true, items });
  }

  // --- On-demand Drive -> R2 Cache & Stream ---
  if (request.method === "GET" && pathname === "/api/assets/stream") {
    const clientSlug = url.searchParams.get("client") ?? auth.activeWorkspaceSlug ?? "";
    if (!clientSlug || !canAccessTenant(auth, clientSlug) || !hasApiKeyReadScope(auth, "media", clientSlug)) {
      return forbiddenResponse("Tenant access or media scope denied");
    }
    const fileId = url.searchParams.get("fileId") ?? "";
    if (!fileId) return jsonResponse({ error: "Missing fileId" }, 400);
    if (!(await verifyTenantDriveOwnership(env, auth, clientSlug, fileId))) {
      return forbiddenResponse("Drive file does not belong to this tenant");
    }
    const cached = await ensureDriveAssetCached(env, clientSlug, fileId);
    return serveR2WithRange(request, env, cached.r2_key);
  }

  // --- Asset Inspector (ffprobe + Contact Sheet PNG from GDrive -> R2) ---
  if (request.method === "POST" && pathname === "/api/assets/inspect") {
    const body = (await request.json()) as { client: string; fileId: string; force?: boolean };
    if (!body.client || !body.fileId) {
      return jsonResponse({ error: "client and fileId are required" }, 400);
    }
    if (!canAccessTenant(auth, body.client) || !hasCapability(auth, "canManageMediaLibrary", body.client)) {
      return forbiddenResponse("Tenant access or media capability denied");
    }
    if (!(await verifyTenantDriveOwnership(env, auth, body.client, body.fileId))) {
      return forbiddenResponse("Drive file does not belong to this tenant");
    }
    const cached = await ensureDriveAssetCached(env, body.client, body.fileId);
    if (!body.force && cached.duration_sec !== null && cached.contact_sheet_r2_key) {
      return jsonResponse({
        ok: true,
        cached: true,
        ref: cached.cache_key,
        r2Key: cached.r2_key,
        mediaUrl: `/media/${encodeURIComponent(cached.r2_key)}`,
        durationSec: cached.duration_sec,
        width: cached.width,
        height: cached.height,
        contactSheetUrl: `/media/${encodeURIComponent(cached.contact_sheet_r2_key)}`,
      });
    }

    const inspectToken = env.REELCRAFT_API_TOKEN
      ? await mintRunCallbackToken(env.REELCRAFT_API_TOKEN, `inspect-${body.fileId}`, 600)
      : "";
    const stub = env.REMOTION_RENDERER.get(
      env.REMOTION_RENDERER.idFromName(`inspect-${body.fileId}`),
    );
    const inspectRes = await stub.inspectAsset({
      mediaUrl: `${origin}/media/${encodeURIComponent(cached.r2_key)}`,
      authToken: inspectToken,
      authOrigin: origin,
      fileName: cached.file_name,
    });
    if (!inspectRes.ok) {
      return jsonResponse({ ok: false, error: inspectRes.error }, 502);
    }

    let sheetR2Key: string | null = null;
    if (inspectRes.contactSheetBase64) {
      sheetR2Key = `cache/${body.client}/inspect-${body.fileId}-sheet.png`;
      const bin = Uint8Array.from(atob(inspectRes.contactSheetBase64), (c) => c.charCodeAt(0));
      await env.REELCRAFT_BUCKET.put(sheetR2Key, bin, {
        httpMetadata: { contentType: "image/png" },
      });
    }

    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `UPDATE asset_cache SET duration_sec = ?, width = ?, height = ?, contact_sheet_r2_key = ?, updated_at = ?
       WHERE cache_key = ?`,
    )
      .bind(inspectRes.durationSec, inspectRes.width, inspectRes.height, sheetR2Key, now, cached.cache_key)
      .run();

    return jsonResponse({
      ok: true,
      cached: false,
      ref: cached.cache_key,
      r2Key: cached.r2_key,
      mediaUrl: `/media/${encodeURIComponent(cached.r2_key)}`,
      durationSec: inspectRes.durationSec,
      width: inspectRes.width,
      height: inspectRes.height,
      contactSheetUrl: sheetR2Key ? `/media/${encodeURIComponent(sheetR2Key)}` : null,
    });
  }

  // --- Stock Media Search & Safe Allowlisted Cache to R2 ---
  if (request.method === "GET" && pathname === "/api/stock") {
    const q = url.searchParams.get("q") ?? "";
    const kind = (url.searchParams.get("kind") ?? "video") as StockMediaKind;
    if (!q.trim()) return jsonResponse({ results: [], configuredProviders: [] });
    const data = await searchAllStock(q, kind, {
      pexelsApiKey: env.PEXELS_API_KEY,
      pixabayApiKey: env.PIXABAY_API_KEY,
    });
    return jsonResponse(data);
  }

  const stockDlMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/download-stock$/);
  if (request.method === "POST" && stockDlMatch) {
    const jobId = stockDlMatch[1];
    const jobRow = await env.REELCRAFT_DB.prepare(`SELECT client_slug FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<{ client_slug: string }>();
    if (!jobRow) {
      return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    }
    if (!canAccessTenant(auth, jobRow.client_slug) || !hasCapability(auth, "canUseReelcraftStudio", jobRow.client_slug)) {
      return forbiddenResponse("Tenant access denied");
    }
    const body = (await request.json()) as { url: string; id: string };
    const validated = validateStockDownloadUrl(body.url);
    if (!validated.ok) {
      return jsonResponse({ error: validated.reason }, 400);
    }
    const resp = await fetch(validated.url.toString());
    if (!resp.ok) {
      return jsonResponse({ error: `Failed fetching stock (${resp.status})` }, 502);
    }
    const safeId = String(body.id || "item").replace(/[^a-zA-Z0-9_-]/g, "_");
    const r2Key = `jobs/${jobId}/assets/stock-${safeId}.${validated.ext}`;
    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      resp,
      resp.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, localPath: `r2:${r2Key}`, r2Key });
  }

  // --- Runner Endpoints ---
  if (request.method === "GET" && pathname === "/api/runners") {
    const availability = await getRunnerAvailability(env);
    if (!isInternalSuperAdmin(auth)) {
      return jsonResponse({ availability, runners: [] });
    }
    const res = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM runners ORDER BY last_heartbeat_at DESC`,
    ).all<RunnerRow>();
    return jsonResponse({ availability, runners: res.results ?? [] });
  }

  if (request.method === "POST" && pathname === "/api/runners/heartbeat") {
    if (auth.kind !== "bearer" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner heartbeat requires API bearer token");
    }
    const body = (await request.json()) as {
      runnerId: string;
      runnerType?: "local-mac" | "cloud-gpu";
      hostname?: string;
      capabilities?: string[];
      activeJobId?: string | null;
    };
    if (!body.runnerId) return jsonResponse({ error: "runnerId required" }, 400);
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `INSERT OR REPLACE INTO runners (runner_id, runner_type, hostname, capabilities_json, last_heartbeat_at, active_job_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        body.runnerId,
        body.runnerType ?? "local-mac",
        body.hostname ?? "mac",
        JSON.stringify(body.capabilities ?? []),
        now,
        body.activeJobId ?? null,
      )
      .run();
    return jsonResponse({ ok: true, serverTime: now });
  }

  if (request.method === "POST" && pathname === "/api/runners/claim") {
    if (auth.kind !== "bearer" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner claim requires API bearer token");
    }
    const body = (await request.json()) as { runnerId: string; provider?: string };
    if (!body.runnerId) return jsonResponse({ error: "runnerId required" }, 400);
    const provider = body.provider ?? "local-mac";

    const run = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM render_runs WHERE target_provider = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(provider)
      .first<RenderRunRow>();

    if (!run) {
      return jsonResponse({ claimed: false });
    }

    const now = new Date().toISOString();
    const updated = await env.REELCRAFT_DB.prepare(
      `UPDATE render_runs SET status = 'claimed', claimed_by = ?, claimed_at = ?
       WHERE run_id = ? AND status = 'queued'`,
    )
      .bind(body.runnerId, now, run.run_id)
      .run();

    if ((updated.meta?.changes ?? 0) === 0) {
      return jsonResponse({ claimed: false });
    }

    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET render_status = 'rendering', updated_at = ? WHERE job_id = ?`,
    )
      .bind(now, run.job_id)
      .run();

    return jsonResponse({
      claimed: true,
      runId: run.run_id,
      jobId: run.job_id,
      kind: run.kind,
      payload: JSON.parse(run.payload_json),
    });
  }

  const runUploadMatch = pathname.match(/^\/api\/runners\/([a-zA-Z0-9_-]+)\/upload$/);
  if (request.method === "PUT" && runUploadMatch) {
    if (auth.kind !== "bearer" && auth.kind !== "run-token" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner upload requires bearer or run token");
    }
    const runId = runUploadMatch[1];
    const artifact = url.searchParams.get("artifact") ?? "";
    const run = await env.REELCRAFT_DB.prepare(`SELECT job_id FROM render_runs WHERE run_id = ?`)
      .bind(runId)
      .first<{ job_id: string }>();
    if (!run) return jsonResponse({ error: `Run not found: ${runId}` }, 404);

    const allowed: Record<string, string> = {
      mp4: `jobs/${run.job_id}/${run.job_id}.mp4`,
      "contact-sheet": `jobs/${run.job_id}/${run.job_id}-contact-sheet.png`,
      vo: `jobs/${run.job_id}/vo.mp3`,
      "vo-alignment": `jobs/${run.job_id}/vo-alignment.json`,
      "vo-meta": `jobs/${run.job_id}/vo-meta.json`,
    };
    let r2Key = allowed[artifact];
    if (!r2Key && artifact.startsWith("blender-")) {
      const safeScene = artifact.replace(/[^a-zA-Z0-9._-]/g, "_");
      r2Key = `jobs/${run.job_id}/blender/${safeScene}`;
    }
    if (!r2Key) return jsonResponse({ error: `Unsupported artifact: ${artifact}` }, 400);

    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      request,
      request.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, r2Key });
  }

  const runCompleteMatch = pathname.match(/^\/api\/runners\/([a-zA-Z0-9_-]+)\/complete$/);
  if (request.method === "POST" && runCompleteMatch) {
    if (auth.kind !== "bearer" && auth.kind !== "run-token" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner complete requires bearer or run token");
    }
    const runId = runCompleteMatch[1];
    const run = await env.REELCRAFT_DB.prepare(`SELECT * FROM render_runs WHERE run_id = ?`)
      .bind(runId)
      .first<RenderRunRow>();
    if (!run) return jsonResponse({ error: `Run not found: ${runId}` }, 404);

    const body = (await request.json()) as {
      ok: boolean;
      error?: string;
      logs?: string[];
      qcReport?: Record<string, unknown>;
      mp4R2Key?: string;
      contactSheetR2Key?: string;
      voR2Key?: string;
      voAlignmentR2Key?: string;
      voTextHash?: string;
    };
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `UPDATE render_runs SET status = ?, error = ?, finished_at = ? WHERE run_id = ?`,
    )
      .bind(body.ok ? "done" : "error", body.error ?? null, now, runId)
      .run();

    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET
        render_status = ?,
        render_error = ?,
        render_logs_json = COALESCE(?, render_logs_json),
        qc_report_json = COALESCE(?, qc_report_json),
        mp4_r2_key = COALESCE(?, mp4_r2_key),
        contact_sheet_r2_key = COALESCE(?, contact_sheet_r2_key),
        vo_r2_key = COALESCE(?, vo_r2_key),
        vo_alignment_r2_key = COALESCE(?, vo_alignment_r2_key),
        vo_text_hash = COALESCE(?, vo_text_hash),
        updated_at = ?
       WHERE job_id = ?`,
    )
      .bind(
        body.ok ? "done" : "error",
        body.error ?? null,
        body.logs ? JSON.stringify(body.logs) : null,
        body.qcReport ? JSON.stringify(body.qcReport) : null,
        body.mp4R2Key ?? null,
        body.contactSheetR2Key ?? null,
        body.voR2Key ?? null,
        body.voAlignmentR2Key ?? null,
        body.voTextHash ?? null,
        now,
        run.job_id,
      )
      .run();

    logEvent("render.completed", { runId, jobId: run.job_id, ok: body.ok });
    return jsonResponse({ ok: true, status: body.ok ? "done" : "error" });
  }

  // --- R2 Media & Job Artifact Streaming (tenant-verified, no double decodeURIComponent!) ---
  if (request.method === "GET" && pathname.startsWith("/media/")) {
    const r2Key = pathname.slice("/media/".length);
    if (!hasApiKeyReadScope(auth, "media") || !(await canAccessR2Key(env, auth, r2Key))) {
      return forbiddenResponse("Media key tenant access denied");
    }
    return serveR2WithRange(request, env, r2Key);
  }
  if (request.method === "GET" && pathname.startsWith("/jobs/")) {
    const r2Key = `jobs/${pathname.slice("/jobs/".length)}`;
    if (!(await canAccessR2Key(env, auth, r2Key))) {
      return forbiddenResponse("Job media tenant access denied");
    }
    return serveR2WithRange(request, env, r2Key);
  }

  return jsonResponse({ error: "API endpoint not found" }, 404);
}
