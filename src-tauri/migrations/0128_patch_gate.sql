CREATE TABLE IF NOT EXISTS patch_attempts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   TEXT    NOT NULL,
    plan_json    TEXT    NOT NULL,
    diff_text    TEXT    NOT NULL,
    plan_valid   INTEGER NOT NULL DEFAULT 0,
    diff_valid   INTEGER NOT NULL DEFAULT 0,
    rejection_reason TEXT,
    attempted_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_patch_attempts_session ON patch_attempts(session_id, attempted_at DESC);
