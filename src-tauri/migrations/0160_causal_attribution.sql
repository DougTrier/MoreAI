-- Phase 6 Task 10: Causal Attribution Engine
CREATE TABLE IF NOT EXISTS attribution_records (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    run_id          TEXT NOT NULL,
    run_type        TEXT NOT NULL DEFAULT 'workflow',
    outcome         TEXT NOT NULL DEFAULT 'success',  -- success|failure|partial
    -- causal contribution scores for components (JSON map: component_id → score)
    component_scores TEXT NOT NULL DEFAULT '{}',
    -- which context fragments most contributed (JSON array of kg_node ids)
    top_context_ids  TEXT NOT NULL DEFAULT '[]',
    ablation_tested  INTEGER NOT NULL DEFAULT 0,
    confidence       REAL NOT NULL DEFAULT 1.0,
    explanation      TEXT NOT NULL DEFAULT '',
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ablation_results (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    attribution_id  TEXT NOT NULL,
    ablated_component TEXT NOT NULL,
    -- What was omitted for this ablation
    outcome_delta   REAL NOT NULL DEFAULT 0.0,
    -- positive = component helped, negative = component hurt
    causal_impact   TEXT NOT NULL DEFAULT 'neutral',
    -- positive|negative|neutral
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ar_run    ON attribution_records(run_id);
CREATE INDEX IF NOT EXISTS idx_ar_outcome ON attribution_records(outcome);
CREATE INDEX IF NOT EXISTS idx_ablr_attr ON ablation_results(attribution_id);
