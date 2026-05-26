-- 0292_meeting_sessions.sql
-- D8: "Assemble the Room" — Meeting Session Record
--
-- Each meeting session is one row. DugBee creates it when the user says
-- "assemble the room" and closes it when the user says "end meeting".
--
-- The transcript is a JSON array of turns:
--   [{ "speaker": "Claude", "role": "architect", "content": "...", "ts": "..." }, ...]
--
-- When the meeting ends, DugBee generates a summary document and stores
-- its path in summary_doc_path.

CREATE TABLE IF NOT EXISTS meeting_sessions (
    id              TEXT PRIMARY KEY,
    objective       TEXT NOT NULL,              -- what the user wants to accomplish
    agents          TEXT NOT NULL DEFAULT '[]', -- JSON array of agent IDs in the room
    roles           TEXT NOT NULL DEFAULT '{}', -- JSON object: { agentId: role }
    transcript      TEXT NOT NULL DEFAULT '[]', -- JSON array of turn objects
    status          TEXT NOT NULL DEFAULT 'active',
                                                -- 'active' | 'ended' | 'summarizing'
    summary         TEXT,                       -- DugBee's meeting summary (≤5 sentences)
    summary_doc_path TEXT,                      -- path to the generated summary document
    turn_count      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ended_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_meeting_status  ON meeting_sessions (status);
CREATE INDEX IF NOT EXISTS idx_meeting_created ON meeting_sessions (created_at);
