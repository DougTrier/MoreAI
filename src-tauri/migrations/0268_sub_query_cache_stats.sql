-- O10 — Sub-Query Deduplication stats table
-- Populated by executor.rs when each workflow run completes.
-- Holds the per-run cache hit/miss summary for the Run Intel → 🔁 Dedup panel.

CREATE TABLE IF NOT EXISTS sub_query_cache_stats (
    id           TEXT PRIMARY KEY,
    run_id       TEXT NOT NULL,
    hit_count    INTEGER NOT NULL DEFAULT 0,
    miss_count   INTEGER NOT NULL DEFAULT 0,
    ops_deduped  INTEGER NOT NULL DEFAULT 0,
    bytes_saved  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sqcs_run     ON sub_query_cache_stats(run_id);
CREATE INDEX IF NOT EXISTS idx_sqcs_created ON sub_query_cache_stats(created_at DESC);
