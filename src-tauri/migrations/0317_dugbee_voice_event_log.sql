-- Migration 0317: DugBee voice recognition and routing audit log
-- Stores structured ASR/STT decisions so voice misses can be reviewed, corrected,
-- and later turned into local phrase/intent profiles.

CREATE TABLE IF NOT EXISTS dugbee_voice_event_log (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id            TEXT    NOT NULL,
    request_id            TEXT,
    event_type            TEXT    NOT NULL,
    event_source          TEXT    NOT NULL DEFAULT 'voice',
    raw_transcript        TEXT,
    normalized_transcript TEXT,
    alternatives_json     TEXT,
    accepted              INTEGER,
    decision_reason       TEXT,
    action_kind           TEXT,
    action_target         TEXT,
    action_label          TEXT,
    confidence            REAL,
    created_at            TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dugbee_voice_event_session
    ON dugbee_voice_event_log(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dugbee_voice_event_request
    ON dugbee_voice_event_log(request_id);

CREATE INDEX IF NOT EXISTS idx_dugbee_voice_event_type
    ON dugbee_voice_event_log(event_type, created_at DESC);
