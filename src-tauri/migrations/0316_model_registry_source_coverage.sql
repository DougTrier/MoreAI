-- 0316 - Model Registry source coverage and certification planning
-- Adds the broad "every model, every capability" registry layer around the
-- normalized catalog. Existing model_definitions/model_offerings remain the
-- canonical execution catalog; these tables capture source observations,
-- artifacts, claims, freshness, and certification plans.

CREATE TABLE IF NOT EXISTS model_registry_sources (
    source_id          TEXT PRIMARY KEY,
    source_name        TEXT NOT NULL,
    source_kind        TEXT NOT NULL CHECK (source_kind IN (
        'official_api',
        'registry_api',
        'model_hub',
        'marketplace_api',
        'github_api',
        'curated_manifest',
        'local_runtime',
        'manual_review'
    )),
    base_url           TEXT,
    terms_url          TEXT,
    robots_url         TEXT,
    auth_required      INTEGER NOT NULL DEFAULT 0 CHECK (auth_required IN (0, 1)),
    rate_limit_policy  TEXT,
    refresh_enabled    INTEGER NOT NULL DEFAULT 1 CHECK (refresh_enabled IN (0, 1)),
    coverage_scope     TEXT NOT NULL DEFAULT 'unknown',
    priority           INTEGER NOT NULL DEFAULT 100,
    last_refresh_at    TEXT,
    last_success_at    TEXT,
    last_error         TEXT,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS model_registry_source_runs (
    run_id             TEXT PRIMARY KEY,
    source_id          TEXT NOT NULL REFERENCES model_registry_sources(source_id) ON DELETE CASCADE,
    status             TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'partial', 'failed', 'blocked')),
    started_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at       TEXT,
    models_seen        INTEGER NOT NULL DEFAULT 0,
    artifacts_seen     INTEGER NOT NULL DEFAULT 0,
    facts_changed      INTEGER NOT NULL DEFAULT 0,
    aliases_changed    INTEGER NOT NULL DEFAULT 0,
    stale_count        INTEGER NOT NULL DEFAULT 0,
    warnings_json      TEXT,
    error_message      TEXT,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS model_registry_source_models (
    source_model_id        TEXT PRIMARY KEY,
    source_id              TEXT NOT NULL REFERENCES model_registry_sources(source_id) ON DELETE CASCADE,
    canonical_key          TEXT NOT NULL,
    upstream_model_id      TEXT NOT NULL,
    display_name           TEXT NOT NULL,
    creator                TEXT,
    model_family           TEXT,
    parameter_count        TEXT,
    architecture           TEXT,
    release_date           TEXT,
    license_id             TEXT,
    license_url            TEXT,
    homepage_url           TEXT,
    source_url             TEXT,
    tags_json              TEXT,
    modalities_json        TEXT,
    raw_metadata_json      TEXT,
    stale_status           TEXT NOT NULL DEFAULT 'unknown' CHECK (stale_status IN (
        'current',
        'source_missing',
        'model_missing',
        'file_missing',
        'version_changed',
        'license_changed',
        'checksum_changed',
        'deprecated',
        'unknown'
    )),
    first_seen_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_seen_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(source_id, upstream_model_id)
);

CREATE TABLE IF NOT EXISTS model_registry_source_aliases (
    alias_id          TEXT PRIMARY KEY,
    source_model_id   TEXT NOT NULL REFERENCES model_registry_source_models(source_model_id) ON DELETE CASCADE,
    alias_value       TEXT NOT NULL,
    alias_kind        TEXT NOT NULL DEFAULT 'source_name',
    normalized_alias  TEXT NOT NULL,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(source_model_id, normalized_alias, alias_kind)
);

