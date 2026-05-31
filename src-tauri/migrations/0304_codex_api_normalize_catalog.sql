-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0300 — Codex API Standards: Normalize Catalog Schema (Phase 3)
-- ======================================================================
-- ROLLBACK: To roll back this migration, DROP all tables created here
--   (vendors, provider_accounts, routes, credential_refs, model_definitions,
--    model_offerings, model_aliases, model_capability_facts, model_limit_facts,
--    model_price_facts, catalog_snapshots, probe_runs, probe_results,
--    routing_policy_versions, local_artifacts, local_deployments)
--   and recreate any dropped views. Legacy tables (models, api_catalog,
--   openrouter_catalog, model_catalogue) are NOT dropped by this migration.
--   Use compatibility views if needed during the transition period.

-- 7.2.1: Vendors — canonical vendor organization identities
CREATE TABLE IF NOT EXISTS vendors (
    vendor_id       TEXT PRIMARY KEY NOT NULL,
    vendor_name     TEXT NOT NULL,
    vendor_slug     TEXT NOT NULL UNIQUE,
    homepage_url    TEXT,
    docs_url        TEXT,
    pricing_url     TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed known vendors (idempotent via INSERT OR IGNORE)
INSERT OR IGNORE INTO vendors (vendor_id, vendor_name, vendor_slug, homepage_url, docs_url, pricing_url) VALUES
    ('vendor-openai',       'OpenAI',       'openai',    'https://openai.com',        'https://platform.openai.com/docs',    'https://platform.openai.com/docs/pricing'),
    ('vendor-anthropic',    'Anthropic',    'anthropic', 'https://anthropic.com',     'https://docs.anthropic.com',          'https://docs.anthropic.com/en/docs/about-claude/pricing'),
    ('vendor-google',       'Google',       'google',    'https://ai.google.dev',     'https://ai.google.dev/api',           'https://ai.google.dev/gemini-api/docs/pricing'),
    ('vendor-deepseek',     'DeepSeek',     'deepseek',  'https://deepseek.com',      'https://api-docs.deepseek.com',       'https://api-docs.deepseek.com/quick_start/pricing'),
    ('vendor-meta',         'Meta',         'meta',      'https://llama.meta.com',    'https://llama.meta.com/docs',         NULL),
    ('vendor-mistral',      'Mistral AI',   'mistral',   'https://mistral.ai',        'https://docs.mistral.ai',             NULL),
    ('vendor-cohere',       'Cohere',       'cohere',    'https://cohere.com',        'https://docs.cohere.com',             NULL),
    ('vendor-xai',          'xAI',          'xai',       'https://x.ai',              'https://docs.x.ai',                   NULL);

-- 7.2.2: Provider accounts — user-configured connection scopes
CREATE TABLE IF NOT EXISTS provider_accounts (
    account_id      TEXT PRIMARY KEY NOT NULL,
    vendor_id       TEXT REFERENCES vendors(vendor_id),
    marketplace_id  TEXT, -- e.g., 'openrouter' if this is a marketplace account
    account_label   TEXT NOT NULL, -- user-friendly name, e.g. "Personal", "Work"
    account_type    TEXT NOT NULL CHECK (account_type IN ('direct_vendor', 'marketplace', 'local_runtime', 'remote_runtime', 'studio_service')),
    enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7.2.3: Routes — endpoint + transport + credential account
CREATE TABLE IF NOT EXISTS routes (
    route_id            TEXT PRIMARY KEY NOT NULL,
    provider_account_id TEXT NOT NULL REFERENCES provider_accounts(account_id),
    route_kind          TEXT NOT NULL CHECK (route_kind IN ('direct_vendor', 'marketplace', 'local_runtime', 'remote_runtime', 'studio_service')),
    transport_adapter   TEXT NOT NULL, -- e.g., 'openai_chat_completions', 'anthropic_messages', 'google_generate_content'
    base_url            TEXT NOT NULL,
    credential_ref_id   TEXT, -- FK to credential_refs; NULL for local runtimes
    locality            TEXT NOT NULL CHECK (locality IN ('local', 'lan', 'cloud')),
    billing_class       TEXT NOT NULL CHECK (billing_class IN ('free_local', 'vendor_metered', 'marketplace_metered', 'unknown')),
    enabled             INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7.2.4: Credential refs — metadata pointing to the isolated keys.db
-- Secret material stays in keys.db; this table only stores reference metadata.
CREATE TABLE IF NOT EXISTS credential_refs (
    ref_id          TEXT PRIMARY KEY NOT NULL, -- e.g., 'credential:vendor:openai:default'
    ref_namespace   TEXT NOT NULL CHECK (ref_namespace IN ('vendor', 'marketplace', 'studio', 'local')),
    ref_key         TEXT NOT NULL, -- e.g., 'openai', 'openrouter', 'ollama'
    account_label   TEXT NOT NULL DEFAULT 'default',
    key_hint        TEXT, -- last 4 chars for UI display (copied from keys.db)
    is_local        INTEGER NOT NULL DEFAULT 0 CHECK (is_local IN (0, 1)), -- local runtimes need no key
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(ref_namespace, ref_key, account_label)
);

-- 7.2.5: Model definitions — canonical vendor model identity
CREATE TABLE IF NOT EXISTS model_definitions (
    definition_id   TEXT PRIMARY KEY NOT NULL,
    vendor_id       TEXT NOT NULL REFERENCES vendors(vendor_id),
    model_slug      TEXT NOT NULL, -- e.g., 'claude-sonnet-4', 'gpt-4o'
    display_name    TEXT NOT NULL,
    modality_class  TEXT NOT NULL CHECK (modality_class IN ('text', 'multimodal', 'embedding', 'reranker', 'image_gen', 'audio_gen', 'video_gen', 'other')),
    architecture    TEXT, -- e.g., 'transformer', 'mixture_of_experts', 'diffusion'
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(vendor_id, model_slug)
);

-- 7.2.6: Model offerings — callable route-specific model identities
CREATE TABLE IF NOT EXISTS model_offerings (
    offering_id                 TEXT PRIMARY KEY NOT NULL,
    route_id                    TEXT NOT NULL REFERENCES routes(route_id),
    upstream_model_id           TEXT NOT NULL, -- the model ID used in API calls (e.g., 'claude-sonnet-4-20250514')
    canonical_definition_id     TEXT REFERENCES model_definitions(definition_id), -- nullable when no safe match
    display_name                TEXT NOT NULL,
    modality_class              TEXT NOT NULL DEFAULT 'text',
    enabled                     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    availability_status         TEXT NOT NULL DEFAULT 'unknown' CHECK (availability_status IN ('available', 'deprecated', 'preview', 'unavailable', 'unknown')),
    deprecated_at               TEXT,
    replacement_offering_id     TEXT REFERENCES model_offerings(offering_id),
    description                 TEXT,
    first_seen_at               TEXT,
    last_seen_at                TEXT,
    created_at                  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at                  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(route_id, upstream_model_id)
);

-- 7.2.7: Model aliases — raw legacy identifiers preserved for traceability
CREATE TABLE IF NOT EXISTS model_aliases (
    alias_id        TEXT PRIMARY KEY NOT NULL,
    offering_id     TEXT NOT NULL REFERENCES model_offerings(offering_id),
    alias_value     TEXT NOT NULL, -- the raw identifier from the legacy system
    alias_source    TEXT NOT NULL, -- 'legacy_models_table', 'openrouter_catalog', 'api_catalog', 'ollama_tag'
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(alias_value, alias_source)
);

-- 7.2.8: Model capability facts — with provenance
CREATE TABLE IF NOT EXISTS model_capability_facts (
    fact_id             TEXT PRIMARY KEY NOT NULL,
    offering_id         TEXT REFERENCES model_offerings(offering_id),
    definition_id       TEXT REFERENCES model_definitions(definition_id),
    capability_key      TEXT NOT NULL, -- text_input, text_output, image_input, tool_calling, streaming, etc.
    capability_value    TEXT NOT NULL, -- 'supported', 'unsupported', 'unknown', 'partial'
    source_kind         TEXT NOT NULL CHECK (source_kind IN ('provider_api', 'official_docs', 'marketplace_api', 'local_runtime', 'operator_override', 'inferred_pattern', 'html_observation')),
    source_url          TEXT,
    snapshot_id         TEXT,
    observed_at         TEXT NOT NULL DEFAULT (datetime('now')),
    effective_from      TEXT,
    effective_until     TEXT,
    confidence          TEXT NOT NULL CHECK (confidence IN ('authoritative', 'provider_reported', 'reviewed', 'inferred', 'unknown')),
    review_status       TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed', 'reviewed', 'disputed', 'overridden')),
    reviewed_by         TEXT,
    reviewed_at         TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(offering_id, definition_id, capability_key)
);

-- 7.2.9: Model limit facts — context tokens, rate limits, etc.
CREATE TABLE IF NOT EXISTS model_limit_facts (
    fact_id             TEXT PRIMARY KEY NOT NULL,
    offering_id         TEXT REFERENCES model_offerings(offering_id),
    definition_id       TEXT REFERENCES model_definitions(definition_id),
    limit_key           TEXT NOT NULL, -- max_context_tokens, max_input_tokens, max_output_tokens, rpm, tpm, etc.
    limit_value         INTEGER NOT NULL,
    limit_unit          TEXT, -- 'tokens', 'images', 'seconds', 'requests'
    tier_qualifier      TEXT, -- e.g., 'tier_1', 'tier_5', 'free'
    source_kind         TEXT NOT NULL CHECK (source_kind IN ('provider_api', 'official_docs', 'marketplace_api', 'local_runtime', 'operator_override', 'inferred_pattern', 'html_observation')),
    source_url          TEXT,
    snapshot_id         TEXT,
    observed_at         TEXT NOT NULL DEFAULT (datetime('now')),
    effective_from      TEXT,
    effective_until     TEXT,
    confidence          TEXT NOT NULL CHECK (confidence IN ('authoritative', 'provider_reported', 'reviewed', 'inferred', 'unknown')),
    review_status       TEXT NOT NULL DEFAULT 'unreviewed',
    reviewed_by         TEXT,
    reviewed_at         TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(offering_id, definition_id, limit_key, tier_qualifier)
);

-- 7.2.10: Model price facts — decimal-safe storage
-- Prices stored as INTEGER representing millionths of USD cents to avoid floating-point issues.
-- Example: $15.00 per 1M input tokens = 15_000_000 units
-- Display: divide by 1_000_000 to get dollars
CREATE TABLE IF NOT EXISTS model_price_facts (
    fact_id             TEXT PRIMARY KEY NOT NULL,
    offering_id         TEXT REFERENCES model_offerings(offering_id),
    definition_id       TEXT REFERENCES model_definitions(definition_id),
    price_key           TEXT NOT NULL, -- input_tokens, output_tokens, cached_input, cache_write, batch_input, etc.
    price_amount        INTEGER NOT NULL, -- price per unit_denominator, stored as integer
    currency            TEXT NOT NULL DEFAULT 'USD',
    unit_denominator    INTEGER NOT NULL DEFAULT 1000000, -- typically 1M tokens or 1K tokens
    unit_name           TEXT NOT NULL DEFAULT 'tokens', -- 'tokens', 'images', 'requests', 'seconds'
    effective_from      TEXT,
    effective_until     TEXT,
    promotion_status    TEXT CHECK (promotion_status IN ('standard', 'promotional', 'discount', 'deprecated')),
    source_kind         TEXT NOT NULL CHECK (source_kind IN ('provider_api', 'official_docs', 'marketplace_api', 'local_runtime', 'operator_override', 'inferred_pattern', 'html_observation')),
    source_url          TEXT,
    snapshot_id         TEXT,
    observed_at         TEXT NOT NULL DEFAULT (datetime('now')),
    confidence          TEXT NOT NULL CHECK (confidence IN ('authoritative', 'provider_reported', 'reviewed', 'inferred', 'unknown')),
    review_status       TEXT NOT NULL DEFAULT 'unreviewed',
    reviewed_by         TEXT,
    reviewed_at         TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(offering_id, definition_id, price_key, effective_from)
);

-- 7.2.11: Catalog snapshots — raw provider responses for audit
CREATE TABLE IF NOT EXISTS catalog_snapshots (
    snapshot_id     TEXT PRIMARY KEY NOT NULL,
    source_type     TEXT NOT NULL, -- 'openai_list', 'anthropic_list', 'gemini_list', 'openrouter_catalog', 'ollama_tags', etc.
    source_url      TEXT,
    raw_response    TEXT NOT NULL, -- the raw JSON/XML response from the provider
    response_hash   TEXT NOT NULL, -- SHA-256 of raw_response for dedup
    captured_at     TEXT NOT NULL DEFAULT (datetime('now')),
    model_count     INTEGER
);

-- 7.2.12: Probe runs — record of health/credential/capability probes
CREATE TABLE IF NOT EXISTS probe_runs (
    run_id          TEXT PRIMARY KEY NOT NULL,
    offering_id     TEXT REFERENCES model_offerings(offering_id),
    route_id        TEXT REFERENCES routes(route_id),
    probe_type      TEXT NOT NULL CHECK (probe_type IN ('credential', 'catalog_access', 'liveness', 'capability', 'full')),
    probe_adapter   TEXT NOT NULL,
    started_at      TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at    TEXT,
    probe_duration_ms INTEGER
);

-- 7.2.13: Probe results — individual dimension results from a probe
CREATE TABLE IF NOT EXISTS probe_results (
    result_id           TEXT PRIMARY KEY NOT NULL,
    run_id              TEXT NOT NULL REFERENCES probe_runs(run_id),
    credential_status   TEXT,
    catalog_access_status TEXT,
    offering_access_status TEXT,
    liveness_status     TEXT,
    capability_verification_status TEXT,
    http_status         INTEGER,
    provider_error_code TEXT,
    response_excerpt_hash TEXT,
    result_json         TEXT, -- full ProbeResult serialized as JSON
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7.2.14: Routing policy versions — versioned tier/selection policies
CREATE TABLE IF NOT EXISTS routing_policy_versions (
    policy_id       TEXT PRIMARY KEY NOT NULL,
    policy_version  INTEGER NOT NULL,
    policy_json     TEXT NOT NULL, -- full policy configuration as JSON
    is_active       INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
    activated_at    TEXT,
    created_by      TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(policy_id, policy_version)
);

-- 7.2.15: Local artifacts — downloaded/cached model files
CREATE TABLE IF NOT EXISTS local_artifacts (
    artifact_id     TEXT PRIMARY KEY NOT NULL,
    artifact_path   TEXT NOT NULL,
    file_name       TEXT NOT NULL,
    file_size_bytes INTEGER,
    digest_sha256   TEXT,
    quantization    TEXT, -- e.g., 'q4_0', 'q8_0', 'f16'
    format          TEXT, -- 'gguf', 'safetensors', 'onnx', 'mlmodel'
    model_family    TEXT,
    parameter_count TEXT, -- e.g., '7B', '70B'
    downloaded_at   TEXT,
    source_url      TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7.2.16: Local deployments — running instances of local models
CREATE TABLE IF NOT EXISTS local_deployments (
    deployment_id   TEXT PRIMARY KEY NOT NULL,
    artifact_id     TEXT REFERENCES local_artifacts(artifact_id),
    route_id        TEXT REFERENCES routes(route_id),
    runtime_type    TEXT NOT NULL, -- 'ollama', 'llama_cpp', 'lm_studio', 'vllm'
    port            INTEGER,
    process_pid     INTEGER,
    gpu_layers      INTEGER,
    context_size    INTEGER,
    started_at      TEXT,
    stopped_at      TEXT,
    status          TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('running', 'stopped', 'error', 'unknown')),
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Compatibility Views ──────────────────────────────────────────────

-- Provide a view compatible with the legacy model_selection_view
-- that incorporates the new probe result classification.
DROP VIEW IF EXISTS model_selection_view_v2;
CREATE VIEW model_selection_view_v2 AS
SELECT
    o.offering_id,
    o.display_name,
    o.enabled,
    o.availability_status,
    r.route_kind,
    r.locality,
    r.billing_class,
    r.transport_adapter,
    pr.credential_status,
    pr.liveness_status,
    pr.offering_access_status,
    pr.catalog_access_status,
    CASE
        WHEN o.availability_status = 'deprecated'          THEN 'hidden'
        WHEN pr.credential_status IN ('invalid', 'missing') THEN 'blocked'
        WHEN pr.liveness_status IN ('timeout', 'error', 'offline') THEN 'blocked'
        WHEN pr.offering_access_status IN ('invalid_credential', 'payment_required', 'forbidden') THEN 'blocked'
        WHEN pr.credential_status = 'unreachable'           THEN 'temporarily_unavailable'
        WHEN pr.offering_access_status IN ('rate_limited', 'server_error') THEN 'temporarily_unavailable'
        ELSE 'selectable'
    END AS selection_status
FROM model_offerings o
JOIN routes r ON o.route_id = r.route_id
LEFT JOIN (
    SELECT offering_id,
           json_extract(result_json, '$.credential_status') as credential_status,
           json_extract(result_json, '$.liveness_status') as liveness_status,
           json_extract(result_json, '$.offering_access_status') as offering_access_status,
           json_extract(result_json, '$.catalog_access_status') as catalog_access_status
    FROM probe_results
    WHERE result_id IN (
        SELECT result_id FROM probe_results pr2
        JOIN probe_runs prr2 ON pr2.run_id = prr2.run_id
        WHERE prr2.offering_id = pr2.offering_id
        ORDER BY prr2.started_at DESC
    )
) pr ON o.offering_id = pr.offering_id
WHERE o.enabled = 1;

-- ── Indexes ──────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_routes_account ON routes(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_routes_kind ON routes(route_kind);
CREATE INDEX IF NOT EXISTS idx_offerings_route ON model_offerings(route_id);
CREATE INDEX IF NOT EXISTS idx_offerings_definition ON model_offerings(canonical_definition_id);
CREATE INDEX IF NOT EXISTS idx_offerings_enabled ON model_offerings(enabled, availability_status);
CREATE INDEX IF NOT EXISTS idx_capability_offering ON model_capability_facts(offering_id, capability_key);
CREATE INDEX IF NOT EXISTS idx_limit_offering ON model_limit_facts(offering_id, limit_key);
CREATE INDEX IF NOT EXISTS idx_price_offering ON model_price_facts(offering_id, price_key);
CREATE INDEX IF NOT EXISTS idx_price_effective ON model_price_facts(effective_from, effective_until);
CREATE INDEX IF NOT EXISTS idx_probe_runs_offering ON probe_runs(offering_id);
CREATE INDEX IF NOT EXISTS idx_probe_results_run ON probe_results(run_id);
CREATE INDEX IF NOT EXISTS idx_aliases_offering ON model_aliases(offering_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_source ON catalog_snapshots(source_type, captured_at);
CREATE INDEX IF NOT EXISTS idx_credentials_ref ON credential_refs(ref_namespace, ref_key, account_label);