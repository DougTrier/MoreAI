-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0002 — Sessions
-- ==========================
-- Creates the sessions table: one row per prompt submission.
-- Session row is written BEFORE any model tasks are spawned (AI-5).
-- selected_models stores a JSON array of model IDs active at submission time.
-- status reflects the aggregate state across all model responses.
-- Idempotent: CREATE TABLE IF NOT EXISTS guards repeat execution.

CREATE TABLE IF NOT EXISTS sessions (
    id               TEXT PRIMARY KEY NOT NULL,
    prompt           TEXT NOT NULL,
    selected_models  TEXT NOT NULL,   -- JSON array: ["model-id-1", "model-id-2"]
    status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN (
                         'running',
                         'complete',
                         'partial',
                         'cancelled'
                     )),
    created_at       TEXT NOT NULL,
    completed_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_status     ON sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions(created_at DESC);
