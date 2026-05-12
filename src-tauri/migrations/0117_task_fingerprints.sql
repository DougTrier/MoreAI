-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0117: Task Fingerprinting Engine

CREATE TABLE IF NOT EXISTS task_fingerprints (
    id TEXT PRIMARY KEY,
    fingerprint_hash TEXT NOT NULL UNIQUE,
    task_type TEXT NOT NULL,
    execution_dag_json TEXT NOT NULL DEFAULT '[]',
    success_rate REAL NOT NULL DEFAULT 1.0,
    avg_latency_ms INTEGER NOT NULL DEFAULT 0,
    avg_cost_usd REAL NOT NULL DEFAULT 0.0,
    use_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_task_fingerprints_hash ON task_fingerprints(fingerprint_hash);
CREATE INDEX IF NOT EXISTS idx_task_fingerprints_type ON task_fingerprints(task_type);
CREATE INDEX IF NOT EXISTS idx_task_fingerprints_use_count ON task_fingerprints(use_count DESC);
