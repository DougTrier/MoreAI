-- Migration 0248 — browser_session_memory
-- Structured log of what the user does in governed browser sessions.
-- Opt-in per domain (only domains in cooperative+ governance mode are tracked).
-- Never stores form values, passwords, or credit card fields.

CREATE TABLE browser_session_memory (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    url             TEXT NOT NULL,
    title           TEXT NOT NULL DEFAULT '',
    page_type       TEXT NOT NULL DEFAULT 'unknown',
    -- Recognized types: github_pr | github_issue | jira_ticket | linear_issue |
    --   confluence_page | stackoverflow | npm_package | rust_crate | hf_model |
    --   article | generic
    content_summary TEXT NOT NULL DEFAULT '',
    content_json    TEXT NOT NULL DEFAULT '{}',
    governance_mode TEXT NOT NULL DEFAULT 'cooperative',
    session_id      TEXT NOT NULL DEFAULT '',
    visited_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bsm_domain
    ON browser_session_memory(domain, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_bsm_session
    ON browser_session_memory(session_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_bsm_page_type
    ON browser_session_memory(page_type, visited_at DESC);
