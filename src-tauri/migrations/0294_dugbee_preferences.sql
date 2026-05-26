-- DugBee user preferences — simple key/value store for persistent DugBee settings.
-- Used to remember the default brain across app restarts so the user doesn't
-- have to re-select "Claude" every time they open the app.
--
-- Key registry (initial):
--   dugbee_default_brain  — JSON-serialised BrainType, e.g. {"Anthropic":{"model":"claude-sonnet-4-6"}}
--                           or the string "None" when the user explicitly sets Off.

CREATE TABLE IF NOT EXISTS dugbee_preferences (
    key        TEXT PRIMARY KEY NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
