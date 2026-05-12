-- Fix Google Gemini pricing: model_name is stored with 'models/' prefix
-- (e.g. 'models/gemini-2.5-flash') so 0174 patterns didn't match.
-- Also adds Gemini 2.5 Flash-Lite, Gemini 3.x family from official docs (2026-05).
--
-- Cost tier: cheap <$1/MTok, mid $1-$5/MTok, premium >$5/MTok

-- ── Gemini 2.0 (cheap / free in free tier) ───────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.0-flash%' OR model_name LIKE 'models/gemini-2.0-flash%'
);

-- ── Gemini 2.5 Flash-Lite ($0.10/MTok → cheap) ───────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.5-flash-lite%' OR model_name LIKE 'models/gemini-2.5-flash-lite%'
);

-- ── Gemini 2.5 Flash ($0.30/MTok → cheap) ────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.5-flash%' OR model_name LIKE 'models/gemini-2.5-flash%'
) AND model_name NOT LIKE '%flash-lite%' AND model_name NOT LIKE '%models/gemini-2.5-flash-lite%';

-- ── Gemini 2.5 Pro ($1.25/MTok → mid) ────────────────────────────────────────
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-2.5-pro%' OR model_name LIKE 'models/gemini-2.5-pro%'
);

-- ── Gemini 3.1 Flash-Lite ($0.25/MTok → cheap) ───────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3.1-flash-lite%' OR model_name LIKE 'models/gemini-3.1-flash-lite%'
);

-- ── Gemini 3.1 Pro Preview ($2/MTok → mid) ───────────────────────────────────
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3.1-pro%' OR model_name LIKE 'models/gemini-3.1-pro%'
);

-- ── Gemini 3.1 Flash ($0.25/MTok → cheap) ────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3.1-flash%' OR model_name LIKE 'models/gemini-3.1-flash%'
) AND model_name NOT LIKE '%flash-lite%';

-- ── Gemini 3 Flash Preview ($0.50/MTok → cheap) ──────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3-flash%' OR model_name LIKE 'models/gemini-3-flash%'
);

-- ── Gemini 3.1 Pro Preview ($2-4/MTok → mid) ─────────────────────────────────
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-3-pro%' OR model_name LIKE 'models/gemini-3-pro%'
);

-- ── Gemini 1.5 models (fallback) ─────────────────────────────────────────────
UPDATE models SET cost_tier = 'cheap', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-1.5-flash%' OR model_name LIKE 'models/gemini-1.5-flash%'
);
UPDATE models SET cost_tier = 'mid', max_context_tokens = 1000000, supports_vision = 1
WHERE provider_type = 'google' AND (
    model_name LIKE 'gemini-1.5-pro%' OR model_name LIKE 'models/gemini-1.5-pro%'
);
