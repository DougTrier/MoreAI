-- 0315 - Add exact model name to local model certification rows
-- Migration 0314 shipped without model_name. Keep 0314 immutable and add the
-- route-specific model name as a follow-up so exact Ollama/LM Studio/etc.
-- probes can distinguish family aliases, tags, and provider routes.

ALTER TABLE local_model_runtime_certifications
ADD COLUMN model_name TEXT;

DROP INDEX IF EXISTS idx_local_model_runtime_certifications_route;

CREATE INDEX IF NOT EXISTS idx_local_model_runtime_certifications_route
    ON local_model_runtime_certifications(route_runtime, model_name, model_tag, capability_key, result);
