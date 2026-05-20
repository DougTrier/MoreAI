-- 0220_agent_skill_definitions.sql
-- Master catalog of every agent skill. Seeded at startup; never modified by user actions.

CREATE TABLE IF NOT EXISTS agent_skill_definitions (
    id            TEXT PRIMARY KEY,         -- stable slug e.g. "read_file"
    category      TEXT NOT NULL,            -- "file_system" | "terminal" | "git_local" | ...
    label         TEXT NOT NULL,            -- human-readable name
    description   TEXT NOT NULL,            -- what it does
    boundary_type TEXT NOT NULL,            -- "internal" | "external" | "destructive"
    -- internal   = operates inside project working directory only
    -- external   = touches remote systems, web, or paths outside project dir
    -- destructive = irreversible even if local (delete, migrate, publish)
    icon          TEXT NOT NULL DEFAULT '⚙',
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
