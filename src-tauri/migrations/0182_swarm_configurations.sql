-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
--
-- 0182_swarm_configurations.sql — Swarm Configuration Persistence Table
-- ======================================================================
-- Stores Easy Button / Auto-Swarm configurations built by the swarm builder.
-- One row per configuration. Supports Quick Resume (Gate 8) by persisting
-- the last-used swarm layout so users can restore it in under 3 seconds.
--
-- mode:        'local' | 'full'
-- intent:      'code' | 'writing' | 'general'
-- gpu_lanes:   JSON array of Ollama model tags assigned to GPU
-- ram_lanes:   JSON array of BitNet model tags assigned to RAM/CPU
-- api_lanes:   JSON array of model registry IDs (online providers)
-- vram_budget_mb / ram_budget_mb: headroom values at time of configuration
--
-- IMMUTABLE: Do not modify this file after applying.

CREATE TABLE IF NOT EXISTS swarm_configurations (
    id              TEXT PRIMARY KEY,
    mode            TEXT NOT NULL,
    intent          TEXT NOT NULL,
    gpu_lanes       TEXT NOT NULL,
    ram_lanes       TEXT NOT NULL,
    api_lanes       TEXT NOT NULL,
    vram_budget_mb  INTEGER NOT NULL,
    ram_budget_mb   INTEGER NOT NULL,
    created_at      TEXT NOT NULL,
    last_used_at    TEXT
);
