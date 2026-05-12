-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

-- 0142_trace_context_savings.sql
-- Add context compression savings telemetry to execution_traces table.

ALTER TABLE execution_traces ADD COLUMN context_tokens_saved INTEGER DEFAULT 0;
