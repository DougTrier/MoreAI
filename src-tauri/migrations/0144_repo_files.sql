-- Migration 0144: Repo Index — repo_files table (file tree, components, imports)
-- Extends 0125 (repo_symbols already exists). Adds a dedicated file-tree table so
-- agents can query the full set of tracked files without scanning symbols rows.

CREATE TABLE IF NOT EXISTS repo_files (
    id          TEXT    PRIMARY KEY NOT NULL,
    file_path   TEXT    NOT NULL UNIQUE,
    file_type   TEXT    NOT NULL,           -- 'rust', 'typescript', 'tsx', 'sql_migration', 'other'
    relative_path TEXT  NOT NULL DEFAULT '',
    file_size   INTEGER NOT NULL DEFAULT 0,
    last_indexed TEXT   NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_repo_files_type ON repo_files(file_type);
CREATE INDEX IF NOT EXISTS idx_repo_files_path ON repo_files(file_path);
