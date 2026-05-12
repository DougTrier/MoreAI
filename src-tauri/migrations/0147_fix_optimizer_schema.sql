-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0118: Align optimization_proposals and auto_optimization_config
-- schemas with autonomous_optimizer.rs column expectations.
-- The 0109 migration used different column names; this migration recreates
-- both tables with the columns the Rust code actually references.

DROP TABLE IF EXISTS optimization_proposals;
DROP TABLE IF EXISTS auto_optimization_config;

CREATE TABLE IF NOT EXISTS optimization_proposals (
    id                   TEXT    PRIMARY KEY,
    proposal_type        TEXT    NOT NULL DEFAULT '',
    title                TEXT    NOT NULL DEFAULT '',
    description          TEXT    NOT NULL DEFAULT '',
    current_value        TEXT    NOT NULL DEFAULT '',
    proposed_value       TEXT    NOT NULL DEFAULT '',
    expected_improvement TEXT    NOT NULL DEFAULT '',
    confidence           REAL    NOT NULL DEFAULT 0.5,
    status               TEXT    NOT NULL DEFAULT 'pending',
    created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    resolved_at          TEXT
);
CREATE INDEX IF NOT EXISTS idx_opt_proposals_status ON optimization_proposals(status);

CREATE TABLE IF NOT EXISTS auto_optimization_config (
    id              TEXT    PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    param_name      TEXT    NOT NULL UNIQUE,
    current_value   TEXT    NOT NULL DEFAULT '',
    description     TEXT    NOT NULL DEFAULT '',
    auto_tune       INTEGER NOT NULL DEFAULT 0,
    last_tuned_at   TEXT
);

INSERT OR IGNORE INTO auto_optimization_config (param_name, current_value, description) VALUES
    ('routing_quality_threshold',    '0.6',  'Minimum quality score for model routing decisions'),
    ('cache_ttl_hours',              '24',   'Default TTL for semantic cache entries in hours'),
    ('compression_target_ratio',     '0.7',  'Target context compression ratio (0.0–1.0)'),
    ('default_branch_count',         '3',    'Default number of swarm branches per run'),
    ('confidence_reroute_threshold', '0.5',  'Confidence score below which a branch is rerouted'),
    ('early_convergence_threshold',  '0.85', 'Agreement score above which remaining swarm branches are cancelled'),
    ('min_data_points_before_learn', '20',   'Minimum execution samples before learned params are applied');
