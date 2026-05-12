-- Phase 36 — Negotiated Autonomy Protocol
-- Agent-initiated mid-task proposal flow with human accept/decline/renegotiate

CREATE TABLE IF NOT EXISTS negotiation_proposals (
    id                          TEXT PRIMARY KEY,
    session_id                  TEXT NOT NULL,
    round                       INTEGER NOT NULL DEFAULT 1,
    proposer                    TEXT NOT NULL DEFAULT 'agent',      -- 'agent' | 'human'
    current_profile             TEXT NOT NULL,                      -- ExecutionProfile name
    goal_completion_pct         REAL NOT NULL DEFAULT 0.0,
    current_cost_usd            REAL NOT NULL DEFAULT 0.0,
    proposed_additional_cost_usd REAL NOT NULL DEFAULT 0.0,
    proposed_additional_time_sec INTEGER NOT NULL DEFAULT 0,
    proposed_profile_upgrade    TEXT,                               -- profile name or NULL
    rationale                   TEXT NOT NULL,
    steps_requiring_upgrade     TEXT NOT NULL DEFAULT '[]',         -- JSON array of strings
    status                      TEXT NOT NULL DEFAULT 'pending',    -- pending|accepted|accepted_all|declined|renegotiating|aborted|expired
    human_response              TEXT,                               -- JSON notes/counter details
    expires_at                  TEXT NOT NULL,                      -- ISO 8601
    responded_at                TEXT,
    created_at                  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_neg_session ON negotiation_proposals(session_id);
CREATE INDEX IF NOT EXISTS idx_neg_status  ON negotiation_proposals(status);
CREATE INDEX IF NOT EXISTS idx_neg_expires ON negotiation_proposals(expires_at);

-- Preferences (singleton)
CREATE TABLE IF NOT EXISTS negotiation_preferences (
    id                      INTEGER PRIMARY KEY DEFAULT 1,
    max_rounds              INTEGER NOT NULL DEFAULT 3,
    default_expiry_secs     INTEGER NOT NULL DEFAULT 300,           -- 5 minutes
    auto_decline_on_expiry  INTEGER NOT NULL DEFAULT 1,
    notify_on_proposal      INTEGER NOT NULL DEFAULT 1,
    updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO negotiation_preferences (id) VALUES (1);
