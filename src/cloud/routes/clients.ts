import { BrandKitSchema } from "../../types.js";
import {
  canAccessTenant,
  getAccessibleWorkspaceSlugs,
  hasCapability,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { runIncrementalDriveIndex } from "../media-indexer.js";
import { validateSafeOutboundHttpsUrl } from "../url-guard.js";
import {
  forbiddenResponse,
  jsonResponse,
  logEvent,
  mimeFromKey,
  putResponseBodyToR2,
  safeJsonParse,
  type BrandRow,
} from "./shared.js";

/**
 * Brand Kits, Workspace Integration Config, and Google Drive Sync routes.
 */
export async function handleClientRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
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

  return null;
}
