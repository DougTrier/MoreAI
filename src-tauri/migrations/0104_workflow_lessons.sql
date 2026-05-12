-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Post-run workflow reflection records: what worked, what failed, bottlenecks.

CREATE TABLE IF NOT EXISTS workflow_lessons (
    id                     TEXT PRIMARY KEY,
    session_id             TEXT,
    pipeline_id            TEXT,
    what_worked            TEXT NOT NULL DEFAULT '[]',
    what_failed            TEXT NOT NULL DEFAULT '[]',
    bottlenecks            TEXT NOT NULL DEFAULT '[]',
    underperforming_models TEXT NOT NULL DEFAULT '[]',
    unnecessary_context    TEXT NOT NULL DEFAULT '[]',
    overall_quality_score  REAL NOT NULL DEFAULT 0.5,
    user_annotation        TEXT,
    created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_workflow_lessons_session  ON workflow_lessons(session_id);
CREATE INDEX IF NOT EXISTS idx_workflow_lessons_pipeline ON workflow_lessons(pipeline_id);
CREATE INDEX IF NOT EXISTS idx_workflow_lessons_created  ON workflow_lessons(created_at DESC);
