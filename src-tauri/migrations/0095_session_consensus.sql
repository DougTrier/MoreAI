CREATE TABLE IF NOT EXISTS session_consensus (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    result_json TEXT NOT NULL,
    synthesis_model_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
