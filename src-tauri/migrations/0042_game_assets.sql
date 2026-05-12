-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Phase 17 — Game & Asset Creation Studio

CREATE TABLE IF NOT EXISTS asset_packs (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    pack_type   TEXT NOT NULL DEFAULT 'mixed' CHECK(pack_type IN ('sprites','textures','ui','dataset','mixed')),
    asset_count INTEGER NOT NULL DEFAULT 0,
    export_path TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS game_assets (
    id          TEXT PRIMARY KEY,
    pack_id     TEXT REFERENCES asset_packs(id) ON DELETE CASCADE,
    asset_type  TEXT NOT NULL CHECK(asset_type IN ('sprite_sheet','texture','ui_element','dataset_image','other')),
    prompt      TEXT NOT NULL DEFAULT '',
    file_path   TEXT NOT NULL,
    file_name   TEXT NOT NULL,
    tags        TEXT NOT NULL DEFAULT '',
    width_px    INTEGER NOT NULL DEFAULT 0,
    height_px   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ga_pack ON game_assets(pack_id);
CREATE INDEX IF NOT EXISTS idx_ga_type ON game_assets(asset_type);
