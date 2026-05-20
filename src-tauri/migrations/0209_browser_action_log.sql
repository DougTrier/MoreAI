-- Migration: 0209_browser_action_log
-- Created: 2026-05-18

CREATE TABLE IF NOT EXISTS browser_action_log (
    id TEXT PRIMARY KEY,
    browser_session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    action_type TEXT NOT NULL,
    action_params TEXT,
    result_text TEXT,
    screenshot_path TEXT,
    page_url TEXT,
    page_title TEXT,
    success INTEGER NOT NULL DEFAULT 1,
    error_message TEXT,
    duration_ms INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_browser_action_session ON browser_action_log(browser_session_id);
CREATE INDEX IF NOT EXISTS idx_browser_action_step ON browser_action_log(browser_session_id, step_number);
