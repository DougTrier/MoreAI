-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Single-row behavioral profile learned from user session patterns.

CREATE TABLE IF NOT EXISTS user_behavior_profile (
    id                  TEXT PRIMARY KEY DEFAULT 'singleton',
    preferred_models    TEXT NOT NULL DEFAULT '{}',
    editing_behavior    TEXT NOT NULL DEFAULT '{}',
    approval_tendencies TEXT NOT NULL DEFAULT '{}',
    workflow_habits     TEXT NOT NULL DEFAULT '{}',
    coding_style        TEXT NOT NULL DEFAULT '{}',
    session_timing      TEXT NOT NULL DEFAULT '{}',
    last_updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO user_behavior_profile (id) VALUES ('singleton');
