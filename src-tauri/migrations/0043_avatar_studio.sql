-- Phase 18 — AI Avatar & Motion Studio
-- Avatar generation jobs and motion-capture results

CREATE TABLE IF NOT EXISTS avatar_jobs (
    id          TEXT PRIMARY KEY,
    image_path  TEXT NOT NULL,
    audio_path  TEXT NOT NULL,
    style       TEXT NOT NULL DEFAULT 'realistic',
    output_path TEXT NOT NULL,
    file_name   TEXT NOT NULL,
    demo_mode   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_aj_created ON avatar_jobs(created_at DESC);

CREATE TABLE IF NOT EXISTS motion_captures (
    id            TEXT PRIMARY KEY,
    video_path    TEXT NOT NULL,
    output_path   TEXT NOT NULL,
    file_name     TEXT NOT NULL,
    output_format TEXT NOT NULL DEFAULT 'bvh',
    demo_mode     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_mc_created ON motion_captures(created_at DESC);
