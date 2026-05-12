-- Phase 24: Execution Intelligence Layer
-- simulation_runs, provenance_nodes, confidence_scores

CREATE TABLE IF NOT EXISTS simulation_runs (
    id          TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    goal        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    est_cost_cents REAL NOT NULL DEFAULT 0,
    est_vram_mb    INTEGER NOT NULL DEFAULT 0,
    est_duration_secs INTEGER NOT NULL DEFAULT 0,
    policy_violations TEXT NOT NULL DEFAULT '[]',
    branch_count   INTEGER NOT NULL DEFAULT 0,
    model_ids      TEXT NOT NULL DEFAULT '[]',
    notes          TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS provenance_nodes (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL,
    parent_id   TEXT,
    node_type   TEXT NOT NULL,  -- 'input' | 'step' | 'branch' | 'merge' | 'output'
    label       TEXT NOT NULL,
    model_id    TEXT,
    model_name  TEXT,
    input_hash  TEXT,
    output_hash TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_prov_run   ON provenance_nodes(run_id);
CREATE INDEX IF NOT EXISTS idx_prov_parent ON provenance_nodes(parent_id);

CREATE TABLE IF NOT EXISTS confidence_scores (
    id                   TEXT PRIMARY KEY,
    run_id               TEXT NOT NULL UNIQUE,
    validation_pass_rate REAL NOT NULL DEFAULT 0,
    quality_gate_score   REAL NOT NULL DEFAULT 0,
    model_agreement      REAL NOT NULL DEFAULT 0,
    retry_penalty        REAL NOT NULL DEFAULT 0,
    policy_violations    INTEGER NOT NULL DEFAULT 0,
    final_score          REAL NOT NULL DEFAULT 0,
    computation_hash     TEXT NOT NULL,
    created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_conf_run ON confidence_scores(run_id);
