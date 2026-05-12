-- Add actual numeric cost per million tokens so swarm can sort by real price.
-- input_cost_per_mtok = USD per 1M input tokens (the cost that dominates for most tasks).
-- output_cost_per_mtok = USD per 1M output tokens.
-- cost_tier remains as a display convenience derived from input price.

ALTER TABLE models ADD COLUMN input_cost_per_mtok  REAL;
ALTER TABLE models ADD COLUMN output_cost_per_mtok REAL;

-- ── Anthropic ─────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 1.00,  output_cost_per_mtok = 5.00
WHERE provider_type = 'anthropic' AND (model_name LIKE 'claude-haiku-4-5%' OR model_name = 'claude-haiku-4-5');

UPDATE models SET input_cost_per_mtok = 3.00,  output_cost_per_mtok = 15.00
WHERE provider_type = 'anthropic' AND (
    model_name LIKE 'claude-sonnet-4-2%' OR model_name LIKE 'claude-sonnet-4-0%'
    OR model_name LIKE 'claude-sonnet-4-5%'
);

UPDATE models SET input_cost_per_mtok = 3.00,  output_cost_per_mtok = 15.00
WHERE provider_type = 'anthropic' AND (model_name = 'claude-sonnet-4-6' OR model_name LIKE 'claude-sonnet-4-6%');

UPDATE models SET input_cost_per_mtok = 5.00,  output_cost_per_mtok = 25.00
WHERE provider_type = 'anthropic' AND (
    model_name LIKE 'claude-opus-4-2%' OR model_name LIKE 'claude-opus-4-0%'
    OR model_name LIKE 'claude-opus-4-5%'
    OR model_name = 'claude-opus-4-6' OR model_name LIKE 'claude-opus-4-6%'
    OR model_name = 'claude-opus-4-7' OR model_name LIKE 'claude-opus-4-7%'
);

UPDATE models SET input_cost_per_mtok = 15.00, output_cost_per_mtok = 75.00
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-opus-4-1%';

UPDATE models SET input_cost_per_mtok = 0.25,  output_cost_per_mtok = 1.25
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-3-haiku%';

UPDATE models SET input_cost_per_mtok = 3.00,  output_cost_per_mtok = 15.00
WHERE provider_type = 'anthropic' AND (model_name LIKE 'claude-3-5%' OR model_name LIKE 'claude-3.5%' OR model_name LIKE 'claude-3-sonnet%');

UPDATE models SET input_cost_per_mtok = 15.00, output_cost_per_mtok = 75.00
WHERE provider_type = 'anthropic' AND model_name LIKE 'claude-3-opus%';

-- ── OpenAI ────────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 0.15,  output_cost_per_mtok = 0.60
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4o-mini%';

UPDATE models SET input_cost_per_mtok = 2.50,  output_cost_per_mtok = 10.00
WHERE provider_type = 'openai' AND (model_name LIKE 'gpt-4o%' AND model_name NOT LIKE 'gpt-4o-mini%');

UPDATE models SET input_cost_per_mtok = 0.10,  output_cost_per_mtok = 0.40
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4.1-nano%';

UPDATE models SET input_cost_per_mtok = 0.40,  output_cost_per_mtok = 1.60
WHERE provider_type = 'openai' AND model_name LIKE 'gpt-4.1-mini%';

UPDATE models SET input_cost_per_mtok = 2.00,  output_cost_per_mtok = 8.00
WHERE provider_type = 'openai' AND (model_name = 'gpt-4.1' OR model_name LIKE 'gpt-4.1-2%');

UPDATE models SET input_cost_per_mtok = 15.00, output_cost_per_mtok = 60.00
WHERE provider_type = 'openai' AND model_name LIKE 'o1%';

UPDATE models SET input_cost_per_mtok = 1.10,  output_cost_per_mtok = 4.40
WHERE provider_type = 'openai' AND (model_name LIKE 'o3%' OR model_name LIKE 'o4-mini%');

-- ── DeepSeek ──────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 0.14,  output_cost_per_mtok = 0.28
WHERE provider_type = 'deepseek' AND (model_name LIKE 'deepseek-chat%' OR model_name LIKE 'deepseek-v4-flash%');

UPDATE models SET input_cost_per_mtok = 1.74,  output_cost_per_mtok = 3.48
WHERE provider_type = 'deepseek' AND (model_name LIKE 'deepseek-reasoner%' OR model_name LIKE 'deepseek-v4-pro%');

-- ── Google Gemini ─────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 0.10,  output_cost_per_mtok = 0.40
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.0-flash%' OR model_name LIKE 'models/gemini-2.0-flash%'
    OR model_name LIKE 'gemini-2.5-flash-lite%' OR model_name LIKE 'models/gemini-2.5-flash-lite%'
);

UPDATE models SET input_cost_per_mtok = 0.30,  output_cost_per_mtok = 2.50
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.5-flash%' OR model_name LIKE 'models/gemini-2.5-flash%'
) AND model_name NOT LIKE '%flash-lite%';

UPDATE models SET input_cost_per_mtok = 1.25,  output_cost_per_mtok = 10.00
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.5-pro%' OR model_name LIKE 'models/gemini-2.5-pro%'
);

UPDATE models SET input_cost_per_mtok = 0.25,  output_cost_per_mtok = 1.50
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3.1-flash%' OR model_name LIKE 'models/gemini-3.1-flash%'
    OR model_name LIKE 'gemini-3-flash%' OR model_name LIKE 'models/gemini-3-flash%'
);

UPDATE models SET input_cost_per_mtok = 2.00,  output_cost_per_mtok = 12.00
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3.1-pro%' OR model_name LIKE 'models/gemini-3.1-pro%'
    OR model_name LIKE 'gemini-3-pro%' OR model_name LIKE 'models/gemini-3-pro%'
);

-- ── Groq (cheap inference) ────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 0.05,  output_cost_per_mtok = 0.08
WHERE provider_type = 'groq';

-- ── Mistral ───────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok = 2.00,  output_cost_per_mtok = 6.00
WHERE provider_type = 'mistral' AND (model_name LIKE 'mistral-large%' OR model_name LIKE 'mistral-medium%');

UPDATE models SET input_cost_per_mtok = 0.10,  output_cost_per_mtok = 0.30
WHERE provider_type = 'mistral' AND (model_name LIKE 'mistral-small%' OR model_name LIKE 'mistral-7b%' OR model_name LIKE 'open-mistral%');
