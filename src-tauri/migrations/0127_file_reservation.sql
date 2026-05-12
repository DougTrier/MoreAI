CREATE TABLE IF NOT EXISTS file_reservations (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id       TEXT    NOT NULL,
    file_path        TEXT    NOT NULL,
    reservation_type TEXT    NOT NULL CHECK(reservation_type IN ('exclusive_write', 'read_only')),
    claimed_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    released_at      TEXT,
    UNIQUE(file_path, session_id)
);

CREATE INDEX IF NOT EXISTS idx_file_reservations_path ON file_reservations(file_path, released_at);
