-- Migration 0196 — Fix DeepSeek API model display names
-- ========================================================
-- Models added via the OpenAI-compatible scan of the DeepSeek endpoint
-- were given display names like "OpenAI — deepseek-v4-flash" because the
-- scan prefixed the model ID with the form's current provider label.
-- Strip the foreign prefix so the name reflects the actual provider.

UPDATE models
SET display_name = TRIM(SUBSTR(display_name, INSTR(display_name, ' — ') + 3))
WHERE provider_type = 'deepseek'
  AND INSTR(display_name, ' — ') > 0
  AND display_name NOT LIKE 'DeepSeek%';
