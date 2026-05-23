-- O11 — Token Efficiency Analyzer
-- Stores discovered inefficiency patterns and user-applied fix rules.
-- Populated by the analysis engine (run_token_efficiency_analysis Tauri command).
-- Rules persist across sessions so the user can review, apply, or dismiss them.

CREATE TABLE IF NOT EXISTS token_efficiency_rules (
    id                    TEXT PRIMARY KEY,
    title                 TEXT NOT NULL,
    description           TEXT NOT NULL,
    rule_type             TEXT NOT NULL,  -- distribution | context_file | low_yield | redundancy | model_mismatch
    rule_data             TEXT NOT NULL DEFAULT '{}',  -- JSON: type-specific metadata
    tokens_saved_estimate INTEGER NOT NULL DEFAULT 0,  -- estimated tokens saved per run if applied
    run_count             INTEGER NOT NULL DEFAULT 0,  -- number of runs this pattern was observed in
    applied               INTEGER NOT NULL DEFAULT 0,
    dismissed             INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ter_type      ON token_efficiency_rules(rule_type);
CREATE INDEX IF NOT EXISTS idx_ter_applied   ON token_efficiency_rules(applied, dismissed);
CREATE INDEX IF NOT EXISTS idx_ter_created   ON token_efficiency_rules(created_at DESC);
