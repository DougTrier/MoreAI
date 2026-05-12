-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Learned Execution Params table for Phase 3 Self-Optimizing Execution.

DROP TABLE IF EXISTS learned_execution_params;

CREATE TABLE learned_execution_params (
    task_type TEXT PRIMARY KEY,
    optimal_branch_count INTEGER NOT NULL,
    preferred_model_ids_json TEXT NOT NULL,
    preferred_routing_mode TEXT NOT NULL,
    retry_threshold INTEGER NOT NULL,
    compression_ratio_target REAL NOT NULL,
    avg_confidence_at_these_params REAL NOT NULL,
    data_point_count INTEGER NOT NULL,
    last_updated_at TEXT NOT NULL
);
