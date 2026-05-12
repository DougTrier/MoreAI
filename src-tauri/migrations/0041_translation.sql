-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Phase 16 — Real-Time AI Translation history

CREATE TABLE IF NOT EXISTS translation_history (
    id          TEXT PRIMARY KEY,
    source_text TEXT NOT NULL,
    translated  TEXT NOT NULL,
    from_lang   TEXT NOT NULL,
    to_lang     TEXT NOT NULL,
    char_count  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_th_created ON translation_history(created_at DESC);
