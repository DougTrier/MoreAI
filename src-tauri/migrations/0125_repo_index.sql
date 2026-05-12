-- Migration 0125: Repo Index
CREATE TABLE IF NOT EXISTS repo_symbols (
    id TEXT PRIMARY KEY NOT NULL,
    file_path TEXT NOT NULL,
    symbol_type TEXT NOT NULL,
    symbol_name TEXT NOT NULL,
    line_number INTEGER NOT NULL,
    last_indexed TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_repo_symbols_file ON repo_symbols(file_path);
CREATE INDEX IF NOT EXISTS idx_repo_symbols_type ON repo_symbols(symbol_type);
CREATE INDEX IF NOT EXISTS idx_repo_symbols_name ON repo_symbols(symbol_name);
