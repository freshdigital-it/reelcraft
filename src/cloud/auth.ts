import type { CloudEnv } from "./env.js";
import {
  extractCookieValue,
  resolveSessionFromRequest,
  verifyWorkspaceApiKey,
  type WorkspaceMemberRow,
} from "./standalone-auth.js";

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

const RUN_TOKEN_PREFIX = "rcrun";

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

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeBytes(str: string): Uint8Array {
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

async function signHmacBase64Url(secret: string, message: string): Promise<string> {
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
 * Mints a short-lived, run-scoped HMAC token (`rcrun.<runId>.<expSec>.<sig>`)
 * for container/RunPod callbacks so master REELCRAFT_API_TOKEN is never persisted
 * in D1 or sent to third-party APIs.
 */
export async function mintRunCallbackToken(
  masterSecret: string,
  runId: string,
  ttlSec = 3600,
): Promise<string> {
  const expSec = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${RUN_TOKEN_PREFIX}.${runId}.${expSec}`;
  const sig = await signHmacBase64Url(masterSecret, payload);
  return `${payload}.${sig}`;
}

export async function verifyRunCallbackToken(
  masterSecret: string,
  token: string,
  pathname: string,
  method: string,
): Promise<{ valid: boolean; runId?: string; reason?: string }> {
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== RUN_TOKEN_PREFIX) {
    return { valid: false, reason: "Malformed run token" };
  }
  const [, runId, expStr, providedSig] = parts;
  const expSec = Number.parseInt(expStr, 10);
  if (!Number.isFinite(expSec) || Math.floor(Date.now() / 1000) > expSec) {
    return { valid: false, reason: "Run callback token expired" };
  }
  const expectedSig = await signHmacBase64Url(masterSecret, `${RUN_TOKEN_PREFIX}.${runId}.${expStr}`);
  const ok = await timingSafeEqualStrings(providedSig, expectedSig);
  if (!ok) return { valid: false, reason: "Invalid run callback signature" };

  const normalizedPath = pathname.startsWith("/api/v1/")
    ? `/api/${pathname.slice("/api/v1/".length)}`
    : pathname;

  const allowedRead = method === "GET" && pathname.startsWith("/media/");
  const allowedUpload = method === "PUT" && normalizedPath === `/api/runners/${runId}/upload`;
  const allowedComplete = method === "POST" && normalizedPath === `/api/runners/${runId}/complete`;
  const allowedProxyUpload =
    method === "PUT" && normalizedPath === `/api/internal/proxy-upload` && runId.startsWith("idx-");
  if (!allowedRead && !allowedUpload && !allowedComplete && !allowedProxyUpload) {
    return { valid: false, reason: "Run callback token not permitted for this route" };
  }
  return { valid: true, runId };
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

export function canAccessTenant(auth: AuthContext, workspaceSlug: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy") {
    return auth.activeWorkspaceSlug === workspaceSlug;
  }
  if (auth.kind === "api-key") {
    return auth.apiKeyWorkspaceSlug === null || auth.apiKeyWorkspaceSlug === workspaceSlug;
  }
  if (auth.kind === "session") {
    return Boolean(auth.memberships?.some((m) => m.workspace_slug === workspaceSlug));
  }
  return false;
}

export function isInternalSuperAdmin(auth: AuthContext): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.kind === "api-key") return auth.apiKeyWorkspaceSlug === null;
  return Boolean(auth.isPlatformAdmin);
}

export function getAccessibleWorkspaceSlugs(auth: AuthContext): string[] | null {
  if (!auth.authenticated || auth.requires2fa) return [];
  if (isInternalSuperAdmin(auth)) return null; // null = unrestricted (all workspaces)
  if (auth.kind === "trusted-proxy") {
    return auth.activeWorkspaceSlug ? [auth.activeWorkspaceSlug] : [];
  }
  if (auth.kind === "api-key") {
    return auth.apiKeyWorkspaceSlug ? [auth.apiKeyWorkspaceSlug] : null;
  }
  if (auth.kind === "session") {
    return (auth.memberships ?? []).map((m) => m.workspace_slug);
  }
  return [];
}

export type CapabilityName =
  | "canUseReelcraftStudio"
  | "canManageMediaLibrary"
  | "canOverrideCloudGpu"
  | "canApproveMedia";

function mapCapabilityFlag(caps: StudioCapabilities, cap: CapabilityName): boolean {
  switch (cap) {
    case "canUseReelcraftStudio":
      return caps.useStudio;
    case "canManageMediaLibrary":
      return caps.manageMediaLibrary;
    case "canOverrideCloudGpu":
      return caps.overrideCloudGpu;
    case "canApproveMedia":
      return caps.approveMedia;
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

export function isWorkspaceOwner(auth: AuthContext, workspaceSlug: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  if (auth.kind === "session" && auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy" && auth.isPlatformAdmin) return true;
  if (auth.kind === "session") {
    return Boolean(auth.memberships?.some((m) => m.workspace_slug === workspaceSlug && m.role === "owner"));
  }
  return false;
}

export function hasApiKeyReadScope(
  auth: AuthContext,
  scope: "studio" | "media" | "render" | "insights",
  workspaceSlug?: string,
): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind !== "api-key") return true;
  if (workspaceSlug && auth.apiKeyWorkspaceSlug && auth.apiKeyWorkspaceSlug !== workspaceSlug) {
    return false;
  }
  const scopes = new Set(auth.apiKeyScopes ?? []);
  if (scopes.has("*") || scopes.has("admin")) return true;
  if (scope === "insights") return scopes.has("insights") || scopes.has("studio");
  if (scope === "media") return scopes.has("media") || scopes.has("studio");
  if (scope === "render") return scopes.has("render") || scopes.has("studio");
  return scopes.has("studio") || scopes.has("render");
}

export function hasCapability(auth: AuthContext, cap: CapabilityName, workspaceSlug?: string): boolean {
  if (!auth.authenticated || auth.requires2fa) return false;
  if (auth.kind === "bearer" || auth.kind === "dev-bypass" || auth.kind === "cf-access") return true;
  // IMPORTANT: Check API key scopes BEFORE any isPlatformAdmin shortcut so global API keys still obey scopes!
  if (auth.kind === "api-key") {
    if (workspaceSlug && auth.apiKeyWorkspaceSlug && auth.apiKeyWorkspaceSlug !== workspaceSlug) {
      return false;
    }
    const scopes = new Set(auth.apiKeyScopes ?? []);
    if (scopes.has("*") || scopes.has("admin")) return true;
    if (cap === "canUseReelcraftStudio") return scopes.has("studio") || scopes.has("render");
    if (cap === "canManageMediaLibrary") return scopes.has("media") || scopes.has("studio");
    if (cap === "canOverrideCloudGpu") return scopes.has("cloud_gpu");
    if (cap === "canApproveMedia") return scopes.has("approve") || scopes.has("render");
    return false;
  }
  if (auth.isPlatformAdmin) return true;
  if (auth.kind === "trusted-proxy" && auth.capabilities) {
    if (workspaceSlug && auth.activeWorkspaceSlug !== workspaceSlug) return false;
    return mapCapabilityFlag(auth.capabilities, cap);
  }
  if (auth.kind === "session") {
    const targetSlug = workspaceSlug ?? auth.activeWorkspaceSlug;
    if (!targetSlug) return false;
    const member = auth.memberships?.find((m) => m.workspace_slug === targetSlug);
    if (!member) return false;
    if (member.role === "owner") return true;
    switch (cap) {
      case "canUseReelcraftStudio":
        return Boolean(member.can_use_studio);
      case "canManageMediaLibrary":
        return Boolean(member.can_manage_media_library);
      case "canOverrideCloudGpu":
        return Boolean(member.can_override_cloud_gpu);
      case "canApproveMedia":
        return Boolean(member.can_approve_media);
    }
  }
  return false;
}

interface JwkKey {
  kid?: string;
  kty: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkKey[] }>();

async function fetchAccessJwks(teamDomain: string): Promise<JwkKey[]> {
  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const cached = jwksCache.get(cleanDomain);
  if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
    return cached.keys;
  }
  const resp = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`);
  if (!resp.ok) {
    throw new Error(`Failed fetching Cloudflare Access JWKS (${resp.status})`);
  }
  const data = (await resp.json()) as { keys?: JwkKey[] };
  const keys = data.keys ?? [];
  jwksCache.set(cleanDomain, { fetchedAt: Date.now(), keys });
  return keys;
}

export async function verifyCloudflareAccessJwt(
  jwt: string,
  teamDomain: string,
  expectedAud: string,
  allowedEmailDomain?: string,
  jwksOverride?: JwkKey[],
  allowedEmailsCsv?: string,
): Promise<{ valid: boolean; email?: string; reason?: string }> {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "Malformed Cf-Access-Jwt-Assertion" };
  }
  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(parts[1])));
  } catch {
    return { valid: false, reason: "Invalid JWT encoding" };
  }
  if (header.alg !== "RS256") {
    return { valid: false, reason: `Unsupported JWT alg: ${header.alg ?? "none"}` };
  }

  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const expectedIss = `https://${cleanDomain}`;
  if (payload.iss !== expectedIss) {
    return { valid: false, reason: "JWT issuer mismatch" };
  }
  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) {
    return { valid: false, reason: "JWT audience mismatch" };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || nowSec >= payload.exp) {
    return { valid: false, reason: "JWT expired" };
  }
  if (typeof payload.nbf === "number" && nowSec < payload.nbf - 30) {
    return { valid: false, reason: "JWT not yet valid" };
  }

  const keys = jwksOverride ?? (await fetchAccessJwks(cleanDomain));
  const jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk) {
    return { valid: false, reason: "Matching JWKS key not found" };
  }

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const sigBytes = base64UrlDecodeBytes(parts[2]);
  const signingBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBuf = new Uint8Array(sigBytes).buffer;
  const verified = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBuf, signingBytes);
  if (!verified) {
    return { valid: false, reason: "JWT signature verification failed" };
  }

  const email = payload.email?.trim().toLowerCase();
  if (!email) {
    return { valid: false, reason: "JWT missing email claim" };
  }
  const allowedEmailSet = new Set(
    (allowedEmailsCsv ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const domainMatches =
    Boolean(allowedEmailDomain) && email.endsWith(`@${allowedEmailDomain!.trim().toLowerCase()}`);
  const explicitMatches = allowedEmailSet.has(email);
  if ((allowedEmailDomain || allowedEmailSet.size > 0) && !domainMatches && !explicitMatches) {
    return {
      valid: false,
      reason: `Access email not permitted (requires @${allowedEmailDomain ?? ""} or allowlisted email)`,
    };
  }
  return { valid: true, email };
}

export async function authenticateRequest(request: Request, env: CloudEnv): Promise<AuthContext> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const authModes = getEnabledAuthModes(env);

  // 0. Generic Trusted-Proxy HMAC headers (Contract v1)
  if (request.headers.has("X-Studio-Auth-Context")) {
    if (!authModes.has("trusted_proxy")) {
      return { authenticated: false, kind: "none", reason: "trusted_proxy auth mode is disabled" };
    }
    if (!env.STUDIO_PROXY_SECRET) {
      return { authenticated: false, kind: "none", reason: "STUDIO_PROXY_SECRET not configured" };
    }
    const bridge = await verifyTrustedProxyHeaders(request, env.STUDIO_PROXY_SECRET);
    if (!bridge.valid || !bridge.context) {
      return { authenticated: false, kind: "none", reason: bridge.reason };
    }
    if (!bridge.context.isPlatformAdmin && !bridge.context.capabilities.useStudio) {
      return {
        authenticated: false,
        kind: "none",
        reason: "Missing useStudio capability",
      };
    }
    return {
      authenticated: true,
      kind: "trusted-proxy",
      identity: bridge.context.email,
      userId: bridge.context.userId,
      displayName: bridge.context.displayName,
      activeWorkspaceSlug: bridge.context.workspaceSlug,
      isPlatformAdmin: bridge.context.isPlatformAdmin,
      capabilities: bridge.context.capabilities,
    };
  }

  // 1. Bearer token: run-scoped HMAC token, D1 workspace API key (`rc_...`), or master REELCRAFT_API_TOKEN
  const authHeader = request.headers.get("Authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice("Bearer ".length).trim();
    if (provided.startsWith(`${RUN_TOKEN_PREFIX}.`)) {
      if (!env.REELCRAFT_API_TOKEN) {
        return { authenticated: false, kind: "none", reason: "REELCRAFT_API_TOKEN not configured" };
      }
      const scoped = await verifyRunCallbackToken(
        env.REELCRAFT_API_TOKEN,
        provided,
        pathname,
        request.method,
      );
      if (scoped.valid) {
        return {
          authenticated: true,
          kind: "run-token",
          identity: `run:${scoped.runId}`,
          scopedRunId: scoped.runId,
        };
      }
      return { authenticated: false, kind: "none", reason: scoped.reason };
    }

    if (provided.startsWith("rc_") && env.REELCRAFT_DB) {
      const apiKey = await verifyWorkspaceApiKey(provided, env);
      if (apiKey) {
        return {
          authenticated: true,
          kind: "api-key",
          identity: `key:${apiKey.name}`,
          activeWorkspaceSlug: apiKey.workspaceSlug,
          apiKeyWorkspaceSlug: apiKey.workspaceSlug,
          apiKeyScopes: apiKey.scopes,
          isPlatformAdmin: apiKey.workspaceSlug === null,
        };
      }
      return { authenticated: false, kind: "none", reason: "Invalid or revoked API key" };
    }

    if (!env.REELCRAFT_API_TOKEN) {
      return { authenticated: false, kind: "none", reason: "REELCRAFT_API_TOKEN not configured" };
    }
    const ok = await timingSafeEqualStrings(provided, env.REELCRAFT_API_TOKEN);
    if (ok) {
      return { authenticated: true, kind: "bearer", identity: "service-token", isPlatformAdmin: true };
    }
    return { authenticated: false, kind: "none", reason: "Invalid bearer token" };
  }

  // 2. Standalone D1 Session Cookie (`rc_session`)
  if (authModes.has("standalone") && env.REELCRAFT_DB) {
    const resolved = await resolveSessionFromRequest(request, env);
    if (resolved) {
      const activeMember = resolved.memberships.find(
        (m) => m.workspace_slug === resolved.activeWorkspaceSlug,
      );
      const isPlatformAdmin = Boolean(resolved.user.is_platform_admin);
      const capabilities: StudioCapabilities = isPlatformAdmin || activeMember?.role === "owner"
        ? {
            useStudio: true,
            manageMediaLibrary: true,
            overrideCloudGpu: true,
            approveMedia: true,
          }
        : {
            useStudio: Boolean(activeMember?.can_use_studio),
            manageMediaLibrary: Boolean(activeMember?.can_manage_media_library),
            overrideCloudGpu: Boolean(activeMember?.can_override_cloud_gpu),
            approveMedia: Boolean(activeMember?.can_approve_media),
          };
      return {
        authenticated: true,
        kind: "session",
        sessionId: resolved.sessionId,
        identity: resolved.user.email,
        userId: resolved.user.user_id,
        displayName: resolved.user.display_name,
        activeWorkspaceSlug: resolved.activeWorkspaceSlug,
        isPlatformAdmin,
        requires2fa: resolved.requires2fa,
        totpEnabled: Boolean(resolved.user.totp_enabled),
        capabilities,
        memberships: resolved.memberships,
      };
    }
  }

  // 3. Optional Cloudflare Access Zero Trust JWT verification (header OR HttpOnly CF_Authorization cookie)
  const accessJwt =
    request.headers.get("Cf-Access-Jwt-Assertion")?.trim() ||
    extractCookieValue(request.headers.get("Cookie"), "CF_Authorization");
  if (accessJwt) {
    if (!env.CF_ACCESS_TEAM_DOMAIN || !env.CF_ACCESS_AUD) {
      return {
        authenticated: false,
        kind: "none",
        reason: "CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must be configured to verify Access JWT",
      };
    }
    try {
      const checked = await verifyCloudflareAccessJwt(
        accessJwt,
        env.CF_ACCESS_TEAM_DOMAIN,
        env.CF_ACCESS_AUD,
        env.ALLOWED_ACCESS_DOMAIN,
        undefined,
        env.ALLOWED_ACCESS_EMAILS,
      );
      if (checked.valid) {
        return { authenticated: true, kind: "cf-access", identity: checked.email, isPlatformAdmin: true };
      }
      return { authenticated: false, kind: "none", reason: checked.reason };
    } catch (err) {
      return {
        authenticated: false,
        kind: "none",
        reason: err instanceof Error ? err.message : "Access JWT verification error",
      };
    }
  }

  // 4. Explicit local dev bypass (NEVER enabled in production wrangler vars)
  if (env.ALLOW_DEV_NO_AUTH === "true") {
    return { authenticated: true, kind: "dev-bypass", identity: "local-dev", isPlatformAdmin: true };
  }

  return {
    authenticated: false,
    kind: "none",
    reason: "Authentication required",
  };
}
