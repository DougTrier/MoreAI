-- Migration 0313: Bee request correlation IDs
-- Adds an optional request_id so DugBee conversation turns, events, tool calls,
-- network calls, and TTS playback can be correlated without storing secrets.

ALTER TABLE bee_conversations ADD COLUMN request_id TEXT;
ALTER TABLE bee_event_log ADD COLUMN request_id TEXT;

CREATE INDEX IF NOT EXISTS idx_bee_conv_request_id
    ON bee_conversations(request_id);

CREATE INDEX IF NOT EXISTS idx_bee_event_request_id
    ON bee_event_log(request_id);
