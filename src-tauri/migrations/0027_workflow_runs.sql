-- 0027_workflow_runs.sql
-- One row per skill execution run. This is the top-level execution record.
-- status transitions: running → complete | failed | cancelled
-- governance_hash covers policy_snapshot_id + execution_profile + triggered_by
-- at dispatch time — used for audit / integrity verification.
-- model_fingerprint_hash is SHA-256 of canonical sorted-key JSON of
-- model_versions_json — single equality check for model environment comparability.

CREATE TABLE IF NOT EXISTS workflow_runs (
    run_id                   TEXT     PRIMARY KEY,          -- UUID assigned at run start
    skill_id                 TEXT     NOT NULL
                                      REFERENCES skill_registry(skill_id),
    triggered_by             TEXT     NOT NULL              -- 'user' | 'scheduler' | 'swarm'
                                      CHECK(triggered_by IN ('user', 'scheduler', 'swarm')),
    status                   TEXT     NOT NULL DEFAULT 'running'
                                      CHECK(status IN ('running', 'complete', 'failed', 'cancelled')),
    execution_profile        TEXT     NOT NULL DEFAULT 'balanced'
                                      CHECK(execution_profile IN ('fastest', 'cheapest', 'highest_quality', 'private_first', 'balanced')),
    compilation_hash         TEXT     NOT NULL,             -- snapshot of hash at run time
    governance_hash          TEXT,                          -- filled after policy pre-flight
    model_versions_json      TEXT,                          -- JSON: model_versions_at_execution
    model_fingerprint_hash   TEXT,                          -- SHA-256 of model_versions_json
    confidence_manifest_json TEXT,                          -- filled in on run completion
    cost_cents_actual        INTEGER,                       -- filled in on completion
    created_at               TEXT     NOT NULL,             -- ISO-8601
    updated_at               TEXT                           -- updated on every status change
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_skill_id   ON workflow_runs(skill_id);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_status     ON workflow_runs(status);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_created_at ON workflow_runs(created_at);
