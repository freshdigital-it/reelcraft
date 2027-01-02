import type { CloudEnv } from "../env.js";
import type { UserRow } from "./store.js";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SEC,
  base64UrlEncode,
  randomTokenHex,
  sha256Hex,
} from "./tokens.js";

// --- Redirect Sanitization ---

export function sanitizeRelativeRedirect(raw?: string | null): string {
  const s = (raw ?? "/").trim();
  if (
    !s.startsWith("/") ||
    s.startsWith("//") ||
    s.startsWith("/\\") ||
    /[\r\n\0]/.test(s) ||
    s.length > 512
  ) {
    return "/";
  }
  return s;
}

// --- Cookie Builder ---

export function buildSessionCookie(token: string, requestUrl: string, clear = false): string {
  const isHttps = requestUrl.startsWith("https://");
  const attrs = [
    `${SESSION_COOKIE_NAME}=${clear ? "" : token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    clear ? "Max-Age=0" : `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

// --- Google OAuth 2.0 + PKCE ---

export async function createGoogleOAuthStartUrl(
  env: CloudEnv,
  origin: string,
  redirectTo = "/",
): Promise<{ authUrl: string; state: string }> {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) {
    throw new Error("GOOGLE_OAUTH_CLIENT_ID is not configured");
  }
  const state = randomTokenHex(24);
  const codeVerifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challengeBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  const codeChallenge = base64UrlEncode(new Uint8Array(challengeBuf));
  const stateHash = await sha256Hex(state);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

  const safeRedirect = sanitizeRelativeRedirect(redirectTo);
  await env.REELCRAFT_DB.prepare(
    `INSERT INTO oauth_states (state_hash, code_verifier, redirect_to, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(stateHash, codeVerifier, safeRedirect, expiresAt, now)
    .run();

  const callbackUri = env.GOOGLE_OAUTH_REDIRECT_URI || `${origin.replace(/\/+$/, "")}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    redirect_uri: callbackUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });

  return {
    authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    state,
  };
}

export async function exchangeGoogleOAuthCallback(
  env: CloudEnv,
  origin: string,
  code: string,
  state: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ user: UserRow; redirectTo: string; activeWorkspaceSlug: string | null }> {
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
    throw new Error("Google OAuth client credentials are not configured");
  }
  const stateHash = await sha256Hex(state);
  const stateRow = await env.REELCRAFT_DB.prepare(
    `SELECT code_verifier, redirect_to, expires_at FROM oauth_states WHERE state_hash = ?`,
  )
    .bind(stateHash)
    .first<{ code_verifier: string; redirect_to: string; expires_at: string }>();

  await env.REELCRAFT_DB.prepare(`DELETE FROM oauth_states WHERE state_hash = ?`).bind(stateHash).run();

  if (!stateRow || stateRow.expires_at <= new Date().toISOString()) {
    throw new Error("OAuth state invalid or expired");
  }

  const callbackUri = env.GOOGLE_OAUTH_REDIRECT_URI || `${origin.replace(/\/+$/, "")}/api/auth/google/callback`;
  const tokenResp = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      code,
      code_verifier: stateRow.code_verifier,
      grant_type: "authorization_code",
      redirect_uri: callbackUri,
    }),
  });
  if (!tokenResp.ok) {
    throw new Error(`Google token exchange failed (${tokenResp.status})`);
  }
  const tokenJson = (await tokenResp.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error("Google token response missing access_token");
  }

  const userInfoResp = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!userInfoResp.ok) {
    throw new Error(`Google userinfo fetch failed (${userInfoResp.status})`);
  }
  const profile = (await userInfoResp.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!profile.sub || !profile.email || profile.email_verified !== true) {
    throw new Error("Google account missing verified email");
  }

  const normalizedEmail = profile.email.trim().toLowerCase();
  const displayName = (profile.name || normalizedEmail.split("@")[0] || "User").trim();
  const now = new Date().toISOString();

  // Check existing OAuth identity
  const existingOauth = await env.REELCRAFT_DB.prepare(
    `SELECT user_id FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?`,
  )
    .bind(profile.sub)
    .first<{ user_id: string }>();

  let user: UserRow | null = null;
  if (existingOauth) {
    user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(existingOauth.user_id)
      .first<UserRow>();
  }

  if (!user) {
    // Prevent pre-account takeover: do NOT silently link an unverified password account to Google OAuth
    const existingByEmail = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE email = ?`)
      .bind(normalizedEmail)
      .first<UserRow>();
    if (existingByEmail) {
      throw new Error(
        "An account with this email already exists. Sign in with your password instead.",
      );
    }

    if (env.ALLOW_PUBLIC_SIGNUP === "false") {
      throw new Error("Public registration is disabled on this deployment");
    }
    const userId = `usr_${crypto.randomUUID()}`;
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO users (
        user_id, email, display_name, password_hash, password_salt, is_platform_admin, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, NULL, 0, ?, ?)`,
    )
      .bind(userId, normalizedEmail, displayName, now, now)
      .run();
    user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
      .bind(userId)
      .first<UserRow>();
  }

  if (!user) throw new Error("Failed to create or load user");

  await env.REELCRAFT_DB.prepare(
    `INSERT OR IGNORE INTO oauth_identities (provider, provider_user_id, user_id, email, created_at)
     VALUES ('google', ?, ?, ?, ?)`,
  )
    .bind(profile.sub, user.user_id, normalizedEmail, now)
    .run();

  const membership = await env.REELCRAFT_DB.prepare(
    `SELECT workspace_slug FROM workspace_members WHERE user_id = ? ORDER BY created_at ASC LIMIT 1`,
  )
    .bind(user.user_id)
    .first<{ workspace_slug: string }>();

  return {
    user,
    redirectTo: sanitizeRelativeRedirect(stateRow.redirect_to),
    activeWorkspaceSlug: membership?.workspace_slug ?? null,
  };
}
