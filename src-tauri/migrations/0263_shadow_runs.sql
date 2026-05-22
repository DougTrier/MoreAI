-- Migration 0263 — I2: Shadow Swarm
-- shadow_runs stores one row per shadow execution linked to a primary run.
-- Shadow results are never shown unless: primary fails, user requests comparison,
-- or primary was rejected and system offers alternative.
--
-- Shadow executions go through the same governance gates as primary runs.
-- Shadow API calls count against cost tracking.

CREATE TABLE IF NOT EXISTS shadow_runs (
    id              TEXT    PRIMARY KEY,
    primary_run_id  TEXT    NOT NULL DEFAULT '',  -- FK to cli_commands or swarm session
    trace_id        TEXT    NOT NULL DEFAULT '',
    mode            TEXT    NOT NULL DEFAULT 'auto'
                    CHECK(mode IN ('auto','comparative','counterfactual')),
    config_json     TEXT    NOT NULL DEFAULT '{}',  -- model, temperature, swarm shape
    result_text     TEXT,                            -- shadow output (NULL until complete)
    acceptance      TEXT    NOT NULL DEFAULT 'pending'
                    CHECK(acceptance IN ('pending','accepted','rejected','not_shown')),
    latency_ms      INTEGER NOT NULL DEFAULT 0,
    cost_usd        REAL    NOT NULL DEFAULT 0.0,
    primary_accepted INTEGER NOT NULL DEFAULT 0,    -- 1 if the primary run was accepted
    run_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    completed_at    TEXT                             -- NULL until shadow completes
);

CREATE INDEX IF NOT EXISTS idx_shadow_primary
    ON shadow_runs(primary_run_id, run_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_trace
    ON shadow_runs(trace_id, run_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_mode
    ON shadow_runs(mode, acceptance, run_at DESC);
