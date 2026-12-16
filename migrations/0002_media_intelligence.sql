-- ReelCraft Cloud Phase 2: Media Intelligence, Usage Tracking, Rights/Curation,
-- Unified Creative DNA (All Formats), and Creative Attribution Engine

ALTER TABLE brand_kits ADD COLUMN audit_rules_json TEXT NOT NULL DEFAULT '[]';

-- Unified Video + Photo Media Catalog (100% Cloud; only lightweight proxy 480p & contact sheet live in R2)
CREATE TABLE IF NOT EXISTS asset_catalog (
  asset_id TEXT PRIMARY KEY,                  -- gdrive:<fileId>
  client_slug TEXT NOT NULL,
  drive_file_id TEXT NOT NULL UNIQUE,
  folder_path TEXT NOT NULL,                  -- e.g. "BMW 320i G20 - Avery Dennison PPF"
  project_cluster TEXT NOT NULL,
  file_name TEXT NOT NULL,
  media_kind TEXT NOT NULL,                   -- video | photo | audio
  mime_type TEXT NOT NULL,
  drive_md5 TEXT,
  drive_modified_time TEXT,
  size_bytes INTEGER,
  duration_sec REAL,
  width INTEGER,
  height INTEGER,
  orientation TEXT,                           -- portrait | landscape | square
  fps REAL,
  has_audio INTEGER NOT NULL DEFAULT 0,
  audio_type TEXT,                            -- speech | asmr | music | ambient | silent
  audio_rms_db REAL,
  transcript TEXT,
  summary TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  defects_json TEXT NOT NULL DEFAULT '[]',    -- dark_intro, blur, shaky, has_ac_unit, ...
  usable_for_outro INTEGER NOT NULL DEFAULT 0,
  usable_for_formats_json TEXT NOT NULL DEFAULT '[]',
  proxy_r2_key TEXT,                          -- proxy 480p video or 720px photo preview in R2
  contact_sheet_r2_key TEXT,                  -- 1 fps contact sheet in R2
  keyframes_r2_json TEXT NOT NULL DEFAULT '[]',
  -- Curation & Rights flags
  approved_for_ads INTEGER NOT NULL DEFAULT 0,
  sensitive_flag TEXT,                        -- license_plate | face_unconsented | competitor_logo | null
  embargo_until TEXT,                         -- ISO date string or null
  curation_status TEXT NOT NULL DEFAULT 'active', -- active | favorite | rejected | archived
  -- Indexing & Usage counters
  index_status TEXT NOT NULL DEFAULT 'pending', -- pending | indexing | indexed | error
  index_error TEXT,
  used_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  indexed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_client_status
  ON asset_catalog(client_slug, curation_status, media_kind, used_count);
CREATE INDEX IF NOT EXISTS idx_catalog_index_status
  ON asset_catalog(client_slug, index_status, updated_at DESC);

-- Video Segment-Level Map (recommended clipStartSec..clipEndSec slices)
CREATE TABLE IF NOT EXISTS asset_segments (
  segment_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES asset_catalog(asset_id) ON DELETE CASCADE,
  client_slug TEXT NOT NULL,
  start_sec REAL NOT NULL,
  end_sec REAL NOT NULL,
  shot_type TEXT,                             -- close-up | wide | detail | before-after | reveal | action
  description TEXT NOT NULL,
  audio_notes TEXT,
  quality_score REAL NOT NULL DEFAULT 0.7,
  has_dark_frame INTEGER NOT NULL DEFAULT 0,
  defects_json TEXT NOT NULL DEFAULT '[]',
  usable INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_segments_asset
  ON asset_segments(asset_id, start_sec);
CREATE INDEX IF NOT EXISTS idx_segments_client
  ON asset_segments(client_slug, usable, used_count);

-- Granular Usage History (per format & segment; tracking only without forced organic cooldown blocks)
CREATE TABLE IF NOT EXISTS asset_usage (
  usage_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES asset_catalog(asset_id) ON DELETE CASCADE,
  segment_id TEXT,
  client_slug TEXT NOT NULL,
  job_id TEXT,
  content_task_id TEXT,
  content_format TEXT NOT NULL,               -- reels | story_video | story_graphic | carousel | feed | meta_ad | outro
  clip_start_sec REAL,
  clip_end_sec REAL,
  used_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_asset ON asset_usage(asset_id, used_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_job ON asset_usage(job_id);
CREATE INDEX IF NOT EXISTS idx_usage_client_task ON asset_usage(client_slug, content_task_id);

-- Unified Creative DNA across ALL formats (Video ReelCraft + Static Carousel/Feed/Story + Meta Ads)
CREATE TABLE IF NOT EXISTS creative_items (
  creative_id TEXT PRIMARY KEY,               -- jobId or contentTaskId
  client_slug TEXT NOT NULL,
  job_id TEXT,
  content_task_id TEXT,
  content_format TEXT NOT NULL,               -- reels | story_video | story_graphic | carousel | feed | meta_ad
  pillar TEXT,                                -- edukasi | before_after | asmr | showcase | promo | testimonial
  hook_text TEXT,
  hook_pattern TEXT,                          -- problem_question | numeric_proof | before_after | myth_bust | asmr_direct | general
  hook_visual_type TEXT,                      -- close_up_action | wide_reveal | split_comparison | text_card | car_hero | photo_hero
  opening_asset_id TEXT,
  audio_style TEXT,                           -- vo_bgm | asmr_only | music_only | none
  cta_type TEXT,                              -- whatsapp_bio | dm_keyword | booking | none
  template TEXT,
  duration_sec REAL,
  asset_ids_json TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_creative_client_pub
  ON creative_items(client_slug, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_creative_task
  ON creative_items(client_slug, content_task_id);

-- Daily Performance Snapshots synced via external metrics API (separate organic vs paid ads)
CREATE TABLE IF NOT EXISTS creative_performance (
  creative_id TEXT NOT NULL REFERENCES creative_items(creative_id) ON DELETE CASCADE,
  channel TEXT NOT NULL,                      -- instagram_organic | facebook_organic | meta_ads
  client_slug TEXT NOT NULL,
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
  relative_score REAL,                        -- ratio against client channel baseline (1.0 = median)
  tier TEXT,                                  -- winning | average | weak | insufficient_data
  synced_at TEXT NOT NULL,
  PRIMARY KEY (creative_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_perf_client_tier
  ON creative_performance(client_slug, channel, tier);
