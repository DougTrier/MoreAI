-- 0077_consensus_pipeline.sql — Phase 23C Consensus Pipeline

CREATE TABLE IF NOT EXISTS user_model_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    models_json TEXT NOT NULL, -- e.g., ["model_id_1", "model_id_2"]
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Seed some default profiles
INSERT OR IGNORE INTO user_model_profiles (id, name, description, models_json, created_at, updated_at) VALUES
('prof_code_review', 'Code Review Consensus', 'Cross-checks logic with three distinct models.', '["local_deepseek", "gemini_flash", "claude_sonnet"]', datetime('now'), datetime('now')),
('prof_creative_draft', 'Creative Triangulation', 'Fleshes out creative concepts with diverse capabilities.', '["local_llama3", "gemini_pro", "claude_sonnet"]', datetime('now'), datetime('now'));

CREATE TABLE IF NOT EXISTS consensus_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    models_json TEXT NOT NULL,
    arbiter_model_id TEXT NOT NULL,
    consensus_score REAL,
    verdict TEXT CHECK (verdict IN ('Pending', 'Sufficient', 'Insufficient')),
    started_at TEXT NOT NULL,
    completed_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled'))
);
