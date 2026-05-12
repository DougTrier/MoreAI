-- Migration 0137: Execution Traces

CREATE TABLE IF NOT EXISTS execution_traces (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    task_type TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    tokens_in INTEGER NOT NULL,
    tokens_out INTEGER NOT NULL,
    cache_hit BOOLEAN NOT NULL DEFAULT 0,
    confidence_score REAL,
    retries INTEGER NOT NULL DEFAULT 0,
    output_accepted BOOLEAN NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_traces_session ON execution_traces(session_id);
