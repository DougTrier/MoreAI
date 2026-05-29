-- COE-4: Spokesperson Session Persistence
-- Stores conversation turns for the global COE session so DugBee remembers
-- what was said across tab switches.  A session starts when COE is turned ON
-- and ends (or is cleared) when COE is turned OFF.

CREATE TABLE IF NOT EXISTS coe_turns (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT    NOT NULL,
    role        TEXT    NOT NULL CHECK(role IN ('user', 'assistant')),
    content     TEXT    NOT NULL,
    tab_context TEXT,
    timestamp   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_coe_turns_session ON coe_turns (session_id, id DESC);
