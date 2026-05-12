-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0003 — Session Responses
-- =====================================
-- One row per model per session. content accumulates streamed chunks.
-- Rows are written as chunks arrive — not after completion (AI-5).
-- A failed model writes an error row here; it does not prevent other
-- model rows from completing. Foreign key CASCADE deletes response
-- rows when a session is deleted.
-- Idempotent: CREATE TABLE IF NOT EXISTS guards repeat execution.

CREATE TABLE IF NOT EXISTS session_responses (
    id               TEXT PRIMARY KEY NOT NULL,
    session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    model_id         TEXT NOT NULL,
    content          TEXT NOT NULL DEFAULT '',    -- accumulated response content
    chunks_received  INTEGER NOT NULL DEFAULT 0,
    status           TEXT NOT NULL DEFAULT 'streaming' CHECK (status IN (
                         'streaming',
                         'complete',
                         'error',
                         'cancelled'
                     )),
    error_message    TEXT,
    started_at       TEXT NOT NULL,
    completed_at     TEXT,
    latency_ms       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_session_responses_session_id ON session_responses(session_id);
CREATE INDEX IF NOT EXISTS idx_session_responses_model_id   ON session_responses(model_id);
CREATE INDEX IF NOT EXISTS idx_session_responses_status     ON session_responses(status);
