-- Backfill context window size and cost tier for well-known direct-API models.
-- Data sourced from published provider pricing pages (2026-05).
-- Cost tier thresholds (same as OpenRouter catalog):
--   free     = $0/MTok
--   cheap    < $1/MTok
--   mid      $1–$5/MTok
--   premium  > $5/MTok

-- ── Anthropic Claude ─────────────────────────────────────────────────────────
-- Haiku 4.5 — $1/MTok in, 200k ctx → mid
UPDATE models SET cost_tier = 'mid', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name LIKE 'claude-haiku-4-5%' OR model_name = 'claude-haiku-4-5');

-- Sonnet 4 / 4.5 — $3/MTok in, 200k ctx → mid
UPDATE models SET cost_tier = 'mid', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (
    model_name LIKE 'claude-sonnet-4-2%' OR model_name LIKE 'claude-sonnet-4-0%'
    OR model_name LIKE 'claude-sonnet-4-5%'
);

-- Sonnet 4.6 — $3/MTok in, 1M ctx → mid
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name = 'claude-sonnet-4-6' OR model_name LIKE 'claude-sonnet-4-6%');

-- Opus 4 / 4.5 — $5/MTok in, 200k ctx → premium
UPDATE models SET cost_tier = 'premium', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (
    model_name LIKE 'claude-opus-4-2%' OR model_name LIKE 'claude-opus-4-0%'
    OR model_name LIKE 'claude-opus-4-5%'
);

-- Opus 4.1 — $15/MTok in, 200k ctx → premium
UPDATE models SET cost_tier = 'premium', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name LIKE 'claude-opus-4-1%');

-- Opus 4.6 — $5/MTok in, 1M ctx → premium
UPDATE models SET cost_tier = 'premium', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name = 'claude-opus-4-6' OR model_name LIKE 'claude-opus-4-6%');

-- Opus 4.7 — $5/MTok in, 1M ctx → premium
UPDATE models SET cost_tier = 'premium', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name = 'claude-opus-4-7' OR model_name LIKE 'claude-opus-4-7%');

-- Claude 3 family fallback (legacy)
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-3-haiku%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-3-sonnet%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND (model_name LIKE 'claude-3-5%' OR model_name LIKE 'claude-3.5%');
UPDATE models SET cost_tier = 'premium', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-3-opus%';

-- ── OpenAI ────────────────────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 128000, supports_vision = 1
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4o-mini%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 128000, supports_vision = 1
WHERE provider_type = 'openai' AND (model_name LIKE 'gpt-4o%' AND model_name NOT LIKE 'gpt-4o-mini%');
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 128000, supports_vision = 0
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4.1-mini%';
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 128000, supports_vision = 0
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4.1-nano%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 128000, supports_vision = 1
WHERE provider_type = 'openai' AND (model_name = 'gpt-4.1' OR model_name LIKE 'gpt-4.1-2%');
UPDATE models SET cost_tier = 'premium', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'openai' AND model_name LIKE 'o1%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 200000, supports_vision = 1
WHERE provider_type = 'openai' AND (model_name LIKE 'o3%' OR model_name LIKE 'o4-mini%');

-- ── DeepSeek ──────────────────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 64000, supports_vision = 0
WHERE provider_type = 'deepseek' AND model_name LIKE 'deepseek-chat%';
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 64000, supports_vision = 0
WHERE provider_type = 'deepseek' AND model_name LIKE 'deepseek-reasoner%';

-- ── xAI Grok ──────────────────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'mid', max_context_tokens = 131000, supports_vision = 0
WHERE provider_type = 'xai' AND (model_name LIKE 'grok-2%' AND model_name NOT LIKE 'grok-2-vision%');
UPDATE models SET cost_tier = 'mid', max_context_tokens = 8192, supports_vision = 1
WHERE provider_type = 'xai' AND model_name LIKE 'grok-2-vision%';
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 131000, supports_vision = 0
WHERE provider_type = 'xai' AND model_name LIKE 'grok-3-mini%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 131000, supports_vision = 0
WHERE provider_type = 'xai' AND (model_name = 'grok-3' OR model_name LIKE 'grok-3-%');
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 131000, supports_vision = 0
WHERE provider_type = 'xai' AND model_name LIKE 'grok-beta%';

-- ── Google Gemini ─────────────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'free', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND model_name LIKE 'gemini-2.0-flash%';
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND model_name LIKE 'gemini-2.5-flash%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND model_name LIKE 'gemini-2.5-pro%';
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 128000, supports_vision = 1
WHERE provider_type = 'google' AND model_name LIKE 'gemini-1.5-flash%';
UPDATE models SET cost_tier = 'mid', max_context_tokens = 128000, supports_vision = 1
WHERE provider_type = 'google' AND model_name LIKE 'gemini-1.5-pro%';

-- ── Groq (cheap inference) ────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', supports_vision = 0
WHERE provider_type = 'groq';
UPDATE models SET max_context_tokens = 128000
WHERE provider_type = 'groq' AND model_name LIKE 'llama%';

-- ── Mistral ───────────────────────────────────────────────────────────────────
UPDATE models SET cost_tier = 'mid', max_context_tokens = 128000, supports_vision = 0
WHERE provider_type = 'mistral' AND (model_name LIKE 'mistral-large%' OR model_name LIKE 'mistral-medium%');
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 32000, supports_vision = 0
WHERE provider_type = 'mistral' AND (model_name LIKE 'mistral-small%' OR model_name LIKE 'mistral-7b%' OR model_name LIKE 'open-mistral%');
