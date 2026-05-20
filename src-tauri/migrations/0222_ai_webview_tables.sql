-- 0222_ai_webview_tables.sql
-- AI WebView: page models, domain confidence, action log, history,
-- bookmarks, workflows, interaction log, corrections, drift recoveries.

-- W3: semantic page models keyed by (domain, url_pattern)
CREATE TABLE IF NOT EXISTS webview_page_models (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    url_pattern     TEXT NOT NULL,
    title           TEXT NOT NULL DEFAULT '',
    headings_json   TEXT NOT NULL DEFAULT '[]',
    interactive_elements_json TEXT NOT NULL DEFAULT '[]',
    forms_json      TEXT NOT NULL DEFAULT '[]',
    nav_landmarks_json TEXT NOT NULL DEFAULT '[]',
    async_regions_json TEXT NOT NULL DEFAULT '[]',
    page_hash       TEXT NOT NULL DEFAULT '',
    captured_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(domain, url_pattern)
);
CREATE INDEX IF NOT EXISTS idx_page_models_domain ON webview_page_models(domain);

-- W3: observed user interactions (selectors only, never field values)
CREATE TABLE IF NOT EXISTS webview_interaction_log (
    id              TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL,
    domain          TEXT NOT NULL,
    event_type      TEXT NOT NULL, -- 'click' | 'type' | 'navigate' | 'modal' | 'dynamic_load'
    selector        TEXT NOT NULL DEFAULT '',
    label           TEXT NOT NULL DEFAULT '',
    from_url        TEXT NOT NULL DEFAULT '',
    to_url          TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_interaction_log_domain ON webview_interaction_log(domain, created_at DESC);

-- W3: detected workflow patterns
CREATE TABLE IF NOT EXISTS webview_workflows (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    workflow_name   TEXT NOT NULL, -- 'login' | 'search' | 'pagination' | 'checkout' | custom
    steps_json      TEXT NOT NULL DEFAULT '[]',
    observation_count INTEGER NOT NULL DEFAULT 0,
    confidence_score REAL NOT NULL DEFAULT 0.0,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(domain, workflow_name)
);

-- W6: domain confidence store
CREATE TABLE IF NOT EXISTS webview_domain_confidence (
    domain                  TEXT PRIMARY KEY,
    observation_sessions    INTEGER NOT NULL DEFAULT 0,
    successful_actions      INTEGER NOT NULL DEFAULT 0,
    failed_actions          INTEGER NOT NULL DEFAULT 0,
    last_drift_classification TEXT NOT NULL DEFAULT '',
    max_earned_tier         TEXT NOT NULL DEFAULT 'read_only',
    user_override_tier      TEXT,          -- NULL = no override
    updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

-- W7: agent corrections (what user did vs what agent planned)
CREATE TABLE IF NOT EXISTS webview_corrections (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    planned_action  TEXT NOT NULL,
    actual_action   TEXT NOT NULL,
    context_hash    TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_corrections_domain ON webview_corrections(domain);

-- W8: drift recovery attempts
CREATE TABLE IF NOT EXISTS webview_drift_recoveries (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    url             TEXT NOT NULL,
    failed_selector TEXT NOT NULL,
    recovery_method TEXT NOT NULL, -- 'role' | 'aria_label' | 'text_content'
    recovery_selector TEXT NOT NULL DEFAULT '',
    success         INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- W9: agent action audit log
CREATE TABLE IF NOT EXISTS webview_action_log (
    id                      TEXT PRIMARY KEY,
    session_id              TEXT NOT NULL,
    action_type             TEXT NOT NULL,
    tier                    TEXT NOT NULL,
    domain                  TEXT NOT NULL DEFAULT '',
    selector_or_url         TEXT NOT NULL DEFAULT '',
    success                 INTEGER NOT NULL DEFAULT 0,
    confidence_score_at_time REAL NOT NULL DEFAULT 0.0,
    error_message           TEXT NOT NULL DEFAULT '',
    created_at              TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_action_log_session ON webview_action_log(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_action_log_domain ON webview_action_log(domain, created_at DESC);

-- W10: browsing history
CREATE TABLE IF NOT EXISTS webview_history (
    id          TEXT PRIMARY KEY,
    url         TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT '',
    visited_at  TEXT NOT NULL DEFAULT (datetime('now')),
    agent_or_user TEXT NOT NULL DEFAULT 'user'  -- 'agent' | 'user'
);
CREATE INDEX IF NOT EXISTS idx_history_visited ON webview_history(visited_at DESC);

-- W10: bookmarks
CREATE TABLE IF NOT EXISTS webview_bookmarks (
    id          TEXT PRIMARY KEY,
    url         TEXT NOT NULL UNIQUE,
    title       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- W9: URL policy rules
CREATE TABLE IF NOT EXISTS webview_url_policy (
    id          TEXT PRIMARY KEY,
    pattern     TEXT NOT NULL,
    rule        TEXT NOT NULL DEFAULT 'standard', -- 'trusted' | 'standard' | 'restricted' | 'blocked'
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
