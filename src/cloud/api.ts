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
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return jsonResponse({ error: "Malformed URL path encoding" }, 400);
  }
  if (pathname.startsWith("/api/v1/")) {
    pathname = `/api/${pathname.slice("/api/v1/".length)}`;
  }
  const origin = (env.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, "");

  // Minimal public health & contract handshake (no secrets or private infra metadata leaked)
  if (pathname === "/api/health") {
    const modes = [...getEnabledAuthModes(env)];
    return jsonResponse({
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
    });
  }

  // Standalone Auth Routes (/api/auth/* and /api/v1/auth/*)
  if (pathname.startsWith("/api/auth/")) {
    const authResp = await handleAuthRoutes(request, env, pathname, origin);
    if (authResp) return authResp;
  }

  const auth = await authenticateRequest(request, env);
  if (!auth.authenticated) {
    return jsonResponse({ error: "Unauthorized", reason: auth.reason }, 401);
  }

  // Enforce server-side CSRF validation on all state-changing cookie-authenticated requests
  if (isCookieAuthenticated(request, auth)) {
    const csrf = verifyCsrfForCookieMutation(request, origin);
    if (!csrf.valid) {
      return jsonResponse({ error: "CSRF validation failed", reason: csrf.reason }, 403);
    }
  }

  // Caller Identity & RBAC Capabilities (returns requires2fa flag before gating)
  if (request.method === "GET" && pathname === "/api/me") {
    const superAdmin = isInternalSuperAdmin(auth);
    const activeSlug = auth.activeWorkspaceSlug ?? null;
    return jsonResponse({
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
    });
  }

  // Fail-closed: sessions with 2FA enabled must verify TOTP before accessing any studio API
  if (auth.requires2fa) {
    return jsonResponse({ error: "2FA verification required", requires2fa: true }, 403);
  }

  // Modular v4 Studio routes (VO/3D Gates, Pronunciation Lexicon, Blender Presets)
  const domainResp = await handleStudioDomainRoutes(request, env, pathname, url, auth);
  if (domainResp) return domainResp;

  // Domain route modules
  const clientResp = await handleClientRoutes(request, env, pathname, url, auth, origin);
  if (clientResp) return clientResp;

  const insightsResp = await handleInsightsRoutes(request, env, pathname, url, auth);
  if (insightsResp) return insightsResp;

  const jobResp = await handleJobRoutes(request, env, pathname, url, auth, origin);
  if (jobResp) return jobResp;

  const runnerResp = await handleRunnerRoutes(request, env, pathname, url, auth);
  if (runnerResp) return runnerResp;

  const mediaResp = await handleMediaRoutes(request, env, pathname, url, auth, origin);
  if (mediaResp) return mediaResp;

  // R2 Media & Job Artifact Streaming (tenant-verified, no double decodeURIComponent!)
  if (request.method === "GET" && pathname.startsWith("/media/")) {
    const r2Key = pathname.slice("/media/".length);
    if (!hasApiKeyReadScope(auth, "media") || !(await canAccessR2Key(env, auth, r2Key))) {
      return forbiddenResponse("Media key tenant access denied");
    }
    return serveR2WithRange(request, env, r2Key);
  }
  if (request.method === "GET" && pathname.startsWith("/jobs/")) {
    const r2Key = `jobs/${pathname.slice("/jobs/".length)}`;
    if (!(await canAccessR2Key(env, auth, r2Key))) {
      return forbiddenResponse("Job media tenant access denied");
    }
    return serveR2WithRange(request, env, r2Key);
  }

  return jsonResponse({ error: "API endpoint not found" }, 404);
}
