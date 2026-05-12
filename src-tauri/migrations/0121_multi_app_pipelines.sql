-- Multi-app pipeline definitions used by workflow_pattern.rs turn_pattern_into_pipeline.
-- Distinct from pipeline_definitions (which stores step-based pipelines);
-- this table stores node-graph pipelines with explicit trigger types.

CREATE TABLE IF NOT EXISTS multi_app_pipelines (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    nodes_json  TEXT NOT NULL DEFAULT '[]',
    edges_json  TEXT NOT NULL DEFAULT '[]',
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_multi_app_pipelines_active ON multi_app_pipelines(active);
