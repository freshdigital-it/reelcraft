import { z } from "zod";
import { PronunciationEntrySchema } from "../../types.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../auth.js";
import { runAtomicBatch } from "./gate-artifact-helpers.js";
import type { CloudEnv } from "../env.js";

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

interface LexiconRow {
  id: string;
  workspace_slug: string;
  term: string;
  spoken: string;
  language_code: string;
  note: string | null;
  created_at: string;
  updated_at: string;
}

const UpsertBodySchema = z.union([
  PronunciationEntrySchema,
  z.object({ entries: z.array(PronunciationEntrySchema).min(1).max(200) }),
]);

function makeEntryId(slug: string, term: string, lang: string): string {
  const safeTerm = term
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const safeLang = lang.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 12);
  const raw = `${slug}:${lang}:${term}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const shortHash = (hash >>> 0).toString(36).padStart(7, "0").slice(0, 7);
  return `lex_${slug}_${safeLang}_${safeTerm || "term"}_${shortHash}`;
}

export async function handleLexiconRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
): Promise<Response | null> {
  const listMatch = pathname.match(/^\/api\/clients\/([a-zA-Z0-9_-]{1,64})\/lexicon$/);
  if (listMatch) {
    const slug = listMatch[1];
    if (!canAccessTenant(auth, slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }

    if (request.method === "GET") {
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT id, workspace_slug, term, spoken, language_code, note, created_at, updated_at
         FROM workspace_lexicon_entries
         WHERE workspace_slug = ?
         ORDER BY term ASC`,
      )
        .bind(slug)
        .all<LexiconRow>();

      return json({
        ok: true,
        clientSlug: slug,
        entries: (res.results ?? []).map((r) => ({
          id: r.id,
          workspaceSlug: r.workspace_slug,
          term: r.term,
          spoken: r.spoken,
          languageCode: r.language_code,
          note: r.note,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    }

    if (request.method === "PUT") {
      if (!hasCapability(auth, "canUseReelcraftStudio")) {
        return json({ error: "Forbidden", reason: "useStudio capability required" }, 403);
      }
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return json({ error: "Invalid JSON body" }, 400);
      }
      const parsed = UpsertBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
      }
      const entries = "entries" in parsed.data ? parsed.data.entries : [parsed.data];
      const now = new Date().toISOString();

      const upsertStmts = entries.map((entry) => {
        const id = makeEntryId(slug, entry.term, entry.languageCode);
        return env.REELCRAFT_DB.prepare(
          `INSERT INTO workspace_lexicon_entries (
             id, workspace_slug, term, spoken, language_code, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_slug, term, language_code) DO UPDATE SET
             spoken = excluded.spoken,
             note = excluded.note,
             updated_at = excluded.updated_at`,
        ).bind(id, slug, entry.term, entry.spoken, entry.languageCode, entry.note ?? null, now, now);
      });
      if (upsertStmts.length > 0) {
        await runAtomicBatch(env.REELCRAFT_DB, upsertStmts);
      }

      return json({ ok: true, clientSlug: slug, upsertedCount: entries.length });
    }
  }

  const delMatch = pathname.match(
    /^\/api\/clients\/([a-zA-Z0-9_-]{1,64})\/lexicon\/([a-zA-Z0-9_-]{1,120})$/,
  );
  if (request.method === "DELETE" && delMatch) {
    const slug = delMatch[1];
    const entryId = delMatch[2];
    if (!canAccessTenant(auth, slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }
    if (!hasCapability(auth, "canUseReelcraftStudio")) {
      return json({ error: "Forbidden", reason: "useStudio capability required" }, 403);
    }
    await env.REELCRAFT_DB.prepare(
      `DELETE FROM workspace_lexicon_entries WHERE id = ? AND workspace_slug = ?`,
    )
      .bind(entryId, slug)
      .run();
    return json({ ok: true, deletedId: entryId });
  }

  return null;
}
