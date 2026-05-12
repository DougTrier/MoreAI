-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

-- 0143_sessions_intent_classification.sql
-- Add intent classification storage to sessions

ALTER TABLE sessions ADD COLUMN execution_intent_json TEXT;
