-- Phase 6 Task 3: Soft Budget Tracker & Token Negotiation
CREATE TABLE IF NOT EXISTS soft_budget_config (
    id                      TEXT PRIMARY KEY DEFAULT 'default',
    enabled                 INTEGER NOT NULL DEFAULT 1,
    soft_budget_tokens      INTEGER NOT NULL DEFAULT 4000,
    soft_budget_usd         REAL    NOT NULL DEFAULT 0.10,
    cost_per_1k_tokens_in   REAL    NOT NULL DEFAULT 0.001,
    cost_per_1k_tokens_out  REAL    NOT NULL DEFAULT 0.002,
    compute_cost_per_min    REAL    NOT NULL DEFAULT 0.001,
    updated_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT OR IGNORE INTO soft_budget_config (id) VALUES ('default');

-- Session checkpoints for rollback (Task 3.5)
CREATE TABLE IF NOT EXISTS session_budget_checkpoints (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    session_id      TEXT NOT NULL,
    checkpoint_seq  INTEGER NOT NULL DEFAULT 0,
    checkpoint_data TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_chk_session ON session_budget_checkpoints(session_id, checkpoint_seq);

-- Track negotiation decisions per session
CREATE TABLE IF NOT EXISTS budget_negotiations (
    id                  TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    session_id          TEXT NOT NULL,
    consumed_tokens     INTEGER NOT NULL,
    soft_budget_tokens  INTEGER NOT NULL,
    extension_tokens    INTEGER,
    decision            TEXT NOT NULL DEFAULT 'pending',  -- pending|approved|denied
    decided_at          TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_neg_session ON budget_negotiations(session_id);
