-- Migration 0019 — Conversation Threading
-- ==========================================
-- Groups individual prompt sessions into conversations.
-- All sessions created within one chat thread share the same conversation_id.
-- NULL conversation_id = legacy session (treated as its own conversation in queries).

ALTER TABLE sessions ADD COLUMN conversation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_conversation_id ON sessions(conversation_id);
