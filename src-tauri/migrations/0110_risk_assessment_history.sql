-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0110: Risk Assessment History
-- Stores pre-execution risk assessments for calibration and trend analysis.

CREATE TABLE IF NOT EXISTS risk_assessment_history (
    id                      TEXT PRIMARY KEY,
    workflow_id             TEXT,
    overall_risk_score      REAL NOT NULL DEFAULT 0.0,
    risk_level              TEXT NOT NULL DEFAULT 'low',
    factors_json            TEXT NOT NULL DEFAULT '[]',
    recommended_action      TEXT NOT NULL DEFAULT '',
    estimated_cost_usd      REAL NOT NULL DEFAULT 0.0,
    estimated_duration_secs INTEGER NOT NULL DEFAULT 0,
    assessed_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    outcome                 TEXT  -- set after run completes: success | partial | failed | cancelled
);

CREATE INDEX IF NOT EXISTS idx_risk_history_workflow   ON risk_assessment_history(workflow_id);
CREATE INDEX IF NOT EXISTS idx_risk_history_risk_level ON risk_assessment_history(risk_level);
CREATE INDEX IF NOT EXISTS idx_risk_history_assessed   ON risk_assessment_history(assessed_at);
