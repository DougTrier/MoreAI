CREATE TABLE IF NOT EXISTS copilot_arbitrations (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    trigger_location TEXT NOT NULL,
    local_llm_used TEXT NOT NULL,
    prompt_hash TEXT NOT NULL,
    language TEXT NOT NULL,
    outcome TEXT,
    latency_ms INTEGER NOT NULL
);
