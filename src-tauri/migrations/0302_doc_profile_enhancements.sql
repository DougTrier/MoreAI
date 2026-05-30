-- Doc Creator Enhancements — profile completeness + company profiles (DCE-1-2, DCE-4-6)

-- Completeness score cached on each profile update (0-100)
ALTER TABLE doc_profiles ADD COLUMN completeness_score INTEGER NOT NULL DEFAULT 0;

-- Facts vault stored encrypted alongside profile data (DCE-2-6)
ALTER TABLE doc_profiles ADD COLUMN facts_vault_enc BLOB;

-- Per-type knowledge sources stored as JSON (DCE-5-2)
ALTER TABLE doc_profiles ADD COLUMN type_sources_json TEXT NOT NULL DEFAULT '{}';

-- Company profiles (DCE-4-1, DCE-4-6)
CREATE TABLE IF NOT EXISTS doc_company_profiles (
    id              TEXT PRIMARY KEY,
    company_name    TEXT NOT NULL,
    logo_path       TEXT,
    primary_color   TEXT NOT NULL DEFAULT '#1e40af',
    secondary_color TEXT NOT NULL DEFAULT '#374151',
    header_text     TEXT,
    footer_text     TEXT,
    disclaimer_json TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Link personal profile to company profile (DCE-4-2)
ALTER TABLE doc_profiles ADD COLUMN company_profile_id TEXT REFERENCES doc_company_profiles(id);

-- Playbooks (DCE-7-2)
CREATE TABLE IF NOT EXISTS doc_playbooks (
    id                    TEXT PRIMARY KEY,
    profile_id            TEXT NOT NULL REFERENCES doc_profiles(id) ON DELETE CASCADE,
    name                  TEXT NOT NULL,
    doc_type              TEXT NOT NULL,
    style_json            TEXT NOT NULL DEFAULT '{}',
    section_structure_json TEXT NOT NULL DEFAULT '[]',
    source_paths_json     TEXT NOT NULL DEFAULT '[]',
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_doc_playbooks_profile ON doc_playbooks(profile_id);
CREATE INDEX IF NOT EXISTS idx_doc_company_profiles_name ON doc_company_profiles(company_name);
