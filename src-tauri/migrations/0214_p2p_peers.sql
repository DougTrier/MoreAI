CREATE TABLE IF NOT EXISTS p2p_peers (
    peer_id TEXT PRIMARY KEY,
    public_key TEXT,
    display_name TEXT,
    display_abbrev TEXT,
    color TEXT,
    last_seen TEXT,
    trusted INTEGER
);
