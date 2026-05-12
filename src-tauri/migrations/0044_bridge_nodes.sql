-- Phase 19 — Bridge Agent & Distributed Compute
CREATE TABLE IF NOT EXISTS bridge_nodes (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    url              TEXT NOT NULL,
    api_key          TEXT NOT NULL,
    cert_fingerprint TEXT,
    upstream_url     TEXT,
    model_alias      TEXT,
    status           TEXT NOT NULL DEFAULT 'unknown',
    last_checked_at  TEXT,
    latency_ms       INTEGER,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_bn_created ON bridge_nodes(created_at DESC);

-- Phase 19B — MCP connections registry (populated in Phase 19B build)
CREATE TABLE IF NOT EXISTS mcp_connections (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    url           TEXT NOT NULL,
    auth_type     TEXT NOT NULL DEFAULT 'none',
    allowed_tools TEXT NOT NULL DEFAULT '[]',
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
