-- Phase 6 Task 7A: Local Deterministic Sandboxing
CREATE TABLE IF NOT EXISTS sandbox_runs (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    container_id    TEXT,
    image           TEXT NOT NULL DEFAULT 'trieros/workspace:latest',
    project_root    TEXT NOT NULL,
    command         TEXT NOT NULL,
    intent_nonce    TEXT,
    stdout_hash     TEXT,
    stderr_hash     TEXT,
    exit_code       INTEGER,
    status          TEXT NOT NULL DEFAULT 'pending',
    -- pending|running|completed|failed|governance_blocked
    governance_check TEXT NOT NULL DEFAULT 'pending',
    -- pending|pass|fail
    governance_detail TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_sbr_status ON sandbox_runs(status);
CREATE INDEX IF NOT EXISTS idx_sbr_nonce  ON sandbox_runs(intent_nonce);
