-- Migration 0258 — I4: Alignment Mirror
-- alignment_mirror stores one row per preference signal observed from user behaviour.
-- Raw output text is stored only when an edit diff is needed for style learning.
-- The packet emitted from this table is NEVER sent to external API providers.

CREATE TABLE IF NOT EXISTS alignment_mirror (
    id               TEXT    PRIMARY KEY,
    signal_type      TEXT    NOT NULL
                     CHECK(signal_type IN ('accepted','edited','rejected','model_changed','approval_denied')),
    intent_hash      TEXT    NOT NULL DEFAULT '',  -- SHA-256 of the originating prompt
    context_hash     TEXT    NOT NULL DEFAULT '',  -- SHA-256 of surrounding context
    original_output  TEXT,                         -- stored only for edited/rejected signals
    edited_output    TEXT,                         -- stored only for edited signals
    preference_key   TEXT    NOT NULL,             -- e.g. "code_review_style", "variable_naming"
    preference_value TEXT    NOT NULL,             -- e.g. "concise", "descriptive"
    confidence       REAL    NOT NULL DEFAULT 0.5, -- 0.0 – 1.0
    observed_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    dismissed        INTEGER NOT NULL DEFAULT 0    -- 1 = user dismissed this signal
);

CREATE INDEX IF NOT EXISTS idx_mirror_intent
    ON alignment_mirror(intent_hash, dismissed, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_mirror_key
    ON alignment_mirror(preference_key, dismissed);

CREATE INDEX IF NOT EXISTS idx_mirror_signal_type
    ON alignment_mirror(signal_type, dismissed, observed_at DESC);
