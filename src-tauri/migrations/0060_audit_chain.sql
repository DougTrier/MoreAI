-- Phase 37 — Cryptographic Audit Chain
-- SHA-256 hash chain of every agentic decision; EU AI Act Art. 12/13/14/17

CREATE TABLE IF NOT EXISTS audit_entries (
    id               TEXT PRIMARY KEY,
    chain_position   INTEGER NOT NULL,
    previous_hash    TEXT NOT NULL,     -- SHA-256 of previous entry; 'GENESIS' for first
    entry_hash       TEXT NOT NULL,     -- SHA-256(previous_hash || entry_type || payload_hash || timestamp)
    session_id       TEXT NOT NULL,
    entry_type       TEXT NOT NULL,     -- see AuditEntryType enum in audit_chain.rs
    payload_hash     TEXT NOT NULL,     -- SHA-256 of the associated payload blob
    payload_ref      TEXT NOT NULL,     -- opaque key to retrieve full payload if stored externally
    payload_preview  TEXT,              -- short human-readable summary (≤ 200 chars)
    actor            TEXT NOT NULL,     -- 'agent' | 'human' | 'system'
    governance_hash  TEXT NOT NULL DEFAULT '',   -- SHA-256 of ANTIGRAVITY.md at time of entry
    timestamp        TEXT NOT NULL      -- ISO 8601 with milliseconds
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_position ON audit_entries(chain_position);
CREATE INDEX IF NOT EXISTS idx_audit_session    ON audit_entries(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_type       ON audit_entries(entry_type);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp  ON audit_entries(timestamp);

-- Chain head tracker (one row per logical chain — for now one global chain)
CREATE TABLE IF NOT EXISTS audit_chain_head (
    chain_id         TEXT PRIMARY KEY DEFAULT 'global',
    last_position    INTEGER NOT NULL DEFAULT 0,
    last_hash        TEXT NOT NULL DEFAULT 'GENESIS',
    last_updated     TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO audit_chain_head (chain_id) VALUES ('global');
