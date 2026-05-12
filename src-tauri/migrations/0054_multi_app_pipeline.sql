-- Phase 31: Multi-App Workflow Engine
-- Pipelines that chain internal workers and external app workers

CREATE TABLE IF NOT EXISTS pipeline_definitions (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    steps_json  TEXT NOT NULL DEFAULT '[]',  -- JSON array of PipelineStep
    status      TEXT NOT NULL DEFAULT 'draft', -- 'draft' | 'active' | 'archived'
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
    id            TEXT PRIMARY KEY,
    definition_id TEXT NOT NULL REFERENCES pipeline_definitions(id),
    status        TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'running' | 'success' | 'failed' | 'cancelled'
    input_assets  TEXT NOT NULL DEFAULT '{}',     -- JSON: { key: path }
    output_assets TEXT NOT NULL DEFAULT '{}',     -- JSON: { step_id: output_path }
    lineage_hash  TEXT,                            -- SHA-256 of full run lineage
    error         TEXT,
    started_at    TEXT,
    completed_at  TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS pipeline_run_steps (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
    step_id     TEXT NOT NULL,   -- references the step within the definition
    status      TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'running' | 'success' | 'failed' | 'skipped'
    input_path  TEXT,
    output_path TEXT,
    step_hash   TEXT,            -- SHA-256(previous_hash + step_config)
    error       TEXT,
    started_at  TEXT,
    completed_at TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_def   ON pipeline_runs(definition_id);
CREATE INDEX IF NOT EXISTS idx_pipeline_run_steps  ON pipeline_run_steps(run_id);
