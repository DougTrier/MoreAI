-- Migration 0138: Pipeline Traces

CREATE TABLE IF NOT EXISTS pipeline_traces (
    id TEXT PRIMARY KEY NOT NULL,
    pipeline_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    tool TEXT NOT NULL,
    model_id TEXT,
    latency_ms INTEGER NOT NULL,
    tokens_in INTEGER NOT NULL,
    tokens_out INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pipeline_traces_run ON pipeline_traces(run_id);
