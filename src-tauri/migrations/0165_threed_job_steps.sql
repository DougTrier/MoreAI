CREATE TABLE IF NOT EXISTS threed_job_steps (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES threed_jobs(id),
    step_id TEXT NOT NULL,
    status TEXT NOT NULL,
    input_hash TEXT,
    model_id TEXT,
    model_version TEXT,
    settings_hash TEXT,
    started_at TEXT,
    completed_at TEXT,
    cache_hit INTEGER NOT NULL DEFAULT 0
);
