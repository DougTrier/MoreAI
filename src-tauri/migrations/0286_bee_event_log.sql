-- Migration 0286: Bee Bot event log
-- Proactive alerts, user interactions, and wake-word events.
-- acted_on = 1 means the user followed the Bee's suggestion — used to measure
-- which proactive events are genuinely useful over time.

CREATE TABLE IF NOT EXISTS bee_event_log (
    id           INTEGER  PRIMARY KEY AUTOINCREMENT,
    event_type   TEXT     NOT NULL,
    event_source TEXT     NOT NULL DEFAULT 'user'
                          CHECK(event_source IN ('user', 'proactive', 'wake_word')),
    content      TEXT,
    acted_on     INTEGER  NOT NULL DEFAULT 0,
    dismissed    INTEGER  NOT NULL DEFAULT 0,
    created_at   TEXT     NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bee_event_source
    ON bee_event_log(event_source, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bee_event_created
    ON bee_event_log(created_at DESC);
