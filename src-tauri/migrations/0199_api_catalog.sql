-- API Catalog: curated reference table of best models per direct API provider.
-- Seeded at app startup by api_catalog::seed(). Never modified by user actions.
-- Swarm builder reads this to rank and select models without depending on
-- whatever the user has manually configured in the models table.

CREATE TABLE IF NOT EXISTS api_catalog (
    id                   TEXT PRIMARY KEY,
    provider_type        TEXT NOT NULL,
    model_name           TEXT NOT NULL,
    display_name         TEXT NOT NULL,
    performance_rank     INTEGER NOT NULL DEFAULT 99,  -- lower = better, global cross-provider
    cost_tier            TEXT NOT NULL DEFAULT 'mid',  -- premium, mid, cheap, free
    input_cost_per_mtok  REAL,
    output_cost_per_mtok REAL,
    max_context_tokens   INTEGER,
    supports_vision      INTEGER NOT NULL DEFAULT 0,
    supports_reasoning   INTEGER NOT NULL DEFAULT 0,
    task_strengths       TEXT,    -- JSON array e.g. ["code","reasoning","creative","factual"]
    endpoint_url         TEXT,    -- canonical API base URL for this provider
    active               INTEGER NOT NULL DEFAULT 1,  -- 0 = deprecated model
    seeded_at            TEXT NOT NULL,
    updated_at           TEXT NOT NULL,
    UNIQUE(provider_type, model_name)
);

CREATE INDEX IF NOT EXISTS idx_api_catalog_provider
    ON api_catalog(provider_type, active, performance_rank);

CREATE INDEX IF NOT EXISTS idx_api_catalog_cost
    ON api_catalog(cost_tier, input_cost_per_mtok);

CREATE INDEX IF NOT EXISTS idx_api_catalog_rank
    ON api_catalog(performance_rank, cost_tier);
