-- O13 — Context Window Budget Manager
-- Stores per-session context window usage snapshots with priority-tier breakdown.
-- Populated by analyze_context_budgets — reads execution_traces + swarm_messages + models.
-- No prompt content stored. All data derived from token counts already in the DB.

CREATE TABLE IF NOT EXISTS context_budget_snapshots (
    id               TEXT    PRIMARY KEY,
    session_id       TEXT    NOT NULL,
    model_id         TEXT    NOT NULL,
    window_limit     INTEGER NOT NULL,   -- model max_context_tokens (or sensible default)
    tokens_used      INTEGER NOT NULL,   -- tokens_in from execution_traces
    pressure_pct     REAL    NOT NULL,   -- tokens_used / window_limit * 100
    tier_system      INTEGER NOT NULL DEFAULT 0,  -- system prompt + governance (fixed)
    tier_task        INTEGER NOT NULL DEFAULT 0,  -- task instructions (fixed)
    tier_history     INTEGER NOT NULL DEFAULT 0,  -- conversation history (managed)
    tier_files       INTEGER NOT NULL DEFAULT 0,  -- relevant files / context (managed)
    tier_speculative INTEGER NOT NULL DEFAULT 0,  -- speculative context (first to evict)
    pressure_event   TEXT,   -- NULL | 'distill_history' | 'evict_speculative' | 'distill_files'
    created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- One row per (session, model) — upserted when analysis runs
CREATE UNIQUE INDEX IF NOT EXISTS idx_cbs_session_model ON context_budget_snapshots(session_id, model_id);
CREATE INDEX IF NOT EXISTS idx_cbs_pressure  ON context_budget_snapshots(pressure_pct DESC);
CREATE INDEX IF NOT EXISTS idx_cbs_event     ON context_budget_snapshots(pressure_event) WHERE pressure_event IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cbs_created   ON context_budget_snapshots(created_at DESC);
