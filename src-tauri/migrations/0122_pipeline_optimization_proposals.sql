-- Pipeline-specific optimization proposals for living_pipelines.rs.
-- Separate from optimization_proposals (used by autonomous_optimizer.rs for
-- system-level parameter tuning); this table stores pipeline config diff proposals.

CREATE TABLE IF NOT EXISTS pipeline_optimization_proposals (
    id                        TEXT PRIMARY KEY,
    pipeline_id               TEXT NOT NULL,
    proposal_type             TEXT NOT NULL DEFAULT 'model_swap',
    description               TEXT NOT NULL DEFAULT '',
    estimated_improvement_pct REAL NOT NULL DEFAULT 0.0,
    new_pipeline_config_json  TEXT NOT NULL DEFAULT '{}',
    old_pipeline_config_json  TEXT NOT NULL DEFAULT '{}',
    status                    TEXT NOT NULL DEFAULT 'pending',
    created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_pipeline_opt_proposals_pipeline ON pipeline_optimization_proposals(pipeline_id);
CREATE INDEX IF NOT EXISTS idx_pipeline_opt_proposals_status   ON pipeline_optimization_proposals(status);
