-- Migration 0259 — I1: Execution DNA
-- Two tables:
--   dna_sequences     — records trigger→prediction pairs with outcomes (rolling 90-day window)
--   dna_model_outcomes — rolling acceptance-rate tracker per (intent_hash, model_id)
--
-- All data is strictly local. These tables are NEVER included in external API calls.
-- The DNA context packet is advisory only — governance gates are unchanged.

CREATE TABLE IF NOT EXISTS dna_sequences (
    id               TEXT    PRIMARY KEY,
    trigger_hash     TEXT    NOT NULL,           -- SHA-256 of (trigger_type + ":" + context_fingerprint)
    trigger_type     TEXT    NOT NULL            -- file_open|task_start|swarm_launch|browser_nav|cli_command
                     CHECK(trigger_type IN ('file_open','task_start','swarm_launch','browser_nav','cli_command')),
    trigger_context  TEXT    NOT NULL DEFAULT '{}',   -- JSON: what triggered this event
    predicted_next   TEXT    NOT NULL DEFAULT '[]',   -- JSON array of predicted action strings
    confidence       REAL    NOT NULL DEFAULT 0.0,    -- 0.0–1.0 confidence in the prediction
    outcome          TEXT    NOT NULL DEFAULT 'pending'
                     CHECK(outcome IN ('pending','accepted','rejected','ignored')),
    recorded_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dna_trigger
    ON dna_sequences(trigger_hash, outcome, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_dna_type
    ON dna_sequences(trigger_type, recorded_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS dna_model_outcomes (
    id              TEXT    PRIMARY KEY,
    intent_hash     TEXT    NOT NULL,   -- SHA-256 of the normalised task-intent type
    model_id        TEXT    NOT NULL,
    acceptance_rate REAL    NOT NULL DEFAULT 0.0,   -- rolling average, 0.0–1.0
    run_count       INTEGER NOT NULL DEFAULT 0,
    avg_latency_ms  INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(intent_hash, model_id)
);

CREATE INDEX IF NOT EXISTS idx_dna_model_intent
    ON dna_model_outcomes(intent_hash, acceptance_rate DESC);
