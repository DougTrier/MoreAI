CREATE TABLE IF NOT EXISTS content_pipelines (
    id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    final_output_path TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
