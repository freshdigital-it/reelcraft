import { writeFileSync } from "node:fs";
import { validateSafeOutboundHttpsUrl } from "../../src/cloud/url-guard.js";

const DOWNLOAD_TIMEOUT_MS = 60_000;

export function isSameOriginUrl(targetUrl: string, trustedOrigin?: string): boolean {
  if (!trustedOrigin) return false;
  try {
    return new URL(targetUrl).origin === new URL(trustedOrigin).origin;
  } catch {
    return false;
  }
}

export function normalizeAllowedCallbackOrigin(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname && u.pathname !== "/") return null;

  if (process.env.ALLOW_DEV_LOOPBACK === "true") {
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
      return u.origin;
    }
  }
  const check = validateSafeOutboundHttpsUrl(u.origin);
  return check.valid ? u.origin : null;
}

export function isAllowedCallbackBaseUrl(raw: string): boolean {
  return normalizeAllowedCallbackOrigin(raw) !== null;
}

export function extractModelExtension(rawUrl: string): string {
  try {
    const decodedPath = decodeURIComponent(new URL(rawUrl).pathname);
    const match = decodedPath.match(/\.(glb|gltf|obj|fbx)$/i);
    return match ? match[0].toLowerCase() : ".glb";
  } catch {
    return ".glb";
  }
}

export async function downloadToFile(
  url: string,
  destPath: string,
  authToken?: string,
  trustedOrigin?: string,
): Promise<void> {
  const sameOrigin = isSameOriginUrl(url, trustedOrigin);
  if (!sameOrigin) {
    const check = validateSafeOutboundHttpsUrl(url);
    if (!check.valid) {
      throw new Error(`Blocked unsafe outbound URL: ${check.reason ?? "invalid"}`);
    }
  }
  const headers: Record<string, string> = {};
  if (authToken && sameOrigin) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const resp = await fetch(url, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!resp.ok) throw new Error(`Download failed (${resp.status}): ${url}`);
  writeFileSync(destPath, Buffer.from(await resp.arrayBuffer()));
}
