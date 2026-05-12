-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Context relevance scoring for the Context Compression Engine.

CREATE TABLE IF NOT EXISTS context_scores (
    id                  TEXT PRIMARY KEY,
    session_id          TEXT NOT NULL,
    content_hash        TEXT NOT NULL,
    relevance_score     REAL DEFAULT 0.5,
    age_seconds         INTEGER DEFAULT 0,
    access_frequency    INTEGER DEFAULT 1,
    semantic_uniqueness REAL DEFAULT 1.0,
    tier                TEXT DEFAULT 'hot',
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(session_id, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_context_scores_session ON context_scores(session_id);
CREATE INDEX IF NOT EXISTS idx_context_scores_tier    ON context_scores(tier);
