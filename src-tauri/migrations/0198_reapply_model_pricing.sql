-- Migration 0198: Back-fill pricing / context data for all API models.
-- Any model added via Settings after the original pricing migrations ran
-- will have NULL input_cost_per_mtok.  Only updates rows still NULL so
-- user-edited prices are never overwritten.

-- ── Anthropic ────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=1.00,  output_cost_per_mtok=5.00,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='mid',     supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-haiku-4%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=15.00, output_cost_per_mtok=75.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='premium', supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-opus-4-1%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=5.00,  output_cost_per_mtok=25.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='premium', supports_vision=1
  WHERE provider_type='anthropic' AND (model_name LIKE 'claude-opus-4-6%' OR model_name LIKE 'claude-opus-4-7%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=5.00,  output_cost_per_mtok=25.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='premium', supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-opus-4%' AND model_name NOT LIKE 'claude-opus-4-1%' AND model_name NOT LIKE 'claude-opus-4-6%' AND model_name NOT LIKE 'claude-opus-4-7%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=3.00,  output_cost_per_mtok=15.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=1
  WHERE provider_type='anthropic' AND (model_name LIKE 'claude-sonnet-4-6%' OR model_name='claude-sonnet-4-6') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=3.00,  output_cost_per_mtok=15.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='mid',     supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-sonnet-4%' AND model_name NOT LIKE 'claude-sonnet-4-6%' AND model_name != 'claude-sonnet-4-6' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.25,  output_cost_per_mtok=1.25,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='cheap',   supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-3-haiku%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=3.00,  output_cost_per_mtok=15.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='mid',     supports_vision=1
  WHERE provider_type='anthropic' AND (model_name LIKE 'claude-3-5%' OR model_name LIKE 'claude-3.5%' OR model_name LIKE 'claude-3-sonnet%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=15.00, output_cost_per_mtok=75.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='premium', supports_vision=1
  WHERE provider_type='anthropic' AND model_name LIKE 'claude-3-opus%' AND input_cost_per_mtok IS NULL;

-- ── OpenAI ───────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=0.15,  output_cost_per_mtok=0.60,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='cheap',   supports_vision=1
  WHERE provider_type='openai' AND model_name LIKE 'gpt-4o-mini%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.10,  output_cost_per_mtok=0.40,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='cheap',   supports_vision=0
  WHERE provider_type='openai' AND model_name LIKE 'gpt-4.1-nano%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.40,  output_cost_per_mtok=1.60,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='cheap',   supports_vision=0
  WHERE provider_type='openai' AND model_name LIKE 'gpt-4.1-mini%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=2.00,  output_cost_per_mtok=8.00,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=1
  WHERE provider_type='openai' AND (model_name='gpt-4.1' OR model_name LIKE 'gpt-4.1-2%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=2.50,  output_cost_per_mtok=10.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='mid',     supports_vision=1
  WHERE provider_type='openai' AND model_name LIKE 'gpt-4o%' AND model_name NOT LIKE 'gpt-4o-mini%' AND model_name NOT LIKE 'gpt-4.1%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=15.00, output_cost_per_mtok=60.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='premium', supports_vision=1
  WHERE provider_type='openai' AND model_name LIKE 'o1%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=1.10,  output_cost_per_mtok=4.40,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),200000),  cost_tier='mid',     supports_vision=1
  WHERE provider_type='openai' AND (model_name LIKE 'o3%' OR model_name LIKE 'o4-mini%') AND input_cost_per_mtok IS NULL;

-- ── DeepSeek ─────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=1.74,  output_cost_per_mtok=3.48,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=0
  WHERE provider_type='deepseek' AND (model_name LIKE 'deepseek-reasoner%' OR model_name LIKE 'deepseek-v4-pro%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.14,  output_cost_per_mtok=0.28,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=0
  WHERE provider_type='deepseek' AND model_name NOT LIKE 'deepseek-reasoner%' AND model_name NOT LIKE 'deepseek-v4-pro%' AND input_cost_per_mtok IS NULL;

-- ── xAI Grok ─────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=2.00,  output_cost_per_mtok=10.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),8192),    cost_tier='mid',     supports_vision=1
  WHERE provider_type='xai' AND model_name LIKE 'grok-2-vision%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=2.00,  output_cost_per_mtok=10.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),131072),  cost_tier='mid',     supports_vision=0
  WHERE provider_type='xai' AND model_name LIKE 'grok-2%' AND model_name NOT LIKE 'grok-2-vision%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.30,  output_cost_per_mtok=0.50,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),131072),  cost_tier='cheap',   supports_vision=0
  WHERE provider_type='xai' AND model_name LIKE 'grok-3-mini%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=3.00,  output_cost_per_mtok=15.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),131072),  cost_tier='mid',     supports_vision=0
  WHERE provider_type='xai' AND model_name LIKE 'grok-3%' AND model_name NOT LIKE 'grok-3-mini%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=5.00,  output_cost_per_mtok=15.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),131072),  cost_tier='mid',     supports_vision=0
  WHERE provider_type='xai' AND model_name LIKE 'grok-beta%' AND input_cost_per_mtok IS NULL;

-- ── Google Gemini ─────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=0.10,  output_cost_per_mtok=0.40,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-2.5-flash-lite%' OR model_name LIKE 'models/gemini-2.5-flash-lite%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.30,  output_cost_per_mtok=2.50,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-2.5-flash%' OR model_name LIKE 'models/gemini-2.5-flash%') AND model_name NOT LIKE '%flash-lite%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=1.25,  output_cost_per_mtok=10.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-2.5-pro%' OR model_name LIKE 'models/gemini-2.5-pro%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.10,  output_cost_per_mtok=0.40,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-2.0-flash%' OR model_name LIKE 'models/gemini-2.0-flash%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.25,  output_cost_per_mtok=1.50,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-3.1-flash%' OR model_name LIKE 'models/gemini-3.1-flash%' OR model_name LIKE 'gemini-3-flash%' OR model_name LIKE 'models/gemini-3-flash%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=2.00,  output_cost_per_mtok=12.00, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-3.1-pro%' OR model_name LIKE 'models/gemini-3.1-pro%' OR model_name LIKE 'gemini-3-pro%' OR model_name LIKE 'models/gemini-3-pro%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.075, output_cost_per_mtok=0.30,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='cheap',   supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-1.5-flash%' OR model_name LIKE 'models/gemini-1.5-flash%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=1.25,  output_cost_per_mtok=5.00,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),1000000), cost_tier='mid',     supports_vision=1
  WHERE provider_type='google' AND (model_name LIKE 'gemini-1.5-pro%' OR model_name LIKE 'models/gemini-1.5-pro%') AND input_cost_per_mtok IS NULL;

