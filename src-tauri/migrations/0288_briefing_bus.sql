-- 0288_briefing_bus.sql
-- D3: Agent → DugBee Briefing Bus — persistent briefing log
--
-- Agents push structured briefings to this table via the Tauri bus.
-- The voice_conductor in-memory queue is the hot path for TTS delivery.
-- This table is the durable ledger: briefings survive app restart,
-- can be filtered by agent/date/read status, and feed the Briefing Mode UI.

CREATE TABLE IF NOT EXISTS briefing_log (
    id              TEXT PRIMARY KEY,
    agent_id        TEXT NOT NULL,            -- e.g. "claude", "swarm_01", "shell_skill"
    role            TEXT NOT NULL,            -- human-readable label e.g. "Reviewer", "DugBee"
    summary         TEXT NOT NULL,            -- ≤2 sentences, spoken aloud
    detail          TEXT,                     -- full detail, shown on demand
    priority        TEXT NOT NULL DEFAULT 'normal', -- 'high' | 'normal' | 'low'
    action_needed   INTEGER NOT NULL DEFAULT 0,    -- 1 = user must respond
    suggested_replies TEXT,                   -- JSON array of quick-reply strings
    read_at         TEXT,                     -- NULL = unread, ISO8601 when read
    spoken_at       TEXT,                     -- NULL = not yet spoken
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_briefing_log_agent_id   ON briefing_log (agent_id);
CREATE INDEX IF NOT EXISTS idx_briefing_log_priority   ON briefing_log (priority);
CREATE INDEX IF NOT EXISTS idx_briefing_log_read_at    ON briefing_log (read_at);
CREATE INDEX IF NOT EXISTS idx_briefing_log_created_at ON briefing_log (created_at);
