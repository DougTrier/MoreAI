-- Migration 0310 - allow audit and repair conductor event types
--
-- Migration 0309 expanded conductor_events for the first full Conductor runner,
-- but the production execution path also emits audit/repair lifecycle events.
-- Existing installs that already ran 0309 need this follow-up recreation so the
-- CHECK constraint matches the engine's real event stream.

PRAGMA foreign_keys = OFF;

DROP VIEW IF EXISTS model_selection_view_v2;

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
                                    'audit_completed',
                                    'repair_assigned',
                                    'repair_failed',
                                    'repair_completed',
                                    'final_audit_completed',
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

CREATE VIEW IF NOT EXISTS model_selection_view_v2 AS
SELECT
    o.offering_id,
    o.display_name,
    o.enabled,
    o.availability_status,
    r.route_kind,
    r.locality,
    r.billing_class,
    r.transport_adapter,
    pr.credential_status,
    pr.liveness_status,
    pr.offering_access_status,
    pr.catalog_access_status,
    CASE
        WHEN o.availability_status = 'deprecated' THEN 'hidden'
        WHEN pr.credential_status IN ('invalid', 'missing') THEN 'blocked'
        WHEN pr.liveness_status IN ('timeout', 'error', 'offline') THEN 'blocked'
        WHEN pr.offering_access_status IN ('invalid_credential', 'payment_required', 'forbidden') THEN 'blocked'
        WHEN pr.credential_status = 'unreachable' THEN 'temporarily_unavailable'
        WHEN pr.offering_access_status IN ('rate_limited', 'server_error') THEN 'temporarily_unavailable'
        ELSE 'selectable'
    END AS selection_status
FROM model_offerings o
JOIN routes r ON o.route_id = r.route_id
LEFT JOIN (
    SELECT offering_id,
           json_extract(result_json, '$.credential_status') as credential_status,
           json_extract(result_json, '$.liveness_status') as liveness_status,
           json_extract(result_json, '$.offering_access_status') as offering_access_status,
           json_extract(result_json, '$.catalog_access_status') as catalog_access_status
    FROM probe_results
    WHERE result_id IN (
        SELECT result_id FROM probe_results pr2
        JOIN probe_runs prr2 ON pr2.run_id = prr2.run_id
        WHERE prr2.offering_id = pr2.offering_id
        ORDER BY prr2.started_at DESC
    )
) pr ON o.offering_id = pr.offering_id
WHERE o.enabled = 1;

PRAGMA foreign_keys = ON;
