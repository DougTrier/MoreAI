-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Autonomous optimization parameter registry with trust-gate history.

CREATE TABLE IF NOT EXISTS auto_optimization_config (
    parameter_name   TEXT PRIMARY KEY,
    current_value    TEXT NOT NULL,
    min_value        TEXT,
    max_value        TEXT,
    last_adjusted_at TEXT,
    adjustment_basis TEXT NOT NULL DEFAULT '{}',
    data_point_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS optimization_proposals (
    id               TEXT PRIMARY KEY,
    parameter_name   TEXT NOT NULL,
    proposed_value   TEXT NOT NULL,
    previous_value   TEXT NOT NULL,
    rationale        TEXT NOT NULL DEFAULT '',
    estimated_gain   TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL DEFAULT 'pending',
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    resolved_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_opt_proposals_status ON optimization_proposals(status);

INSERT OR IGNORE INTO auto_optimization_config (parameter_name, current_value, min_value, max_value) VALUES
    ('routing_quality_threshold',   '0.6',  '0.3', '0.9'),
    ('cache_ttl_hours',             '24',   '1',   '168'),
    ('compression_target_ratio',    '0.7',  '0.3', '0.95'),
    ('default_branch_count',        '3',    '1',   '10'),
    ('confidence_reroute_threshold','0.5',  '0.2', '0.8'),
    ('early_convergence_threshold', '0.85', '0.6', '0.99'),
    ('min_data_points_before_learn','20',   '5',   '100');
