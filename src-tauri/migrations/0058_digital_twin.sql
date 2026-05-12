-- Phase 35: Industrial Digital Twin Mirror
-- AAS (Asset Administration Shell / IEC 63278) connector and asset context store.

CREATE TABLE IF NOT EXISTS aas_connections (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    url        TEXT NOT NULL,               -- e.g. http://localhost:4001/api/v3
    auth_type  TEXT NOT NULL DEFAULT 'none', -- 'none' | 'basic' | 'bearer'
    auth_value TEXT NOT NULL DEFAULT '',    -- base64 creds or token (encrypted at rest via key_store)
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS aas_assets (
    id                TEXT PRIMARY KEY,     -- local stable id (uuid)
    connection_id     TEXT,                 -- NULL = manually configured, no server
    aas_id            TEXT NOT NULL,        -- AAS identifier from server
    asset_id          TEXT NOT NULL,        -- Physical asset id
    asset_type        TEXT NOT NULL DEFAULT 'Unknown',
    display_name      TEXT NOT NULL,
    cpu_arch          TEXT,
    ram_kb            INTEGER,
    flash_kb          INTEGER,
    cycle_time_ms     INTEGER,
    safety_category   TEXT,
    protocols         TEXT NOT NULL DEFAULT '[]',   -- JSON array of protocol strings
    capability_set    TEXT NOT NULL DEFAULT '[]',   -- JSON array of capability strings
    submodels_json    TEXT NOT NULL DEFAULT '{}',   -- full submodel cache
    active            INTEGER NOT NULL DEFAULT 0,   -- only one asset active at a time
    last_synced       TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_aas_assets_active ON aas_assets(active) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_aas_assets_connection ON aas_assets(connection_id);
