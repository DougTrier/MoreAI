-- Migration 0246 — conductor_events
-- One row per event in a conductor session.
-- Covers the full worker lifecycle: assignment → execution → audit → revision.
-- audit_verdict / revision_target_worker_id / revision_instructions are
-- populated only for 'review_passed' and 'review_failed' event types.

CREATE TABLE conductor_events (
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
                                    'error'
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

CREATE INDEX IF NOT EXISTS idx_conductor_events_session
    ON conductor_events(session_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_conductor_events_worker
    ON conductor_events(worker_model_id, occurred_at DESC);
