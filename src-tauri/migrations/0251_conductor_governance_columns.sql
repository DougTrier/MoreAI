-- Migration 0251 — Phase 9B: Hardware-Adaptive Fractal Swarm Governance
-- Adds governance constraint columns to conductor_sessions.
-- These are computed from hardware tier at session-create time and stored
-- so the CLI Bus can enforce hard ceilings without re-reading hardware each call.

ALTER TABLE conductor_sessions ADD COLUMN max_depth                INTEGER NOT NULL DEFAULT 4;
ALTER TABLE conductor_sessions ADD COLUMN max_fan_out              INTEGER NOT NULL DEFAULT 8;
ALTER TABLE conductor_sessions ADD COLUMN max_token_budget_usd     REAL    NOT NULL DEFAULT 2.0;
ALTER TABLE conductor_sessions ADD COLUMN max_runtime_secs         INTEGER NOT NULL DEFAULT 3600;
ALTER TABLE conductor_sessions ADD COLUMN heartbeat_interval_secs  INTEGER NOT NULL DEFAULT 30;
ALTER TABLE conductor_sessions ADD COLUMN actual_depth             INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conductor_sessions ADD COLUMN hardware_tier_at_start   TEXT    NOT NULL DEFAULT 'standard';
ALTER TABLE conductor_sessions ADD COLUMN resource_pressure_mode   TEXT    NOT NULL DEFAULT 'normal';
ALTER TABLE conductor_sessions ADD COLUMN estimated_total_cost_usd REAL    NOT NULL DEFAULT 0.0;
