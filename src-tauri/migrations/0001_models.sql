-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0001 — Model Registry
-- =================================
-- Creates the models table: the single source of truth for every
-- AI endpoint configured in the application. provider_type constrains
-- to known adapter types. api_key_ref is a lookup ID into the OS
-- credential vault (SEC-18) — never the key itself.
-- Idempotent: CREATE TABLE IF NOT EXISTS guards repeat execution.

CREATE TABLE IF NOT EXISTS models (
    id               TEXT PRIMARY KEY NOT NULL,
    display_name     TEXT NOT NULL,
    provider_type    TEXT NOT NULL CHECK (provider_type IN (
                         'openai_compatible',
                         'anthropic',
                         'google',
                         'ollama',
                         'bridge'
                     )),
    endpoint_url     TEXT NOT NULL,
    api_key_ref      TEXT NOT NULL DEFAULT '',
    model_name       TEXT NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    supports_streaming INTEGER NOT NULL DEFAULT 1 CHECK (supports_streaming IN (0, 1)),
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_models_enabled ON models(enabled);
CREATE INDEX IF NOT EXISTS idx_models_provider_type ON models(provider_type);
