-- 0029_workflow_run_artifacts.sql
-- Output artifacts produced by steps. Each artifact is written before quality
-- gate evaluation (Executor Contract Section 6 — Write Step Artifact operation).
-- Non-idempotent steps that fail keep their partial artifact here with
-- artifact_status = 'failed' for lineage tracing — output_ref is never exposed
-- to downstream steps for failed artifacts.
-- parent_artifact_ids is a JSON array of artifact_ids this artifact was derived
-- from — used by the Lineage Graph (Phase 24C).

CREATE TABLE IF NOT EXISTS workflow_run_artifacts (
    artifact_id         TEXT    PRIMARY KEY,               -- UUID
    run_id              TEXT    NOT NULL
                                REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    step_id             TEXT    NOT NULL,
    artifact_key        TEXT    NOT NULL,                  -- logical name e.g. "hero_image"
    file_path           TEXT,                              -- absolute local path
    size_bytes          INTEGER,
    output_hash         TEXT    NOT NULL,                  -- SHA-256 of file content
    artifact_status     TEXT    NOT NULL DEFAULT 'active'
                                CHECK(artifact_status IN ('active', 'failed')),
    parent_artifact_ids TEXT    NOT NULL DEFAULT '[]',     -- JSON array for lineage graph
    created_at          TEXT    NOT NULL                   -- ISO-8601
);

CREATE INDEX IF NOT EXISTS idx_wra_run_id      ON workflow_run_artifacts(run_id);
CREATE INDEX IF NOT EXISTS idx_wra_step        ON workflow_run_artifacts(run_id, step_id);
CREATE INDEX IF NOT EXISTS idx_wra_output_hash ON workflow_run_artifacts(output_hash);
