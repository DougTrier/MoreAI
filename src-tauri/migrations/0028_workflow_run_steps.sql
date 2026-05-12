-- 0028_workflow_run_steps.sql
-- One row per step per run. Tracks the full lifecycle of each DAG step.
-- State machine: pending → running → complete | failed | retrying | blocked | skipped
-- output_ref is only written when status = 'complete' (checkpoint write rule).
-- from_cache = 1 means this step's output was served from a prior run's artifact —
-- the Transparency Panel shows [cached] for these steps.
-- UNIQUE(run_id, step_id) enforces that a step appears exactly once per run.

CREATE TABLE IF NOT EXISTS workflow_run_steps (
    id           INTEGER  PRIMARY KEY AUTOINCREMENT,
    run_id       TEXT     NOT NULL
                          REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    step_id      TEXT     NOT NULL,
    status       TEXT     NOT NULL DEFAULT 'pending'
                          CHECK(status IN ('pending', 'running', 'complete', 'failed', 'retrying', 'blocked', 'skipped')),
    created_at   TEXT     NOT NULL,                         -- ISO-8601, when row inserted (pending)
    started_at   TEXT,                                      -- set when status → running
    completed_at TEXT,                                      -- set when status reaches terminal
    input_hash   TEXT,                                      -- SHA-256 of canonical sorted-key JSON of inputs
    output_hash  TEXT,                                      -- SHA-256 of output artifact (complete only)
    output_ref   TEXT,                                      -- path/URI to artifact (complete only)
    error_json   TEXT,                                      -- JSON: {code, message, score?, dimension?}
    retry_count  INTEGER  NOT NULL DEFAULT 0,
    skip_reason  TEXT,                                      -- set when status = 'skipped'
    from_cache   INTEGER  NOT NULL DEFAULT 0,               -- boolean: 1 = served from cache

    UNIQUE(run_id, step_id)
);

CREATE INDEX IF NOT EXISTS idx_wrs_run_id        ON workflow_run_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_wrs_status        ON workflow_run_steps(run_id, status);
CREATE INDEX IF NOT EXISTS idx_wrs_input_hash    ON workflow_run_steps(input_hash);  -- cache lookup
