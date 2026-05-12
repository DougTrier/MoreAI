-- Migration 0139: Swarm Traces

CREATE TABLE IF NOT EXISTS swarm_traces (
    id TEXT PRIMARY KEY NOT NULL,
    swarm_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    tokens_in INTEGER NOT NULL,
    tokens_out INTEGER NOT NULL,
    confidence_score REAL,
    branch_convergence BOOLEAN NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_swarm_traces_swarm ON swarm_traces(swarm_id);
