-- Migration 0267 — Chat Pipeline Sessions + Artifacts
-- Feature 1: Chat Pipeline (Structured Chat-to-Orchestrator Pipeline)

CREATE TABLE IF NOT EXISTS pipeline_sessions (
    id              TEXT PRIMARY KEY,
    title           TEXT,
    source_chat_id  TEXT,
    step1_transcript TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'active',   -- active | locked | sent
    locked_at       TEXT,
    sent_at         TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS pipeline_artifacts (
    id              TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL REFERENCES pipeline_sessions(id) ON DELETE CASCADE,
    step            INTEGER NOT NULL,   -- 2=roadmap, 3=task_list, 4=handoff
    artifact_type   TEXT NOT NULL,      -- roadmap | task_list | handoff
    content_md      TEXT NOT NULL DEFAULT '',
    content_hash    TEXT NOT NULL DEFAULT '',
    version         INTEGER NOT NULL DEFAULT 1,
    caused_by_msg   TEXT,
    locked          INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_pipeline_artifacts_session ON pipeline_artifacts(session_id, step);
CREATE INDEX IF NOT EXISTS idx_pipeline_sessions_status   ON pipeline_sessions(status, created_at DESC);
