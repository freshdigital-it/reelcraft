import type { AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import {
  buildOtpAuthUri,
  buildSessionCookie,
  clearAuthRateLimit,
  createGoogleOAuthStartUrl,
  createUserSession,
  decryptTotpSecret,
  encryptTotpSecret,
  exchangeGoogleOAuthCallback,
  generateRecoveryCodes,
  generateTotpSecret,
  isAuthRateLimited,
  recordAuthFailure,
  sanitizeRelativeRedirect,
  sha256Hex,
  verifyTotpCode,
  type UserRow,
} from "../standalone-auth.js";
import {
  allocateUniqueWorkspaceSlug,
  createNewWorkspaceForUser,
  json,
} from "./session.js";

/**
 * Handles Google OAuth 2.0 PKCE start and callback routes.
 */
export async function handleOAuthCallbackRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  origin: string,
): Promise<Response | null> {
  // --- Google OAuth 2.0 Start ---
  if (request.method === "GET" && normalizedPath === "/api/auth/google/start") {
    if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
      return json({ error: "Google OAuth is not configured on this deployment" }, 501);
    }
    const url = new URL(request.url);
    const redirectTo = sanitizeRelativeRedirect(url.searchParams.get("next"));
    const { authUrl } = await createGoogleOAuthStartUrl(env, origin, redirectTo);
    return Response.redirect(authUrl, 302);
  }

  // --- Google OAuth 2.0 Callback ---
  if (request.method === "GET" && normalizedPath === "/api/auth/google/callback") {
    const url = new URL(request.url);
    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    if (!code || !state) {
      return json({ error: "Missing code or state parameter" }, 400);
    }
    try {
      const { user, redirectTo, activeWorkspaceSlug } = await exchangeGoogleOAuthCallback(
        env,
        origin,
        code,
        state,
      );
      let wsSlug = activeWorkspaceSlug;
      if (!wsSlug) {
        wsSlug = await allocateUniqueWorkspaceSlug(env, `${user.display_name}-studio`);
        await createNewWorkspaceForUser(env, {
          slug: wsSlug,
          name: `${user.display_name} Studio`,
          userId: user.user_id,
        });
      }
      const requires2fa = Boolean(user.totp_enabled);
      const session = await createUserSession(env, {
        userId: user.user_id,
        activeWorkspaceSlug: wsSlug,
        totpVerified: !requires2fa,
      });
      const safePath = sanitizeRelativeRedirect(redirectTo);
      const dest = `${origin.replace(/\/+$/, "")}${safePath}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: dest,
          "Set-Cookie": buildSessionCookie(session.rawToken, request.url),
        },
      });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Google OAuth callback failed" }, 400);
    }
  }

  return null;
}

/**
 * Handles pending 2FA verification (allowed before totp_verified = 1).
 */
export async function handleTwoFactorVerify(
  request: Request,
  env: CloudEnv,
  auth: AuthContext,
): Promise<Response> {
  if (!auth.userId || !auth.sessionId) {
    return json({ error: "Standalone session authentication required" }, 401);
  }
  const rateKey = `2fa:${auth.userId}`;
  if (await isAuthRateLimited(env, rateKey)) {
    return json({ error: "Too many failed 2FA attempts. Try again later." }, 429);
  }
  const body = (await request.json().catch(() => ({}))) as { code?: string };
  const code = (body.code ?? "").trim();
  if (!code) return json({ error: "Verification code is required" }, 400);

  const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
    .bind(auth.userId)
    .first<UserRow>();
  if (!user || !user.totp_enabled || !user.totp_secret_enc) {
    return json({ error: "2FA is not enabled for this account" }, 400);
  }

  const secret = await decryptTotpSecret(user.totp_secret_enc, env);
  const totpCheck = await verifyTotpCode(secret, code, Date.now(), 1, user.last_totp_step);
  let verified = totpCheck.valid;
  let matchedStep = totpCheck.matchedStep ?? null;

  // Fallback: single-use recovery code
  if (!verified) {
    const recoveryHashes: string[] = JSON.parse(user.totp_recovery_hashes_json || "[]");
    const providedHash = await sha256Hex(code.toUpperCase());
    const matchIdx = recoveryHashes.indexOf(providedHash);
    if (matchIdx !== -1) {
      verified = true;
      recoveryHashes.splice(matchIdx, 1);
      await env.REELCRAFT_DB.prepare(
        `UPDATE users SET totp_recovery_hashes_json = ?, updated_at = ? WHERE user_id = ?`,
      )
        .bind(JSON.stringify(recoveryHashes), new Date().toISOString(), user.user_id)
        .run();
    }
  }

  if (!verified) {
    await recordAuthFailure(env, rateKey);
    return json({ error: "Invalid 2FA or recovery code" }, 401);
  }
  await clearAuthRateLimit(env, rateKey);

  const now = new Date().toISOString();
  if (matchedStep !== null) {
    await env.REELCRAFT_DB.prepare(
      `UPDATE users SET last_totp_step = ?, updated_at = ? WHERE user_id = ?`,
    )
      .bind(matchedStep, now, user.user_id)
      .run();
  }
  await env.REELCRAFT_DB.prepare(
    `UPDATE user_sessions SET totp_verified = 1, last_seen_at = ? WHERE session_id = ?`,
  )
    .bind(now, auth.sessionId)
    .run();

  return json({ ok: true, totpVerified: true });
}

/**
 * Handles 2FA setup, enable, and disable routes (requires verified session).
 */
export async function handleTwoFactorManageRoutes(
  request: Request,
  env: CloudEnv,
  normalizedPath: string,
  auth: AuthContext,
): Promise<Response | null> {
  if (!auth.userId || !auth.sessionId) {
    return json({ error: "Standalone session authentication required" }, 401);
  }

  // --- 2FA Setup (writes ONLY to pending columns; refuses if 2FA already active) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/setup") {
    const user = await env.REELCRAFT_DB.prepare(`SELECT totp_enabled FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<{ totp_enabled: number }>();
    if (user?.totp_enabled) {
      return json({ error: "Disable existing 2FA before configuring a new authenticator" }, 409);
    }

    const secret = generateTotpSecret();
    const recovery = await generateRecoveryCodes(8);
    let encSecret: string;
    try {
      encSecret = await encryptTotpSecret(secret, env);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "2FA encryption key not configured" }, 503);
    }
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_pending_secret_enc = ?, totp_pending_recovery_hashes_json = ?, updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(encSecret, JSON.stringify(recovery.hashes), now, auth.userId)
      .run();

    const otpauthUri = buildOtpAuthUri({
      issuer: "ReelCraft Studio",
      email: auth.identity || auth.userId,
      secret,
    });
    return json({
      ok: true,
      secret,
      otpauthUri,
      recoveryCodes: recovery.plain,
    });
  }

  // --- 2FA Enable (verifies first TOTP code against pending secret, then promotes to active) ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/enable") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body.code ?? "").trim();
    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<UserRow>();
    if (!user || !user.totp_pending_secret_enc) {
      return json({ error: "Run /api/auth/2fa/setup first" }, 400);
    }
    if (user.totp_enabled) {
      return json({ error: "2FA is already enabled" }, 409);
    }
    const secret = await decryptTotpSecret(user.totp_pending_secret_enc, env);
    const check = await verifyTotpCode(secret, code);
    if (!check.valid) {
      return json({ error: "Invalid 6-digit TOTP code" }, 400);
    }
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_enabled = 1,
           totp_secret_enc = totp_pending_secret_enc,
           totp_recovery_hashes_json = totp_pending_recovery_hashes_json,
           totp_pending_secret_enc = NULL,
           totp_pending_recovery_hashes_json = '[]',
           last_totp_step = ?,
           updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(check.matchedStep ?? null, now, auth.userId)
      .run();
    await env.REELCRAFT_DB.prepare(
      `UPDATE user_sessions SET totp_verified = 1, last_seen_at = ? WHERE session_id = ?`,
    )
      .bind(now, auth.sessionId)
      .run();
    return json({ ok: true, totpEnabled: true });
  }

  // --- 2FA Disable ---
  if (request.method === "POST" && normalizedPath === "/api/auth/2fa/disable") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body.code ?? "").trim();
    const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(auth.userId)
      .first<UserRow>();
    if (!user || !user.totp_enabled || !user.totp_secret_enc) {
      return json({ error: "2FA is not currently enabled" }, 400);
    }
    const secret = await decryptTotpSecret(user.totp_secret_enc, env);
    const check = await verifyTotpCode(secret, code, Date.now(), 1, user.last_totp_step);
    if (!check.valid) {
      return json({ error: "Invalid 6-digit TOTP code" }, 401);
    }
    await env.REELCRAFT_DB.prepare(
      `UPDATE users
       SET totp_enabled = 0,
           totp_secret_enc = NULL,
           totp_recovery_hashes_json = '[]',
           totp_pending_secret_enc = NULL,
           totp_pending_recovery_hashes_json = '[]',
           last_totp_step = NULL,
           updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(new Date().toISOString(), auth.userId)
      .run();
    return json({ ok: true, totpEnabled: false });
  }

  return null;
}
