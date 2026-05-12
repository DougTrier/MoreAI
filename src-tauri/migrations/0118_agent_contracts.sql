-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Structured Agent Contracts table for Phase 3 Self-Optimizing Execution.

DROP TABLE IF EXISTS agent_contracts;

CREATE TABLE agent_contracts (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    role_description TEXT NOT NULL,
    input_schema_json TEXT NOT NULL,
    output_schema_json TEXT NOT NULL,
    allowed_tools_json TEXT NOT NULL,
    validation_rules_json TEXT NOT NULL,
    failure_behavior TEXT NOT NULL,
    fallback_agent_id TEXT,
    max_retries INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

DROP INDEX IF EXISTS idx_agent_contracts_agent_id;
CREATE INDEX idx_agent_contracts_agent_id ON agent_contracts(agent_id);
