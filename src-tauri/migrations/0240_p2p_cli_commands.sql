-- Migration 0240 — P2P CLI Commands
-- Records every CLI command exchanged with P2P peers.
-- Separate from local cli_commands to track cross-peer provenance fields.

CREATE TABLE IF NOT EXISTS p2p_cli_commands (
    id                  TEXT PRIMARY KEY,
    peer_id             TEXT NOT NULL,
    direction           TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
    trust_level         TEXT NOT NULL DEFAULT 'supervised',
    trust_domain        TEXT NOT NULL DEFAULT 'p2p',
    command             TEXT NOT NULL DEFAULT '',
    target_agent        TEXT NOT NULL DEFAULT '',
    intent              TEXT NOT NULL DEFAULT '',
    flags_json          TEXT NOT NULL DEFAULT '{}',
    -- Provenance fields — mandatory for all P2P commands
    provenance_sig      TEXT NOT NULL DEFAULT '',
    trust_sig           TEXT NOT NULL DEFAULT '',
    governance_scope    TEXT NOT NULL DEFAULT '',
    execution_intent    TEXT NOT NULL DEFAULT '',
    permission_ceiling  TEXT NOT NULL DEFAULT 'read_only',
    audit_hash          TEXT NOT NULL DEFAULT '',
    -- Execution state
    status              TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','approved','rejected','executing','completed','failed')),
    result              TEXT,
    error_message       TEXT NOT NULL DEFAULT '',
    approval_id         TEXT,   -- FK to p2p_cli_approvals if supervised
    local_cmd_id        TEXT,   -- FK to cli_commands if dispatched locally
    issued_at           TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_p2p_cli_commands_peer
    ON p2p_cli_commands(peer_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_p2p_cli_commands_status
    ON p2p_cli_commands(status, direction);
CREATE INDEX IF NOT EXISTS idx_p2p_cli_commands_direction
    ON p2p_cli_commands(direction, issued_at DESC);
