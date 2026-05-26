-- 0287_shell_skills.sql
-- D2: Shell Skill Registry — governed execution layer for DugBee Work Assist
--
-- Tier 0: BLOCKED  — permanently blocked, cannot be approved under any circumstances
-- Tier 1: Read     — safe, read-only gather commands, no approval needed
-- Tier 2: Repair   — reversible repair commands, requires explicit user approval
-- Tier 3: Destructive — irreversible, requires hard gate + spoken read-back

CREATE TABLE IF NOT EXISTS shell_skills (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL,
    tier              INTEGER NOT NULL CHECK (tier IN (0, 1, 2, 3)),
    command           TEXT NOT NULL,
    requires_approval INTEGER NOT NULL DEFAULT 1,  -- 0 = no, 1 = yes
    reversible        INTEGER NOT NULL DEFAULT 0,
    undo_command      TEXT,              -- tier-2 undo path (optional)
    success_pattern   TEXT,             -- regex pattern to verify success in stdout
    enabled           INTEGER NOT NULL DEFAULT 1,
    platform          TEXT NOT NULL DEFAULT 'windows',
    category          TEXT NOT NULL DEFAULT 'general',
    -- Execution log fields (updated on each invoke)
    last_run_at       TEXT,
    last_exit_code    INTEGER,
    last_output_snippet TEXT,           -- first 200 chars of last output
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_shell_skills_tier     ON shell_skills (tier);
CREATE INDEX IF NOT EXISTS idx_shell_skills_category ON shell_skills (category);
CREATE INDEX IF NOT EXISTS idx_shell_skills_enabled  ON shell_skills (enabled);
