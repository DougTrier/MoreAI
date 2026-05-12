-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0018 — Extend sessions.status CHECK constraint
-- =========================================================
-- SQLite does not support ALTER TABLE ... MODIFY COLUMN, so the sessions
-- table must be recreated to change its CHECK constraint.
-- Adds 'blocked' and 'error' to the permitted status values.
--   blocked : execution prevented by governance/boundary policy before any model ran.
--   error   : all models in the session returned an error.
-- Child tables (session_responses, execution_metrics) reference sessions(id)
-- with ON DELETE CASCADE. SQLite does not enforce FK constraints on DROP TABLE
-- (only on child-table INSERT/UPDATE), so the recreation is safe.

CREATE TABLE sessions_new (
    id                TEXT PRIMARY KEY NOT NULL,
    prompt            TEXT NOT NULL,
    selected_models   TEXT NOT NULL,
    context_files     TEXT NOT NULL DEFAULT '[]',
    status            TEXT NOT NULL DEFAULT 'running' CHECK (status IN (
                          'running',
                          'complete',
                          'partial',
                          'error',
                          'cancelled',
                          'blocked'
                      )),
    created_at        TEXT NOT NULL,
    completed_at      TEXT,
    governance_hash   TEXT,
    governance_files  TEXT,
    boundary_decision TEXT
);

INSERT INTO sessions_new
    SELECT id, prompt, selected_models, context_files, status,
           created_at, completed_at, governance_hash, governance_files, boundary_decision
    FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;

CREATE INDEX IF NOT EXISTS idx_sessions_status     ON sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions(created_at DESC);
