ALTER TABLE sessions ADD COLUMN session_state    TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (session_state IN ('in_progress', 'soft_closed', 'closed_complete', 'abandoned'));
ALTER TABLE sessions ADD COLUMN last_activity_at TEXT;
ALTER TABLE sessions ADD COLUMN closed_at        TEXT;

UPDATE sessions SET session_state = 'soft_closed' WHERE gate_passed = 1;
UPDATE sessions SET last_activity_at = created_at WHERE last_activity_at IS NULL;
