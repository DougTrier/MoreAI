-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0021 — Restore cost_tier and shareable columns on models
-- ==================================================================
-- Migration 0020 recreated the models table but omitted cost_tier and shareable
-- (added in 0016). This migration adds them back with the same defaults.

ALTER TABLE models ADD COLUMN cost_tier TEXT NOT NULL DEFAULT 'free';
ALTER TABLE models ADD COLUMN shareable INTEGER NOT NULL DEFAULT 0;
