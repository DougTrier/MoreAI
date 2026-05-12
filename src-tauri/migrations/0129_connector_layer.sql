-- Migration 0129: Third-Party Connector Layer

CREATE TABLE IF NOT EXISTS connectors (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    auth_type TEXT NOT NULL,
    credential_key_ref TEXT NOT NULL,
    headers_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connector_calls (
    id TEXT PRIMARY KEY NOT NULL,
    connector_id TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    response_status INTEGER NOT NULL,
    response_json TEXT NOT NULL,
    called_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connector_calls_connector ON connector_calls(connector_id);
