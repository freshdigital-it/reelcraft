import type { CloudEnv } from "../env.js";
import type { WorkspaceMemberRow } from "../standalone-auth.js";

export const STUDIO_CONTRACT_VERSION = 1;

export interface StudioCapabilities {
  useStudio: boolean;
  manageMediaLibrary: boolean;
  overrideCloudGpu: boolean;
  approveMedia: boolean;
}

export interface TrustedProxyContext {
  v?: number;
  userId: string;
  email: string;
  displayName?: string;
  workspaceSlug: string;
  workspaceName?: string;
  role?: string;
  isPlatformAdmin: boolean;
  capabilities: StudioCapabilities;
}

export interface AuthContext {
  authenticated: boolean;
  kind: "bearer" | "api-key" | "run-token" | "trusted-proxy" | "session" | "cf-access" | "dev-bypass" | "none";
  identity?: string;
  userId?: string;
  displayName?: string;
  scopedRunId?: string;
  activeWorkspaceSlug?: string | null;
  isPlatformAdmin?: boolean;
  requires2fa?: boolean;
  totpEnabled?: boolean;
  sessionId?: string;
  capabilities?: StudioCapabilities;
  memberships?: WorkspaceMemberRow[];
  apiKeyWorkspaceSlug?: string | null;
  apiKeyScopes?: string[];
  reason?: string;
}

export type AuthMode = "standalone" | "trusted_proxy";

export const RUN_TOKEN_PREFIX = "rcrun";

export function getEnabledAuthModes(env: CloudEnv): Set<AuthMode> {
  const raw = (env.AUTH_MODES ?? "standalone,trusted_proxy").trim();
  const modes = new Set<AuthMode>();
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean === "standalone" || clean === "trusted_proxy") {
      modes.add(clean);
    }
  }
  if (modes.size === 0) modes.add("standalone");
  return modes;
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecodeBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

/**
 * Constant-time string equality via SHA-256 digest comparison so token length
 * and prefix timing never leak.
 */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export async function signHmacBase64Url(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return base64UrlEncodeBytes(new Uint8Array(sig));
}

export async function signHmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Studio Integration Contract v1: Trusted-Proxy HMAC signing & verification.
 * Signs `${timestampSec}.${contextBase64Url}` with HMAC-SHA256 hex digest.
 */
export function encodeTrustedProxyContext(context: TrustedProxyContext): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify({ v: STUDIO_CONTRACT_VERSION, ...context })));
}

export async function signTrustedProxyContext(
  secret: string,
  contextBase64Url: string,
  timestampSec: number,
): Promise<string> {
  return signHmacHex(secret, `${timestampSec}.${contextBase64Url}`);
}

export async function verifyTrustedProxyHeaders(
  request: Request,
  secret: string,
): Promise<{ valid: boolean; context?: TrustedProxyContext; reason?: string }> {
  const versionStr = request.headers.get("X-Studio-Auth-Version")?.trim();
  if (versionStr && versionStr !== String(STUDIO_CONTRACT_VERSION)) {
    return { valid: false, reason: `Unsupported X-Studio-Auth-Version: ${versionStr}` };
  }
  const ctxB64 = request.headers.get("X-Studio-Auth-Context")?.trim();
  const sig = request.headers.get("X-Studio-Auth-Signature")?.trim();
  const tsStr = request.headers.get("X-Studio-Auth-Ts")?.trim();
  if (!ctxB64 || !sig || !tsStr) {
    return { valid: false, reason: "Missing X-Studio-Auth-* headers" };
  }
  const tsSec = Number.parseInt(tsStr, 10);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 60) {
    return { valid: false, reason: "Trusted-proxy signature timestamp expired" };
  }
  const expectedSig = await signTrustedProxyContext(secret, ctxB64, tsSec);
  if (!(await timingSafeEqualStrings(sig.toLowerCase(), expectedSig))) {
    return { valid: false, reason: "Invalid trusted-proxy signature" };
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(ctxB64))) as TrustedProxyContext;
    if (!parsed.userId || !parsed.email || !parsed.workspaceSlug || !parsed.capabilities) {
      return { valid: false, reason: "Incomplete trusted-proxy auth context" };
    }
    return { valid: true, context: parsed };
  } catch {
    return { valid: false, reason: "Malformed trusted-proxy auth context" };
  }
}

export function isCookieAuthenticated(request: Request, auth: AuthContext): boolean {
  if (auth.kind === "session") return true;
  if (auth.kind === "cf-access" && !request.headers.get("Cf-Access-Jwt-Assertion")) {
    return true;
  }
  return false;
}

/**
 * Enforces CSRF protection on state-changing cookie-authenticated requests.
 * Requires `X-Studio-CSRF: 1` header and validates `Origin` (when present) matches request/public origin.
 */
export function verifyCsrfForCookieMutation(
  request: Request,
  publicOrigin: string,
): { valid: boolean; reason?: string } {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { valid: true };
  }
  const csrfHeader = request.headers.get("X-Studio-CSRF")?.trim();
  if (csrfHeader !== "1") {
    return { valid: false, reason: "Missing X-Studio-CSRF: 1 header" };
  }
  const reqOrigin = request.headers.get("Origin")?.trim();
  if (reqOrigin) {
    const expectedReqOrigin = new URL(request.url).origin;
    const expectedPubOrigin = publicOrigin.replace(/\/+$/, "");
    if (reqOrigin !== expectedReqOrigin && reqOrigin !== expectedPubOrigin) {
      return { valid: false, reason: "Origin mismatch on state-changing request" };
    }
  }
  return { valid: true };
}
