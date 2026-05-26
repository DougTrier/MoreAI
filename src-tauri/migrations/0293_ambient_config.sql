-- D10: Ambient Operational Intelligence — singleton config row
-- Stores the user's preferences for what context DugBee synthesizes
-- when answering "catch me up" / "what's the situation" queries.
--
-- All source modules are opt-in: users can disable any context stream
-- independently (e.g. disable meeting injection while keeping screen).

CREATE TABLE IF NOT EXISTS ambient_config (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    enabled             INTEGER NOT NULL DEFAULT 1,   -- 0 = ambient off entirely
    inject_screen       INTEGER NOT NULL DEFAULT 1,   -- include D9 screen context
    inject_meeting      INTEGER NOT NULL DEFAULT 1,   -- include D8 active meeting
    inject_work_assist  INTEGER NOT NULL DEFAULT 1,   -- include D5 last session
    inject_briefings    INTEGER NOT NULL DEFAULT 1,   -- include D3 unread briefings
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed with defaults on first run
INSERT OR IGNORE INTO ambient_config (id) VALUES (1);
