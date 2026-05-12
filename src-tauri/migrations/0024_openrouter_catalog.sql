-- 0024_openrouter_catalog.sql
-- Stores the OpenRouter model catalog fetched from https://openrouter.ai/api/v1/models
-- Each row is one model. Synced on demand; stale rows are replaced wholesale.

CREATE TABLE IF NOT EXISTS openrouter_catalog (
    id                  TEXT    PRIMARY KEY,          -- "anthropic/claude-opus-4"
    name                TEXT    NOT NULL,             -- "Claude Opus 4"
    description         TEXT,
    context_length      INTEGER,
    has_vision          INTEGER NOT NULL DEFAULT 0,   -- bool: modality contains "image"
    has_video           INTEGER NOT NULL DEFAULT 0,   -- bool: modality contains "video"
    pricing_prompt      TEXT,                         -- cost per token, string to preserve precision
    pricing_completion  TEXT,
    provider            TEXT,                         -- extracted prefix, e.g. "anthropic"
    last_synced_at      TEXT    NOT NULL
);
