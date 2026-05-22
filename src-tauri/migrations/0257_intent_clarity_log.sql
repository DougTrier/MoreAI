-- Migration 0257 — I12: Intent Clarity Engine
-- intent_clarity_log stores the result of each ambiguity-scoring pass.
-- Raw prompt text is NEVER stored here — only a SHA-256 hash and length.
-- Outcomes feed the adaptive gate threshold and the Fatigue Detector.

CREATE TABLE IF NOT EXISTS intent_clarity_log (
    id              TEXT    PRIMARY KEY,
    session_id      TEXT    NOT NULL DEFAULT '',
    prompt_hash     TEXT    NOT NULL,               -- SHA-256 hex of the raw prompt
    prompt_length   INTEGER NOT NULL DEFAULT 0,     -- character count
    ambiguity_score REAL    NOT NULL DEFAULT 0.0,   -- 0.0 = clear → 1.0 = very ambiguous
    confidence      REAL    NOT NULL DEFAULT 1.0,   -- 1 - ambiguity_score
    signals_json    TEXT    NOT NULL DEFAULT '[]',  -- JSON array of signal name strings
    gate_shown      INTEGER NOT NULL DEFAULT 0,     -- 1 if the gate modal was displayed
    outcome         TEXT                            -- 'sent_anyway' | 'refined' | 'cancelled'
                    CHECK(outcome IN ('sent_anyway', 'refined', 'cancelled') OR outcome IS NULL),
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_clarity_log_session
    ON intent_clarity_log(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_clarity_log_confidence
    ON intent_clarity_log(confidence, created_at DESC);
