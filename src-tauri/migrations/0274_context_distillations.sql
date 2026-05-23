-- O3 — Semantic Context Distillation
-- Stores per-session distillation results: original vs compressed token counts,
-- the model used, whether a rule-based fallback was applied, and the distilled text.
-- Populated by distill_context on demand.

CREATE TABLE IF NOT EXISTS context_distillations (
    id               TEXT    PRIMARY KEY,
    session_id       TEXT    NOT NULL,
    intent_type      TEXT    NOT NULL DEFAULT 'general',  -- code_review / translate / analysis / etc.
    original_tokens  INTEGER NOT NULL,
    distilled_tokens INTEGER NOT NULL,
    tokens_saved     INTEGER NOT NULL,
    compression_ratio REAL   NOT NULL,   -- distilled_tokens / original_tokens (lower = more compression)
    model_used       TEXT    NOT NULL,   -- e.g. 'qwen2.5:1.5b' or 'fallback'
    fallback_used    INTEGER NOT NULL DEFAULT 0,  -- 1 = Ollama unavailable, used rule-based
    distilled_text   TEXT,               -- the distilled output for frontend inspection
    created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cd_session ON context_distillations(session_id);
CREATE INDEX IF NOT EXISTS idx_cd_created ON context_distillations(created_at DESC);
