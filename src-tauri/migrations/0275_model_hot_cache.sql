-- O9 — Local Model Hot Cache
-- Tracks every intentional Ollama model preload: when it was fired,
-- which DNA signal triggered it, live VRAM data at load time,
-- and whether it was later explicitly evicted or just expired.

CREATE TABLE IF NOT EXISTS model_hot_cache (
    id               TEXT    PRIMARY KEY,
    model_name       TEXT    NOT NULL,       -- e.g. 'llama3.2:latest'
    loaded_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    keep_alive_secs  INTEGER NOT NULL DEFAULT 900,  -- 15 minutes
    size_bytes       INTEGER,                -- model total bytes (from /api/ps if available)
    size_vram        INTEGER,                -- model VRAM bytes (from /api/ps if available)
    vram_already_used INTEGER,              -- total VRAM in use at load time
    dna_confidence   REAL    NOT NULL DEFAULT 0.0,  -- acceptance_rate from DNA layer
    trigger_type     TEXT    NOT NULL DEFAULT 'recency',  -- 'recency' | 'dna' | 'manual'
    status           TEXT    NOT NULL DEFAULT 'loaded',   -- 'loaded' | 'evicted' | 'expired'
    evicted_at       TEXT                    -- set when evicted or expired
);

CREATE INDEX IF NOT EXISTS idx_mhc_model   ON model_hot_cache(model_name);
CREATE INDEX IF NOT EXISTS idx_mhc_status  ON model_hot_cache(status, loaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_mhc_loaded  ON model_hot_cache(loaded_at DESC);
