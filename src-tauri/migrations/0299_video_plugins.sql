-- Video Editor plugin slot system (Section 12-F)
-- Each slot holds one user-assigned plugin (.json manifest + optional FFmpeg filter args)

CREATE TABLE IF NOT EXISTS video_plugin_slots (
    slot_index   INTEGER NOT NULL PRIMARY KEY,
    name         TEXT    NOT NULL,
    description  TEXT,
    version      TEXT,
    ffmpeg_args  TEXT    NOT NULL DEFAULT '[]',
    manifest_json TEXT,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
