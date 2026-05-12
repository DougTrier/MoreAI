-- Phase 25: Workflow Calendar & Scheduler

CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    workflow_id         TEXT,
    system_template_id  TEXT,
    cron_expr           TEXT NOT NULL,
    next_run_at         TEXT,
    last_run_at         TEXT,
    last_status         TEXT,
    status              TEXT NOT NULL DEFAULT 'active',
    execution_profile   TEXT NOT NULL DEFAULT 'balanced',
    model_update_policy TEXT NOT NULL DEFAULT 'require_approval',
    budget_cap_cents    INTEGER NOT NULL DEFAULT 0,
    approval_required   INTEGER NOT NULL DEFAULT 0,
    run_count           INTEGER NOT NULL DEFAULT 0,
    confidence_avg      REAL,
    suspension_reason   TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_sched_jobs_next ON scheduled_jobs(next_run_at, status);

CREATE TABLE IF NOT EXISTS scheduled_runs (
    id               TEXT PRIMARY KEY,
    job_id           TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
    workflow_run_id  TEXT,
    status           TEXT NOT NULL DEFAULT 'pending',
    triggered_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    completed_at     TEXT,
    cost_cents       INTEGER,
    confidence_score REAL,
    version_drift    TEXT,
    notes            TEXT
);

CREATE INDEX IF NOT EXISTS idx_sched_runs_job ON scheduled_runs(job_id);
CREATE INDEX IF NOT EXISTS idx_sched_runs_triggered ON scheduled_runs(triggered_at);
