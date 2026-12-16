-- ReelCraft v1 Standalone Auth, Multi-Workspace RBAC, API Keys, Rate Limits, & Generic Webhooks

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  password_salt TEXT,
  is_platform_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_platform_admin IN (0, 1)),
  totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0, 1)),
  totp_secret_enc TEXT,
  totp_recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
  totp_pending_secret_enc TEXT,
  totp_pending_recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
  last_totp_step INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  active_workspace_slug TEXT,
  totp_verified INTEGER NOT NULL DEFAULT 0 CHECK (totp_verified IN (0, 1)),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_identities (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor', -- owner | editor | reviewer | viewer
  can_use_studio INTEGER NOT NULL DEFAULT 1 CHECK (can_use_studio IN (0, 1)),
  can_manage_media_library INTEGER NOT NULL DEFAULT 1 CHECK (can_manage_media_library IN (0, 1)),
  can_override_cloud_gpu INTEGER NOT NULL DEFAULT 0 CHECK (can_override_cloud_gpu IN (0, 1)),
  can_approve_media INTEGER NOT NULL DEFAULT 0 CHECK (can_approve_media IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_slug, user_id)
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  workspace_slug TEXT, -- NULL means platform-level service key (platform admin only)
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '["studio","media","render","insights"]',
  created_by_user_id TEXT REFERENCES users(user_id) ON DELETE SET NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_integrations (
  workspace_slug TEXT PRIMARY KEY,
  webhook_url TEXT,
  webhook_secret TEXT,
  metrics_pull_url TEXT,
  metrics_pull_token TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL DEFAULT 0,
  window_start_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE jobs ADD COLUMN webhook_url TEXT;
ALTER TABLE jobs ADD COLUMN upload_ticket_json TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON api_keys(workspace_slug, revoked_at);
