-- Migration 0212: Browser Session Profiles
-- Stores metadata for persistent browser sessions. Cookies are stored in keys.db.

CREATE TABLE IF NOT EXISTS browser_session_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    start_url TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
);
