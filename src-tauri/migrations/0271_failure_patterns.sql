-- O2 — Failure Pattern Memory
-- Stores learned failure patterns derived from rejected agent outputs.
-- Analysis runs locally against execution_traces + alignment_mirror — no data sent externally.
-- Corrections are pre-applied before future runs when the pattern context matches.

CREATE TABLE IF NOT EXISTS failure_patterns (
    id              TEXT    PRIMARY KEY,
    pattern_hash    TEXT    NOT NULL,         -- SHA-256(intent_type | model_bucket)
    intent_type     TEXT    NOT NULL,         -- task_type from execution_traces
    failure_type    TEXT    NOT NULL,         -- format | depth | context | model | ambiguity
    correction      TEXT    NOT NULL,         -- JSON: {action, detail, model_suggestion?, depth_multiplier?}
    confidence      REAL    NOT NULL DEFAULT 0.5,
    hit_count       INTEGER NOT NULL DEFAULT 1,
    success_count   INTEGER NOT NULL DEFAULT 0,   -- times correction led to subsequent acceptance
    last_seen       TEXT    NOT NULL DEFAULT (datetime('now')),
    dismissed       INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fp_hash_type ON failure_patterns(pattern_hash, failure_type);
CREATE INDEX IF NOT EXISTS idx_fp_intent    ON failure_patterns(intent_type, dismissed);
CREATE INDEX IF NOT EXISTS idx_fp_confidence ON failure_patterns(confidence DESC, dismissed);
CREATE INDEX IF NOT EXISTS idx_fp_active    ON failure_patterns(dismissed, last_seen DESC);

-- Tracks when a correction was emitted for a specific run so success_count can be updated
-- when that run's output is subsequently accepted.
CREATE TABLE IF NOT EXISTS failure_pattern_applications (
    id              TEXT    PRIMARY KEY,
    pattern_id      TEXT    NOT NULL REFERENCES failure_patterns(id) ON DELETE CASCADE,
    run_id          TEXT    NOT NULL,
    applied_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    outcome         TEXT            DEFAULT NULL   -- NULL = pending | 'accepted' | 'rejected'
);

CREATE INDEX IF NOT EXISTS idx_fpa_pattern ON failure_pattern_applications(pattern_id);
CREATE INDEX IF NOT EXISTS idx_fpa_run     ON failure_pattern_applications(run_id);
