-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Phase 41 — Universal Hardware Bridge
-- Auto-detected USB/PnP devices, capability profiles, synthesized apps, sandbox verdicts

CREATE TABLE IF NOT EXISTS detected_devices (
    id               TEXT PRIMARY KEY,
    friendly_name    TEXT NOT NULL DEFAULT 'Unknown Device',
    vid              TEXT,
    pid              TEXT,
    class_guid       TEXT NOT NULL DEFAULT '',
    class_name       TEXT NOT NULL DEFAULT '',
    manufacturer     TEXT NOT NULL DEFAULT '',
    driver           TEXT NOT NULL DEFAULT '',
    connection       TEXT NOT NULL DEFAULT 'USB',
    status           TEXT NOT NULL DEFAULT 'connected',
    profile_id       TEXT,
    first_seen       TEXT NOT NULL,
    last_seen        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_capability_profiles (
    id           TEXT PRIMARY KEY,
    device_id    TEXT NOT NULL,
    friendly_name TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT '',
    capabilities TEXT NOT NULL DEFAULT '[]',
    prerequisites TEXT NOT NULL DEFAULT '[]',
    met_prereqs  TEXT NOT NULL DEFAULT '[]',
    confidence   REAL NOT NULL DEFAULT 0.5,
    source       TEXT NOT NULL DEFAULT 'class_map',
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS synthesized_apps (
    id               TEXT PRIMARY KEY,
    device_id        TEXT NOT NULL,
    template_name    TEXT NOT NULL,
    generated_code   TEXT NOT NULL DEFAULT '',
    llm_model_used   TEXT NOT NULL DEFAULT '',
    sandbox_verdict  TEXT,
    sandbox_report   TEXT,
    adversary_verdict TEXT,
    adversary_report TEXT,
    human_approved   INTEGER NOT NULL DEFAULT 0,
    approved_at      TEXT,
    audit_entry_id   TEXT,
    status           TEXT NOT NULL DEFAULT 'draft',
    created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_detected_devices_status    ON detected_devices(status);
CREATE INDEX IF NOT EXISTS idx_profiles_device_id         ON device_capability_profiles(device_id);
CREATE INDEX IF NOT EXISTS idx_synth_apps_device_id       ON synthesized_apps(device_id);
