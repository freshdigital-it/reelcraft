import { z } from "zod";
import {
  canAccessTenant,
  isInternalSuperAdmin,
  isWorkspaceOwner,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { createWorkspaceApiKey, randomTokenHex } from "../standalone-auth.js";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export function isJsonContentType(request: Request): boolean {
  const ct = (request.headers.get("Content-Type") ?? "").toLowerCase();
  return ct.includes("application/json");
}

export const VALID_API_KEY_SCOPES = new Set(["studio", "media", "render", "insights", "approve", "cloud_gpu"]);

const WorkspaceCreateSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .min(2)
    .max(64),
  name: z.string().trim().min(1).max(120),
});

const ApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  workspaceSlug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .nullable()
    .optional(),
  scopes: z.array(z.string().trim().min(1)).min(1).default(["studio", "media", "render", "insights"]),
});

function slugifyName(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean || "workspace";
}

export async function allocateUniqueWorkspaceSlug(env: CloudEnv, baseName: string): Promise<string> {
  const base = slugifyName(baseName);
  const candidates = [base, ...Array.from({ length: 6 }, () => `${base}-${randomTokenHex(3)}`)];
  const existing = await env.REELCRAFT_DB.prepare(
    `SELECT slug FROM brand_kits WHERE slug IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify(candidates))
    .all<{ slug: string }>();
  const taken = new Set((existing.results ?? []).map((r) => r.slug));
  for (const candidate of candidates) {
    if (!taken.has(candidate)) return candidate;
  }
  return `ws-${randomTokenHex(6)}`;
}

/**
 * Creates a brand-new workspace and assigns the creator as `owner`.
 * Refuses to claim or overwrite an existing workspace slug (anti-takeover & anti-escalation).
 */
export async function createNewWorkspaceForUser(
  env: CloudEnv,
  params: { slug: string; name: string; userId: string },
): Promise<{ created: boolean }> {
  const existingBrand = await env.REELCRAFT_DB.prepare(`SELECT slug FROM brand_kits WHERE slug = ?`)
    .bind(params.slug)
    .first<{ slug: string }>();
  if (existingBrand) {
    return { created: false };
  }

  const now = new Date().toISOString();
  const defaultBrand = {
    slug: params.slug,
    name: params.name,
    primaryColor: "#0F172A",
    accentColor: "#2563EB",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    fontFamily: "Inter, Arial, sans-serif",
    logoSrc: "assets/logo.png",
    whatsappCtaLabel: "Contact via WhatsApp",
  };
  await env.REELCRAFT_DB.prepare(
    `INSERT INTO brand_kits (slug, name, google_drive_folder_id, brand_json, audit_rules_json, updated_at)
     VALUES (?, ?, NULL, ?, '[]', ?)`,
  )
    .bind(params.slug, params.name, JSON.stringify(defaultBrand), now)
    .run();

  await env.REELCRAFT_DB.prepare(
    `INSERT OR IGNORE INTO workspace_members (
      workspace_slug, user_id, role, can_use_studio, can_manage_media_library,
      can_override_cloud_gpu, can_approve_media, created_at
    ) VALUES (?, ?, 'owner', 1, 1, 1, 1, ?)`,
  )
    .bind(params.slug, params.userId, now)
    .run();

  return { created: true };
}

/**
 * Handles authenticated workspace and API key management routes.
 */
export async function handleSessionResourceRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  auth: AuthContext,
): Promise<Response | null> {
  if (!auth.userId || !auth.sessionId) {
    return json({ error: "Standalone session authentication required" }, 401);
  }

  // --- Workspaces List / Create / Switch ---
  if (request.method === "GET" && normalizedPath === "/api/auth/workspaces") {
    const memberships = auth.memberships ?? [];
    return json({
      activeWorkspaceSlug: auth.activeWorkspaceSlug ?? null,
      workspaces: memberships.map((m) => ({
        slug: m.workspace_slug,
        role: m.role,
        capabilities: {
          useStudio: Boolean(m.can_use_studio),
          manageMediaLibrary: Boolean(m.can_manage_media_library),
          overrideCloudGpu: Boolean(m.can_override_cloud_gpu),
          approveMedia: Boolean(m.can_approve_media),
        },
      })),
    });
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/workspaces") {
    const parsed = WorkspaceCreateSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: "Invalid workspace payload", issues: parsed.error.issues }, 400);
    }
    const created = await createNewWorkspaceForUser(env, {
      slug: parsed.data.slug,
      name: parsed.data.name,
      userId: auth.userId,
    });
    if (!created.created) {
      return json({ error: "Workspace slug already exists" }, 409);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET active_workspace_slug = ?, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(parsed.data.slug, new Date().toISOString(), auth.sessionId)
      .run();
    return json({ ok: true, workspace: parsed.data }, 201);
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/workspaces/switch") {
    const body = (await request.json().catch(() => ({}))) as { workspaceSlug?: string };
    const slug = (body.workspaceSlug ?? "").trim();
    if (!slug || !canAccessTenant(auth, slug)) {
      return json({ error: "Workspace access denied" }, 403);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET active_workspace_slug = ?, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(slug, new Date().toISOString(), auth.sessionId)
      .run();
    return json({ ok: true, activeWorkspaceSlug: slug });
  }

  // --- Workspace API Keys Management (owner or platform admin only) ---
  if (request.method === "GET" && normalizedPath === "/api/auth/api-keys") {
    const targetSlug = auth.activeWorkspaceSlug;
    if (!isInternalSuperAdmin(auth) && (!targetSlug || !isWorkspaceOwner(auth, targetSlug))) {
      return json({ error: "Only workspace owners can manage API keys" }, 403);
    }
    const rows = isInternalSuperAdmin(auth)
      ? await env.REELCRAFT_DB.prepare(
          `SELECT key_id, workspace_slug, name, key_prefix, scopes_json, last_used_at, revoked_at, created_at
           FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 100`,
        ).all()
      : targetSlug
        ? await env.REELCRAFT_DB.prepare(
            `SELECT key_id, workspace_slug, name, key_prefix, scopes_json, last_used_at, revoked_at, created_at
             FROM api_keys WHERE workspace_slug = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 100`,
          )
            .bind(targetSlug)
            .all()
        : { results: [] };
    return json({ apiKeys: rows.results ?? [] });
  }

  if (request.method === "POST" && normalizedPath === "/api/auth/api-keys") {
    const parsed = ApiKeyCreateSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: "Invalid API key request", issues: parsed.error.issues }, 400);
    }
    const wsSlug =
      parsed.data.workspaceSlug === undefined ? (auth.activeWorkspaceSlug ?? null) : parsed.data.workspaceSlug;
    if (wsSlug === null) {
      if (!isInternalSuperAdmin(auth)) {
        return json({ error: "Only platform admins can create global API keys" }, 403);
      }
    } else if (!isWorkspaceOwner(auth, wsSlug)) {
      return json({ error: "Only workspace owners can create workspace API keys" }, 403);
    }

    const sanitizedScopes = parsed.data.scopes.filter((s) => VALID_API_KEY_SCOPES.has(s));
    if (sanitizedScopes.length !== parsed.data.scopes.length || sanitizedScopes.length === 0) {
      return json(
        { error: "Invalid scope requested. Allowed scopes: studio, media, render, insights, approve, cloud_gpu" },
        400,
      );
    }

    const created = await createWorkspaceApiKey(env, {
      workspaceSlug: wsSlug,
      name: parsed.data.name,
      scopes: sanitizedScopes,
      createdByUserId: auth.userId,
    });
    return json({ ok: true, ...created, workspaceSlug: wsSlug, name: parsed.data.name, scopes: sanitizedScopes }, 201);
  }

  const revokeKeyMatch = normalizedPath.match(/^\/api\/auth\/api-keys\/([a-zA-Z0-9_-]+)$/);
  if (request.method === "DELETE" && revokeKeyMatch) {
    const keyId = revokeKeyMatch[1];
    const row = await env.REELCRAFT_DB.prepare(
      `SELECT workspace_slug FROM api_keys WHERE key_id = ?`,
    )
      .bind(keyId)
      .first<{ workspace_slug: string | null }>();
    if (!row) return json({ error: "API key not found" }, 404);
    if (row.workspace_slug === null && !isInternalSuperAdmin(auth)) {
      return json({ error: "Forbidden" }, 403);
    }
    if (row.workspace_slug !== null && !isWorkspaceOwner(auth, row.workspace_slug)) {
      return json({ error: "Only workspace owners can revoke workspace API keys" }, 403);
    }
    await env.REELCRAFT_DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE key_id = ?`)
      .bind(new Date().toISOString(), keyId)
      .run();
    return json({ ok: true, revoked: true });
  }

  return null;
}
