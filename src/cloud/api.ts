import {
  STUDIO_CONTRACT_VERSION,
  authenticateRequest,
  getEnabledAuthModes,
  hasApiKeyReadScope,
  hasCapability,
  isCookieAuthenticated,
  isInternalSuperAdmin,
  verifyCsrfForCookieMutation,
} from "./auth.js";
import { handleAuthRoutes } from "./auth-routes.js";
import type { CloudEnv } from "./env.js";
import { applySecurityHeaders } from "./security-headers.js";
import {
  canAccessR2Key,
  forbiddenResponse,
  handleClientRoutes,
  handleInsightsRoutes,
  handleJobRoutes,
  handleMediaRoutes,
  handleRunnerRoutes,
  handleStudioDomainRoutes,
  jsonResponse,
  serveR2WithRange,
} from "./routes/index.js";

export { validateStockDownloadUrl } from "./routes/media.js";

export async function handleApiRequest(
  request: Request,
  env: CloudEnv,
  _ctx: ExecutionContext,
): Promise<Response> {
  const startedAt = Date.now();
  const requestId = request.headers.get("X-Request-Id")?.trim() || `req_${crypto.randomUUID()}`;
  const noindex = env.STAGING_NOINDEX === "true";
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return applySecurityHeaders(jsonResponse({ error: "Malformed URL path encoding" }, 400), {
      isPrivate: true,
      noindex,
    });
  }
  if (pathname.startsWith("/api/v1/")) {
    pathname = `/api/${pathname.slice("/api/v1/".length)}`;
  }

  let tenantId: string | null = null;
  const finalize = (resp: Response, isPrivate = true): Response => {
    const secured = applySecurityHeaders(resp, { isPrivate, noindex });
    secured.headers.set("X-Request-Id", requestId);
    console.log(
      JSON.stringify({
        event: "http.access",
        ts: new Date().toISOString(),
        request_id: requestId,
        method: request.method,
        route: pathname,
        tenant_id: tenantId,
        status: secured.status,
        latency_ms: Date.now() - startedAt,
      }),
    );
    return secured;
  };

  const origin = (env.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, "");

  // Minimal public health & contract handshake (no secrets or private infra metadata leaked)
  if (pathname === "/api/health") {
    const modes = [...getEnabledAuthModes(env)];
    return finalize(
      jsonResponse({
        ok: true,
        service: "reelcraft",
        contractVersion: STUDIO_CONTRACT_VERSION,
        appVersion: "1.0.0",
        authModes: modes,
        features: {
          standaloneAuth: modes.includes("standalone"),
          trustedProxy: modes.includes("trusted_proxy") && Boolean(env.STUDIO_PROXY_SECRET),
          googleOAuth: Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET),
          totp2fa: true,
        },
      }),
      false,
    );
  }

  // Standalone Auth Routes (/api/auth/* and /api/v1/auth/*)
  if (pathname.startsWith("/api/auth/")) {
    const authResp = await handleAuthRoutes(request, env, pathname, origin);
    if (authResp) return finalize(authResp, true);
  }

  const auth = await authenticateRequest(request, env);
  if (!auth.authenticated) {
    return finalize(jsonResponse({ error: "Unauthorized", reason: auth.reason }, 401), true);
  }
  tenantId = auth.activeWorkspaceSlug ?? null;

  // Protected Deep Health Check (OPS-LOG-02: checks D1 connectivity)
  if (request.method === "GET" && pathname === "/api/health/deep") {
    if (!isInternalSuperAdmin(auth)) {
      return finalize(forbiddenResponse("Super-admin privilege required for deep health check"), true);
    }
    const dbStart = Date.now();
    try {
      const ping = await env.REELCRAFT_DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return finalize(
        jsonResponse({
          ok: ping?.ok === 1,
          service: "reelcraft",
          checks: {
            d1: { ok: ping?.ok === 1, latencyMs: Date.now() - dbStart },
          },
          timestamp: new Date().toISOString(),
        }),
        true,
      );
    } catch (err) {
      return finalize(
        jsonResponse(
          {
            ok: false,
            service: "reelcraft",
            checks: {
              d1: {
                ok: false,
                latencyMs: Date.now() - dbStart,
                error: err instanceof Error ? err.message : String(err),
              },
            },
            timestamp: new Date().toISOString(),
          },
          503,
        ),
        true,
      );
    }
  }

  // Enforce server-side CSRF validation on all state-changing cookie-authenticated requests
  if (isCookieAuthenticated(request, auth)) {
    const csrf = verifyCsrfForCookieMutation(request, origin);
    if (!csrf.valid) {
      return finalize(jsonResponse({ error: "CSRF validation failed", reason: csrf.reason }, 403), true);
    }
  }

  // Caller Identity & RBAC Capabilities (returns requires2fa flag before gating)
  if (request.method === "GET" && pathname === "/api/me") {
    const superAdmin = isInternalSuperAdmin(auth);
    const activeSlug = auth.activeWorkspaceSlug ?? null;
    return finalize(
      jsonResponse({
        authenticated: true,
        kind: auth.kind,
        identity: auth.identity ?? "unknown",
        userId: auth.userId ?? null,
        displayName: auth.displayName ?? null,
        tenantSlug: activeSlug,
        workspaceSlug: activeSlug,
        isSuperAdmin: superAdmin,
        isPlatformAdmin: superAdmin,
        requires2fa: Boolean(auth.requires2fa),
        totpEnabled: Boolean(auth.totpEnabled),
        workspaces: (auth.memberships ?? []).map((m) => ({
          slug: m.workspace_slug,
          role: m.role,
        })),
        capabilities: {
          canUseReelcraftStudio: hasCapability(auth, "canUseReelcraftStudio"),
          canManageMediaLibrary: hasCapability(auth, "canManageMediaLibrary"),
          canOverrideCloudGpu: hasCapability(auth, "canOverrideCloudGpu"),
          canApproveMedia: hasCapability(auth, "canApproveMedia"),
        },
      }),
      true,
    );
  }

  // Fail-closed: sessions with 2FA enabled must verify TOTP before accessing any studio API
  if (auth.requires2fa) {
    return finalize(jsonResponse({ error: "2FA verification required", requires2fa: true }, 403), true);
  }

  // Modular v4 Studio routes (VO/3D Gates, Gate Artifacts, Pronunciation Lexicon, Blender Presets)
  const domainResp = await handleStudioDomainRoutes(request, env, pathname, url, auth, origin);
  if (domainResp) return finalize(domainResp, true);

  // Domain route modules
  const clientResp = await handleClientRoutes(request, env, pathname, url, auth, origin);
  if (clientResp) return finalize(clientResp, true);

  const insightsResp = await handleInsightsRoutes(request, env, pathname, url, auth);
  if (insightsResp) return finalize(insightsResp, true);

  const jobResp = await handleJobRoutes(request, env, pathname, url, auth, origin);
  if (jobResp) return finalize(jobResp, true);

  const runnerResp = await handleRunnerRoutes(request, env, pathname, url, auth);
  if (runnerResp) return finalize(runnerResp, true);

  const mediaResp = await handleMediaRoutes(request, env, pathname, url, auth, origin);
  if (mediaResp) return finalize(mediaResp, true);

  // R2 Media & Job Artifact Streaming (tenant-verified, no double decodeURIComponent!)
  if (request.method === "GET" && pathname.startsWith("/media/")) {
    const r2Key = pathname.slice("/media/".length);
    if (!hasApiKeyReadScope(auth, "media") || !(await canAccessR2Key(env, auth, r2Key))) {
      return finalize(forbiddenResponse("Media key tenant access denied"), true);
    }
    return finalize(await serveR2WithRange(request, env, r2Key), true);
  }
  if (request.method === "GET" && pathname.startsWith("/jobs/")) {
    const r2Key = `jobs/${pathname.slice("/jobs/".length)}`;
    if (!(await canAccessR2Key(env, auth, r2Key))) {
      return finalize(forbiddenResponse("Job media tenant access denied"), true);
    }
    return finalize(await serveR2WithRange(request, env, r2Key), true);
  }

  return finalize(jsonResponse({ error: "API endpoint not found" }, 404), true);
}
