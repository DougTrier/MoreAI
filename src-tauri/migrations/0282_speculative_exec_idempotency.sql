-- 0282_speculative_exec_idempotency.sql
-- AUDIT-HIGH-003: Add partial unique index to prevent duplicate active speculative
-- executions for the same (trigger_type, context_fingerprint, predicted_action) triplet.
-- Only enforced when status is 'running' or 'ready' — historical hits/misses/expired
-- may legitimately repeat the same prediction.

CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_exec_active_idempotency
    ON speculative_executions (trigger_type, context_fingerprint, predicted_action)
    WHERE status IN ('running', 'ready');
