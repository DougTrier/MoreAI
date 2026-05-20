CREATE TABLE IF NOT EXISTS p2p_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    peer_a_id TEXT NOT NULL,
    peer_b_id TEXT NOT NULL,
    snapshot_path TEXT NOT NULL,
    created_at TEXT NOT NULL
);
