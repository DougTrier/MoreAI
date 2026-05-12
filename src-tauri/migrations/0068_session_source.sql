-- 0068: add source column to sessions to distinguish chat vs ide sessions
ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'chat';
