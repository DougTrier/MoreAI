-- Phase 20 — Platform Maturity: RBAC + Bounded Autonomy Guardrails

-- ── RBAC-Lite ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
    id           TEXT PRIMARY KEY,
    username     TEXT NOT NULL UNIQUE,
    role         TEXT NOT NULL DEFAULT 'admin',
    display_name TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_active  TEXT
);

-- Default single-user admin (always present; solo installs need no extra setup)
INSERT OR IGNORE INTO users (id, username, role, display_name)
VALUES ('00000000-0000-0000-0000-000000000001', 'admin', 'admin', 'Administrator');

-- ── Phase 20B: Execution Profiles ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS execution_profiles (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    profile_type TEXT NOT NULL DEFAULT 'supervised',
    timeout_secs INTEGER NOT NULL DEFAULT 900,
    applies_to   TEXT NOT NULL DEFAULT 'all',
    active       INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO execution_profiles (id, name, profile_type, timeout_secs, applies_to, active) VALUES
    ('ep-supervised-all',     'Supervised',  'supervised',  900,  'all',      1),
    ('ep-full-auto-all',      'Full Auto',   'full_auto',   0,    'all',      0),
    ('ep-manual-gate-all',    'Manual Gate', 'manual_gate', 0,    'all',      0),
    ('ep-supervised-skill',   'Supervised',  'supervised',  900,  'skill',    1),
    ('ep-supervised-workflow','Supervised',  'supervised',  900,  'workflow', 1),
    ('ep-manual-hardware',    'Manual Gate', 'manual_gate', 0,    'hardware', 1);

-- ── P2P Sharing Policy ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sharing_policy (
    id                   TEXT PRIMARY KEY DEFAULT 'singleton',
    allow_local_llm      INTEGER NOT NULL DEFAULT 1,
    allow_paid_api       INTEGER NOT NULL DEFAULT 0,
    allow_cloud_relay    INTEGER NOT NULL DEFAULT 0,
    eu_ai_act_mode       INTEGER NOT NULL DEFAULT 0,
    updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO sharing_policy (id) VALUES ('singleton');
