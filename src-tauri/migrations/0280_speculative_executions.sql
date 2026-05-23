-- O6 — Speculative Execution Pipeline
-- ======================================
-- Based on Execution DNA confidence predictions, likely next actions are
-- pre-executed in the background while the user reviews the current result.
-- If the prediction is correct the result is instant; if wrong it is silently
-- discarded — no side effects beyond the background API call.
--
-- status lifecycle:
--   running  → Ollama call in progress
--   ready    → result computed and waiting to be claimed
--   hit      → user took the predicted action and the result was served
--   miss     → user took a different action (expired or explicitly skipped)
--   expired  → TTL elapsed before the user acted
--
-- Safety invariant (enforced in Rust, never relaxed here):
--   Speculative execution is restricted to ReadOnly/Internal skill tiers only.
--   Destructive and external skills are never pre-executed.

CREATE TABLE IF NOT EXISTS speculative_executions (
    id               TEXT PRIMARY KEY,
    trigger_id       TEXT NOT NULL DEFAULT '',
    trigger_type     TEXT NOT NULL DEFAULT '',
    context_fingerprint TEXT NOT NULL DEFAULT '',
    predicted_action TEXT NOT NULL,
    skill            TEXT NOT NULL DEFAULT '',
    prompt           TEXT NOT NULL DEFAULT '',
    model_id         TEXT NOT NULL DEFAULT '',
    confidence       REAL NOT NULL DEFAULT 0.0,
    status           TEXT NOT NULL DEFAULT 'running'
                     CHECK (status IN ('running','ready','hit','miss','expired')),
    result_text      TEXT,
    started_at       TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at     TEXT,
    hit_at           TEXT,
    latency_ms       INTEGER,
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_spec_exec_status
    ON speculative_executions (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_spec_exec_action
    ON speculative_executions (predicted_action, context_fingerprint, status);
