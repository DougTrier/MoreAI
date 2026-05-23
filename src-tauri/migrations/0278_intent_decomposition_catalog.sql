-- O1 — Intent Decomposer + Parallel Router
-- Stores the catalog of intent-type → subtask decompositions, plus a run log
-- for analytics. The catalog is seeded at startup and fully editable by the user.
--
-- subtasks_json: JSON array of SubtaskDef
--   { "id": "security", "label": "Security Review",
--     "prompt_template": "...\n\n{user_prompt}",
--     "preferred_skill": "review_code", "max_tokens": 2000 }
--
-- merger_type:  structured-synthesis | consensus | sequential
-- fallback_type: single-model-full | skip-decomposition
-- min_context_tokens: requests shorter than this are not decomposed

CREATE TABLE IF NOT EXISTS intent_decomposition_catalog (
    id                  TEXT    PRIMARY KEY,
    intent_type         TEXT    NOT NULL UNIQUE,
    label               TEXT    NOT NULL,
    description         TEXT    NOT NULL DEFAULT '',
    subtasks_json       TEXT    NOT NULL DEFAULT '[]',
    merger_type         TEXT    NOT NULL DEFAULT 'structured-synthesis',
    fallback_type       TEXT    NOT NULL DEFAULT 'single-model-full',
    min_context_tokens  INTEGER NOT NULL DEFAULT 500,
    enabled             INTEGER NOT NULL DEFAULT 1,
    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_idc_type    ON intent_decomposition_catalog(intent_type);
CREATE INDEX IF NOT EXISTS idx_idc_enabled ON intent_decomposition_catalog(enabled, updated_at DESC);

-- Log of actual decompositions performed — used for analytics only
CREATE TABLE IF NOT EXISTS decomposition_runs (
    id                      TEXT    PRIMARY KEY,
    session_id              TEXT            DEFAULT NULL,
    intent_type             TEXT    NOT NULL,
    original_tokens         INTEGER NOT NULL DEFAULT 0,
    subtask_count           INTEGER NOT NULL DEFAULT 0,
    model_assignments_json  TEXT    NOT NULL DEFAULT '{}',
    created_at              TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dr_intent  ON decomposition_runs(intent_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dr_session ON decomposition_runs(session_id);
CREATE INDEX IF NOT EXISTS idx_dr_created ON decomposition_runs(created_at DESC);