CREATE TABLE IF NOT EXISTS model_registry_artifacts (
    artifact_id           TEXT PRIMARY KEY,
    source_model_id       TEXT NOT NULL REFERENCES model_registry_source_models(source_model_id) ON DELETE CASCADE,
    artifact_kind         TEXT NOT NULL CHECK (artifact_kind IN (
        'ollama_tag',
        'gguf',
        'safetensors',
        'onnx',
        'mlmodel',
        'diffusion_checkpoint',
        'audio_model',
        'video_model',
        'other'
    )),
    runtime_target        TEXT,
    quantization          TEXT,
    parameter_count       TEXT,
    context_window_tokens INTEGER,
    download_url          TEXT,
    source_page_url       TEXT,
    file_size_bytes       INTEGER,
    installed_size_bytes  INTEGER,
    checksum_sha256       TEXT,
    checksum_source_url   TEXT,
    minimum_ram_mb        INTEGER,
    recommended_ram_mb    INTEGER,
    minimum_vram_mb       INTEGER,
    recommended_vram_mb   INTEGER,
    minimum_disk_gb       INTEGER,
    cpu_supported         INTEGER CHECK (cpu_supported IN (0, 1)),
    gpu_required          INTEGER CHECK (gpu_required IN (0, 1)),
    raw_metadata_json     TEXT,
    stale_status          TEXT NOT NULL DEFAULT 'unknown',
    observed_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS model_registry_capability_dimensions (
    capability_key             TEXT PRIMARY KEY,
    label                      TEXT NOT NULL,
    beginner_label             TEXT NOT NULL,
    category                   TEXT NOT NULL,
    risk_level                 TEXT NOT NULL DEFAULT 'normal' CHECK (risk_level IN ('normal', 'risky', 'requires_certification')),
    surfaces_json              TEXT NOT NULL DEFAULT '[]',
    certification_required_for TEXT,
    created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS model_registry_capability_observations (
    observation_id      TEXT PRIMARY KEY,
    source_model_id     TEXT REFERENCES model_registry_source_models(source_model_id) ON DELETE CASCADE,
    artifact_id         TEXT REFERENCES model_registry_artifacts(artifact_id) ON DELETE CASCADE,
    definition_id       TEXT REFERENCES model_definitions(definition_id),
    offering_id         TEXT REFERENCES model_offerings(offering_id),
    local_profile_id    TEXT REFERENCES local_model_profiles(profile_id),
    capability_key      TEXT NOT NULL REFERENCES model_registry_capability_dimensions(capability_key),
    capability_value    TEXT NOT NULL DEFAULT 'unknown' CHECK (capability_value IN (
        'supported',
        'unsupported',
        'partial',
        'unknown'
    )),
    evidence_type       TEXT NOT NULL CHECK (evidence_type IN (
        'official_claim',
        'provider_api',
        'model_card',
        'readme',
        'release_notes',
        'runtime_metadata',
        'more_ai_certification',
        'operator_observed',
        'inferred'
    )),
    confidence          TEXT NOT NULL DEFAULT 'unknown' CHECK (confidence IN (
        'authoritative',
        'provider_reported',
        'reviewed',
        'more_ai_tested',
        'operator_observed',
        'inferred',
        'unknown'
    )),
    source_url          TEXT,
    observed_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    verifier            TEXT,
    notes               TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS model_registry_certification_plans (
    plan_id              TEXT PRIMARY KEY,
    capability_key       TEXT NOT NULL REFERENCES model_registry_capability_dimensions(capability_key),
    route_runtime        TEXT NOT NULL,
    prompt_set_version   TEXT NOT NULL,
    probe_name           TEXT NOT NULL,
    required_for_surface TEXT,
    paid_api_allowed     INTEGER NOT NULL DEFAULT 0 CHECK (paid_api_allowed IN (0, 1)),
    destructive          INTEGER NOT NULL DEFAULT 0 CHECK (destructive IN (0, 1)),
    description          TEXT NOT NULL,
    created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(capability_key, route_runtime, prompt_set_version, probe_name)
);

CREATE INDEX IF NOT EXISTS idx_registry_sources_kind
    ON model_registry_sources(source_kind, refresh_enabled, priority);
CREATE INDEX IF NOT EXISTS idx_registry_source_models_source
    ON model_registry_source_models(source_id, canonical_key, stale_status);
CREATE INDEX IF NOT EXISTS idx_registry_source_aliases_norm
    ON model_registry_source_aliases(normalized_alias);
CREATE INDEX IF NOT EXISTS idx_registry_artifacts_model
    ON model_registry_artifacts(source_model_id, runtime_target, quantization);
CREATE INDEX IF NOT EXISTS idx_registry_capability_observations_key
    ON model_registry_capability_observations(capability_key, capability_value, confidence);
CREATE INDEX IF NOT EXISTS idx_registry_capability_observations_source
    ON model_registry_capability_observations(source_model_id, artifact_id);
CREATE INDEX IF NOT EXISTS idx_registry_certification_plans_runtime
    ON model_registry_certification_plans(route_runtime, capability_key);

INSERT OR IGNORE INTO model_registry_sources (
    source_id, source_name, source_kind, base_url, terms_url, robots_url,
    auth_required, rate_limit_policy, coverage_scope, priority
) VALUES
    ('source-ollama-library', 'Ollama Library', 'registry_api', 'https://ollama.com/library', 'https://ollama.com/terms', 'https://ollama.com/robots.txt', 0, 'Use official/public endpoints; throttle refresh jobs.', 'local chat/code/vision model tags and metadata', 10),
    ('source-huggingface-hub', 'Hugging Face Hub', 'model_hub', 'https://huggingface.co', 'https://huggingface.co/terms-of-service', 'https://huggingface.co/robots.txt', 0, 'Prefer Hugging Face Hub API; respect rate limits and card metadata.', 'open model cards, files, tags, libraries, licenses, and artifacts', 20),
    ('source-lm-studio-catalog', 'LM Studio Catalog', 'registry_api', 'https://lmstudio.ai', 'https://lmstudio.ai/terms', NULL, 0, 'Use official catalog metadata when available; do not scrape private local libraries.', 'local runtime/catalog metadata', 30),
    ('source-github-releases', 'GitHub Releases', 'github_api', 'https://api.github.com', 'https://docs.github.com/site-policy/github-terms/github-terms-of-service', 'https://github.com/robots.txt', 0, 'Use GitHub API and ETags; respect API rate limits.', 'runtime/model release manifests, checksums, and source repositories', 40),
    ('source-bitnet-sources', 'BitNet Sources', 'model_hub', 'https://huggingface.co', 'https://huggingface.co/terms-of-service', 'https://huggingface.co/robots.txt', 0, 'Use official BitNet/Hugging Face metadata first.', 'BitNet model tags, GGUF artifacts, and CPU-fit metadata', 50),
    ('source-openrouter-catalog', 'OpenRouter Catalog', 'marketplace_api', 'https://openrouter.ai', 'https://openrouter.ai/terms', NULL, 0, 'Use OpenRouter catalog API; preserve provider-reported capability claims.', 'hosted model routing, pricing, context, tools, and modality facts', 60),
    ('source-more-ai-curated', 'More AI Curated Registry', 'curated_manifest', NULL, NULL, NULL, 0, 'Bundled offline fallback; refreshed only from trusted More AI registry releases.', 'reviewed fallback metadata for offline setup and recovery', 5);

INSERT OR IGNORE INTO model_registry_capability_dimensions (
    capability_key, label, beginner_label, category, risk_level, surfaces_json, certification_required_for
) VALUES
    ('chat', 'Chat', 'can answer questions and have a conversation', 'text', 'normal', '["Chat","DugBee"]', NULL),
    ('code_chat', 'Code In Chat', 'can write and explain code in chat', 'code', 'normal', '["Chat","IDE","DugBee"]', NULL),
    ('code_refactor', 'Code Refactor', 'can improve existing code', 'code', 'risky', '["IDE"]', 'IDE write actions'),
    ('structured_json', 'Structured JSON', 'can follow strict structured output', 'reasoning', 'risky', '["IDE","DugBee","Swarm"]', 'agent routing'),
    ('native_tool_calling', 'Native Tool Calling', 'can use tools directly', 'agent', 'requires_certification', '["IDE","DugBee","Swarm"]', 'IDE write-capable agent mode'),
    ('multi_tool_calling', 'Multi-tool Calling', 'can use more than one tool in order', 'agent', 'requires_certification', '["IDE","Swarm"]', 'IDE multi-step automation'),
    ('printed_tool_fallback', 'Guarded Tool Fallback', 'can follow a slower guarded action format', 'agent', 'risky', '["IDE"]', 'guarded IDE fallback'),
    ('agent_loop', 'Agent Loop', 'can keep working through a task loop', 'agent', 'requires_certification', '["IDE","Swarm","Orchestra"]', 'autonomous loops'),
    ('planning', 'Planning', 'can break work into steps', 'reasoning', 'normal', '["DugBee","IDE","Swarm"]', NULL),
    ('repository_audit', 'Repository Audit', 'can inspect a project and find risks', 'code', 'requires_certification', '["IDE"]', 'repository automation'),
    ('document_chat', 'Document Chat', 'can answer questions about documents', 'documents', 'normal', '["Documents","DugBee"]', NULL),
    ('document_understanding', 'Document Understanding', 'can understand uploaded files', 'documents', 'normal', '["Documents","DugBee"]', NULL),
    ('vision', 'Vision', 'can understand images', 'vision', 'normal', '["Chat","DugBee","Picture"]', NULL),
    ('image_generation', 'Image Generation', 'can make images', 'media', 'normal', '["Picture"]', NULL),
    ('audio_generation', 'Audio Generation', 'can make audio or music', 'media', 'normal', '["Music","Voice"]', NULL),
    ('voice_assistant', 'Voice Assistant', 'can support spoken assistant workflows', 'voice', 'normal', '["Voice","DugBee"]', NULL),
    ('video_generation', 'Video Generation', 'can make video clips', 'media', 'normal', '["Video"]', NULL),
    ('rag', 'RAG', 'can use retrieved context', 'knowledge', 'risky', '["Knowledge","Documents","DugBee"]', 'retrieval workflows'),
    ('long_context', 'Long Context', 'can handle large prompts or documents', 'limits', 'normal', '["Chat","Documents","IDE"]', NULL),
    ('swarm_participation', 'Swarm Participation', 'can work as part of a multi-agent team', 'agent', 'requires_certification', '["Swarm","Orchestra"]', 'swarm execution');

INSERT OR IGNORE INTO model_registry_certification_plans (
    plan_id, capability_key, route_runtime, prompt_set_version, probe_name,
    required_for_surface, paid_api_allowed, destructive, description
) VALUES
    ('cert-plan-ollama-chat-v1', 'chat', 'ollama', 'local-cert-v1', 'ollama_chat_exact_phrase', 'Chat and DugBee local recommendations', 0, 0, 'Send a small local chat prompt and require an exact response phrase.'),
    ('cert-plan-ollama-code-chat-v1', 'code_chat', 'ollama', 'local-cert-v1', 'ollama_code_chat', 'Code chat recommendations', 0, 0, 'Ask the local Ollama route to produce a tiny deterministic code answer.'),
    ('cert-plan-ollama-refactor-v1', 'code_refactor', 'ollama', 'local-cert-v1', 'ollama_code_refactor', 'IDE code refactor recommendations', 0, 0, 'Ask the local Ollama route to refactor a tiny snippet and include required evidence text.'),
    ('cert-plan-ollama-json-v1', 'structured_json', 'ollama', 'local-cert-v1', 'ollama_structured_json', 'IDE routing and guarded automation', 0, 0, 'Require parseable JSON with expected certification fields.'),
    ('cert-plan-ollama-tools-v1', 'native_tool_calling', 'ollama', 'local-cert-v1', 'ollama_native_tool_call', 'IDE write-capable agent mode', 0, 0, 'Ask the local Ollama route to call a harmless echo tool and store pass/fail evidence.'),
    ('cert-plan-ollama-multi-tools-v1', 'multi_tool_calling', 'ollama', 'local-cert-v1', 'ollama_multi_tool_call', 'IDE multi-step automation', 0, 0, 'Ask the local Ollama route to call two harmless tools in one response.'),
    ('cert-plan-ollama-agent-loop-v1', 'agent_loop', 'ollama', 'local-cert-v1', 'ollama_agent_loop_text', 'IDE and swarm agent loops', 0, 0, 'Ask the local Ollama route to describe an observe/act loop.'),
    ('cert-plan-ollama-planning-v1', 'planning', 'ollama', 'local-cert-v1', 'ollama_planning_text', 'DugBee and IDE planning', 0, 0, 'Ask the local Ollama route to produce a short numbered plan.'),
    ('cert-plan-ollama-repo-audit-v1', 'repository_audit', 'ollama', 'local-cert-v1', 'ollama_repository_audit_text', 'Repository audit workflows', 0, 0, 'Ask the local Ollama route for a tiny repository audit checklist.'),
    ('cert-plan-ollama-vision-v1', 'vision', 'ollama', 'local-cert-v1', 'ollama_vision_image_payload', 'Vision workflows', 0, 0, 'Requires an image-capable Ollama route and image payload; blocked for text-only routes.'),
    ('cert-plan-ollama-rag-v1', 'rag', 'ollama', 'local-cert-v1', 'ollama_rag_grounded_text', 'Local knowledge workflows', 0, 0, 'Ask the local Ollama route to answer from provided context only.'),
    ('cert-plan-ollama-long-context-v1', 'long_context', 'ollama', 'local-cert-v1', 'ollama_long_context_marker', 'Long-context workflows', 0, 0, 'Ask the local Ollama route to preserve markers from a longer prompt.'),
    ('cert-plan-ollama-voice-v1', 'voice_assistant', 'ollama', 'local-cert-v1', 'ollama_voice_ready_text', 'Voice assistant workflows', 0, 0, 'Ask the local Ollama route for a short text-to-speech-safe response.'),
    ('cert-plan-ollama-swarm-v1', 'swarm_participation', 'ollama', 'local-cert-v1', 'ollama_swarm_handoff_text', 'Swarm workflows', 0, 0, 'Ask the local Ollama route to describe a handoff between agents.'),
    ('cert-plan-llamacpp-tools-v1', 'printed_tool_fallback', 'llama_cpp', 'local-cert-v1', 'llamacpp_printed_tool_fallback', 'IDE guarded fallback', 0, 0, 'Require one constrained JSON action for llama.cpp/BitNet routes.'),
    ('cert-plan-lmstudio-tools-v1', 'native_tool_calling', 'lm_studio', 'local-cert-v1', 'lmstudio_native_tool_call', 'IDE write-capable agent mode', 0, 0, 'Ask the LM Studio route to call a harmless echo tool and store pass/fail evidence.'),
    ('cert-plan-hosted-tools-v1', 'native_tool_calling', 'hosted_api', 'hosted-cert-v1', 'hosted_native_tool_call', 'IDE write-capable agent mode', 1, 0, 'Run only after user approval because paid hosted APIs may be called.');
