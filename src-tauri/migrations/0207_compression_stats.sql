CREATE TABLE IF NOT EXISTS compression_stats (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    original_tokens INTEGER NOT NULL DEFAULT 0,
    compressed_tokens INTEGER NOT NULL DEFAULT 0,
    tokens_saved INTEGER GENERATED ALWAYS AS (original_tokens - compressed_tokens) STORED,
    compression_ratio REAL GENERATED ALWAYS AS (CAST(compressed_tokens AS REAL) / NULLIF(original_tokens, 0)) STORED,
    estimated_cost_saved REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_compression_session ON compression_stats (session_id);
CREATE INDEX IF NOT EXISTS idx_compression_model ON compression_stats (model_id);
