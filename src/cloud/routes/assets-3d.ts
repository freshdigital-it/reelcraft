import { canAccessTenant, hasApiKeyReadScope, hasCapability, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  dedupeTags,
  detectImageMagicBytes,
  extractFormatFromFilename,
  FORMAT_MIME_MAP,
  FormatSchema,
  hasUnsafeFilename,
  MAX_MODEL_BYTES,
  MAX_MULTIPART_BYTES,
  MAX_THUMB_BYTES,
  parseTagsInput,
  PatchAsset3dSchema,
  validateModelPayload,
  type Asset3dFormat,
} from "./assets-3d-validators.js";
import { forbiddenResponse, jsonResponse, logEvent, safeJsonParse } from "./shared.js";

export { ALLOWED_3D_FORMATS, validateModelPayload, type Asset3dFormat } from "./assets-3d-validators.js";

interface Asset3dRow {
  asset_id: string;
  workspace_slug: string;
  name: string;
  format: Asset3dFormat;
  r2_key: string;
  thumbnail_r2_key: string | null;
  size_bytes: number | null;
  tags_json: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function formatAsset3dRow(row: Asset3dRow) {
  return {
    assetId: row.asset_id,
    workspaceSlug: row.workspace_slug,
    name: row.name,
    format: row.format,
    r2Key: row.r2_key,
    downloadUrl: `/media/${encodeURIComponent(row.r2_key)}`,
    thumbnailUrl: row.thumbnail_r2_key ? `/media/${encodeURIComponent(row.thumbnail_r2_key)}` : null,
    sizeBytes: row.size_bytes,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Upload payload exceeds allowed size limit");
    this.name = "PayloadTooLargeError";
  }
}

async function parseMultipartWithLimit(request: Request, maxBytes: number): Promise<FormData> {
  if (!request.body) {
    return request.formData();
  }
  let received = 0;
  let exceeded = false;
  const limiter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        exceeded = true;
        controller.error(new PayloadTooLargeError());
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const limitedBody = request.body.pipeThrough(limiter);
  try {
    return await new Response(limitedBody, { headers: request.headers }).formData();
  } catch (err) {
    if (exceeded || err instanceof PayloadTooLargeError) {
      throw new PayloadTooLargeError();
    }
    throw err;
  }
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function cleanupR2Keys(bucket: R2Bucket, keys: string[]): Promise<boolean> {
  let hadError = false;
  for (const key of keys) {
    try {
      if (typeof bucket.delete === "function") {
        await bucket.delete(key);
      }
    } catch (err) {
      hadError = true;
      console.error(
        JSON.stringify({
          event: "assets3d.r2_cleanup_error",
          key,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  return hadError;
}

export async function handleAsset3dRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
): Promise<Response | null> {
  const collectionMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/3d-assets$/);
  if (collectionMatch) {
    const slug = collectionMatch[1];

    if (request.method === "GET") {
      if (!canAccessTenant(auth, slug) || !hasApiKeyReadScope(auth, "media", slug)) {
        return forbiddenResponse("Tenant access or media scope denied");
      }
      const rawFormat = url.searchParams.get("format")?.trim().toLowerCase() ?? "";
      let formatFilter: Asset3dFormat | null = null;
      if (rawFormat) {
        const parsedFmt = FormatSchema.safeParse(rawFormat);
        if (!parsedFmt.success) {
          return jsonResponse({ error: "Invalid format filter. Expected glb, gltf, fbx, blend, or obj." }, 400);
        }
        formatFilter = parsedFmt.data;
      }
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "100", 10) || 100));

      const whereClauses: string[] = ["workspace_slug = ?"];
      const bindArgs: Array<string | number> = [slug];
      if (formatFilter) {
        whereClauses.push("format = ?");
        bindArgs.push(formatFilter);
      }
      if (query) {
        const likePattern = `%${escapeLikePattern(query)}%`;
        whereClauses.push(
          "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(format) LIKE ? ESCAPE '\\' OR LOWER(tags_json) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(notes, '')) LIKE ? ESCAPE '\\')",
        );
        bindArgs.push(likePattern, likePattern, likePattern, likePattern);
      }
      bindArgs.push(limit);

      const res = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id, workspace_slug, name, format, r2_key, thumbnail_r2_key,
                size_bytes, tags_json, notes, created_at, updated_at
         FROM workspace_3d_assets
         WHERE ${whereClauses.join(" AND ")}
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
        .bind(...bindArgs)
        .all<Asset3dRow>();

      return jsonResponse({ ok: true, clientSlug: slug, assets: (res.results ?? []).map(formatAsset3dRow) });
    }

    if (request.method === "POST") {
      if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
        return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
      }

      const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
      if (!contentType.includes("multipart/form-data")) {
        return jsonResponse({ error: "Expected multipart/form-data upload" }, 400);
      }

      const contentLengthHeader = request.headers.get("Content-Length");
      if (contentLengthHeader) {
        const totalLen = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(totalLen) && totalLen > MAX_MULTIPART_BYTES) {
          return jsonResponse({ error: "Upload payload exceeds allowed size limit" }, 413);
        }
      }

      let form: FormData;
      try {
        form = await parseMultipartWithLimit(request, MAX_MULTIPART_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          return jsonResponse({ error: "Upload payload exceeds allowed size limit" }, 413);
        }
        return jsonResponse({ error: "Malformed multipart/form-data body" }, 400);
      }

      const fileEntry = form.get("file");
      if (!fileEntry || !(fileEntry instanceof File)) {
        return jsonResponse({ error: "Missing required model file field 'file'" }, 400);
      }

      const fileMeta = extractFormatFromFilename(fileEntry.name);
      if (!fileMeta) {
        return jsonResponse(
          { error: "Unsupported or unsafe filename. Allowed extensions: .glb, .gltf, .fbx, .blend, .obj" },
          400,
        );
      }
      if (fileEntry.size === 0) return jsonResponse({ error: "Model file is empty" }, 400);
      if (fileEntry.size > MAX_MODEL_BYTES) {
        return jsonResponse({ error: "Model file exceeds 25 MiB limit" }, 413);
      }

      const tagsResult = parseTagsInput(form.get("tags"));
      if (!tagsResult.ok) return jsonResponse({ error: tagsResult.reason }, 400);

      const rawName = form.get("name");
      const nameCandidate = (typeof rawName === "string" ? rawName.trim() : "") || fileMeta.baseName;
      if (nameCandidate.length < 1 || nameCandidate.length > 120) {
        return jsonResponse({ error: "Asset name must be between 1 and 120 characters" }, 400);
      }

      const rawNotes = form.get("notes");
      let notes: string | null = null;
      if (rawNotes !== null) {
        if (typeof rawNotes !== "string") return jsonResponse({ error: "notes must be a string" }, 400);
        const trimmedNotes = rawNotes.trim();
        if (trimmedNotes.length > 2000) {
          return jsonResponse({ error: "notes exceeds 2000 character limit" }, 400);
        }
        notes = trimmedNotes || null;
      }

      const thumbEntry = form.get("thumbnail");
      let thumbBytes: Uint8Array | null = null;
      let thumbMeta: { ext: "png" | "jpg" | "webp"; mime: string } | null = null;
      if (thumbEntry !== null && thumbEntry instanceof File && (thumbEntry.size > 0 || thumbEntry.name)) {
        if (hasUnsafeFilename(thumbEntry.name)) {
          return jsonResponse({ error: "Unsafe thumbnail filename" }, 400);
        }
        if (thumbEntry.size === 0) return jsonResponse({ error: "Thumbnail file is empty" }, 400);
        if (thumbEntry.size > MAX_THUMB_BYTES) {
          return jsonResponse({ error: "Thumbnail exceeds 2 MiB limit" }, 413);
        }
        const tb = new Uint8Array(await thumbEntry.arrayBuffer());
        if (tb.byteLength > MAX_THUMB_BYTES) {
          return jsonResponse({ error: "Thumbnail exceeds 2 MiB limit" }, 413);
        }
        const detected = detectImageMagicBytes(tb);
        if (!detected) {
          return jsonResponse(
            { error: "Invalid thumbnail format: only PNG, JPEG, and WebP magic bytes are accepted" },
            400,
          );
        }
        thumbBytes = tb;
        thumbMeta = detected;
      }

      const modelBuf = await fileEntry.arrayBuffer();
      if (modelBuf.byteLength > MAX_MODEL_BYTES) {
        return jsonResponse({ error: "Model file exceeds 25 MiB limit" }, 413);
      }
      const modelBytes = new Uint8Array(modelBuf);
      const validation = validateModelPayload(fileMeta.format, modelBytes);
      if (!validation.ok) {
        return jsonResponse({ error: validation.reason }, validation.status ?? 400);
      }

      const assetId = `a3d_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const r2Key = `assets3d/${slug}/${assetId}.${fileMeta.format}`;
      const thumbR2Key = thumbMeta ? `assets3d/${slug}/${assetId}-thumb.${thumbMeta.ext}` : null;
      const now = new Date().toISOString();
      const writtenKeys: string[] = [];

      try {
        await env.REELCRAFT_BUCKET.put(r2Key, modelBytes, {
          httpMetadata: { contentType: FORMAT_MIME_MAP[fileMeta.format] },
        });
        writtenKeys.push(r2Key);

        if (thumbR2Key && thumbBytes && thumbMeta) {
          await env.REELCRAFT_BUCKET.put(thumbR2Key, thumbBytes, {
            httpMetadata: { contentType: thumbMeta.mime },
          });
          writtenKeys.push(thumbR2Key);
        }

        await env.REELCRAFT_DB.prepare(
          `INSERT INTO workspace_3d_assets (
             asset_id, workspace_slug, name, format, r2_key, thumbnail_r2_key,
             size_bytes, tags_json, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            assetId,
            slug,
            nameCandidate,
            fileMeta.format,
            r2Key,
            thumbR2Key,
            modelBytes.byteLength,
            JSON.stringify(tagsResult.tags),
            notes,
            now,
            now,
          )
          .run();
      } catch (err) {
        await cleanupR2Keys(env.REELCRAFT_BUCKET, writtenKeys);
        console.error(
          JSON.stringify({
            event: "assets3d.upload_failed",
            workspaceSlug: slug,
            assetId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return jsonResponse({ error: "Failed to persist 3D asset" }, 500);
      }

      logEvent("assets3d.uploaded", {
        workspaceSlug: slug,
        assetId,
        format: fileMeta.format,
        sizeBytes: modelBytes.byteLength,
      });

      return jsonResponse(
        {
          ok: true,
          asset: formatAsset3dRow({
            asset_id: assetId,
            workspace_slug: slug,
            name: nameCandidate,
            format: fileMeta.format,
            r2_key: r2Key,
            thumbnail_r2_key: thumbR2Key,
            size_bytes: modelBytes.byteLength,
            tags_json: JSON.stringify(tagsResult.tags),
            notes,
            created_at: now,
            updated_at: now,
          }),
        },
        201,
      );
    }
  }

  const itemMatch = pathname.match(/^\/api\/clients\/([a-z0-9-]+)\/3d-assets\/([a-zA-Z0-9_-]{1,64})$/);
  if (itemMatch) {
    const [, slug, assetId] = itemMatch;
    if (!canAccessTenant(auth, slug) || !hasCapability(auth, "canManageMediaLibrary", slug)) {
      return forbiddenResponse("Missing tenant access or canManageMediaLibrary capability");
    }

    if (request.method === "PATCH") {
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
      const parsed = PatchAsset3dSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse({ error: "Validation failed", details: parsed.error.flatten() }, 400);
      }

      const existing = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id, workspace_slug, name, format, r2_key, thumbnail_r2_key,
                size_bytes, tags_json, notes, created_at, updated_at
         FROM workspace_3d_assets WHERE asset_id = ? AND workspace_slug = ? LIMIT 1`,
      )
        .bind(assetId, slug)
        .first<Asset3dRow>();
      if (!existing) return jsonResponse({ error: "3D asset not found" }, 404);

      const nextName = parsed.data.name ?? existing.name;
      const nextTagsJson =
        parsed.data.tags !== undefined
          ? JSON.stringify(dedupeTags(parsed.data.tags))
          : existing.tags_json;
      const nextNotes =
        parsed.data.notes !== undefined
          ? (parsed.data.notes && parsed.data.notes.trim() ? parsed.data.notes.trim() : null)
          : existing.notes;
      const now = new Date().toISOString();

      await env.REELCRAFT_DB.prepare(
        `UPDATE workspace_3d_assets
         SET name = ?, tags_json = ?, notes = ?, updated_at = ?
         WHERE asset_id = ? AND workspace_slug = ?`,
      )
        .bind(nextName, nextTagsJson, nextNotes, now, assetId, slug)
        .run();

      return jsonResponse({
        ok: true,
        asset: formatAsset3dRow({
          ...existing,
          name: nextName,
          tags_json: nextTagsJson,
          notes: nextNotes,
          updated_at: now,
        }),
      });
    }

    if (request.method === "DELETE") {
      const existing = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id, r2_key, thumbnail_r2_key
         FROM workspace_3d_assets WHERE asset_id = ? AND workspace_slug = ? LIMIT 1`,
      )
        .bind(assetId, slug)
        .first<{ asset_id: string; r2_key: string; thumbnail_r2_key: string | null }>();
      if (!existing) return jsonResponse({ error: "3D asset not found" }, 404);

      await env.REELCRAFT_DB.prepare(
        `DELETE FROM workspace_3d_assets WHERE asset_id = ? AND workspace_slug = ?`,
      )
        .bind(assetId, slug)
        .run();

      const keysToDelete = [existing.r2_key];
      if (existing.thumbnail_r2_key) keysToDelete.push(existing.thumbnail_r2_key);
      const r2CleanupWarning = await cleanupR2Keys(env.REELCRAFT_BUCKET, keysToDelete);

      logEvent("assets3d.deleted", { workspaceSlug: slug, assetId, r2CleanupWarning });
      return jsonResponse({
        ok: true,
        deletedAssetId: assetId,
        ...(r2CleanupWarning ? { r2CleanupWarning: true } : {}),
      });
    }
  }

  return null;
}
