-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0116: Workflow Archaeology & Decision Journal

CREATE TABLE IF NOT EXISTS journal_entries (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    intent_summary TEXT NOT NULL,
    pipeline_id TEXT,
    models_used_json TEXT NOT NULL DEFAULT '[]',
    outcome_metrics_json TEXT NOT NULL DEFAULT '{}',
    user_annotation TEXT,
    output_sample_refs_json TEXT DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_journal_session ON journal_entries(session_id);
CREATE INDEX IF NOT EXISTS idx_journal_created ON journal_entries(created_at);
