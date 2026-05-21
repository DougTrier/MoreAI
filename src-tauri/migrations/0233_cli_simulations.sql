-- Migration 0233 — CLI Command Simulator (Phase 6B)
-- Stores pre-execution simulation results for every simulated command.
-- Required before FULL AUTO mode can be enabled.
-- Each row is one Simulate button press — the result of analyzing a command
-- before it runs, surfacing files touched, shell invocations, permissions,
-- risk score, rollback availability, and an audit chain preview.

CREATE TABLE IF NOT EXISTS cli_simulations (
    id                  TEXT PRIMARY KEY,
    command_id          TEXT NOT NULL,
    trace_id            TEXT NOT NULL,
    session_id          TEXT NOT NULL DEFAULT '',
    target_agent        TEXT NOT NULL,
    intent              TEXT NOT NULL,
    trust_domain        TEXT NOT NULL DEFAULT 'internal',
    permission_ceiling  TEXT NOT NULL DEFAULT 'transactional',

    -- Field 1: files touched
    files_read_json     TEXT NOT NULL DEFAULT '[]',
    files_write_json    TEXT NOT NULL DEFAULT '[]',

    -- Field 2: shell commands inferred
    shell_cmds_json     TEXT NOT NULL DEFAULT '[]',

    -- Field 3: external requests inferred
    ext_requests_json   TEXT NOT NULL DEFAULT '[]',

    -- Field 4: estimated duration (milliseconds)
    est_duration_ms     INTEGER,

    -- Field 5: permission analysis
    perms_requested_json TEXT NOT NULL DEFAULT '[]',
    perms_granted_json   TEXT NOT NULL DEFAULT '[]',
    perms_blocked_json   TEXT NOT NULL DEFAULT '[]',

    -- Field 6: risk assessment
    risk_score          TEXT NOT NULL DEFAULT 'low',  -- low|medium|high|critical
    risk_factors_json   TEXT NOT NULL DEFAULT '[]',

    -- Field 7: rollback
    rollback_available  INTEGER NOT NULL DEFAULT 1,   -- 0|1
    rollback_note       TEXT NOT NULL DEFAULT '',

    -- Audit chain preview (what hash chain entry would look like)
    audit_preview       TEXT NOT NULL DEFAULT '',

    -- User action after viewing simulation
    result_action       TEXT,                         -- run|deny|edited|pending

    simulated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cli_sim_command  ON cli_simulations(command_id);
CREATE INDEX IF NOT EXISTS idx_cli_sim_trace    ON cli_simulations(trace_id);
CREATE INDEX IF NOT EXISTS idx_cli_sim_target   ON cli_simulations(target_agent, simulated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cli_sim_recent   ON cli_simulations(simulated_at DESC);
