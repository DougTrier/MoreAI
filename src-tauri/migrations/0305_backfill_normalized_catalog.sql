-- Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0305 - Backfill normalized catalog from legacy model registry
-- ======================================================================
-- This is an additive transition migration. Legacy tables remain intact.
-- Stable legacy IDs preserve traceability while execution surfaces migrate.

INSERT OR IGNORE INTO credential_refs (
    ref_id, ref_namespace, ref_key, account_label, is_local, created_at, updated_at
)
SELECT DISTINCT
    m.api_key_ref,
    CASE WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key')
         THEN 'marketplace' ELSE 'vendor' END,
    m.api_key_ref,
    'default',
    0,
    datetime('now'),
    datetime('now')
FROM models m
WHERE COALESCE(m.api_key_ref, '') <> '';

INSERT OR IGNORE INTO provider_accounts (
    account_id, vendor_id, marketplace_id, account_label, account_type, enabled, created_at, updated_at
)
SELECT
    'account:legacy:' || m.id,
    CASE m.provider_type
        WHEN 'openai' THEN 'vendor-openai'
        WHEN 'anthropic' THEN 'vendor-anthropic'
        WHEN 'google' THEN 'vendor-google'
        WHEN 'deepseek' THEN 'vendor-deepseek'
        WHEN 'mistral' THEN 'vendor-mistral'
        WHEN 'xai' THEN 'vendor-xai'
        ELSE NULL
    END,
    CASE WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key')
         THEN 'openrouter' ELSE NULL END,
    'Legacy ' || m.display_name,
    CASE
        WHEN m.source_class = 'local_llm'
          OR m.provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'vllm', 'bitnet', 'bridge')
          THEN 'local_runtime'
        WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key')
          THEN 'marketplace'
        ELSE 'direct_vendor'
    END,
    m.enabled,
    m.created_at,
    m.updated_at
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO routes (
    route_id, provider_account_id, route_kind, transport_adapter, base_url,
    credential_ref_id, locality, billing_class, enabled, created_at, updated_at
)
SELECT
    'route:legacy:' || m.id,
    'account:legacy:' || m.id,
    CASE
        WHEN m.source_class = 'local_llm'
          OR m.provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'vllm', 'bitnet', 'bridge')
          THEN 'local_runtime'
        WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key')
          THEN 'marketplace'
        ELSE 'direct_vendor'
    END,
    CASE
        WHEN m.provider_type = 'anthropic' THEN 'anthropic_messages'
        WHEN m.provider_type = 'google' THEN 'google_generate_content'
        WHEN m.provider_type = 'deepseek' THEN 'deepseek_openai_compatible'
        WHEN m.provider_type = 'ollama' THEN 'ollama_native'
        WHEN m.provider_type = 'llama_cpp' THEN 'llama_cpp_openai_compatible'
        WHEN m.provider_type = 'lm_studio' THEN 'lm_studio_openai_compatible'
        WHEN m.provider_type = 'vllm' THEN 'vllm_openai_compatible'
        WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key') THEN 'openrouter_chat_completions'
        ELSE 'openai_chat_completions'
    END,
    CASE
        WHEN COALESCE(m.endpoint_url, '') <> '' THEN m.endpoint_url
        WHEN m.provider_type = 'anthropic' THEN 'https://api.anthropic.com'
        WHEN m.provider_type = 'google' THEN 'https://generativelanguage.googleapis.com'
        WHEN m.provider_type = 'deepseek' THEN 'https://api.deepseek.com'
        WHEN m.provider_type = 'ollama' THEN 'http://localhost:11434'
        ELSE 'https://api.openai.com'
    END,
    CASE WHEN COALESCE(m.api_key_ref, '') = '' THEN NULL ELSE m.api_key_ref END,
    CASE
        WHEN m.source_class = 'local_llm'
          OR m.provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'vllm', 'bitnet', 'bridge')
          THEN 'local'
        ELSE 'cloud'
    END,
    CASE
        WHEN m.source_class = 'local_llm'
          OR m.provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'vllm', 'bitnet', 'bridge')
          THEN 'free_local'
        WHEN m.api_key_ref IN ('openrouter_key', 'openrouter_api_key')
          THEN 'marketplace_metered'
        ELSE 'vendor_metered'
    END,
    m.enabled,
    m.created_at,
    m.updated_at
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_definitions (
    definition_id, vendor_id, model_slug, display_name, modality_class, created_at, updated_at
)
SELECT DISTINCT
    'definition:legacy:' || m.provider_type || ':' || m.model_name,
    CASE m.provider_type
        WHEN 'openai' THEN 'vendor-openai'
        WHEN 'anthropic' THEN 'vendor-anthropic'
        WHEN 'google' THEN 'vendor-google'
        WHEN 'deepseek' THEN 'vendor-deepseek'
        WHEN 'mistral' THEN 'vendor-mistral'
        WHEN 'xai' THEN 'vendor-xai'
    END,
    m.model_name,
    m.display_name,
    CASE WHEN COALESCE(m.supports_vision, 0) = 1 THEN 'multimodal' ELSE 'text' END,
    m.created_at,
    m.updated_at
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0
  AND m.provider_type IN ('openai', 'anthropic', 'google', 'deepseek', 'mistral', 'xai');

