-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0114: Workflow Templates (portable .moai file backing store)

CREATE TABLE IF NOT EXISTS workflow_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    schema_version TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_workflow_templates_name ON workflow_templates(name);
