-- 0037_skill_runs.sql
-- Audit log for every skill execution. One row per run, immutable after completion.
-- inputs_hash is SHA-256 of the canonical input JSON (never store raw inputs).
-- status: 'running' | 'completed' | 'failed' | 'aborted'

CREATE TABLE IF NOT EXISTS skill_runs (
    run_id          TEXT PRIMARY KEY,          -- UUID
    skill_id        TEXT NOT NULL REFERENCES skill_registry(skill_id),
    status          TEXT NOT NULL DEFAULT 'running'
                    CHECK(status IN ('running', 'completed', 'failed', 'aborted')),
    inputs_hash     TEXT NOT NULL,             -- SHA-256 of canonical input JSON
    outputs_json    TEXT,                      -- JSON of run outputs (nullable until complete)
    worker_chain    TEXT,                      -- JSON array of worker IDs that executed
    model_used      TEXT,                      -- model ID used for text steps
    error_message   TEXT,                      -- populated on failure
    started_at      TEXT NOT NULL,
    completed_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_skill_runs_skill_id  ON skill_runs(skill_id);
CREATE INDEX IF NOT EXISTS idx_skill_runs_status    ON skill_runs(status);
CREATE INDEX IF NOT EXISTS idx_skill_runs_started   ON skill_runs(started_at);
