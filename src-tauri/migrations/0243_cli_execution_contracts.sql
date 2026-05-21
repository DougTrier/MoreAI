-- Migration 0243 — CLI Execution Contracts (Phase 6)
-- =====================================================
-- Before any FULL AUTO session an Execution Contract must be declared and
-- approved. The contract declares exactly what the autonomous agent is
-- allowed to do, what it must never do, and for how long.
--
-- Example contract:
--   name:                 nightly-code-review
--   scope:                ["src/"]
--   allowed_actions:      ["read_files", "run_linter", "run_tests"]
--   forbidden_actions:    ["write_files", "git_push", "external_http"]
--   permission_ceiling:   transactional
--   duration_s:           1800
--
-- status lifecycle: draft → active → expired | revoked
--
-- FULL AUTO mode gate (in cli_set_mode):
--   1. Command Simulator (Phase 6B) must have been exercised (cli_simulations row exists)
--   2. At least one active (non-expired, non-revoked) contract must exist  ← Phase 6

CREATE TABLE IF NOT EXISTS cli_execution_contracts (
    id                     TEXT PRIMARY KEY,
    name                   TEXT NOT NULL UNIQUE,              -- human-readable contract name
    description            TEXT NOT NULL DEFAULT '',
    scope_json             TEXT NOT NULL DEFAULT '["*"]',     -- JSON array of path patterns
    allowed_actions_json   TEXT NOT NULL DEFAULT '[]',        -- JSON array of permitted action types
    forbidden_actions_json TEXT NOT NULL DEFAULT '[]',        -- JSON array of explicitly blocked types
    permission_ceiling     TEXT NOT NULL DEFAULT 'transactional', -- read_only|transactional|destructive|external|autonomous
    trust_domains_json     TEXT NOT NULL DEFAULT '["internal"]', -- which trust domains this covers
    duration_s             INTEGER NOT NULL DEFAULT 1800,     -- max duration in seconds (default 30 min)
    status                 TEXT NOT NULL DEFAULT 'draft'      -- draft|active|expired|revoked
        CHECK(status IN ('draft', 'active', 'expired', 'revoked')),
    approved_by            TEXT NOT NULL DEFAULT 'user',      -- who approved
    approved_at            TEXT,                              -- ISO-8601; NULL until approved
    expires_at             TEXT,                              -- approved_at + duration_s; NULL until approved
    revoked_at             TEXT,                              -- ISO-8601 revocation time
    revoke_reason          TEXT NOT NULL DEFAULT '',
    session_id             TEXT,                              -- associated CLI session (NULL = standing contract)
    created_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_exec_contracts_status  ON cli_execution_contracts(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_exec_contracts_name    ON cli_execution_contracts(name);
CREATE INDEX IF NOT EXISTS idx_exec_contracts_session ON cli_execution_contracts(session_id);
