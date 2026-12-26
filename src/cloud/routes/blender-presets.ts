import { BUILTIN_BLENDER_PRESETS } from "../../blender-presets.js";
import { BlenderPresetInputSchema } from "../../types.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

interface PresetRow {
  id: string;
  workspace_slug: string | null;
  slug: string;
  name: string;
  description: string | null;
  config_json: string;
  is_builtin: number;
  updated_at: string;
}

export async function handleBlenderPresetRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
): Promise<Response | null> {
  if (request.method === "GET" && pathname === "/api/blender-presets") {
    const clientSlug = url.searchParams.get("client")?.trim() || null;
    if (clientSlug && !canAccessTenant(auth, clientSlug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }

    const builtins = BUILTIN_BLENDER_PRESETS.map((p) => ({
      id: `builtin_${p.slug}`,
      workspaceSlug: null,
      slug: p.slug,
      name: p.name,
      description: p.description,
      config: p.config,
      isBuiltin: true,
      updatedAt: "",
    }));

    let custom: Array<Record<string, unknown>> = [];
    if (clientSlug) {
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT id, workspace_slug, slug, name, description, config_json, is_builtin, updated_at
         FROM blender_presets
         WHERE workspace_slug = ?
         ORDER BY name ASC`,
      )
        .bind(clientSlug)
        .all<PresetRow>();

      custom = (res.results ?? []).map((r) => {
        let config: unknown = {};
        try {
          config = JSON.parse(r.config_json);
        } catch {
          config = {};
        }
        return {
          id: r.id,
          workspaceSlug: r.workspace_slug,
          slug: r.slug,
          name: r.name,
          description: r.description,
          config,
          isBuiltin: Boolean(r.is_builtin),
          updatedAt: r.updated_at,
        };
      });
    }

    return json({ ok: true, presets: [...builtins, ...custom] });
  }

  const putMatch = pathname.match(/^\/api\/clients\/([a-zA-Z0-9_-]{1,64})\/blender-presets$/);
  if (request.method === "PUT" && putMatch) {
    const slug = putMatch[1];
    if (!canAccessTenant(auth, slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }
    if (!hasCapability(auth, "canUseReelcraftStudio")) {
      return json({ error: "Forbidden", reason: "useStudio capability required" }, 403);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const parsed = BlenderPresetInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
    }
    const input = parsed.data;
    const id = `bp_${slug}_${input.slug}`;
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO blender_presets (
         id, workspace_slug, slug, name, description, config_json, is_builtin, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(workspace_slug, slug) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         config_json = excluded.config_json,
         updated_at = excluded.updated_at`,
    )
      .bind(
        id,
        slug,
        input.slug,
        input.name,
        input.description ?? null,
        JSON.stringify(input.config),
        now,
        now,
      )
      .run();

    return json({ ok: true, id, workspaceSlug: slug, slug: input.slug });
  }

  const delMatch = pathname.match(
    /^\/api\/clients\/([a-zA-Z0-9_-]{1,64})\/blender-presets\/([a-z0-9][a-z0-9_-]{1,62})$/,
  );
  if (request.method === "DELETE" && delMatch) {
    const slug = delMatch[1];
    const presetSlug = delMatch[2];
    if (!canAccessTenant(auth, slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }
    if (!hasCapability(auth, "canUseReelcraftStudio")) {
      return json({ error: "Forbidden", reason: "useStudio capability required" }, 403);
    }
    await env.REELCRAFT_DB.prepare(
      `DELETE FROM blender_presets WHERE workspace_slug = ? AND slug = ? AND is_builtin = 0`,
    )
      .bind(slug, presetSlug)
      .run();
    return json({ ok: true, deletedSlug: presetSlug });
  }

  return null;
}
