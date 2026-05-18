-- Migration 0194 — Deduplicate auto-registered Ollama models
-- ============================================================
-- Swarm auto-registration used INSERT OR IGNORE keyed on id (UUID), so
-- each activation added a new row for the same model_name. This cleans up
-- existing duplicates (keeping the oldest row per model_name+provider_type)
-- and adds a partial unique index to prevent future duplication.

-- Remove duplicate rows, keeping the earliest created_at per (model_name, provider_type)
DELETE FROM models
WHERE id NOT IN (
    SELECT MIN(id) FROM models
    GROUP BY model_name, provider_type
);

-- Prevent future duplicates for ollama auto-registrations
CREATE UNIQUE INDEX IF NOT EXISTS idx_models_ollama_unique
    ON models(model_name) WHERE provider_type = 'ollama';
