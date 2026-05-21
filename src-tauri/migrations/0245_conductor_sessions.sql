-- Migration 0245 — conductor_sessions
-- One row per Conductor Mode orchestration session.
-- Flat sessions: hierarchy_mode=0, parent_session_id=NULL.
-- Hierarchical: a sub-team session has parent_session_id pointing at the Master session.

CREATE TABLE conductor_sessions (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL DEFAULT '',
    orchestrator_model_id TEXT NOT NULL,
    worker_config_json    TEXT NOT NULL DEFAULT '[]',
    -- JSON array of WorkerConfig objects:
    -- [{ model_id, role_label, trust_profile, is_sub_orchestrator }]
    hierarchy_mode        INTEGER NOT NULL DEFAULT 0,  -- 0=flat, 1=hierarchical
    parent_session_id     TEXT,   -- non-null for sub-team sessions
    status                TEXT NOT NULL DEFAULT 'active'
                          CHECK(status IN ('active','paused','completed','aborted')),
    task_description      TEXT NOT NULL DEFAULT '',
    created_at            TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at          TEXT,
    FOREIGN KEY (parent_session_id) REFERENCES conductor_sessions(id)
);

CREATE INDEX IF NOT EXISTS idx_conductor_sessions_status
    ON conductor_sessions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conductor_sessions_parent
    ON conductor_sessions(parent_session_id);
