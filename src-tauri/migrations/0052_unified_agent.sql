-- Phase 29: Unified Agent Interface

CREATE TABLE IF NOT EXISTS intent_plans (
    id              TEXT PRIMARY KEY,
    goal            TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'draft',  -- draft | approved | running | complete | cancelled
    workers_json    TEXT NOT NULL DEFAULT '[]',      -- JSON array of WorkerSuggestion
    est_cost_cents  REAL NOT NULL DEFAULT 0,
    est_secs        INTEGER NOT NULL DEFAULT 0,
    notes           TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    executed_at     TEXT
);

CREATE TABLE IF NOT EXISTS intent_steps (
    id          TEXT PRIMARY KEY,
    plan_id     TEXT NOT NULL REFERENCES intent_plans(id) ON DELETE CASCADE,
    worker      TEXT NOT NULL,
    task        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',  -- pending | running | complete | failed | skipped
    asset_id    TEXT,
    step_order  INTEGER NOT NULL DEFAULT 0,
    output_ref  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_intent_steps_plan ON intent_steps(plan_id);

CREATE TABLE IF NOT EXISTS shared_assets (
    id          TEXT PRIMARY KEY,
    source_tab  TEXT NOT NULL,
    asset_type  TEXT NOT NULL,   -- 'image' | 'audio' | 'video' | '3d' | 'text' | 'voice_clone'
    label       TEXT NOT NULL,
    data_ref    TEXT NOT NULL,   -- path, ID, or URI — never raw binary
    tags        TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_shared_assets_type ON shared_assets(asset_type);

CREATE TABLE IF NOT EXISTS quality_gate_config (
    id                  INTEGER PRIMARY KEY DEFAULT 1,  -- singleton
    image_threshold     REAL NOT NULL DEFAULT 0.7,
    copy_threshold      REAL NOT NULL DEFAULT 0.6,
    video_threshold     REAL NOT NULL DEFAULT 0.7,
    audio_threshold     REAL NOT NULL DEFAULT 0.65,
    max_retries         INTEGER NOT NULL DEFAULT 2,
    log_retries         INTEGER NOT NULL DEFAULT 1,    -- bool
    surface_failed      INTEGER NOT NULL DEFAULT 1,    -- bool: show original failed output
    updated_at          TEXT
);

-- Seed default quality gate config
INSERT OR IGNORE INTO quality_gate_config (id) VALUES (1);
