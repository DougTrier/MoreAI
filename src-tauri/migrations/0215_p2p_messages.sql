CREATE TABLE IF NOT EXISTS p2p_messages (
    message_id TEXT PRIMARY KEY,
    session_id TEXT,
    channel TEXT,
    sender_peer_id TEXT,
    content TEXT,
    timestamp TEXT
);
