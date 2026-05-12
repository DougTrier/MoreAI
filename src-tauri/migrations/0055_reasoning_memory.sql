-- Phase 32: Reasoning Memory Layer
-- System-level operational intelligence (NOT user data).
-- Patterns the system learns about its own behavior and environment.

CREATE TABLE IF NOT EXISTS reasoning_memory (
    id                 TEXT PRIMARY KEY,
    pattern_type       TEXT NOT NULL CHECK(pattern_type IN (
                           'resource_conflict','routing_insight','workflow_failure',
                           'model_performance','dependency_drift')),
    context            TEXT NOT NULL,
    observation        TEXT NOT NULL,
    recommended_action TEXT NOT NULL,
    confidence         REAL NOT NULL DEFAULT 0.5,
    observed_count     INTEGER NOT NULL DEFAULT 1,
    last_observed      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    source             TEXT NOT NULL DEFAULT 'auto' CHECK(source IN ('auto','user_confirmed')),
    applies_to         TEXT NOT NULL DEFAULT '[]',   -- JSON array of tag strings
    suppressed         INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_reasoning_memory_type      ON reasoning_memory(pattern_type);
CREATE INDEX IF NOT EXISTS idx_reasoning_memory_suppressed ON reasoning_memory(suppressed);
