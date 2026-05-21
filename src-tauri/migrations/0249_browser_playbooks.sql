-- Migration 0249 — browser_playbooks
-- Recorded browser action sequences (Phase 7.5 — Browser Action Replay).
-- Each row is one saved playbook. Steps stored as JSON array.
-- Playback passes through the full governance pipeline — every step
-- requires the same approvals as if a human issued it.

CREATE TABLE browser_playbooks (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    steps_json  TEXT NOT NULL DEFAULT '[]',
    -- Array of: { action, target_selector, value, domain,
    --             timestamp, screenshot_hash }
    domain      TEXT NOT NULL DEFAULT '',   -- primary domain this playbook targets
    step_count  INTEGER NOT NULL DEFAULT 0,
    last_run_at TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_browser_playbooks_domain
    ON browser_playbooks(domain);
