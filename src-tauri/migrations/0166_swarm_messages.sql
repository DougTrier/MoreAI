-- Swarm message store: one row per user message and per model/instance response.
-- Offloads conversation history from React RAM to SQLite.
-- Context for API calls is built by querying this table, not from frontend state.
CREATE TABLE IF NOT EXISTS swarm_messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT    NOT NULL,
    turn            INTEGER NOT NULL,
    model_label     TEXT    NOT NULL,
    role            TEXT    NOT NULL CHECK (role IN ('user', 'assistant')),
    content         TEXT    NOT NULL DEFAULT '',
    token_est       INTEGER,
    created_at      INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_swarm_messages_conv_turn
    ON swarm_messages (conversation_id, turn);
