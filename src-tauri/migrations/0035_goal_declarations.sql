-- 0035_goal_declarations.sql
-- Goal Drift Detector for Phase 8: records the declared intent of a task or run.
-- At each checkpoint the Detector compares current output against the goal declaration.
-- Linked to workflow_run_steps via run_id + step_id for audit trail.
-- status: 'active' | 'on_track' | 'drifted' | 'completed' | 'cancelled'

CREATE TABLE IF NOT EXISTS goal_declarations (
    goal_id              TEXT PRIMARY KEY,           -- UUID
    run_id               TEXT,                       -- nullable: links to workflow_runs
    session_id           TEXT,                       -- nullable: links to sessions
    goal_text            TEXT NOT NULL,              -- original declared goal
    acceptance_criteria  TEXT,                       -- JSON array of criteria strings
    out_of_scope         TEXT,                       -- JSON array of out-of-scope strings
    keywords             TEXT,                       -- JSON array auto-extracted from goal_text
    status               TEXT NOT NULL DEFAULT 'active'
                         CHECK(status IN ('active', 'on_track', 'drifted', 'completed', 'cancelled')),
    drift_signals_json   TEXT,                       -- JSON array of detected drift signals
    checked_at           TEXT,                       -- last drift check timestamp
    created_at           TEXT NOT NULL,
    completed_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_goal_run_id ON goal_declarations(run_id);
CREATE INDEX IF NOT EXISTS idx_goal_status ON goal_declarations(status);
