-- ReelCraft Cloud Phase 1 D1 Schema

CREATE TABLE IF NOT EXISTS brand_kits (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  google_drive_folder_id TEXT,
  brand_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id TEXT PRIMARY KEY,
  client_slug TEXT NOT NULL,
  content_task_id TEXT,
  spec_json TEXT NOT NULL,
  render_status TEXT NOT NULL DEFAULT 'idle', -- idle | queued | rendering | waiting_for_runner | done | error
  render_target TEXT NOT NULL DEFAULT 'auto',
  resolved_provider TEXT,                     -- cloudflare | local-mac | runpod
  resolved_tier TEXT,                         -- light | heavy
  hold_reason TEXT,
  render_logs_json TEXT NOT NULL DEFAULT '[]',
  render_error TEXT,
  qc_report_json TEXT,
  approved INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT,
  approved_note TEXT,
  reporting_media_id TEXT,
  mp4_r2_key TEXT,
  contact_sheet_r2_key TEXT,
  vo_r2_key TEXT,
  vo_alignment_r2_key TEXT,
  vo_text_hash TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_client_updated ON jobs(client_slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(render_status);

CREATE TABLE IF NOT EXISTS asset_cache (
  cache_key TEXT PRIMARY KEY,                 -- e.g. gdrive:<fileId> or stock:<id>
  client_slug TEXT NOT NULL,
  source_type TEXT NOT NULL,                  -- gdrive | stock | upload | blender
  source_ref TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER,
  duration_sec REAL,
  width INTEGER,
  height INTEGER,
  contact_sheet_r2_key TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_cache_client ON asset_cache(client_slug, updated_at DESC);

CREATE TABLE IF NOT EXISTS runners (
  runner_id TEXT PRIMARY KEY,
  runner_type TEXT NOT NULL,                  -- local-mac | cloud-gpu
  hostname TEXT NOT NULL,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  last_heartbeat_at TEXT NOT NULL,
  active_job_id TEXT
);

CREATE TABLE IF NOT EXISTS render_runs (
  run_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'video',         -- video | blender
  target_provider TEXT NOT NULL,              -- cloudflare | local-mac | runpod
  status TEXT NOT NULL DEFAULT 'queued',      -- queued | claimed | running | done | error | waiting_for_runner
  payload_json TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at TEXT,
  finished_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_render_runs_claim ON render_runs(target_provider, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_render_runs_job ON render_runs(job_id, created_at DESC);
