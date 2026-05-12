-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Shared semantic operational memory bus across all tabs and agents.

CREATE TABLE IF NOT EXISTS context_bus_messages (
    id              TEXT PRIMARY KEY,
    source_system   TEXT NOT NULL,
    message_type    TEXT NOT NULL,
    content         TEXT NOT NULL DEFAULT '{}',
    relevance_tags  TEXT NOT NULL DEFAULT '[]',
    session_id      TEXT,
    ttl_hours       INTEGER NOT NULL DEFAULT 24,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_context_bus_created ON context_bus_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_bus_session ON context_bus_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_context_bus_expires ON context_bus_messages(expires_at);
CREATE INDEX IF NOT EXISTS idx_context_bus_source  ON context_bus_messages(source_system);
