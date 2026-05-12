-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Learned optimal execution parameters per task type.

CREATE TABLE IF NOT EXISTS learned_execution_params (
    task_type              TEXT PRIMARY KEY,
    optimal_branch_count   INTEGER NOT NULL DEFAULT 3,
    preferred_model_ids    TEXT    NOT NULL DEFAULT '[]',
    preferred_routing_mode TEXT    NOT NULL DEFAULT 'Balanced',
    retry_threshold        REAL    NOT NULL DEFAULT 0.6,
    compression_target     REAL    NOT NULL DEFAULT 0.7,
    avg_confidence         REAL    NOT NULL DEFAULT 0.5,
    data_point_count       INTEGER NOT NULL DEFAULT 0,
    last_updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO learned_execution_params (task_type) VALUES
    ('Coding'), ('Research'), ('Orchestration'), ('Debugging'),
    ('MediaGeneration'), ('PipelineBuilding'), ('Summarization'),
    ('RedTeam'), ('Scheduling'), ('Translation'), ('WorkflowAutomation'), ('General');
