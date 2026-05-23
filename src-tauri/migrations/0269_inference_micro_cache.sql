-- O15 — Inference Result Micro-Cache
-- Persistent cross-session LRU cache for deterministic LLM sub-task results.
-- Cache key: SHA-256(model_id | task_type | prompt | system_prompt | max_tokens).
-- Invalidation: source_hash allows batch-invalidation when source content changes.
-- Eviction: LRU by last_hit; enforced at 500 MB total size_bytes.

CREATE TABLE IF NOT EXISTS inference_micro_cache (
    id          TEXT PRIMARY KEY,
    input_hash  TEXT NOT NULL UNIQUE,   -- SHA-256 of (model + task_type + full inputs)
    model_id    TEXT NOT NULL,
    task_type   TEXT NOT NULL,          -- worker name: generate_text | generate_voice | etc.
    result      TEXT NOT NULL,          -- cached LLM response text
    source_hash TEXT NOT NULL DEFAULT '',  -- hash of source content (for batch invalidation)
    hit_count   INTEGER NOT NULL DEFAULT 0,
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    last_hit    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_imc_hash   ON inference_micro_cache(input_hash);
CREATE INDEX IF NOT EXISTS idx_imc_source ON inference_micro_cache(source_hash);
CREATE INDEX IF NOT EXISTS idx_imc_lru    ON inference_micro_cache(last_hit ASC);
CREATE INDEX IF NOT EXISTS idx_imc_model  ON inference_micro_cache(model_id);
