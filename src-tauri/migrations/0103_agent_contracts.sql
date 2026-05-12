-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Structured agent contracts: typed I/O schemas, allowed tools, failure behavior.

CREATE TABLE IF NOT EXISTS agent_contracts (
    id                TEXT PRIMARY KEY,
    agent_id          TEXT NOT NULL UNIQUE,
    role_description  TEXT NOT NULL DEFAULT '',
    input_schema      TEXT NOT NULL DEFAULT '{}',
    output_schema     TEXT NOT NULL DEFAULT '{}',
    allowed_tools     TEXT NOT NULL DEFAULT '[]',
    validation_rules  TEXT NOT NULL DEFAULT '[]',
    failure_behavior  TEXT NOT NULL DEFAULT 'Retry',
    fallback_agent_id TEXT,
    max_retries       INTEGER NOT NULL DEFAULT 2,
    enabled           INTEGER NOT NULL DEFAULT 1,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_contracts_agent ON agent_contracts(agent_id);

-- Seed built-in contracts
INSERT OR IGNORE INTO agent_contracts (id, agent_id, role_description, failure_behavior, max_retries)
VALUES
    ('builtin-chat',    'ChatAgent',    'General-purpose conversational AI agent',   'Retry',    2),
    ('builtin-code',    'CodeAgent',    'Code generation and refactoring specialist','Retry',    2),
    ('builtin-research','ResearchAgent','Web and knowledge base research specialist','Escalate', 1),
    ('builtin-summary', 'SummarizationAgent','Text summarization and extraction',   'Retry',    2),
    ('builtin-media',   'MediaAgent',   'Image, audio, and video generation',        'Abort',    0),
    ('builtin-orch',    'OrchestratorAgent','Multi-agent workflow orchestrator',     'Escalate', 1),
    ('builtin-redteam', 'RedTeamAgent', 'Adversarial testing and security review',  'Retry',    1);
