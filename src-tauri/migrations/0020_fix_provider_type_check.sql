-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0020 — Restore provider_type CHECK constraint
-- ========================================================
-- Migration 0006 removed the CHECK constraint to accommodate new provider types.
-- This migration recreates the models table with a CHECK constraint that matches
-- the full set of provider types accepted by validate_provider_type() in models.rs.
-- SQLite does not support ALTER TABLE ... ADD CONSTRAINT, so the table is recreated.

PRAGMA foreign_keys=off;

CREATE TABLE models_new (
    id                 TEXT PRIMARY KEY NOT NULL,
    display_name       TEXT NOT NULL,
    provider_type      TEXT NOT NULL CHECK (provider_type IN (
                           'openai',
                           'azure_openai',
                           'deepseek',
                           'openrouter',
                           'groq',
                           'together',
                           'mistral',
                           'perplexity',
                           'xai',
                           'ollama',
                           'lm_studio',
                           'vllm',
                           'llama_cpp',
                           'anthropic',
                           'google',
                           'bridge',
                           'test_adapter',
                           'custom_openai'
                       )),
    endpoint_url       TEXT NOT NULL,
    api_key_ref        TEXT NOT NULL DEFAULT '',
    model_name         TEXT NOT NULL,
    enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    supports_streaming INTEGER NOT NULL DEFAULT 1 CHECK (supports_streaming IN (0, 1)),
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    source_class       TEXT NOT NULL DEFAULT 'online_api',
    cert_fingerprint   TEXT,
    health_status      TEXT,
    last_seen_at       TEXT,
    last_latency_ms    INTEGER
);

INSERT INTO models_new
    SELECT id, display_name, provider_type, endpoint_url, api_key_ref,
           model_name, enabled, supports_streaming, created_at, updated_at,
           source_class, cert_fingerprint, health_status, last_seen_at, last_latency_ms
    FROM models;

DROP TABLE models;
ALTER TABLE models_new RENAME TO models;

CREATE INDEX IF NOT EXISTS idx_models_enabled       ON models(enabled);
CREATE INDEX IF NOT EXISTS idx_models_provider_type ON models(provider_type);

PRAGMA foreign_keys=on;
