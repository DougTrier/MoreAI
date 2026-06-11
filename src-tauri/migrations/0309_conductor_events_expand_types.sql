-- Migration 0309 — expand conductor_events CHECK constraint
-- The original constraint (0246) was written before full conductor orchestration
-- was implemented. Several new event types are now emitted by the engine:
--   planning_start, plan_produced, task_failed, task_completed,
--   session_complete, cost_recorded
-- SQLite cannot ALTER a CHECK constraint in place — requires table recreation.

PRAGMA foreign_keys = OFF;

CREATE TABLE conductor_events_new (
    id                          TEXT PRIMARY KEY,
    session_id                  TEXT NOT NULL
                                REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    worker_model_id             TEXT NOT NULL,
    role_label                  TEXT NOT NULL DEFAULT '',
    event_type                  TEXT NOT NULL
                                CHECK(event_type IN (
                                    'task_assigned',
                                    'file_claimed',
                                    'task_started',
                                    'task_done',
                                    'handoff_requested',
                                    'blocked',
                                    'review_requested',
                                    'review_passed',
                                    'review_failed',
                                    'error',
                                    'planning_start',
                                    'plan_produced',
                                    'task_failed',
                                    'task_completed',
                                    'session_complete',
                                    'cost_recorded'
                                )),
    detail_json                 TEXT NOT NULL DEFAULT '{}',
    audit_verdict               TEXT
                                CHECK(audit_verdict IS NULL OR audit_verdict IN (
                                    'pass', 'pass_with_notes', 'revise', 'fail'
                                )),
    revision_target_worker_id   TEXT,
    revision_instructions       TEXT NOT NULL DEFAULT '',
    occurred_at                 TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO conductor_events_new
SELECT * FROM conductor_events;

DROP TABLE conductor_events;

ALTER TABLE conductor_events_new RENAME TO conductor_events;

CREATE INDEX IF NOT EXISTS idx_conductor_events_session
    ON conductor_events(session_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_conductor_events_worker
    ON conductor_events(worker_model_id, occurred_at DESC);

PRAGMA foreign_keys = ON;
