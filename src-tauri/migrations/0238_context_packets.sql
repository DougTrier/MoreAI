-- Migration 0238 — Context Packets: External Context Broker (Phase 3C)
-- Stores permission-filtered context packets issued to external CLI agents.
-- Every packet has a TTL, is logged, and can be revoked at any time.

CREATE TABLE IF NOT EXISTS context_packets (
    id              TEXT PRIMARY KEY,
    issued_to       TEXT NOT NULL,           -- agent identity (e.g. "copilot@workspace")
    target_app      TEXT NOT NULL DEFAULT '', -- "copilot" | "chatgpt" | "claude-desktop" | etc.
    scope           TEXT NOT NULL DEFAULT 'current-task',  -- "current-task" | "workspace" | "roadmap"
    trust_domain    TEXT NOT NULL DEFAULT 'external',
    task_description TEXT NOT NULL DEFAULT '',
    file_scope_json  TEXT NOT NULL DEFAULT '[]',  -- JSON array of file paths in scope
    packet_json      TEXT NOT NULL DEFAULT '{}',  -- the full serialized ContextPacket
    expires_at       TEXT NOT NULL,
    revoked          INTEGER NOT NULL DEFAULT 0,
    revoked_at       TEXT,
    access_count     INTEGER NOT NULL DEFAULT 0,  -- times this packet was read by the agent
    last_accessed_at TEXT,
    issued_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cp_issued_to ON context_packets(issued_to, revoked, expires_at);
CREATE INDEX IF NOT EXISTS idx_cp_recent    ON context_packets(issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_cp_active    ON context_packets(revoked, expires_at DESC)
    WHERE revoked = 0;
