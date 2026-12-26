-- ReelCraft v4: VO Gate (Gate 1), 3D Contact Sheet Gate (Gate 2),
-- Pronunciation Lexicon per workspace, Blender Presets, and 3D Asset Catalog

CREATE TABLE IF NOT EXISTS job_gates (
  job_id TEXT NOT NULL,
  gate_key TEXT NOT NULL CHECK (gate_key IN ('vo', 'contact_sheet', 'final_qc')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'approved', 'rejected')),
  artifact_r2_key TEXT,
  artifact_hash TEXT,
  reviewer_user_id TEXT,
  reviewer_email TEXT,
  note TEXT,
  decided_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, gate_key)
);

CREATE INDEX IF NOT EXISTS idx_job_gates_status ON job_gates(gate_key, status);

CREATE TABLE IF NOT EXISTS workspace_lexicon_entries (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  term TEXT NOT NULL,
  spoken TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'id-ID',
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_slug, term, language_code)
);

CREATE INDEX IF NOT EXISTS idx_lexicon_workspace ON workspace_lexicon_entries(workspace_slug, language_code);

CREATE TABLE IF NOT EXISTS blender_presets (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT, -- NULL means global builtin/shared preset
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  config_json TEXT NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_slug, slug)
);

CREATE INDEX IF NOT EXISTS idx_blender_presets_workspace ON blender_presets(workspace_slug);

CREATE TABLE IF NOT EXISTS workspace_3d_assets (
  asset_id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('glb', 'gltf', 'fbx', 'blend', 'obj')),
  r2_key TEXT NOT NULL,
  thumbnail_r2_key TEXT,
  size_bytes INTEGER,
  tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_3d_assets_workspace ON workspace_3d_assets(workspace_slug, updated_at DESC);
