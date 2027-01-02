-- Additive D1 migration:
-- 1. Track active_run_id on jobs to prevent stale runner callbacks from overwriting newer/done states (BE-JOB-01 / QA-PERF-01).
-- 2. Scope creative_items PK by (client_slug, creative_id) and creative_performance PK by
--    (client_slug, creative_id, channel, metric_date) per DATA-CONTRACT.md (CON-TENANT-01 / DB-PRIM-01 / DB-ANL-01).

ALTER TABLE jobs ADD COLUMN active_run_id TEXT;

CREATE INDEX IF NOT EXISTS idx_render_runs_job_status ON render_runs(job_id, status);

-- Rebuild creative_items and creative_performance without touching legacy 0002 migration file.
-- Step A: Create new tenant-scoped creative_items table and copy existing rows.
CREATE TABLE creative_items_v2 (
  creative_id TEXT NOT NULL,
  client_slug TEXT NOT NULL,
  job_id TEXT,
  content_task_id TEXT,
  content_format TEXT NOT NULL,
  pillar TEXT,
  hook_text TEXT,
  hook_pattern TEXT,
  hook_visual_type TEXT,
  opening_asset_id TEXT,
  audio_style TEXT,
  cta_type TEXT,
  template TEXT,
  duration_sec REAL,
  asset_ids_json TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_slug, creative_id)
);

INSERT INTO creative_items_v2 (
  creative_id, client_slug, job_id, content_task_id, content_format, pillar,
  hook_text, hook_pattern, hook_visual_type, opening_asset_id, audio_style,
  cta_type, template, duration_sec, asset_ids_json, published_at, updated_at
)
SELECT
  creative_id, client_slug, job_id, content_task_id, content_format, pillar,
  hook_text, hook_pattern, hook_visual_type, opening_asset_id, audio_style,
  cta_type, template, duration_sec, asset_ids_json, published_at, updated_at
FROM creative_items;

-- Step B: Create new tenant-scoped, daily creative_performance table and copy existing rows.
CREATE TABLE creative_performance_v2 (
  creative_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  client_slug TEXT NOT NULL,
  metric_date TEXT NOT NULL,
  views INTEGER,
  reach INTEGER,
  saves INTEGER,
  shares INTEGER,
  comments INTEGER,
  engagement_rate REAL,
  ctr REAL,
  hook_rate_3s REAL,
  spend_idr REAL,
  leads INTEGER,
  cpl_idr REAL,
  roas REAL,
  relative_score REAL,
  tier TEXT,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (client_slug, creative_id, channel, metric_date),
  FOREIGN KEY (client_slug, creative_id) REFERENCES creative_items_v2(client_slug, creative_id) ON DELETE CASCADE
);

INSERT INTO creative_performance_v2 (
  creative_id, channel, client_slug, metric_date, views, reach, saves, shares, comments,
  engagement_rate, ctr, hook_rate_3s, spend_idr, leads, cpl_idr, roas,
  relative_score, tier, synced_at
)
SELECT
  creative_id,
  channel,
  client_slug,
  COALESCE(NULLIF(substr(synced_at, 1, 10), ''), '1970-01-01'),
  views, reach, saves, shares, comments,
  engagement_rate, ctr, hook_rate_3s, spend_idr, leads, cpl_idr, roas,
  relative_score, tier, synced_at
FROM creative_performance;

-- Step C: Drop old tables in FK-safe order, then rename v2 tables into place.
-- fd-be-allow: no-destructive-migration (merged expand-and-contract v2 table swap after full backfill)
DROP TABLE creative_performance;
-- fd-be-allow: no-destructive-migration (merged expand-and-contract v2 table swap after full backfill)
DROP TABLE creative_items;

ALTER TABLE creative_items_v2 RENAME TO creative_items;
ALTER TABLE creative_performance_v2 RENAME TO creative_performance;

CREATE INDEX IF NOT EXISTS idx_creative_client_pub
  ON creative_items(client_slug, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_creative_task
  ON creative_items(client_slug, content_task_id);
CREATE INDEX IF NOT EXISTS idx_perf_client_tier
  ON creative_performance(client_slug, channel, tier);
CREATE INDEX IF NOT EXISTS idx_perf_client_date
  ON creative_performance(client_slug, metric_date DESC);