INSERT OR IGNORE INTO model_offerings (
    offering_id, route_id, upstream_model_id, canonical_definition_id, display_name,
    modality_class, enabled, availability_status, deprecated_at, first_seen_at,
    last_seen_at, created_at, updated_at
)
SELECT
    'offering:legacy:' || m.id,
    'route:legacy:' || m.id,
    m.model_name,
    CASE WHEN m.provider_type IN ('openai', 'anthropic', 'google', 'deepseek', 'mistral', 'xai')
         THEN 'definition:legacy:' || m.provider_type || ':' || m.model_name
         ELSE NULL END,
    m.display_name,
    CASE WHEN COALESCE(m.supports_vision, 0) = 1 THEN 'multimodal' ELSE 'text' END,
    m.enabled,
    CASE WHEN m.availability_status IN ('available', 'deprecated', 'preview', 'unavailable', 'unknown')
         THEN m.availability_status ELSE 'unknown' END,
    m.deprecated_at,
    COALESCE(m.discovered_at, m.created_at),
    m.last_seen_at,
    m.created_at,
    m.updated_at
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_aliases (
    alias_id, offering_id, alias_value, alias_source, created_at
)
SELECT
    'alias:legacy-model-id:' || m.id,
    'offering:legacy:' || m.id,
    m.id,
    'legacy_models_table',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_capability_facts (
    fact_id, offering_id, capability_key, capability_value, source_kind,
    observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:text-output:' || m.id,
    'offering:legacy:' || m.id,
    'text_output',
    'supported',
    'inferred_pattern',
    datetime('now'),
    'inferred',
    'unreviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_capability_facts (
    fact_id, offering_id, capability_key, capability_value, source_kind,
    observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:streaming:' || m.id,
    'offering:legacy:' || m.id,
    'streaming',
    CASE WHEN COALESCE(m.supports_streaming, 0) = 1 THEN 'supported' ELSE 'unsupported' END,
    'operator_override',
    datetime('now'),
    'reviewed',
    'reviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_capability_facts (
    fact_id, offering_id, capability_key, capability_value, source_kind,
    observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:vision:' || m.id,
    'offering:legacy:' || m.id,
    'vision',
    CASE WHEN COALESCE(m.supports_vision, 0) = 1 THEN 'supported' ELSE 'unsupported' END,
    'operator_override',
    datetime('now'),
    'reviewed',
    'reviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0;

INSERT OR IGNORE INTO model_limit_facts (
    fact_id, offering_id, limit_key, limit_value, limit_unit, source_kind,
    observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:max-context:' || m.id,
    'offering:legacy:' || m.id,
    'max_context_tokens',
    m.max_context_tokens,
    'tokens',
    'operator_override',
    datetime('now'),
    'reviewed',
    'reviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0
  AND m.max_context_tokens IS NOT NULL;

INSERT OR IGNORE INTO model_price_facts (
    fact_id, offering_id, price_key, price_amount, currency, unit_denominator,
    unit_name, promotion_status, source_kind, observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:input-price:' || m.id,
    'offering:legacy:' || m.id,
    'input_tokens',
    CAST(ROUND(m.input_cost_per_mtok * 1000000.0) AS INTEGER),
    'USD',
    1000000,
    'tokens',
    'standard',
    'operator_override',
    datetime('now'),
    'reviewed',
    'reviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0
  AND m.input_cost_per_mtok IS NOT NULL;

INSERT OR IGNORE INTO model_price_facts (
    fact_id, offering_id, price_key, price_amount, currency, unit_denominator,
    unit_name, promotion_status, source_kind, observed_at, confidence, review_status, created_at
)
SELECT
    'fact:legacy:output-price:' || m.id,
    'offering:legacy:' || m.id,
    'output_tokens',
    CAST(ROUND(m.output_cost_per_mtok * 1000000.0) AS INTEGER),
    'USD',
    1000000,
    'tokens',
    'standard',
    'operator_override',
    datetime('now'),
    'reviewed',
    'reviewed',
    datetime('now')
FROM models m
WHERE COALESCE(m.user_deleted, 0) = 0
  AND m.output_cost_per_mtok IS NOT NULL;
