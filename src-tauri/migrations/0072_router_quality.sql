CREATE TABLE IF NOT EXISTS router_quality_matrix (
    capability       TEXT NOT NULL,
    complexity       INTEGER NOT NULL,
    provider         TEXT NOT NULL,
    model            TEXT NOT NULL,
    sample_count     INTEGER NOT NULL DEFAULT 0,
    avg_user_rating  REAL,                       -- 1-5
    success_rate     REAL,                       -- 0-1
    avg_latency_ms   INTEGER,
    avg_cost_usd     REAL,
    last_used_at     TEXT NOT NULL,
    PRIMARY KEY (capability, complexity, provider, model)
);

CREATE TABLE IF NOT EXISTS saved_agents (
    id                TEXT PRIMARY KEY NOT NULL,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    config_json       TEXT NOT NULL,    -- JSON: {capabilities, providers, skills, budget, privacy}
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);
