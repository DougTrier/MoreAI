-- Stores the default governance file content as a DB-level backup.
-- Populated at first install; used to auto-restore missing governance files
-- without requiring the original installer or bundle to be present.
CREATE TABLE IF NOT EXISTS governance_defaults (
  file_name TEXT PRIMARY KEY,
  content   TEXT NOT NULL,
  stored_at TEXT NOT NULL
);
