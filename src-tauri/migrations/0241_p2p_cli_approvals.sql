-- Migration 0241 — P2P CLI Approval Queue
-- When a peer operates in 'supervised' trust mode, every inbound command
-- requires explicit local approval before execution. This table is the
-- approval gate — commands sit here until approved or rejected.

CREATE TABLE IF NOT EXISTS p2p_cli_approvals (
    id                  TEXT PRIMARY KEY,
    p2p_cmd_id          TEXT NOT NULL REFERENCES p2p_cli_commands(id) ON DELETE CASCADE,
    peer_id             TEXT NOT NULL,
    peer_label          TEXT NOT NULL DEFAULT '',
    command             TEXT NOT NULL DEFAULT '',
    target_agent        TEXT NOT NULL DEFAULT '',
    execution_intent    TEXT NOT NULL DEFAULT '',
    permission_ceiling  TEXT NOT NULL DEFAULT 'read_only',
    governance_scope    TEXT NOT NULL DEFAULT '',
    audit_hash          TEXT NOT NULL DEFAULT '',
    status              TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','approved','rejected')),
    rejection_reason    TEXT NOT NULL DEFAULT '',
    reviewed_at         TEXT,
    received_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_p2p_cli_approvals_status
    ON p2p_cli_approvals(status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_p2p_cli_approvals_peer
    ON p2p_cli_approvals(peer_id, status);
