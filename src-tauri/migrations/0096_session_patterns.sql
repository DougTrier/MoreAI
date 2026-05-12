CREATE TABLE IF NOT EXISTS session_patterns (
    id TEXT PRIMARY KEY,
    sequence_hash TEXT NOT NULL,
    step_count INTEGER NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    last_seen_at TEXT NOT NULL,
    suggested_pipeline_json TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_session_patterns_hash ON session_patterns(sequence_hash);
