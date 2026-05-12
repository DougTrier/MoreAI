CREATE TABLE IF NOT EXISTS execution_metrics (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    source_class TEXT NOT NULL,
    start_ts TEXT NOT NULL,
    end_ts TEXT,
    latency_ms INTEGER,
    status TEXT NOT NULL,
    error_code TEXT,
    retry_count INTEGER DEFAULT 0,
    input_bytes INTEGER DEFAULT 0,
    output_bytes INTEGER DEFAULT 0,
    token_estimate_in INTEGER DEFAULT 0,
    token_estimate_out INTEGER DEFAULT 0,
    context_bytes INTEGER DEFAULT 0,
    governance_hash TEXT,
    boundary_decision TEXT,
    FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(model_id) REFERENCES models(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_execution_metrics_session_id ON execution_metrics(session_id);
CREATE INDEX IF NOT EXISTS idx_execution_metrics_model_id ON execution_metrics(model_id);
