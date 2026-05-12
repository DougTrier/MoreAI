-- Phase 27: Developer Context Profile
-- Versioned, user-approved project context snapshots for IDE system-prompt injection.
CREATE TABLE IF NOT EXISTS project_contexts (
  id           TEXT    NOT NULL PRIMARY KEY,
  project_path TEXT    NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  scan_hash    TEXT    NOT NULL,
  files_json   TEXT    NOT NULL,
  summary      TEXT,
  is_active    INTEGER NOT NULL DEFAULT 0,
  approved_at  TEXT,
  created_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pctx_path   ON project_contexts(project_path);
CREATE INDEX IF NOT EXISTS idx_pctx_active ON project_contexts(project_path, is_active);
