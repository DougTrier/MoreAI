-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0119: Extend user_behavior_profile for behavior_tracker.rs
-- The 0107 migration stored everything as JSON blobs; behavior_tracker.rs
-- needs flat scalar columns for EMA-based tracking.

ALTER TABLE user_behavior_profile ADD COLUMN preferred_task_types TEXT NOT NULL DEFAULT '{}';
ALTER TABLE user_behavior_profile ADD COLUMN peak_usage_hours      TEXT NOT NULL DEFAULT '{}';
ALTER TABLE user_behavior_profile ADD COLUMN avg_session_length_mins REAL NOT NULL DEFAULT 5.0;
ALTER TABLE user_behavior_profile ADD COLUMN quality_threshold     REAL NOT NULL DEFAULT 0.7;
ALTER TABLE user_behavior_profile ADD COLUMN cost_sensitivity      TEXT NOT NULL DEFAULT 'balanced';
ALTER TABLE user_behavior_profile ADD COLUMN total_sessions        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_behavior_profile ADD COLUMN total_tokens_used     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_behavior_profile ADD COLUMN last_updated          TEXT;
