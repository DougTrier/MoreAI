-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0115: AI Workflow Coach Recommendations

CREATE TABLE IF NOT EXISTS coach_recommendations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    estimated_savings_label TEXT NOT NULL DEFAULT '',
    action_command_json TEXT NOT NULL DEFAULT '{}',
    dismissed INTEGER NOT NULL DEFAULT 0,
    snoozed_until TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_coach_rec_dismissed ON coach_recommendations(dismissed);
CREATE INDEX IF NOT EXISTS idx_coach_rec_created   ON coach_recommendations(created_at);
