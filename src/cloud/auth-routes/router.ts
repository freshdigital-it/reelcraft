import {
  authenticateRequest,
  getEnabledAuthModes,
  verifyCsrfForCookieMutation,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  handleOAuthCallbackRoutes,
  handleTwoFactorManageRoutes,
  handleTwoFactorVerify,
} from "./callback.js";
import { handlePublicLoginRoutes } from "./login.js";
import { handleSessionResourceRoutes, json } from "./session.js";

/**
 * Handles `/api/auth/*` (and `/api/v1/auth/*`) routes for standalone authentication:
 * Email/Password, Google OAuth 2.0 PKCE, RFC 6238 TOTP 2FA, workspaces, and API keys.
 * Returns null if pathname is not an auth route.
 */
export async function handleAuthRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  origin: string,
): Promise<Response | null> {
  if (!normalizedPath.startsWith("/api/auth/")) return null;

  const modes = getEnabledAuthModes(env);
  if (!modes.has("standalone")) {
    return json({ error: "Standalone auth is disabled on this deployment" }, 403);
  }

  const publicRes = await handlePublicLoginRoutes(request, env, normalizedPath, origin, modes);
  if (publicRes) return publicRes;

  const oauthRes = await handleOAuthCallbackRoutes(request, env, normalizedPath, origin);
  if (oauthRes) return oauthRes;

  // --- Authenticated Standalone Session Routes below ---
  const auth: AuthContext = await authenticateRequest(request, env);
  if (!auth.authenticated || auth.kind !== "session" || !auth.userId || !auth.sessionId) {
    return json({ error: "Standalone session authentication required" }, 401);
  }

  // Enforce CSRF on all state-changing standalone session auth routes
  const csrf = verifyCsrfForCookieMutation(request, origin);
  if (!csrf.valid) {
    return json({ error: "CSRF validation failed", reason: csrf.reason }, 403);
  }

  // --- Verify Pending 2FA Session ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/verify") {
    return handleTwoFactorVerify(request, env, auth);
  }

  // All routes below require a fully 2FA-verified session
  if (auth.requires2fa) {
    return json({ error: "2FA verification required", requires2fa: true }, 403);
  }

  const tfaRes = await handleTwoFactorManageRoutes(request, env, normalizedPath, auth);
  if (tfaRes) return tfaRes;

  return handleSessionResourceRoutes(request, env, normalizedPath, auth);
}
