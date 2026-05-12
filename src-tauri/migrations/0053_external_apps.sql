-- Phase 30: External Application Control Layer
-- Authorized external applications as governed workers

CREATE TABLE IF NOT EXISTS external_apps (
    id               TEXT PRIMARY KEY,
    display_name     TEXT NOT NULL,
    exe_path         TEXT,
    execution_mode   TEXT NOT NULL DEFAULT 'cli', -- 'cli' | 'scripted' | 'ui_automation'
    version_pattern  TEXT,
    script_api       TEXT,
    allowed_actions  TEXT NOT NULL DEFAULT '[]',  -- JSON array of capability IDs
    blocked_actions  TEXT NOT NULL DEFAULT '[]',  -- JSON array of blocked capability IDs
    execution_context TEXT NOT NULL DEFAULT 'local_only',
    requires_approval INTEGER NOT NULL DEFAULT 1,
    authorized       INTEGER NOT NULL DEFAULT 1,
    notes            TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS app_capabilities (
    id            TEXT PRIMARY KEY,
    app_id        TEXT NOT NULL REFERENCES external_apps(id) ON DELETE CASCADE,
    capability_id TEXT NOT NULL,
    description   TEXT NOT NULL,
    params_schema TEXT,
    UNIQUE(app_id, capability_id)
);

CREATE TABLE IF NOT EXISTS app_executions (
    id              TEXT PRIMARY KEY,
    app_id          TEXT NOT NULL REFERENCES external_apps(id) ON DELETE CASCADE,
    capability_ids  TEXT NOT NULL DEFAULT '[]',  -- JSON array
    script_text     TEXT,
    output_path     TEXT,
    status          TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'running' | 'success' | 'failed' | 'blocked'
    error           TEXT,
    executed_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_app_capabilities_app_id ON app_capabilities(app_id);
CREATE INDEX IF NOT EXISTS idx_app_executions_app_id   ON app_executions(app_id);
CREATE INDEX IF NOT EXISTS idx_app_executions_status   ON app_executions(status);
