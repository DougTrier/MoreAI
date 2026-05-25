-- 0281_scheduler_claim_token.sql
-- AUDIT-HIGH-001: Add dispatch claim fields to scheduled_jobs so check_due_jobs
-- can atomically claim jobs and prevent double dispatch.
-- dispatching_at: timestamp set by check_due_jobs when a job is claimed.
--   A claim expires after 120 seconds (another caller can then re-claim).
-- dispatching_token: opaque UUID identifying which caller holds the claim.
--   check_due_jobs returns only jobs where it placed the winning token.

ALTER TABLE scheduled_jobs ADD COLUMN dispatching_at TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN dispatching_token TEXT;
