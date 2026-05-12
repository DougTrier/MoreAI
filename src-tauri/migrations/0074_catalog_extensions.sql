-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0074 — Phase 19D Model Capability Catalog extensions
-- ===============================================================
-- Adds vertical-bucket auto-classification + deprecation lifecycle
-- to the existing model_catalogue (from 0022). Adds catalog_refresh_state
-- table for boot-time refresh metadata.
--
-- See PLAN_MODEL_CAPABILITY_CATALOG.md for the full spec.

ALTER TABLE model_catalogue ADD COLUMN vertical_bucket TEXT;
ALTER TABLE model_catalogue ADD COLUMN deprecation_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE model_catalogue ADD COLUMN deprecated_at TEXT;
ALTER TABLE model_catalogue ADD COLUMN replacement_model_id TEXT;
ALTER TABLE model_catalogue ADD COLUMN auto_discovered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_catalogue ADD COLUMN last_seen_at TEXT;

CREATE INDEX IF NOT EXISTS idx_catalogue_vertical ON model_catalogue(vertical_bucket);
CREATE INDEX IF NOT EXISTS idx_catalogue_dep      ON model_catalogue(deprecation_status);

CREATE TABLE IF NOT EXISTS catalog_refresh_state (
    provider             TEXT PRIMARY KEY NOT NULL,
    last_refreshed_at    TEXT,
    last_check_failed_at TEXT,
    last_error_message   TEXT,
    models_count         INTEGER NOT NULL DEFAULT 0,
    duration_ms          INTEGER
);

-- Backfill: classify the curated rows seeded in 0022 by category.
UPDATE model_catalogue SET vertical_bucket = 'pictures' WHERE category = 'Image Generation' AND vertical_bucket IS NULL;
UPDATE model_catalogue SET vertical_bucket = 'video'    WHERE category = 'Video Generation' AND vertical_bucket IS NULL;
UPDATE model_catalogue SET vertical_bucket = 'audio'    WHERE category = 'Music Generation' AND vertical_bucket IS NULL;
UPDATE model_catalogue SET vertical_bucket = 'chat'     WHERE category IN ('Document Creation', 'Code Creation') AND vertical_bucket IS NULL;
