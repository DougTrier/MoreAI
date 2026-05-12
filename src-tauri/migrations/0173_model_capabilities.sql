-- Add vision capability flag to models table.
-- Backfilled from openrouter_catalog for OR models, and inferred from
-- model name patterns for well-known direct-API providers.
ALTER TABLE models ADD COLUMN supports_vision INTEGER NOT NULL DEFAULT 0;

-- Backfill OpenRouter models from catalog has_vision field
UPDATE models
SET supports_vision = (
    SELECT COALESCE(has_vision, 0)
    FROM openrouter_catalog
    WHERE openrouter_catalog.id = models.model_name
)
WHERE api_key_ref IN ('openrouter_key', 'openrouter_api_key')
  AND EXISTS (SELECT 1 FROM openrouter_catalog WHERE id = models.model_name);

-- Infer vision for well-known direct-API models by name pattern
UPDATE models
SET supports_vision = 1
WHERE supports_vision = 0
  AND (
    -- Anthropic: all Claude 3+ support vision
    model_name LIKE 'claude-3%'
    OR model_name LIKE 'claude-4%'
    OR model_name LIKE 'claude-opus-4%'
    OR model_name LIKE 'claude-sonnet-4%'
    OR model_name LIKE 'claude-haiku-4%'
    -- OpenAI vision models
    OR model_name LIKE 'gpt-4o%'
    OR model_name LIKE 'gpt-4-vision%'
    OR model_name LIKE 'gpt-4-turbo%'
    OR model_name = 'gpt-4'
    OR model_name LIKE 'o1%'
    OR model_name LIKE 'o3%'
    OR model_name LIKE 'o4%'
    -- Google Gemini (all support vision)
    OR model_name LIKE 'gemini%'
    -- xAI Grok vision
    OR model_name LIKE 'grok-2-vision%'
    OR model_name LIKE 'grok-vision%'
    -- Name contains vision
    OR lower(model_name) LIKE '%vision%'
    OR lower(model_name) LIKE '%-vl%'
    OR lower(display_name) LIKE '%vision%'
  );
