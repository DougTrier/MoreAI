-- O5 — Adaptive Replanning
-- ============================
-- When a step in a multi-step task fails, the Adaptive Planner generates a
-- revised plan for the remaining steps. Completed work is preserved; only the
-- path forward changes. Each session stores the original plan, the failure
-- context, and the replanned steps once generated.
--
-- status:
--   pending     → session created, replan not yet generated
--   generating  → LLM call in progress (transient; cleared on next load)
--   approved    → user approved the replan; executor should use replanned_steps_json
--   rejected    → user rejected the replan; executor should abort the task
--
-- governance_check:
--   pass            → replanned steps require no permissions beyond the original plan
--   blocked         → one or more replanned steps require elevated permissions (blocked)
--   expanded_scope  → replanned steps ask for new permissions; user must explicitly approve

CREATE TABLE IF NOT EXISTS replan_sessions (
    id                   TEXT PRIMARY KEY,
    trace_session_id     TEXT NOT NULL DEFAULT '',
    original_steps_json  TEXT NOT NULL,
    completed_step_count INTEGER NOT NULL DEFAULT 0,
    failed_step_id       TEXT NOT NULL DEFAULT '',
    failed_step_label    TEXT NOT NULL DEFAULT '',
    failure_reason       TEXT NOT NULL DEFAULT '',
    replanned_steps_json TEXT,
    replan_model         TEXT,
    status               TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','generating','approved','rejected')),
    governance_check     TEXT NOT NULL DEFAULT 'pass'
                         CHECK (governance_check IN ('pass','blocked','expanded_scope')),
    approved_at          TEXT,
    created_at           TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_replan_sessions_status
    ON replan_sessions (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_replan_sessions_trace
    ON replan_sessions (trace_session_id, created_at DESC);
