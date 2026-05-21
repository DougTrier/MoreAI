-- Migration 0223 — CLI Bus: command log
-- Every CLI command dispatched through the bus is persisted here for
-- audit, replay, and the LISTEN-mode dry-run view.

CREATE TABLE IF NOT EXISTS cli_commands (
    id                  TEXT PRIMARY KEY,
    trace_id            TEXT NOT NULL DEFAULT '',
    session_id          TEXT NOT NULL DEFAULT '',
    from_agent          TEXT NOT NULL DEFAULT '',
    target_agent        TEXT NOT NULL DEFAULT '',
    trust_domain        TEXT NOT NULL DEFAULT 'internal',
    intent              TEXT NOT NULL DEFAULT '',
    command             TEXT NOT NULL DEFAULT '',
    flags_json          TEXT NOT NULL DEFAULT '{}',
    payload             TEXT,
    permissions_json    TEXT NOT NULL DEFAULT '[]',
    permission_ceiling  TEXT NOT NULL DEFAULT 'read_only',
    governance_hash     TEXT NOT NULL DEFAULT '',
    provenance_sig      TEXT,
    result              TEXT,
    status              TEXT NOT NULL DEFAULT 'pending',
    error_message       TEXT NOT NULL DEFAULT '',
    issued_at           TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_cli_commands_trace   ON cli_commands(trace_id);
CREATE INDEX IF NOT EXISTS idx_cli_commands_session ON cli_commands(session_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_cli_commands_domain  ON cli_commands(trust_domain, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_cli_commands_status  ON cli_commands(status, issued_at DESC);
