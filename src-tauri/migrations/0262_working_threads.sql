-- Migration 0262 — I6: Temporal Context Windows
-- working_threads tracks the user's active work context across the IDE, browser,
-- swarm, terminal, and P2P session.
--
-- Threads are pruned after N days of inactivity (default 7, configurable).
-- Temporal context packets are stripped of sensitive content before external API calls.

CREATE TABLE IF NOT EXISTS working_threads (
    id              TEXT    PRIMARY KEY,
    thread_key      TEXT    NOT NULL UNIQUE,   -- SHA-256 of primary task context
    label           TEXT    NOT NULL DEFAULT '',
    status          TEXT    NOT NULL DEFAULT 'open'
                    CHECK(status IN ('open','stalled','closed')),
    entities_json   TEXT    NOT NULL DEFAULT '[]',       -- JSON array of related entities
    open_problems   TEXT    NOT NULL DEFAULT '[]',       -- JSON array of unresolved problem strings
    closed_problems TEXT    NOT NULL DEFAULT '[]',       -- JSON array of resolved problem strings
    last_activity   TEXT    NOT NULL DEFAULT (datetime('now')),
    started_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wt_status
    ON working_threads(status, last_activity DESC);

CREATE INDEX IF NOT EXISTS idx_wt_key
    ON working_threads(thread_key);
