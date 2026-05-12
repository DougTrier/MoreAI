-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Multi-tier semantic cache: exact, semantic, workflow, artifact, synthesis.

CREATE TABLE IF NOT EXISTS semantic_cache (
    id          TEXT PRIMARY KEY,
    cache_type  TEXT NOT NULL,
    key_hash    TEXT NOT NULL,
    value       TEXT NOT NULL,
    model_id    TEXT,
    hit_count   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at  TEXT NOT NULL,
    last_hit_at TEXT,
    UNIQUE(cache_type, key_hash)
);
CREATE INDEX IF NOT EXISTS idx_semantic_cache_key     ON semantic_cache(cache_type, key_hash);
CREATE INDEX IF NOT EXISTS idx_semantic_cache_expires ON semantic_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_semantic_cache_hits    ON semantic_cache(hit_count DESC);
