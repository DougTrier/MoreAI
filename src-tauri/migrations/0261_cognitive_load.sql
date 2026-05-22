-- Migration 0261 — I9: Cognitive Load Balancing
-- Two tables:
--   cognitive_load_log    — rolling history of load snapshots (for trend display)
--   cognitive_load_config — single-row configurable thresholds (Settings → Intelligence)
--
-- Load scoring formula (capped at 100):
--   pending_approvals × 8  (max 40)
--   interrupted_tasks × 6  (max 24)
--   active_swarm_runs × 4  (max 20)
--   unread_cli_events × 0.5 (max 16)

CREATE TABLE IF NOT EXISTS cognitive_load_log (
    id                  TEXT    PRIMARY KEY,
    pending_approvals   INTEGER NOT NULL DEFAULT 0,
    interrupted_tasks   INTEGER NOT NULL DEFAULT 0,
    active_swarm_runs   INTEGER NOT NULL DEFAULT 0,
    unread_cli_events   INTEGER NOT NULL DEFAULT 0,
    load_score          REAL    NOT NULL DEFAULT 0.0,   -- 0–100
    load_level          TEXT    NOT NULL DEFAULT 'normal'
                        CHECK(load_level IN ('normal','moderate','high','critical')),
    recorded_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_cog_load_recent
    ON cognitive_load_log(recorded_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS cognitive_load_config (
    id                  TEXT    PRIMARY KEY DEFAULT 'default',
    moderate_threshold  INTEGER NOT NULL DEFAULT 31,
    high_threshold      INTEGER NOT NULL DEFAULT 56,
    critical_threshold  INTEGER NOT NULL DEFAULT 76,
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Seed the default config row
INSERT OR IGNORE INTO cognitive_load_config (id, moderate_threshold, high_threshold, critical_threshold)
VALUES ('default', 31, 56, 76);
