-- Phase 6 Task 6: Trace Confidence Scoring & Decay
ALTER TABLE execution_traces ADD COLUMN confidence_decay_rate REAL DEFAULT 0.02;
ALTER TABLE execution_traces ADD COLUMN last_confidence_update TEXT;
ALTER TABLE execution_traces ADD COLUMN replay_verifications INTEGER DEFAULT 0;
ALTER TABLE execution_traces ADD COLUMN replay_passes INTEGER DEFAULT 0;

-- Confidence event log for auditability (Task 11 explainability feeds from this)
CREATE TABLE IF NOT EXISTS confidence_events (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    trace_id        TEXT NOT NULL,
    event_type      TEXT NOT NULL,
    -- event_type: replay_pass|replay_fail|downstream_failure|time_decay|manual_reset
    delta           REAL NOT NULL,
    before_score    REAL NOT NULL,
    after_score     REAL NOT NULL,
    reason          TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ce_trace ON confidence_events(trace_id);
CREATE INDEX IF NOT EXISTS idx_ce_type  ON confidence_events(event_type);
CREATE INDEX IF NOT EXISTS idx_et_conf  ON execution_traces(confidence_score);
