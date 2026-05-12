CREATE TABLE IF NOT EXISTS copilot_interactions (
    id TEXT PRIMARY KEY,
    trigger_location TEXT NOT NULL,
    mode_used TEXT NOT NULL,
    follow_up_requested BOOLEAN NOT NULL,
    verdict_acted_on BOOLEAN NOT NULL,
    user_feedback TEXT NOT NULL,
    code_type TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    timestamp TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY,
    preferred_review_mode TEXT NOT NULL
);
