-- Migration: 0208_browser_sessions
-- Created: 2026-05-18

CREATE TABLE IF NOT EXISTS browser_sessions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    task_prompt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    total_steps INTEGER NOT NULL DEFAULT 0,
    final_url TEXT,
    proof_report TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_browser_session ON browser_sessions(session_id);
