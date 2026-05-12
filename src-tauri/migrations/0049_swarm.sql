-- Phase 23 — Model Swarm Execution
-- ===================================

CREATE TABLE IF NOT EXISTS swarm_runs (
    id                 TEXT PRIMARY KEY,
    goal               TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'planning',
    plan_json          TEXT,
    conductor_model_id TEXT,
    verifier_model_id  TEXT,
    merged_output      TEXT,
    quality_score      REAL,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_swarm_runs_created ON swarm_runs(created_at DESC);

CREATE TABLE IF NOT EXISTS swarm_branches (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    task            TEXT NOT NULL,
    model_id        TEXT,
    model_name      TEXT,
    assignment_mode TEXT NOT NULL DEFAULT 'smart',
    status          TEXT NOT NULL DEFAULT 'pending',
    output          TEXT,
    latency_ms      INTEGER,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_swarm_branches_run ON swarm_branches(run_id);
