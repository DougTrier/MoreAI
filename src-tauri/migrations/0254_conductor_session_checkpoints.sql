-- Migration 0254 — Phase 9C: Session Checkpoints
-- Lightweight snapshots of conductor session state taken before risky operations.
-- Enables "back to green" recovery: if something goes wrong, create a new session
-- pre-populated from a checkpoint. Does NOT revert in-place — avoids mutation ambiguity.
-- Retained permanently; checkpoint audit trail is part of the provenance record.

CREATE TABLE conductor_session_checkpoints (
    id                TEXT    PRIMARY KEY,
    session_id        TEXT    NOT NULL REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    checkpoint_reason TEXT    NOT NULL DEFAULT 'manual',
    session_snapshot  TEXT    NOT NULL DEFAULT '{}',   -- JSON: key conductor_sessions fields
    workers_snapshot  TEXT    NOT NULL DEFAULT '[]',   -- JSON: worker_config_json at checkpoint
    task_description  TEXT    NOT NULL DEFAULT '',
    created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_csc_session ON conductor_session_checkpoints(session_id, created_at);
