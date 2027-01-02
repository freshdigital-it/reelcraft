import type { CloudEnv } from "../env.js";
import {
  extractCookieValue,
  resolveSessionFromRequest,
  verifyWorkspaceApiKey,
} from "../standalone-auth.js";
import {
  RUN_TOKEN_PREFIX,
  base64UrlDecodeBytes,
  getEnabledAuthModes,
  signHmacBase64Url,
  timingSafeEqualStrings,
  verifyTrustedProxyHeaders,
  type AuthContext,
  type StudioCapabilities,
} from "./headers.js";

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
  const resp = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(15_000),
  });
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
