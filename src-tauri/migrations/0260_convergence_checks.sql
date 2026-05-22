-- Migration 0260 — I11: Convergence Verification Layer
-- convergence_checks stores one row per multi-agent agreement check.
-- Divergence points are stored as a JSON array; verifier output is linked via verifier_run_id.
-- Blocking behaviour (migration/auth paths) is enforced in application logic, not here.

CREATE TABLE IF NOT EXISTS convergence_checks (
    id                TEXT    PRIMARY KEY,
    trace_id          TEXT    NOT NULL DEFAULT '',
    task_intent       TEXT    NOT NULL DEFAULT '',
    agent_count       INTEGER NOT NULL DEFAULT 0,
    agreement_score   REAL    NOT NULL DEFAULT 0.0,     -- 0–100
    verdict           TEXT    NOT NULL DEFAULT 'pending'
                      CHECK(verdict IN ('pending','converged','partial','diverged')),
    divergence_points TEXT    NOT NULL DEFAULT '[]',    -- JSON array of DivergencePoint objects
    verifier_run_id   TEXT,                             -- FK to cli_commands if verifier spawned
    verifier_verdict  TEXT,                             -- summary from verifier swarm
    user_action       TEXT                              -- accepted|overridden|dismissed
                      CHECK(user_action IN ('accepted','overridden','dismissed') OR user_action IS NULL),
    checked_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_conv_trace
    ON convergence_checks(trace_id, checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_conv_verdict
    ON convergence_checks(verdict, checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_conv_recent
    ON convergence_checks(checked_at DESC);
