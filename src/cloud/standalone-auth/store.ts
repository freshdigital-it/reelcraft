import type { CloudEnv } from "../env.js";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SEC,
  randomTokenHex,
  sha256Hex,
} from "./tokens.js";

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

// --- Cookie Value Reader ---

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

// --- Auth Rate Limiting ---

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
