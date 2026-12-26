import { CreativeDnaSchema } from "../../types.js";
import {
  getAgencyPlaybook,
  getClientCreativeInsights,
  ingestClientPerformanceRows,
  syncClientPerformance,
  upsertCreativeDna,
  type ReportingCreativeMetricRow,
} from "../attribution.js";
import {
  canAccessTenant,
  hasApiKeyReadScope,
  hasCapability,
  isInternalSuperAdmin,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { getClientCoverageGaps } from "../planning-tools.js";
import { forbiddenResponse, jsonResponse } from "./shared.js";

/**
 * Creative Attribution, Metrics ingestion, Agency Playbook, and Coverage Gaps routes.
 */
export async function handleInsightsRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
): Promise<Response | null> {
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

  return null;
}
