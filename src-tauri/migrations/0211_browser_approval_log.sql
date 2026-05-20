-- Migration 0211: Browser Approval Log
-- Stores high-risk browser action approval states.

CREATE TABLE IF NOT EXISTS browser_approval_log (
    id TEXT PRIMARY KEY,
    browser_session_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    action_params TEXT,
    risk_tier TEXT NOT NULL,
    risk_reason TEXT,
    decision TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_approval_session ON browser_approval_log(browser_session_id);
