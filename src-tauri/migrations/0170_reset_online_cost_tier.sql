-- Reset cost_tier for online_api models that were incorrectly defaulted to 'free'.
-- OpenRouter models (api_key_ref = 'openrouter_key') keep their 'paid' tier.
-- All other online_api models with 'free' had it set by the form default, not by
-- the user explicitly choosing free — reset to empty string (unknown).
UPDATE models
SET cost_tier = ''
WHERE source_class = 'online_api'
  AND cost_tier = 'free'
  AND api_key_ref != 'openrouter_key';
