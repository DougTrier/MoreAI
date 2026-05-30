-- Doc / Schematic Creator — persistent schematic storage (DOC-11-5, migration 0301)

CREATE TABLE IF NOT EXISTS doc_schematics (
    id            TEXT PRIMARY KEY,
    profile_id    TEXT NOT NULL REFERENCES doc_profiles(id) ON DELETE CASCADE,
    subtype       TEXT NOT NULL DEFAULT 'Network Topology',
    title         TEXT NOT NULL DEFAULT 'Untitled Schematic',
    canvas_json   TEXT NOT NULL DEFAULT '{}',
    scan_data_json TEXT,
    site_code     TEXT,
    revision      TEXT NOT NULL DEFAULT 'A',
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS doc_site_scans (
    id          TEXT PRIMARY KEY,
    schematic_id TEXT REFERENCES doc_schematics(id) ON DELETE CASCADE,
    source_file TEXT NOT NULL,
    scan_format TEXT NOT NULL DEFAULT 'csv',
    devices_json TEXT NOT NULL DEFAULT '[]',
    scanned_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS doc_photo_analyses (
    id           TEXT PRIMARY KEY,
    schematic_id TEXT REFERENCES doc_schematics(id) ON DELETE CASCADE,
    file_path    TEXT NOT NULL,
    lat          REAL,
    lon          REAL,
    heading      REAL,
    hardware_json TEXT NOT NULL DEFAULT '[]',
    analyzed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_doc_schematics_profile ON doc_schematics(profile_id);
CREATE INDEX IF NOT EXISTS idx_doc_site_scans_schematic ON doc_site_scans(schematic_id);
CREATE INDEX IF NOT EXISTS idx_doc_photo_analyses_schematic ON doc_photo_analyses(schematic_id);
