-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0005 — API Key Fallback Store
-- =========================================
-- SEC-18: Production builds use the OS credential vault (Windows DPAPI,
-- macOS Keychain, Linux Secret Service). This table is the fallback
-- for environments where no vault is available.
-- NEVER stores raw API keys. encrypted_key is AES-256-GCM ciphertext,
-- base64-encoded. key_hint stores only the last 4 characters for
-- display purposes — never enough to reconstruct the key.
-- CASCADE deletes key rows when a model is deleted.
-- Idempotent: CREATE TABLE IF NOT EXISTS guards repeat execution.

CREATE TABLE IF NOT EXISTS api_keys (
    id               TEXT PRIMARY KEY NOT NULL,
    model_id         TEXT NOT NULL UNIQUE REFERENCES models(id) ON DELETE CASCADE,
    encrypted_key    TEXT NOT NULL,   -- AES-256-GCM ciphertext, base64 encoded — NEVER raw key
    key_hint         TEXT,            -- last 4 chars of original key for UI display only
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

-- No index on encrypted_key — it must never be searchable or queryable by content
CREATE INDEX IF NOT EXISTS idx_api_keys_model_id ON api_keys(model_id);
