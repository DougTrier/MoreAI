-- Backfill cost_tier and max_context_tokens for OpenRouter models already in the registry.
-- Uses pricing_prompt from openrouter_catalog (populated by sync_openrouter_catalog).
-- New adds via add_openrouter_model already get correct values; this fixes historical rows.
UPDATE models
SET
    max_context_tokens = (
        SELECT context_length
        FROM openrouter_catalog
        WHERE openrouter_catalog.id = models.model_name
    ),
    cost_tier = COALESCE((
        SELECT CASE
            WHEN CAST(pricing_prompt AS REAL) = 0.0   THEN 'free'
            WHEN CAST(pricing_prompt AS REAL) < 1e-6  THEN 'cheap'
            WHEN CAST(pricing_prompt AS REAL) < 5e-6  THEN 'mid'
            ELSE 'premium'
        END
        FROM openrouter_catalog
        WHERE openrouter_catalog.id = models.model_name
          AND pricing_prompt IS NOT NULL
          AND pricing_prompt != ''
    ), cost_tier)
WHERE api_key_ref = 'openrouter_key'
  AND EXISTS (
      SELECT 1 FROM openrouter_catalog WHERE openrouter_catalog.id = models.model_name
  );
