import { classifyRenderWorkload } from "../../../routing.js";
import { parseAlignmentToChunks } from "../../../subtitle-core.js";
import { BrandKitSchema, VideoSpecSchema, type VideoSpec } from "../../../types.js";
import { normalizeScenes } from "../../../validator-core.js";
import {
  canAccessTenant,
  getAccessibleWorkspaceSlugs,
  hasApiKeyReadScope,
  type AuthContext,
} from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import {
  forbiddenResponse,
  getRunnerAvailability,
  jsonResponse,
  safeJsonParse,
  type BrandRow,
  type JobRow,
} from "../shared.js";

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

export async function handleJobStatusRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
): Promise<Response | null> {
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
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE client_slug IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC LIMIT 200`,
      )
        .bind(JSON.stringify(allowedSlugs))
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

  return null;
}
