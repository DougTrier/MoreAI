-- Capability and health columns for OpenRouter models in the models table.
-- All columns default to NULL/0 so existing non-OR rows are unaffected.
ALTER TABLE models ADD COLUMN has_vision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE models ADD COLUMN has_video  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE models ADD COLUMN context_length      INTEGER;
ALTER TABLE models ADD COLUMN or_pricing_prompt   TEXT;
ALTER TABLE models ADD COLUMN or_pricing_completion TEXT;
ALTER TABLE models ADD COLUMN health_probe        TEXT;   -- 'ok'|'deprecated'|'no_access'|'error'
ALTER TABLE models ADD COLUMN health_probed_at    TEXT;   -- RFC3339
