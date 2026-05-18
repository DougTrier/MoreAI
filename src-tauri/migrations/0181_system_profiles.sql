-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
--
-- 0181_system_profiles.sql — System Hardware Profile Table
-- =========================================================
-- Stores the result of each hardware scan (scan_hardware command).
-- One row per scan. Used by the headroom calculator and swarm builder
-- to determine which AI models can run on the local machine.
--
-- IMMUTABLE: Do not modify this file after applying.
-- All schema changes must be additive new migration files.

CREATE TABLE IF NOT EXISTS system_profiles (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    vram_total_mb     INTEGER NOT NULL DEFAULT 0,
    vram_available_mb INTEGER NOT NULL DEFAULT 0,
    ram_total_mb      INTEGER NOT NULL DEFAULT 0,
    cpu_cores         INTEGER NOT NULL DEFAULT 0,
    disk_free_gb      INTEGER NOT NULL DEFAULT 0,
    has_gpu           INTEGER NOT NULL DEFAULT 0,
    gpu_name          TEXT,
    scanned_at        TEXT NOT NULL
);
