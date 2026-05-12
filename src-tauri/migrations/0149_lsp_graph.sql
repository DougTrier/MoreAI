-- Phase 6 Task 1: LSP-fused Knowledge Graph tables
-- lsp_diagnostics: persisted textDocument/publishDiagnostics notifications
CREATE TABLE IF NOT EXISTS lsp_diagnostics (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    file_path       TEXT NOT NULL,
    start_line      INTEGER NOT NULL,
    start_char      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    end_char        INTEGER NOT NULL,
    severity        INTEGER NOT NULL,  -- 1=Error 2=Warning 3=Info 4=Hint
    code            TEXT,
    message         TEXT NOT NULL,
    source          TEXT,
    language_server TEXT NOT NULL,
    session_id      TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- lsp_symbols: workspace document symbols for KG node seeding
CREATE TABLE IF NOT EXISTS lsp_symbols (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    file_path       TEXT NOT NULL,
    name            TEXT NOT NULL,
    kind            INTEGER NOT NULL,
    start_line      INTEGER NOT NULL,
    container_name  TEXT,
    language_server TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- lsp_references: caller → callee graph edges from textDocument/references
CREATE TABLE IF NOT EXISTS lsp_references (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    from_file       TEXT NOT NULL,
    from_line       INTEGER NOT NULL,
    to_file         TEXT NOT NULL,
    to_line         INTEGER NOT NULL,
    to_symbol       TEXT NOT NULL,
    language_server TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_lsp_diag_file      ON lsp_diagnostics(file_path);
CREATE INDEX IF NOT EXISTS idx_lsp_diag_severity  ON lsp_diagnostics(severity);
CREATE INDEX IF NOT EXISTS idx_lsp_diag_ls        ON lsp_diagnostics(language_server);
CREATE INDEX IF NOT EXISTS idx_lsp_sym_file       ON lsp_symbols(file_path);
CREATE INDEX IF NOT EXISTS idx_lsp_sym_name       ON lsp_symbols(name);
CREATE INDEX IF NOT EXISTS idx_lsp_ref_from       ON lsp_references(from_file, from_line);
CREATE INDEX IF NOT EXISTS idx_lsp_ref_to         ON lsp_references(to_file, to_symbol);
