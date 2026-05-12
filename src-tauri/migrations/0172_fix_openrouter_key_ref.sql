-- Fix api_key_ref for existing OpenRouter models.
-- Keys are stored under 'openrouter_api_key' in keys.db, but older rows had
-- api_key_ref = 'openrouter_key'. The engine uses api_key_ref as the lookup ID,
-- so this mismatch caused every OpenRouter model to send requests without auth.
UPDATE models
SET api_key_ref = 'openrouter_api_key'
WHERE api_key_ref = 'openrouter_key';
