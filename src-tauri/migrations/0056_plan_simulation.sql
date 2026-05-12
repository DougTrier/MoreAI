-- Phase 33: Pre-Execution Plan Simulation
-- Stores simulation reports for audit trail and simulation preferences.

CREATE TABLE IF NOT EXISTS simulation_reports (
    id           TEXT PRIMARY KEY,
    run_id       TEXT,                           -- optional: linked workflow/skill run
    plan_hash    TEXT NOT NULL,                  -- SHA-256(steps_json + context_json)
    report_json  TEXT NOT NULL,                  -- full SimulationReport as JSON
    risk_level   TEXT NOT NULL DEFAULT 'low',    -- 'low' | 'medium' | 'high'
    can_proceed  INTEGER NOT NULL DEFAULT 1,
    simulated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS simulation_preferences (
    id                      INTEGER PRIMARY KEY CHECK(id = 1),
    trigger_level           TEXT NOT NULL DEFAULT 'always',
    -- 'always' | 'medium_risk' | 'high_cost' | 'never'
    min_cost_threshold_usd  REAL NOT NULL DEFAULT 0.10,
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO simulation_preferences (id) VALUES (1);

CREATE INDEX IF NOT EXISTS idx_simulation_reports_run ON simulation_reports(run_id);
