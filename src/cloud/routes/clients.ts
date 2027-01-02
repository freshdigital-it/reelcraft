import { BrandKitSchema } from "../../types.js";
import {
  canAccessTenant,
  getAccessibleWorkspaceSlugs,
  hasCapability,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { runIncrementalDriveIndex } from "../media-indexer.js";
import { encryptIntegrationSecret } from "../standalone-auth.js";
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
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
      if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        return jsonResponse({ error: "Request body must be a JSON object" }, 400);
      }
      const body = rawBody as {
        webhookUrl?: string | null;
        webhookSecret?: string | null;
        metricsPullUrl?: string | null;
        metricsPullToken?: string | null;
      };
      const hasField = (key: keyof typeof body) => Object.prototype.hasOwnProperty.call(body, key);

      if (hasField("webhookUrl") && body.webhookUrl !== null && body.webhookUrl !== "") {
        if (typeof body.webhookUrl !== "string") {
          return jsonResponse({ error: "webhookUrl must be a string or null" }, 400);
        }
        const check = validateSafeOutboundHttpsUrl(body.webhookUrl);
        if (!check.valid) return jsonResponse({ error: `Invalid webhookUrl: ${check.reason}` }, 400);
      }
      if (hasField("metricsPullUrl") && body.metricsPullUrl !== null && body.metricsPullUrl !== "") {
        if (typeof body.metricsPullUrl !== "string") {
          return jsonResponse({ error: "metricsPullUrl must be a string or null" }, 400);
        }
        const check = validateSafeOutboundHttpsUrl(body.metricsPullUrl);
        if (!check.valid) return jsonResponse({ error: `Invalid metricsPullUrl: ${check.reason}` }, 400);
      }

      const existing = await env.REELCRAFT_DB.prepare(
        `SELECT webhook_url, webhook_secret, metrics_pull_url, metrics_pull_token
         FROM workspace_integrations WHERE workspace_slug = ?`,
      )
        .bind(slug)
        .first<{
          webhook_url: string | null;
          webhook_secret: string | null;
          metrics_pull_url: string | null;
          metrics_pull_token: string | null;
        }>();

      const nextWebhookUrl = hasField("webhookUrl")
        ? body.webhookUrl && body.webhookUrl.trim()
          ? body.webhookUrl.trim()
          : null
        : (existing?.webhook_url ?? null);

      const nextMetricsPullUrl = hasField("metricsPullUrl")
        ? body.metricsPullUrl && body.metricsPullUrl.trim()
          ? body.metricsPullUrl.trim()
          : null
        : (existing?.metrics_pull_url ?? null);

      let nextWebhookSecret = existing?.webhook_secret ?? null;
      if (hasField("webhookSecret")) {
        if (body.webhookSecret === null || body.webhookSecret === "") {
          nextWebhookSecret = null;
        } else if (typeof body.webhookSecret === "string") {
          try {
            nextWebhookSecret = await encryptIntegrationSecret(body.webhookSecret, env);
          } catch (err) {
            return jsonResponse(
              { error: err instanceof Error ? err.message : "Integration secret encryption unavailable" },
              503,
            );
          }
        } else {
          return jsonResponse({ error: "webhookSecret must be a string or null" }, 400);
        }
      }

      let nextMetricsPullToken = existing?.metrics_pull_token ?? null;
      if (hasField("metricsPullToken")) {
        if (body.metricsPullToken === null || body.metricsPullToken === "") {
          nextMetricsPullToken = null;
        } else if (typeof body.metricsPullToken === "string") {
          try {
            nextMetricsPullToken = await encryptIntegrationSecret(body.metricsPullToken, env);
          } catch (err) {
            return jsonResponse(
              { error: err instanceof Error ? err.message : "Integration secret encryption unavailable" },
              503,
            );
          }
        } else {
          return jsonResponse({ error: "metricsPullToken must be a string or null" }, 400);
        }
      }

      const now = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO workspace_integrations (
          workspace_slug, webhook_url, webhook_secret, metrics_pull_url, metrics_pull_token, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_slug) DO UPDATE SET
          webhook_url = excluded.webhook_url,
          webhook_secret = excluded.webhook_secret,
          metrics_pull_url = excluded.metrics_pull_url,
          metrics_pull_token = excluded.metrics_pull_token,
          updated_at = excluded.updated_at`,
      )
        .bind(
          slug,
          nextWebhookUrl,
          nextWebhookSecret,
          nextMetricsPullUrl,
          nextMetricsPullToken,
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
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM brand_kits WHERE slug IN (SELECT value FROM json_each(?)) ORDER BY slug ASC`,
      )
        .bind(JSON.stringify(allowedSlugs))
        .all<BrandRow>();
      rows = res.results ?? [];
    }
    const brands = rows.flatMap((r) => {
      const parsed = safeJsonParse<Record<string, unknown> | null>(r.brand_json, null);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        logEvent("brand_kits.corrupt_json", { slug: r.slug });
        return [];
      }
      const rules = safeJsonParse<unknown[]>(r.audit_rules_json, []);
      if (rules.length > 0 && (!Array.isArray(parsed.auditRules) || parsed.auditRules.length === 0)) {
        return [{ ...parsed, auditRules: rules }];
      }
      return [parsed];
    });
    return jsonResponse({ brands });
  }

  const clientPutMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)$/);
  if (request.method === "PUT" && clientPutMatch) {
    const slug = clientPutMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return jsonResponse({ error: "Request body must be a JSON object" }, 400);
    }
    const bodyObj = rawBody as Record<string, unknown>;
    const parsed = BrandKitSchema.safeParse({ ...bodyObj, slug });
    if (!parsed.success) {
      return jsonResponse(
        { error: "Invalid brand kit payload", details: parsed.error.flatten() },
        400,
      );
    }
    const brand = parsed.data;
    if (brand.logoSrc.startsWith("r2:")) {
      const expectedPrefix = `r2:brands/${slug}/`;
      if (brand.logoSrc.startsWith("r2:brands/") && !brand.logoSrc.startsWith(expectedPrefix)) {
        return forbiddenResponse("logoSrc r2:brands/ reference must match workspace slug");
      }
      if (!brand.logoSrc.startsWith(expectedPrefix) && !brand.logoSrc.startsWith("r2:assets/")) {
        return jsonResponse({ error: "Invalid logoSrc r2: prefix" }, 400);
      }
    } else if (brand.logoSrc.startsWith("/media/brands/")) {
      const expectedMediaPrefix = `/media/brands/${slug}/`;
      if (!brand.logoSrc.startsWith(expectedMediaPrefix)) {
        return forbiddenResponse("logoSrc /media/brands/ path must match workspace slug");
      }
    } else if (/^https:\/\//i.test(brand.logoSrc)) {
      const check = validateSafeOutboundHttpsUrl(brand.logoSrc);
      if (!check.valid) {
        return jsonResponse({ error: `Invalid logoSrc URL: ${check.reason}` }, 400);
      }
    }

    const existing = await env.REELCRAFT_DB.prepare(
      `SELECT audit_rules_json, brand_json FROM brand_kits WHERE slug = ?`,
    )
      .bind(slug)
      .first<{ audit_rules_json: string | null; brand_json: string | null }>();

    const hasAuditRulesField = Object.prototype.hasOwnProperty.call(bodyObj, "auditRules");
    const preservedRules = existing
      ? safeJsonParse<NonNullable<typeof brand.auditRules>>(existing.audit_rules_json ?? "[]", [])
      : [];
    const existingBrand = existing
      ? safeJsonParse<Record<string, unknown> | null>(existing.brand_json ?? "null", null)
      : null;
    const effectiveAuditRules = hasAuditRulesField
      ? (brand.auditRules ?? [])
      : preservedRules.length > 0
        ? preservedRules
        : Array.isArray(existingBrand?.auditRules)
          ? (existingBrand.auditRules as NonNullable<typeof brand.auditRules>)
          : [];

    const persistedBrand =
      effectiveAuditRules.length > 0 && !hasAuditRulesField
        ? { ...brand, auditRules: effectiveAuditRules }
        : brand;
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO brand_kits (slug, name, google_drive_folder_id, brand_json, audit_rules_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         google_drive_folder_id = excluded.google_drive_folder_id,
         brand_json = excluded.brand_json,
         audit_rules_json = excluded.audit_rules_json,
         updated_at = excluded.updated_at`,
    )
      .bind(
        persistedBrand.slug,
        persistedBrand.name,
        persistedBrand.googleDriveFolderId ?? null,
        JSON.stringify(persistedBrand),
        JSON.stringify(effectiveAuditRules),
        now,
      )
      .run();
    return jsonResponse({ ok: true, brand: persistedBrand });
  }

  const clientLogoMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/logo$/);
  if (request.method === "PUT" && clientLogoMatch) {
    const slug = clientLogoMatch[1];
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }
    const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MiB
    const rawBuf = await request.arrayBuffer();
    if (rawBuf.byteLength === 0) {
      return jsonResponse({ error: "Empty logo payload" }, 400);
    }
    if (rawBuf.byteLength > MAX_LOGO_BYTES) {
      return jsonResponse({ error: "Logo exceeds 2 MiB size limit" }, 413);
    }
    const bytes = new Uint8Array(rawBuf);
    let detected: { ext: "png" | "jpg" | "webp"; mime: string } | null = null;
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      detected = { ext: "png", mime: "image/png" };
    } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      detected = { ext: "jpg", mime: "image/jpeg" };
    } else if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      detected = { ext: "webp", mime: "image/webp" };
    }
    if (!detected) {
      return jsonResponse(
        { error: "Invalid logo image format: only PNG, JPEG, and WebP magic bytes are accepted" },
        400,
      );
    }
    const r2Key = `brands/${slug}/logo.${detected.ext}`;
    await env.REELCRAFT_BUCKET.put(r2Key, rawBuf, {
      httpMetadata: { contentType: detected.mime },
    });
    return jsonResponse({ ok: true, r2Ref: `r2:${r2Key}`, r2Key, contentType: detected.mime, sizeBytes: rawBuf.byteLength });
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
