-- 0034_knowledge_index.sql
-- Local Knowledge Index for Phase 8: workspace file content indexed for full-text search.
-- knowledge_files tracks metadata; knowledge_fts is the SQLite FTS5 virtual table.
-- Indexed content never leaves the device — search is fully offline (AI-13).
-- tokenize="porter unicode61" enables stemming (searching "index" matches "indexed").

CREATE TABLE IF NOT EXISTS knowledge_files (
    file_id      TEXT PRIMARY KEY,           -- UUID
    file_path    TEXT NOT NULL UNIQUE,       -- absolute path
    title        TEXT,                       -- filename without extension
    file_hash    TEXT NOT NULL,              -- SHA-256 — skip re-indexing if unchanged
    size_bytes   INTEGER,
    indexed_at   TEXT NOT NULL,              -- ISO-8601
    word_count   INTEGER
);

CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
    file_id UNINDEXED,
    title,
    content,
    tokenize = "porter unicode61"
);

CREATE INDEX IF NOT EXISTS idx_knowledge_hash ON knowledge_files(file_hash);
