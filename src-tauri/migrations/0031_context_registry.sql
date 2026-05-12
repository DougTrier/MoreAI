-- 0031_context_registry.sql
-- Context objects injected into skill executions at runtime.
-- Three built-in types (V1): brand_profile | session_summary | audience_profile
-- A fourth type, performance_signal, is reserved for Phase 20 (Model Intelligence).
-- session_id is only populated for session_summary rows — links to the sessions table.
-- Rows are updated in-place (updated_at tracks mutation); history is not kept here.
-- Skills reference context objects by context_id in their compiled DAG.

CREATE TABLE IF NOT EXISTS context_registry (
    context_id   TEXT    PRIMARY KEY,                      -- UUID
    context_type TEXT    NOT NULL
                         CHECK(context_type IN ('brand_profile', 'session_summary', 'audience_profile', 'performance_signal')),
    name         TEXT    NOT NULL,                         -- human label e.g. "Example Orchard Brand"
    data_json    TEXT    NOT NULL,                         -- the context object payload
    session_id   TEXT    REFERENCES sessions(id),          -- non-NULL for session_summary only
    created_at   TEXT    NOT NULL,                         -- ISO-8601
    updated_at   TEXT                                      -- updated on every mutation
);

CREATE INDEX IF NOT EXISTS idx_context_type       ON context_registry(context_type);
CREATE INDEX IF NOT EXISTS idx_context_session_id ON context_registry(session_id);
