-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0004 — Session Errors
-- =================================
-- Dedicated error record table for structured error capture per model
-- per session. Separate from session_responses to allow rich error
-- classification (error_code, http_status) without polluting the
-- response content row. A session may have zero or many error rows.
-- CASCADE deletes error rows when a session is deleted.
-- Idempotent: CREATE TABLE IF NOT EXISTS guards repeat execution.

CREATE TABLE IF NOT EXISTS session_errors (
    id               TEXT PRIMARY KEY NOT NULL,
    session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    model_id         TEXT NOT NULL,
    error_code       TEXT,            -- e.g. 'CONNECTION_REFUSED', 'RATE_LIMITED', 'TIMEOUT'
    http_status      INTEGER,         -- HTTP status code if applicable
    error_message    TEXT NOT NULL,
    occurred_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_errors_session_id ON session_errors(session_id);
CREATE INDEX IF NOT EXISTS idx_session_errors_model_id   ON session_errors(model_id);
