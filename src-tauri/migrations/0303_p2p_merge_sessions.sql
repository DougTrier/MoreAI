-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0303 — P2P Trusted Merge Sessions
-- ============================================
-- AUD-HIGH-006: apply_merge_resolution and finalize_merge previously accepted
-- caller-provided absolute paths, allowing arbitrary file writes outside the
-- workspace. This migration adds server-side merge session records so path
-- control stays on the backend.

CREATE TABLE IF NOT EXISTS p2p_merge_sessions (
    session_id          TEXT PRIMARY KEY NOT NULL,
    doc_id              TEXT NOT NULL,
    staging_root        TEXT NOT NULL, -- canonicalized, server-assigned staging path
    destination_root    TEXT NOT NULL, -- canonicalized, server-assigned destination path
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at          TEXT NOT NULL, -- sessions expire after 1 hour
    status              TEXT NOT NULL DEFAULT 'open'
                            CHECK (status IN ('open', 'applied', 'cancelled', 'expired'))
);

CREATE INDEX IF NOT EXISTS idx_merge_sessions_doc ON p2p_merge_sessions(doc_id);
CREATE INDEX IF NOT EXISTS idx_merge_sessions_status ON p2p_merge_sessions(status, expires_at);
