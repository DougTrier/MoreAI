-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

-- 0141_models_max_context_tokens.sql
-- Add max_context_tokens to models table for the Context Compression Engine.

ALTER TABLE models ADD COLUMN max_context_tokens INTEGER DEFAULT NULL;
