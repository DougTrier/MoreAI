CREATE TABLE IF NOT EXISTS tool_call_hashes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT    NOT NULL,
    call_hash   TEXT    NOT NULL,
    tool_name   TEXT    NOT NULL,
    args_json   TEXT    NOT NULL DEFAULT '{}',
    called_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tool_call_hashes_session ON tool_call_hashes(session_id, called_at DESC);
