CREATE TABLE IF NOT EXISTS threed_jobs (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    quality TEXT NOT NULL,
    input_images TEXT,
    prompt TEXT,
    output_formats TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
