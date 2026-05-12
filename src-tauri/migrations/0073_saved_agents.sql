-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0073 — Saved Agent presets (T3.5 of PLAN_AGENT_BUILDER.md)
-- ====================================================================
-- Persists named Agent Builder configurations: privacy level, budget,
-- preferred providers, capability assignments. User can save multiple
-- agents (e.g. "Code Review Agent", "Research Agent") and load by name.

CREATE TABLE IF NOT EXISTS saved_agents (
    id           TEXT PRIMARY KEY NOT NULL,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    config_json  TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_saved_agents_updated ON saved_agents(updated_at DESC);
