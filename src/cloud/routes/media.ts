import { searchAllStock, type StockMediaKind } from "../../stock.js";
import { AssetCurationPatchSchema } from "../../types.js";
import {
  canAccessTenant,
  hasApiKeyReadScope,
  hasCapability,
  isInternalSuperAdmin,
  mintRunCallbackToken,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { listDriveFolder, parseServiceAccount } from "../gdrive.js";
import { embedTextBgeM3 } from "../media-indexer.js";
import type { CatalogAssetRow } from "../planning-tools.js";
import {
  ensureDriveAssetCached,
  forbiddenResponse,
  formatCatalogRow,
  jsonResponse,
  mimeFromKey,
  putResponseBodyToR2,
  safeJsonParse,
  serveR2WithRange,
  verifyTenantDriveOwnership,
} from "./shared.js";

const ALLOWED_STOCK_HOST_RE = /(^|\.)(pexels\.com|pixabay\.com|vimeocdn\.com)$/i;

export function validateStockDownloadUrl(
  rawUrl: string,
): { ok: true; url: URL; ext: string } | { ok: false; reason: string } {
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
 * Media Intelligence Catalog, Drive browser/streaming, Asset inspector, and Stock media routes.
 */
export async function handleMediaRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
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
    const resp = await fetch(validated.url.toString(), {
      signal: AbortSignal.timeout(120_000),
    });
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

  return null;
}
