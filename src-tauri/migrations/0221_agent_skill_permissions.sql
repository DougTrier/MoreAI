-- 0221_agent_skill_permissions.sql
-- Global default approval modes and per-agent overrides.
-- approval_mode: "auto_approve" | "ask" | "blocked"
-- External/destructive skills hard-cap at "ask" in Rust regardless of this value.

CREATE TABLE IF NOT EXISTS agent_skill_defaults (
    skill_id      TEXT PRIMARY KEY REFERENCES agent_skill_definitions(id),
    approval_mode TEXT NOT NULL DEFAULT 'ask',  -- global default for this skill
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_skill_overrides (
    id            TEXT PRIMARY KEY,
    agent_id      TEXT NOT NULL,
    skill_id      TEXT NOT NULL REFERENCES agent_skill_definitions(id),
    approval_mode TEXT NOT NULL,  -- overrides global default for this agent only
    updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(agent_id, skill_id)
);

CREATE INDEX IF NOT EXISTS idx_skill_overrides_agent ON agent_skill_overrides(agent_id);

CREATE TABLE IF NOT EXISTS agent_skill_approval_log (
    id            TEXT PRIMARY KEY,
    agent_id      TEXT NOT NULL,
    skill_id      TEXT NOT NULL,
    context_json  TEXT NOT NULL DEFAULT '{}',  -- path/command/url being approved
    decision      TEXT NOT NULL,               -- "approved" | "denied" | "auto"
    auto_approve_saved INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_approval_log_agent ON agent_skill_approval_log(agent_id, created_at DESC);
