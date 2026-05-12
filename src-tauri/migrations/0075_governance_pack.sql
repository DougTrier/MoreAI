-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0075 — Universal Trier OS Governance Pack
-- ====================================================
-- Per-file verification state + audit log for governance pack changes.
-- Pack canonical hashes live in governance/HASHES.json (read at boot).
-- See PLAN_TRIER_OS_GOVERNANCE_PACK.md.

CREATE TABLE IF NOT EXISTS governance_state (
    file_name        TEXT PRIMARY KEY NOT NULL,
    pack_version     TEXT NOT NULL,
    file_version     TEXT NOT NULL,
    expected_hash    TEXT NOT NULL,
    actual_hash      TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN (
                         'verified',
                         'modified',
                         'missing',
                         'opted_out',
                         'unknown'
                     )),
    user_opted_out   INTEGER NOT NULL DEFAULT 0,
    last_checked_at  TEXT NOT NULL,
    notes            TEXT
);

CREATE TABLE IF NOT EXISTS governance_audit (
    id           TEXT PRIMARY KEY NOT NULL,
    file_name    TEXT NOT NULL,
    event_kind   TEXT NOT NULL CHECK (event_kind IN (
                     'verified', 'modified_detected', 'opted_out',
                     'opted_in', 'restored', 'pack_updated'
                 )),
    old_status   TEXT,
    new_status   TEXT NOT NULL,
    actor        TEXT NOT NULL,
    occurred_at  TEXT NOT NULL,
    detail       TEXT
);

CREATE INDEX IF NOT EXISTS idx_gov_audit_when ON governance_audit(occurred_at DESC);
