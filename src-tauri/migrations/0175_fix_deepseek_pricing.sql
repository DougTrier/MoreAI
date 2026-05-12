-- Fix DeepSeek pricing/context based on official docs (2026-05).
-- deepseek-v4-flash ($0.14/MTok in, 1M ctx) → cheap
-- deepseek-v4-pro   ($1.74/MTok in, 1M ctx) → mid
-- deepseek-chat and deepseek-reasoner are aliases (legacy names).

-- Context window fix: 64K → 1M for all DeepSeek models
UPDATE models SET max_context_tokens = 1000000
WHERE provider_type = 'deepseek';

-- deepseek-reasoner / deepseek-v4-pro: $1.74/MTok → mid
UPDATE models SET cost_tier = 'mid'
WHERE provider_type = 'deepseek' AND (
    model_name LIKE 'deepseek-reasoner%' OR model_name LIKE 'deepseek-v4-pro%'
);

-- deepseek-chat / deepseek-v4-flash: $0.14/MTok → cheap (already correct, but covers new name)
UPDATE models SET cost_tier = 'cheap'
WHERE provider_type = 'deepseek' AND (
    model_name LIKE 'deepseek-chat%' OR model_name LIKE 'deepseek-v4-flash%'
);
