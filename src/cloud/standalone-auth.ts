import type { CloudEnv } from "./env.js";

export const SESSION_COOKIE_NAME = "rc_session";
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const PBKDF2_ITERATIONS = 100_000;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface UserRow {
  user_id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  password_salt: string | null;
  is_platform_admin: number;
  totp_enabled: number;
  totp_secret_enc: string | null;
  totp_recovery_hashes_json: string;
  totp_pending_secret_enc: string | null;
  totp_pending_recovery_hashes_json: string;
  last_totp_step: number | null;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceMemberRow {
  workspace_slug: string;
  user_id: string;
  role: string;
  can_use_studio: number;
  can_manage_media_library: number;
  can_override_cloud_gpu: number;
  can_approve_media: number;
  created_at: string;
}

export interface SessionResolution {
  sessionId: string;
  user: UserRow;
  activeWorkspaceSlug: string | null;
  totpVerified: boolean;
  requires2fa: boolean;
  memberships: WorkspaceMemberRow[];
}

export interface ApiKeyResolution {
  keyId: string;
  workspaceSlug: string | null;
  name: string;
  scopes: string[];
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(a)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

// --- Password Hashing (PBKDF2-SHA256) ---

export async function hashPassword(password: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return { hash: bytesToHex(new Uint8Array(derived)), salt: bytesToHex(salt) };
}

export async function verifyPassword(password: string, expectedHash: string, saltHex: string): Promise<boolean> {
  const computed = await hashPassword(password, saltHex);
  return constantTimeEqual(computed.hash, expectedHash);
}

// --- TOTP Secret Encryption at Rest (AES-GCM; requires dedicated TOTP_ENCRYPTION_KEY, fail-closed) ---

async function deriveAesKey(rawSecret: string, domain = "rc-totp"): Promise<CryptoKey> {
  const keyBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${domain}:${rawSecret}`));
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function resolveIntegrationEncryptionKey(env: CloudEnv): string {
  const keySource =
    env.INTEGRATION_ENCRYPTION_KEY?.trim() || env.TOTP_ENCRYPTION_KEY?.trim() || "";
  if (keySource.length >= 16) return keySource;
  if (env.ALLOW_DEV_NO_AUTH === "true") {
    return "reelcraft-dev-only-integration-key-32b";
  }
  throw new Error(
    "INTEGRATION_ENCRYPTION_KEY (or TOTP_ENCRYPTION_KEY, min 16 chars) must be configured to encrypt integration secrets",
  );
}

export async function encryptIntegrationSecret(secret: string, env: CloudEnv): Promise<string> {
  const keySource = resolveIntegrationEncryptionKey(env);
  const aesKey = await deriveAesKey(keySource, "rc-integration-secret");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    new TextEncoder().encode(secret),
  );
  return `aesgcm:${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

export async function decryptIntegrationSecret(stored: string, env: CloudEnv): Promise<string> {
  if (!stored.startsWith("aesgcm:")) {
    // Legacy plaintext fallback for rows created prior to encryption enforcement
    return stored;
  }
  const keySource = resolveIntegrationEncryptionKey(env);
  const [ivB64, ctB64] = stored.slice("aesgcm:".length).split(".");
  if (!ivB64 || !ctB64) {
    throw new Error("Malformed encrypted integration secret");
  }
  const aesKey = await deriveAesKey(keySource, "rc-integration-secret");
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivB64) as BufferSource },
    aesKey,
    base64UrlDecode(ctB64) as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

export async function encryptTotpSecret(secret: string, env: CloudEnv): Promise<string> {
  const keySource = env.TOTP_ENCRYPTION_KEY?.trim();
  if (!keySource || keySource.length < 16) {
    throw new Error("TOTP_ENCRYPTION_KEY (min 16 chars) must be configured before enabling 2FA");
  }
  const aesKey = await deriveAesKey(keySource);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    new TextEncoder().encode(secret),
  );
  return `aesgcm:${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

export async function decryptTotpSecret(stored: string, env: CloudEnv): Promise<string> {
  if (!stored.startsWith("aesgcm:")) {
    throw new Error("Unsupported or unencrypted TOTP secret format");
  }
  const keySource = env.TOTP_ENCRYPTION_KEY?.trim();
  if (!keySource || keySource.length < 16) {
    throw new Error("TOTP_ENCRYPTION_KEY must be configured to decrypt TOTP secret");
  }
  const [ivB64, ctB64] = stored.slice("aesgcm:".length).split(".");
  if (!ivB64 || !ctB64) {
    throw new Error("Malformed encrypted TOTP secret");
  }
  const aesKey = await deriveAesKey(keySource);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivB64) as BufferSource },
    aesKey,
    base64UrlDecode(ctB64) as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

// --- RFC 6238 TOTP (Web Crypto HMAC-SHA1) ---

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str: string): Uint8Array {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return base32Encode(bytes);
}

export function buildOtpAuthUri(params: { issuer: string; email: string; secret: string }): string {
  const label = encodeURIComponent(`${params.issuer}:${params.email}`);
  const issuer = encodeURIComponent(params.issuer);
  return `otpauth://totp/${label}?secret=${params.secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export async function generateTotpCode(secretBase32: string, timestampMs = Date.now()): Promise<string> {
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBytes = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const keyBytes = base32Decode(secretBase32);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counterBytes));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCode(
  secretBase32: string,
  code: string,
  timestampMs = Date.now(),
  windowSteps = 1,
  lastUsedStep?: number | null,
): Promise<{ valid: boolean; matchedStep?: number }> {
  const normalized = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return { valid: false };
  const baseStep = Math.floor(timestampMs / 1000 / 30);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = baseStep + delta;
    const expected = await generateTotpCode(secretBase32, candidateStep * 30_000);
    if (await constantTimeEqual(normalized, expected)) {
      if (typeof lastUsedStep === "number" && candidateStep <= lastUsedStep) {
        return { valid: false };
      }
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false };
}

// --- Redirect Sanitization & Auth Rate Limiting ---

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

const AUTH_RATE_LIMIT_MAX_FAILS = 10;
const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60_000;

export async function isAuthRateLimited(env: CloudEnv, bucketKey: string): Promise<boolean> {
  try {
    const row = await env.REELCRAFT_DB.prepare(
      `SELECT fail_count, window_start_ms FROM auth_rate_limits WHERE bucket_key = ?`,
    )
      .bind(bucketKey)
      .first<{ fail_count: number; window_start_ms: number }>();
    if (!row) return false;
    if (Date.now() - row.window_start_ms > AUTH_RATE_LIMIT_WINDOW_MS) {
      return false;
    }
    return row.fail_count >= AUTH_RATE_LIMIT_MAX_FAILS;
  } catch {
    return false;
  }
}

export async function recordAuthFailure(env: CloudEnv, bucketKey: string): Promise<void> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  try {
    const row = await env.REELCRAFT_DB.prepare(
      `SELECT fail_count, window_start_ms FROM auth_rate_limits WHERE bucket_key = ?`,
    )
      .bind(bucketKey)
      .first<{ fail_count: number; window_start_ms: number }>();
    const expired = !row || nowMs - row.window_start_ms > AUTH_RATE_LIMIT_WINDOW_MS;
    const nextCount = expired ? 1 : row.fail_count + 1;
    const nextWindow = expired ? nowMs : row.window_start_ms;
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO auth_rate_limits (bucket_key, fail_count, window_start_ms, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         fail_count = excluded.fail_count,
         window_start_ms = excluded.window_start_ms,
         updated_at = excluded.updated_at`,
    )
      .bind(bucketKey, nextCount, nextWindow, nowIso)
      .run();
  } catch {
    // Non-fatal if rate limit table absent
  }
}

export async function clearAuthRateLimit(env: CloudEnv, bucketKey: string): Promise<void> {
  try {
    await env.REELCRAFT_DB.prepare(`DELETE FROM auth_rate_limits WHERE bucket_key = ?`).bind(bucketKey).run();
  } catch {
    // Non-fatal
  }
}

export async function generateRecoveryCodes(count = 8): Promise<{ plain: string[]; hashes: string[] }> {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = randomTokenHex(4).toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plain.push(formatted);
    hashes.push(await sha256Hex(formatted));
  }
  return { plain, hashes };
}

// --- Cookie Helpers ---

export function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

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

// --- Session & Workspace Operations ---

export async function createUserSession(
  env: CloudEnv,
  params: { userId: string; activeWorkspaceSlug?: string | null; totpVerified: boolean },
): Promise<{ sessionId: string; rawToken: string; expiresAt: string }> {
  const sessionId = `ses_${crypto.randomUUID()}`;
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();

  await env.REELCRAFT_DB.prepare(
    `INSERT INTO user_sessions (
      session_id, user_id, token_hash, active_workspace_slug, totp_verified, expires_at, created_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      sessionId,
      params.userId,
      tokenHash,
      params.activeWorkspaceSlug ?? null,
      params.totpVerified ? 1 : 0,
      expiresAt,
      now,
      now,
    )
    .run();

  return { sessionId, rawToken, expiresAt };
}

export async function resolveSessionFromRequest(
  request: Request,
  env: CloudEnv,
): Promise<SessionResolution | null> {
  const rawToken = extractCookieValue(request.headers.get("Cookie"), SESSION_COOKIE_NAME);
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  let sessionRow:
    | {
        session_id: string;
        user_id: string;
        active_workspace_slug: string | null;
        totp_verified: number;
        expires_at: string;
      }
    | null = null;
  try {
    sessionRow = await env.REELCRAFT_DB.prepare(
      `SELECT session_id, user_id, active_workspace_slug, totp_verified, expires_at
       FROM user_sessions WHERE token_hash = ?`,
    )
      .bind(tokenHash)
      .first();
  } catch {
    // Migration 0003 not applied yet
    return null;
  }

  if (!sessionRow || sessionRow.expires_at <= nowIso) {
    return null;
  }

  const user = await env.REELCRAFT_DB.prepare(`SELECT * FROM users WHERE user_id = ?`)
    .bind(sessionRow.user_id)
    .first<UserRow>();
  if (!user) return null;

  const membershipsRes = await env.REELCRAFT_DB.prepare(
    `SELECT * FROM workspace_members WHERE user_id = ? ORDER BY workspace_slug ASC`,
  )
    .bind(user.user_id)
    .all<WorkspaceMemberRow>();
  const memberships = membershipsRes.results ?? [];

  const activeWorkspaceSlug =
    sessionRow.active_workspace_slug ||
    memberships[0]?.workspace_slug ||
    null;

  const totpVerified = Boolean(sessionRow.totp_verified);
  const requires2fa = Boolean(user.totp_enabled) && !totpVerified;

  return {
    sessionId: sessionRow.session_id,
    user,
    activeWorkspaceSlug,
    totpVerified,
    requires2fa,
    memberships,
  };
}

export async function revokeSessionByRequest(request: Request, env: CloudEnv): Promise<void> {
  const rawToken = extractCookieValue(request.headers.get("Cookie"), SESSION_COOKIE_NAME);
  if (!rawToken) return;
  const tokenHash = await sha256Hex(rawToken);
  await env.REELCRAFT_DB.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).bind(tokenHash).run();
}

export async function verifyWorkspaceApiKey(
  rawKey: string,
  env: CloudEnv,
): Promise<ApiKeyResolution | null> {
  if (!rawKey.startsWith("rc_")) return null;
  const keyHash = await sha256Hex(rawKey);
  let row:
    | {
        key_id: string;
        workspace_slug: string | null;
        name: string;
        scopes_json: string;
        revoked_at: string | null;
      }
    | null = null;
  try {
    row = await env.REELCRAFT_DB.prepare(
      `SELECT key_id, workspace_slug, name, scopes_json, revoked_at FROM api_keys WHERE key_hash = ?`,
    )
      .bind(keyHash)
      .first();
  } catch {
    return null;
  }
  if (!row || row.revoked_at) return null;
  await env.REELCRAFT_DB.prepare(`UPDATE api_keys SET last_used_at = ? WHERE key_id = ?`)
    .bind(new Date().toISOString(), row.key_id)
    .run();
  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row.scopes_json);
  } catch {
    scopes = [];
  }
  return {
    keyId: row.key_id,
    workspaceSlug: row.workspace_slug,
    name: row.name,
    scopes,
  };
}

export async function createWorkspaceApiKey(
  env: CloudEnv,
  params: { workspaceSlug: string | null; name: string; scopes: string[]; createdByUserId?: string },
): Promise<{ keyId: string; rawKey: string; keyPrefix: string }> {
  const keyId = `key_${crypto.randomUUID()}`;
  const rawKey = `rc_${randomTokenHex(24)}`;
  const keyPrefix = rawKey.slice(0, 11);
  const keyHash = await sha256Hex(rawKey);
  const now = new Date().toISOString();
  await env.REELCRAFT_DB.prepare(
    `INSERT INTO api_keys (key_id, workspace_slug, name, key_prefix, key_hash, scopes_json, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      keyId,
      params.workspaceSlug,
      params.name,
      keyPrefix,
      keyHash,
      JSON.stringify(params.scopes),
      params.createdByUserId ?? null,
      now,
    )
    .run();
  return { keyId, rawKey, keyPrefix };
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
