-- Migration 0285: Bee Bot conversation log
-- Records every user↔bee exchange for analytics, history panel, and future
-- router training. response_source tracks which tier handled the request.

CREATE TABLE IF NOT EXISTS bee_conversations (
    id                INTEGER  PRIMARY KEY AUTOINCREMENT,
    session_id        TEXT     NOT NULL,
    turn              TEXT     NOT NULL CHECK(turn IN ('user', 'bee')),
    input_text        TEXT     NOT NULL,
    intent            TEXT,
    intent_confidence REAL,
    response_text     TEXT     NOT NULL,
    response_source   TEXT     NOT NULL DEFAULT 'template'
                               CHECK(response_source IN (
                                   'template', 'sqlite', 'bitnet',
                                   'tier2', 'tier3', 'proactive'
                               )),
    latency_ms        INTEGER,
    created_at        TEXT     NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bee_conv_session
    ON bee_conversations(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bee_conv_created
    ON bee_conversations(created_at DESC);
