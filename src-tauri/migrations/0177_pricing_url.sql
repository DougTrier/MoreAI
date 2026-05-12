-- Add pricing_url to models so we can scrape & refresh cost metadata.
ALTER TABLE models ADD COLUMN pricing_url TEXT;

-- Pre-populate known provider pricing page URLs.
UPDATE models SET pricing_url = 'https://www.anthropic.com/pricing'
WHERE provider_type = 'anthropic';

UPDATE models SET pricing_url = 'https://platform.openai.com/docs/pricing'
WHERE provider_type = 'openai';

UPDATE models SET pricing_url = 'https://platform.deepseek.com/api-docs/quick_start/pricing'
WHERE provider_type = 'deepseek';

UPDATE models SET pricing_url = 'https://ai.google.dev/gemini-api/docs/pricing'
WHERE provider_type = 'google';

UPDATE models SET pricing_url = 'https://console.groq.com/docs/openai'
WHERE provider_type = 'groq';

UPDATE models SET pricing_url = 'https://x.ai/api'
WHERE provider_type = 'xai';

UPDATE models SET pricing_url = 'https://mistral.ai/technology/#models'
WHERE provider_type = 'mistral';
