import { z } from "zod";

export const ALLOWED_3D_FORMATS = ["glb", "gltf", "fbx", "blend", "obj"] as const;
export type Asset3dFormat = (typeof ALLOWED_3D_FORMATS)[number];

export const MAX_MODEL_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_GLTF_JSON_BYTES = 8 * 1024 * 1024; // 8 MiB JSON parse cap inside 128 MiB Worker
export const MAX_OBJ_HEADER_SCAN_BYTES = 64 * 1024; // 64 KiB prefix scan for markup/UTF-8
export const MAX_THUMB_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_MULTIPART_BYTES = MAX_MODEL_BYTES + MAX_THUMB_BYTES + 1024 * 1024;

export const FORMAT_MIME_MAP: Record<Asset3dFormat, string> = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  fbx: "application/octet-stream",
  blend: "application/octet-stream",
  obj: "text/plain; charset=utf-8",
};

export const FormatSchema = z.enum(ALLOWED_3D_FORMATS);

export const TagSchema = z.string().trim().min(1).max(40);

export const PatchAsset3dSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    tags: z.array(TagSchema).max(20).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

export function hasUnsafeFilename(fileName: string): boolean {
  if (!fileName || fileName.includes("\0")) return true;
  if (fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) return true;
  for (let i = 0; i < fileName.length; i += 1) {
    const code = fileName.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function extractFormatFromFilename(
  fileName: string,
): { format: Asset3dFormat; baseName: string } | null {
  if (hasUnsafeFilename(fileName)) return null;
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) return null;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  const parsed = FormatSchema.safeParse(ext);
  if (!parsed.success) return null;
  return { format: parsed.data, baseName: fileName.slice(0, dotIdx).trim() };
}

export function detectImageMagicBytes(
  bytes: Uint8Array,
): { ext: "png" | "jpg" | "webp"; mime: string } | null {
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
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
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
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

function matchesAsciiPrefix(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

function decodeStrictUtf8(bytes: Uint8Array, streaming = false): string | null {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x00) return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: streaming });
  } catch {
    return null;
  }
}

function decodeUtf8HeaderPrefix(bytes: Uint8Array, maxBytes: number): string | null {
  if (bytes.length <= maxBytes) {
    return decodeStrictUtf8(bytes, false);
  }
  let end = maxBytes;
  let steppedBack = 0;
  while (end > 0 && steppedBack < 3 && (bytes[end] & 0xc0) === 0x80) {
    end -= 1;
    steppedBack += 1;
  }
  return decodeStrictUtf8(bytes.subarray(0, end), true);
}

export function dedupeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const tag of tags) {
    const clean = tag.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(clean);
    }
  }
  return deduped;
}

export function validateModelPayload(
  format: Asset3dFormat,
  bytes: Uint8Array,
): { ok: true } | { ok: false; reason: string; status?: 400 | 413 } {
  if (bytes.byteLength === 0) return { ok: false, reason: "Model file is empty", status: 400 };
  if (bytes.byteLength > MAX_MODEL_BYTES) {
    return { ok: false, reason: "Model file exceeds 25 MiB limit", status: 413 };
  }

  switch (format) {
    case "glb": {
      if (
        bytes.length < 12 ||
        bytes[0] !== 0x67 ||
        bytes[1] !== 0x6c ||
        bytes[2] !== 0x54 ||
        bytes[3] !== 0x46
      ) {
        return { ok: false, reason: "Invalid GLB header: expected glTF magic bytes", status: 400 };
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const version = view.getUint32(4, true);
      const declaredLen = view.getUint32(8, true);
      if (version !== 2) {
        return { ok: false, reason: `Unsupported GLB version ${version}: expected version 2`, status: 400 };
      }
      if (declaredLen !== bytes.byteLength) {
        return { ok: false, reason: "Invalid GLB header: declared length does not match file size", status: 400 };
      }
      return { ok: true };
    }

    case "blend": {
      const isRawBlend = matchesAsciiPrefix(bytes, "BLENDER");
      const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
      const isZstd =
        bytes.length >= 4 &&
        bytes[0] === 0x28 &&
        bytes[1] === 0xb5 &&
        bytes[2] === 0x2f &&
        bytes[3] === 0xfd;
      if (isRawBlend || isGzip || isZstd) return { ok: true };
      return {
        ok: false,
        reason: "Invalid BLEND header: expected BLENDER, gzip, or zstd signature",
        status: 400,
      };
    }

    case "fbx": {
      if (matchesAsciiPrefix(bytes, "Kaydara FBX Binary")) return { ok: true };
      const text = decodeUtf8HeaderPrefix(bytes, MAX_OBJ_HEADER_SCAN_BYTES);
      if (text && text.includes("FBXHeaderExtension")) return { ok: true };
      return {
        ok: false,
        reason: "Invalid FBX payload: missing Kaydara binary header or FBXHeaderExtension",
        status: 400,
      };
    }

    case "gltf": {
      if (bytes.byteLength > MAX_GLTF_JSON_BYTES) {
        return { ok: false, reason: "GLTF JSON payload exceeds 8 MiB validation limit", status: 413 };
      }
      const text = decodeStrictUtf8(bytes);
      if (!text) return { ok: false, reason: "Invalid GLTF payload: must be valid UTF-8 JSON", status: 400 };
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, reason: "Invalid GLTF payload: malformed JSON", status: 400 };
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, reason: "Invalid GLTF payload: root must be a JSON object", status: 400 };
      }
      const assetField = (parsed as Record<string, unknown>).asset;
      if (!assetField || typeof assetField !== "object" || Array.isArray(assetField)) {
        return { ok: false, reason: "Invalid GLTF payload: missing root asset object", status: 400 };
      }
      return { ok: true };
    }

    case "obj": {
      for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] === 0x00) {
          return { ok: false, reason: "Invalid OBJ payload: binary null byte detected", status: 400 };
        }
      }
      const headerText = decodeUtf8HeaderPrefix(bytes, MAX_OBJ_HEADER_SCAN_BYTES);
      if (!headerText || headerText.trim().length === 0) {
        return { ok: false, reason: "Invalid OBJ payload: must be non-empty UTF-8 text", status: 400 };
      }
      const lowerHeader = headerText.toLowerCase();
      if (
        lowerHeader.includes("<script") ||
        lowerHeader.includes("<!doctype html") ||
        lowerHeader.includes("<html") ||
        lowerHeader.includes("<svg")
      ) {
        return { ok: false, reason: "Invalid OBJ payload: disallowed markup detected", status: 400 };
      }
      return { ok: true };
    }
  }
}

export function parseTagsInput(
  raw: FormDataEntryValue | null,
): { ok: true; tags: string[] } | { ok: false; reason: string } {
  if (raw === null) return { ok: true, tags: [] };
  if (typeof raw !== "string") return { ok: false, reason: "tags must be a string" };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, tags: [] };

  let candidates: unknown[];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return { ok: false, reason: "tags JSON must be an array" };
      candidates = parsed;
    } catch {
      return { ok: false, reason: "Invalid tags JSON array" };
    }
  } else {
    candidates = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  }

  const parsedArr = z.array(TagSchema).max(20).safeParse(candidates);
  if (!parsedArr.success) {
    return { ok: false, reason: "Invalid tags: max 20 items, each 1-40 characters" };
  }
  return { ok: true, tags: dedupeTags(parsedArr.data) };
}
