-- Phase 13: Growth & Distribution Engine
CREATE TABLE IF NOT EXISTS growth_runs (
    id          TEXT PRIMARY KEY,
    pipeline    TEXT NOT NULL,          -- 'seo' | 'repurpose' | 'video_seo' | 'newsletter'
    status      TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending','running','completed','failed')),
    inputs_json TEXT NOT NULL DEFAULT '{}',
    steps_json  TEXT NOT NULL DEFAULT '[]',  -- [{step, status, output, error, duration_ms}]
    outputs_json TEXT NOT NULL DEFAULT '{}', -- keyed by output name
    manifest_json TEXT,                      -- set on export
    export_path TEXT,                        -- absolute path to exported folder
    model_id    TEXT,
    error       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS growth_feedback (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES growth_runs(id) ON DELETE CASCADE,
    signal      TEXT NOT NULL CHECK(signal IN ('positive','negative')),
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
