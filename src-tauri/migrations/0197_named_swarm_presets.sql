-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
--
-- 0197_named_swarm_presets.sql — Named Swarm Presets
-- ====================================================
-- User-defined named sets of model IDs + instance counts that can be
-- recalled from anywhere in the application (IDE, Chat, etc.).
--
-- named_swarm_presets     — one row per named preset
-- named_swarm_preset_members — one row per model in that preset
--
-- When a model is deleted from the models table, its rows in
-- named_swarm_preset_members are removed automatically (ON DELETE CASCADE
-- on model_id).  Presets that become empty surface a warning on load.
--
-- IMMUTABLE: Do not modify this file after applying.

CREATE TABLE IF NOT EXISTS named_swarm_presets (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS named_swarm_preset_members (
    preset_id      TEXT    NOT NULL REFERENCES named_swarm_presets(id) ON DELETE CASCADE,
    model_id       TEXT    NOT NULL,
    instance_count INTEGER NOT NULL DEFAULT 1,
    sort_order     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (preset_id, model_id)
);

CREATE INDEX IF NOT EXISTS idx_nspm_model_id ON named_swarm_preset_members(model_id);
