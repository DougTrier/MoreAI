-- Doc / Schematic Creator — profile system (DOC-2, migration 0300)
-- Profiles are PIN-protected; profile_json and signature_blob are AES-256-GCM encrypted blobs.

CREATE TABLE IF NOT EXISTS doc_profiles (
    id                  TEXT PRIMARY KEY,
    display_name        TEXT NOT NULL,
    initials            TEXT NOT NULL DEFAULT '',
    avatar_color        TEXT NOT NULL DEFAULT '#3b82f6',
    avatar_path         TEXT,
    pin_hash            TEXT NOT NULL,
    failed_attempts     INTEGER NOT NULL DEFAULT 0,
    locked_until        TEXT,
    profile_json_enc    BLOB NOT NULL,
    signature_blob_enc  BLOB,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS doc_documents (
    id            TEXT PRIMARY KEY,
    profile_id    TEXT NOT NULL REFERENCES doc_profiles(id) ON DELETE CASCADE,
    doc_type      TEXT NOT NULL DEFAULT 'resume',
    title         TEXT NOT NULL DEFAULT 'Untitled',
    content_json  TEXT NOT NULL DEFAULT '{}',
    version       INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS doc_versions (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES doc_documents(id) ON DELETE CASCADE,
    version_num INTEGER NOT NULL,
    content_json TEXT NOT NULL DEFAULT '{}',
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_doc_documents_profile  ON doc_documents(profile_id);
CREATE INDEX IF NOT EXISTS idx_doc_versions_document  ON doc_versions(document_id);
