-- 0314 - First-class local model intelligence registry
-- Additive schema only. Existing normalized catalog tables remain the broad model
-- catalog foundation; these tables hold local/offline model profile facts and
-- exact-route certification evidence used by DugBee and IDE Agent Mode.

CREATE TABLE IF NOT EXISTS local_model_profiles (
    profile_id              TEXT PRIMARY KEY,
    catalogue_id            TEXT,
    canonical_model_id      TEXT NOT NULL,
    display_name            TEXT NOT NULL,
    category                TEXT NOT NULL,
    runtime_target          TEXT NOT NULL DEFAULT 'unknown',
    source                  TEXT NOT NULL DEFAULT 'unknown',
    creator                 TEXT,
    model_family            TEXT,
    release_date            TEXT,
    registry_summary        TEXT,
    training_notes          TEXT,
    ide_tool_mode           TEXT NOT NULL DEFAULT 'unknown',
    tool_calling_status     TEXT NOT NULL DEFAULT 'unknown',
    tool_calling_notes      TEXT,
    source_url              TEXT,
    license_notes           TEXT,
    minimum_ram_mb          INTEGER,
    recommended_ram_mb      INTEGER,
    minimum_vram_mb         INTEGER,
    recommended_vram_mb     INTEGER,
    minimum_disk_gb         INTEGER,
    download_size_bytes     INTEGER,
    installed_size_bytes    INTEGER,
    quality_tier            TEXT NOT NULL DEFAULT 'balanced',
    deprecation_status      TEXT NOT NULL DEFAULT 'current',
    recommended_replacement TEXT,
    refresh_source_url      TEXT,
    manifest_source         TEXT NOT NULL DEFAULT 'unknown',
    last_manifest_version   TEXT,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_local_model_profiles_canonical
    ON local_model_profiles(canonical_model_id);
CREATE INDEX IF NOT EXISTS idx_local_model_profiles_category
    ON local_model_profiles(category, deprecation_status);
CREATE INDEX IF NOT EXISTS idx_local_model_profiles_tool_mode
    ON local_model_profiles(ide_tool_mode, tool_calling_status);

CREATE TABLE IF NOT EXISTS local_model_capability_facts (
    fact_id        TEXT PRIMARY KEY,
    profile_id     TEXT NOT NULL REFERENCES local_model_profiles(profile_id) ON DELETE CASCADE,
    capability_key TEXT NOT NULL,
    capability_value TEXT NOT NULL DEFAULT 'unknown',
    confidence     TEXT NOT NULL DEFAULT 'unknown',
    source_kind    TEXT NOT NULL DEFAULT 'unknown',
    source_url     TEXT,
    observed_at    TEXT,
    verified_at    TEXT,
    verifier       TEXT,
    runtime_target TEXT,
    runtime_version TEXT,
    notes          TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(profile_id, capability_key, runtime_target, source_kind)
);

CREATE INDEX IF NOT EXISTS idx_local_model_capability_facts_capability
    ON local_model_capability_facts(capability_key, capability_value, confidence);
CREATE INDEX IF NOT EXISTS idx_local_model_capability_facts_profile
    ON local_model_capability_facts(profile_id, capability_key);

CREATE TABLE IF NOT EXISTS local_model_runtime_certifications (
    certification_id    TEXT PRIMARY KEY,
    profile_id          TEXT NOT NULL REFERENCES local_model_profiles(profile_id) ON DELETE CASCADE,
    route_runtime       TEXT NOT NULL,
    runtime_version     TEXT,
    model_tag           TEXT,
    quant               TEXT,
    hardware_profile_json TEXT,
    prompt_set_version  TEXT NOT NULL DEFAULT 'unknown',
    capability_key      TEXT NOT NULL,
    result              TEXT NOT NULL CHECK (result IN ('pass', 'fail', 'warning', 'not_run', 'blocked')),
    certification_level TEXT NOT NULL DEFAULT 'unknown',
    evidence_json       TEXT,
    tested_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_local_model_runtime_certifications_profile
    ON local_model_runtime_certifications(profile_id, capability_key, result, certification_level);
CREATE INDEX IF NOT EXISTS idx_local_model_runtime_certifications_route
    ON local_model_runtime_certifications(route_runtime, model_tag, capability_key, result);

CREATE TABLE IF NOT EXISTS local_model_registry_refresh_runs (
    run_id         TEXT PRIMARY KEY,
    source_name    TEXT NOT NULL,
    source_url     TEXT,
    status         TEXT NOT NULL,
    models_seen    INTEGER NOT NULL DEFAULT 0,
    facts_changed  INTEGER NOT NULL DEFAULT 0,
    warnings_json  TEXT,
    started_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at   TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
