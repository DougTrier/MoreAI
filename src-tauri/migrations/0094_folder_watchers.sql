CREATE TABLE IF NOT EXISTS folder_watchers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    inbox_path TEXT NOT NULL,
    output_path TEXT NOT NULL,
    pipeline_id TEXT,
    enabled BOOLEAN NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);
