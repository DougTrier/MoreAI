-- 0036_fabric_nodes.sql
-- Distributed Model Fabric node registry for Phase 8.
-- Tracks local and remote nodes that can serve AI model requests.
-- Node status is refreshed at runtime; DB is the persistent registry only.
-- source: "local" | "bridge" | "cloud"
-- status: "online" | "offline" | "degraded" | "unknown"

CREATE TABLE IF NOT EXISTS fabric_nodes (
    node_id        TEXT PRIMARY KEY,           -- UUID or "local"
    hostname       TEXT NOT NULL,
    port           INTEGER,                    -- nullable: no port for local
    source         TEXT NOT NULL DEFAULT 'local'
                   CHECK(source IN ('local', 'bridge', 'cloud')),
    status         TEXT NOT NULL DEFAULT 'unknown'
                   CHECK(status IN ('online', 'offline', 'degraded', 'unknown')),
    capacity_score INTEGER NOT NULL DEFAULT 0, -- 0-100: higher = prefer
    vram_mb        INTEGER,                    -- last reported VRAM
    models_json    TEXT,                       -- JSON array of available model IDs
    last_seen_at   TEXT,                       -- ISO-8601
    registered_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fabric_source ON fabric_nodes(source);
CREATE INDEX IF NOT EXISTS idx_fabric_status ON fabric_nodes(status);
