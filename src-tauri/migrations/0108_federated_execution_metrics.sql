-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Privacy-safe federated execution metrics for Bridge Agent peer sharing.
-- Contains NO user data, prompts, file paths, API keys, or identity.

CREATE TABLE IF NOT EXISTS federated_execution_metrics (
    id                TEXT PRIMARY KEY,
    metric_type       TEXT NOT NULL,
    workflow_tag      TEXT NOT NULL,
    metric_value      TEXT NOT NULL DEFAULT '{}',
    success_rate      REAL NOT NULL DEFAULT 0.5,
    latency_profile   TEXT NOT NULL DEFAULT '{}',
    contributor_count INTEGER NOT NULL DEFAULT 1,
    source            TEXT NOT NULL DEFAULT 'local',
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_fed_metrics_type ON federated_execution_metrics(metric_type);
CREATE INDEX IF NOT EXISTS idx_fed_metrics_tag  ON federated_execution_metrics(workflow_tag);
