-- Migration 0225 — CLI Integrations: external app connection registry
-- Tracks every external application that has been registered with
-- the CLI Bus (Claude Desktop, Copilot, ChatGPT, LM Studio, etc.)

CREATE TABLE IF NOT EXISTS cli_integrations (
    id              TEXT PRIMARY KEY,
    app_name        TEXT NOT NULL UNIQUE,
    enabled         INTEGER NOT NULL DEFAULT 0,
    mode            TEXT NOT NULL DEFAULT 'passive',
    transport       TEXT NOT NULL DEFAULT 'startup_config',
    detected        INTEGER NOT NULL DEFAULT 0,
    detection_path  TEXT,
    auth_ref        TEXT,
    rules_installed INTEGER NOT NULL DEFAULT 0,
    rules_path      TEXT,
    last_seen_at    TEXT,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed the known integration entries so the Settings panel always has
-- a full list, even before any are configured.
INSERT OR IGNORE INTO cli_integrations (id, app_name, transport) VALUES
    ('int-claude-desktop', 'claude-desktop',    'mcp'),
    ('int-copilot',        'copilot',           'startup_config'),
    ('int-chatgpt',        'chatgpt-desktop',   'startup_config'),
    ('int-antigravity',    'antigravity',       'startup_config'),
    ('int-lm-studio',      'lm-studio',         'websocket'),
    ('int-ollama',         'ollama',            'rest'),
    ('int-cursor',         'cursor',            'startup_config'),
    ('int-continue',       'continue-dev',      'startup_config'),
    ('int-aider',          'aider',             'subprocess'),
    ('int-open-interp',    'open-interpreter',  'subprocess');
