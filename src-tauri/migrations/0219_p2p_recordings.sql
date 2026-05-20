CREATE TABLE p2p_recordings (
    recording_id TEXT PRIMARY KEY,
    file_path TEXT NOT NULL,
    session_id TEXT,
    duration_s INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    edited INTEGER NOT NULL DEFAULT 0,
    transcript TEXT,
    ai_analysis TEXT
);
