-- 0296: 4-C-2 — Orchestration sessions history table
-- Persists completed orchestration runs (plan + synthesis + worker metrics).
-- In-flight sessions live in OrchestratorState (in-memory); only completed
-- or cancelled runs are written here.

CREATE TABLE IF NOT EXISTS orchestration_sessions (
    id              TEXT    PRIMARY KEY,
    task            TEXT    NOT NULL,
    model_id        TEXT    NOT NULL DEFAULT '',
    plan_json       TEXT    NOT NULL DEFAULT '',
    synthesis       TEXT    NOT NULL DEFAULT '',
    workers_total   INTEGER NOT NULL DEFAULT 0,
    workers_done    INTEGER NOT NULL DEFAULT 0,
    workers_failed  INTEGER NOT NULL DEFAULT 0,
    phase           TEXT    NOT NULL DEFAULT 'done',  -- done | error | cancelled
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_orch_created ON orchestration_sessions(created_at DESC);
