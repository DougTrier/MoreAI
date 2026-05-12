-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Agent-level execution trace records for the Execution Trace Engine.

CREATE TABLE IF NOT EXISTS agent_traces (
    id                   TEXT PRIMARY KEY,
    agent_id             TEXT NOT NULL,
    session_id           TEXT,
    action_type          TEXT NOT NULL,
    latency_ms           INTEGER,
    tokens_in            INTEGER DEFAULT 0,
    tokens_out           INTEGER DEFAULT 0,
    tool_calls           TEXT    DEFAULT '[]',
    output_quality_score REAL    DEFAULT 0.5,
    error_message        TEXT,
    created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_traces_session ON agent_traces(session_id);
CREATE INDEX IF NOT EXISTS idx_agent_traces_agent   ON agent_traces(agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_traces_created ON agent_traces(created_at DESC);
