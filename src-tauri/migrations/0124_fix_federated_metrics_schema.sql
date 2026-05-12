-- Migration 0124: Recreate federated_execution_metrics with the column schema
-- that federated_intelligence.rs actually uses.
-- Migration 0108 created this table with a different schema (metric_type, workflow_tag, etc.).
-- This migration drops and recreates it with the correct per-task-type peer data schema.

DROP TABLE IF EXISTS federated_execution_metrics;

CREATE TABLE IF NOT EXISTS federated_execution_metrics (
    id                TEXT PRIMARY KEY,
    peer_node_id      TEXT NOT NULL,
    task_type         TEXT NOT NULL,
    model_id_hash     TEXT NOT NULL,
    avg_latency_ms    REAL NOT NULL DEFAULT 0.0,
    avg_quality_score REAL NOT NULL DEFAULT 0.5,
    success_rate      REAL NOT NULL DEFAULT 0.5,
    sample_count      INTEGER NOT NULL DEFAULT 0,
    received_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_fed_metrics_peer      ON federated_execution_metrics(peer_node_id);
CREATE INDEX IF NOT EXISTS idx_fed_metrics_task_type ON federated_execution_metrics(task_type);
CREATE INDEX IF NOT EXISTS idx_fed_metrics_received  ON federated_execution_metrics(received_at DESC);
