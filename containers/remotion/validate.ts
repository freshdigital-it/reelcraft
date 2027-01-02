import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { validateSafeOutboundHttpsUrl } from "../../src/cloud/url-guard.js";
import { isSameOriginUrl } from "../../src/pipeline.js";

export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 60_000;
export const FFMPEG_TIMEOUT_MS = 120_000;

export async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new Error("Request body exceeds maximum allowed size");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return (text ? JSON.parse(text) : {}) as T;
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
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
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`Download failed (${resp.status}) for ${url}`);
  writeFileSync(destPath, Buffer.from(await resp.arrayBuffer()));
}

export async function uploadArtifact(
  callbackBaseUrl: string,
  runId: string,
  artifact: string,
  filePath: string,
  contentType: string,
  authToken?: string,
): Promise<string> {
  const url = `${callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(runId)}/upload?artifact=${encodeURIComponent(artifact)}`;
  const buf = readFileSync(filePath);
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(buf.byteLength),
  };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const resp = await fetch(url, {
    method: "PUT",
    headers,
    body: buf,
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok) {
    throw new Error(`Artifact upload (${artifact}) failed (${resp.status}): ${await resp.text()}`);
  }
  const data = (await resp.json()) as { r2Key: string };
  return data.r2Key;
}

export async function uploadProxyFile(
  callbackBaseUrl: string,
  r2Key: string,
  filePath: string,
  contentType: string,
  callbackToken: string,
): Promise<string> {
  const url = `${callbackBaseUrl.replace(/\/+$/, "")}/api/internal/proxy-upload?key=${encodeURIComponent(r2Key)}`;
  const buf = readFileSync(filePath);
  const resp = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${callbackToken}`,
      "Content-Type": contentType,
      "Content-Length": String(buf.byteLength),
    },
    body: buf,
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok) {
    throw new Error(`Proxy upload failed (${resp.status}): ${await resp.text()}`);
  }
  return r2Key;
}
