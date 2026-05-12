CREATE TABLE IF NOT EXISTS classification_cache (
    prompt_hash      TEXT PRIMARY KEY,    -- SHA-256 of prompt
    capability       TEXT NOT NULL,
    complexity       INTEGER NOT NULL,    -- 1-5 scale
    classified_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routing_decisions (
    id               TEXT PRIMARY KEY NOT NULL,
    prompt_hash      TEXT NOT NULL,
    capability       TEXT NOT NULL,
    complexity       INTEGER NOT NULL,
    provider_chosen  TEXT NOT NULL,
    model_chosen     TEXT NOT NULL,
    fanout           INTEGER NOT NULL DEFAULT 0,
    latency_ms       INTEGER,
    input_tokens     INTEGER,
    output_tokens    INTEGER,
    cost_usd         REAL,
    user_rating      INTEGER,             -- nullable; 1-5 if user thumbs feedback
    success          INTEGER,             -- 1/0/null
    error_message    TEXT,
    created_at       TEXT NOT NULL
);

CREATE INDEX idx_rd_capability ON routing_decisions(capability);
CREATE INDEX idx_rd_provider ON routing_decisions(provider_chosen);
CREATE INDEX idx_rd_created ON routing_decisions(created_at);
