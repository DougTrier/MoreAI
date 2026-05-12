-- 0032_workflow_runs_replay.sql
-- Adds replay_of_run_id column to workflow_runs for deterministic replay (Phase 11D).
-- A non-NULL replay_of_run_id means this row is a replay of a prior completed run.
-- The same compiled artifact, same input hashes, and same governance state are used.
-- Output hashes from original vs replay can be compared to detect model drift.

ALTER TABLE workflow_runs ADD COLUMN replay_of_run_id TEXT REFERENCES workflow_runs(run_id);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_replay ON workflow_runs(replay_of_run_id);
