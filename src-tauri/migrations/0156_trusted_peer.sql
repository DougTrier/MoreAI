-- Phase 6 Task 7B: Trusted Peer Execution
CREATE TABLE IF NOT EXISTS trusted_peers (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    name            TEXT NOT NULL,
    address         TEXT NOT NULL UNIQUE,  -- host:port or IP:port (LAN/VPN only)
    public_key_pem  TEXT NOT NULL DEFAULT '',
    shared_key_hash TEXT NOT NULL DEFAULT '',  -- SHA-256 of pre-shared key
    is_active       INTEGER NOT NULL DEFAULT 1,
    last_seen_at    TEXT,
    compute_credits_owed   REAL NOT NULL DEFAULT 0.0,
    compute_credits_earned REAL NOT NULL DEFAULT 0.0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS peer_execution_receipts (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    peer_id         TEXT NOT NULL,
    task_id         TEXT NOT NULL,
    direction       TEXT NOT NULL DEFAULT 'sent',  -- sent|received
    command_hash    TEXT NOT NULL,
    result_hash     TEXT,
    attestation     TEXT,   -- JSON: {peer_id, task_id, exit_code, stdout_hash, signature}
    credits_charged REAL NOT NULL DEFAULT 0.0,
    status          TEXT NOT NULL DEFAULT 'pending',
    -- pending|dispatched|completed|failed|rejected
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at    TEXT
);

-- Compute Ledger (Task 7B.3)
CREATE TABLE IF NOT EXISTS compute_ledger (
    id          TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    peer_id     TEXT NOT NULL,
    entry_type  TEXT NOT NULL,  -- debit|credit
    amount      REAL NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    receipt_id  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tp_active  ON trusted_peers(is_active);
CREATE INDEX IF NOT EXISTS idx_per_peer   ON peer_execution_receipts(peer_id);
CREATE INDEX IF NOT EXISTS idx_per_status ON peer_execution_receipts(status);
CREATE INDEX IF NOT EXISTS idx_cl_peer    ON compute_ledger(peer_id);
