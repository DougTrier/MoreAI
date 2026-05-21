-- Migration 0224 — CLI Roster: connected agent registry
-- Every agent target (internal, external, P2P) that the CLI Bus
-- can route to is registered here. Online status polled at runtime.

CREATE TABLE IF NOT EXISTS cli_roster (
    id                  TEXT PRIMARY KEY,
    agent_label         TEXT NOT NULL DEFAULT '',
    target_prefix       TEXT NOT NULL UNIQUE,
    transport           TEXT NOT NULL DEFAULT 'internal',
    capabilities_json   TEXT NOT NULL DEFAULT '[]',
    trust_domain        TEXT NOT NULL DEFAULT 'internal',
    mode                TEXT NOT NULL DEFAULT 'passive',
    auth_ref            TEXT,
    host                TEXT NOT NULL DEFAULT '127.0.0.1',
    port                INTEGER,
    online              INTEGER NOT NULL DEFAULT 0,
    latency_ms          INTEGER,
    last_seen_at        TEXT,
    connected_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cli_roster_prefix  ON cli_roster(target_prefix);
CREATE INDEX IF NOT EXISTS idx_cli_roster_online  ON cli_roster(online, transport);
