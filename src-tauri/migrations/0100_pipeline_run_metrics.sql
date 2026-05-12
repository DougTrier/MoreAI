CREATE TABLE IF NOT EXISTS pipeline_run_metrics (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    step_metrics_json TEXT NOT NULL,
    total_latency_ms INTEGER NOT NULL,
    total_cost_usd REAL NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS optimization_proposals (
    id TEXT PRIMARY KEY,
    pipeline_id TEXT NOT NULL,
    proposal_type TEXT NOT NULL,
    description TEXT NOT NULL,
    estimated_improvement_pct REAL NOT NULL,
    new_pipeline_config_json TEXT NOT NULL,
    old_pipeline_config_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', -- pending, accepted, declined, tried
    created_at TEXT NOT NULL
);
