-- Benchmark/capability evidence for model selection.
-- Sources are refreshed explicitly from user-approved online metadata feeds.
CREATE TABLE IF NOT EXISTS model_benchmark_metrics (
    id TEXT PRIMARY KEY NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT,
    source_model_name TEXT NOT NULL,
    source_provider_name TEXT,
    normalized_model_key TEXT NOT NULL,
    benchmark_mode TEXT,
    overall_score REAL,
    agentic_score REAL,
    coding_score REAL,
    reasoning_score REAL,
    instruction_following_score REAL,
    math_score REAL,
    knowledge_score REAL,
    multimodal_score REAL,
    input_price_per_mtok REAL,
    output_price_per_mtok REAL,
    confidence TEXT NOT NULL DEFAULT 'source_reported',
    source_last_updated TEXT,
    retrieved_at TEXT NOT NULL,
    raw_json TEXT,
    UNIQUE(source, benchmark_mode, normalized_model_key, source_provider_name)
);

CREATE INDEX IF NOT EXISTS idx_model_benchmark_metrics_key
    ON model_benchmark_metrics(normalized_model_key);

CREATE INDEX IF NOT EXISTS idx_model_benchmark_metrics_provider
    ON model_benchmark_metrics(source_provider_name);

CREATE TABLE IF NOT EXISTS benchmark_metric_refresh_runs (
    id TEXT PRIMARY KEY NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT,
    source_last_updated TEXT,
    retrieved_at TEXT NOT NULL,
    models_seen INTEGER NOT NULL DEFAULT 0,
    rows_upserted INTEGER NOT NULL DEFAULT 0,
    models_marked_can_orchestrate INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error TEXT
);
