-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Per-model capability and performance profiles (Rust-side source of truth — fixes AI-1).

CREATE TABLE IF NOT EXISTS model_performance_profiles (
    model_id                TEXT PRIMARY KEY,
    latency_avg_ms          REAL    DEFAULT 0,
    latency_p95_ms          REAL    DEFAULT 0,
    reasoning_quality_score REAL    DEFAULT 0.5,
    coding_quality_score    REAL    DEFAULT 0.5,
    hallucination_rate      REAL    DEFAULT 0.1,
    token_efficiency        REAL    DEFAULT 0.5,
    json_reliability_score  REAL    DEFAULT 0.5,
    acceptance_rate         REAL    DEFAULT 0.5,
    cost_efficiency_score   REAL    DEFAULT 0.5,
    context_handling_score  REAL    DEFAULT 0.5,
    cost_tier               INTEGER DEFAULT 0,
    is_local                INTEGER DEFAULT 0,
    model_kind              TEXT    DEFAULT 'chat',
    supports_vision         INTEGER DEFAULT 0,
    supports_tools          INTEGER DEFAULT 0,
    supports_streaming      INTEGER DEFAULT 1,
    context_k               INTEGER,
    failure_patterns        TEXT    DEFAULT '[]',
    sample_count            INTEGER DEFAULT 0,
    last_updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
