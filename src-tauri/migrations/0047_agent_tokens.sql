-- Phase 21 — Agent Access Layer: API token registry
CREATE TABLE IF NOT EXISTS agent_tokens (
    id         TEXT PRIMARY KEY,
    label      TEXT NOT NULL UNIQUE,
    hint       TEXT NOT NULL,
    scopes     TEXT NOT NULL DEFAULT 'read',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_used  TEXT
);
CREATE INDEX IF NOT EXISTS idx_at_label ON agent_tokens(label);
