-- 0289_work_assist.sql
-- D5: Work Assist — diagnostic-and-repair session log
--
-- Each diagnostic run is one session. The session tracks:
--   1. Which category (dns | printer | disk | network | services)
--   2. The gather phase — which skills ran and their output
--   3. The analysis — what the brain concluded
--   4. The proposed repair — which skill to run + reasoning
--   5. The repair result — what happened after approval
--
-- Sessions are created by work_assist_start(), updated through each phase,
-- and queried by the dashboard for history.

CREATE TABLE IF NOT EXISTS work_assist_sessions (
    id              TEXT PRIMARY KEY,
    category        TEXT NOT NULL,    -- 'dns' | 'printer' | 'disk' | 'network' | 'services'
    status          TEXT NOT NULL DEFAULT 'gathering',
                                      -- 'gathering' | 'analyzing' | 'repair_proposed'
                                      -- | 'awaiting_approval' | 'repairing' | 'done' | 'failed'
    gather_skills   TEXT NOT NULL DEFAULT '[]', -- JSON array of skill IDs that were run
    gather_output   TEXT,              -- combined stdout from all gather skills (truncated to 8KB)
    analysis        TEXT,              -- brain response: what is wrong and what to do
    repair_skill_id TEXT,              -- which skill to run for repair (may be null = no action needed)
    repair_reasoning TEXT,             -- why this repair was chosen
    repair_result   TEXT,              -- final spoken_summary from the repair skill
    repair_success  INTEGER,           -- 1 = succeeded, 0 = failed, null = not run
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_work_assist_category  ON work_assist_sessions (category);
CREATE INDEX IF NOT EXISTS idx_work_assist_status    ON work_assist_sessions (status);
CREATE INDEX IF NOT EXISTS idx_work_assist_created   ON work_assist_sessions (created_at);