-- ── Groq ─────────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=0.05,  output_cost_per_mtok=0.08,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='cheap',   supports_vision=0
  WHERE provider_type='groq' AND model_name LIKE 'llama%' AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.05,  output_cost_per_mtok=0.08,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),32768),   cost_tier='cheap',   supports_vision=0
  WHERE provider_type='groq' AND model_name NOT LIKE 'llama%' AND input_cost_per_mtok IS NULL;

-- ── Mistral ───────────────────────────────────────────────────────────────────
UPDATE models SET input_cost_per_mtok=2.00,  output_cost_per_mtok=6.00,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),128000),  cost_tier='mid',     supports_vision=0
  WHERE provider_type='mistral' AND (model_name LIKE 'mistral-large%' OR model_name LIKE 'mistral-medium%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.10,  output_cost_per_mtok=0.30,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),32000),   cost_tier='cheap',   supports_vision=0
  WHERE provider_type='mistral' AND (model_name LIKE 'mistral-small%' OR model_name LIKE 'mistral-7b%' OR model_name LIKE 'open-mistral%') AND input_cost_per_mtok IS NULL;
UPDATE models SET input_cost_per_mtok=0.30,  output_cost_per_mtok=0.90,  max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),32000),   cost_tier='cheap',   supports_vision=0
  WHERE provider_type='mistral' AND model_name LIKE 'codestral%' AND input_cost_per_mtok IS NULL;
