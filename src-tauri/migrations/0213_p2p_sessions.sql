CREATE TABLE IF NOT EXISTS p2p_sessions (
    session_id TEXT PRIMARY KEY,
    invite_code TEXT,
    host_peer_id TEXT,
    status TEXT,
    created_at TEXT,
    expires_at TEXT
);
