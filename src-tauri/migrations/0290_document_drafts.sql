-- 0290_document_drafts.sql
-- D6: Document Generation Agent — draft tracking log
--
-- Each document generation run is one row. Tracks source directory,
-- topic, output path, word count, and status so DugBee can report
-- on completed drafts and the history panel can list them.

CREATE TABLE IF NOT EXISTS document_drafts (
    id              TEXT PRIMARY KEY,
    topic           TEXT NOT NULL,              -- user-supplied topic ("dairy life summary")
    source_dir      TEXT NOT NULL,              -- directory that was scanned for source files
    files_read      TEXT NOT NULL DEFAULT '[]', -- JSON array of filenames that were read
    format          TEXT NOT NULL DEFAULT 'md', -- 'md' | 'txt'
    output_path     TEXT,                       -- full path to the written draft file
    word_count      INTEGER,                    -- approximate word count of the output
    status          TEXT NOT NULL DEFAULT 'generating',
                                                -- 'generating' | 'done' | 'failed'
    error_message   TEXT,                       -- set only when status='failed'
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_doc_drafts_status    ON document_drafts (status);
CREATE INDEX IF NOT EXISTS idx_doc_drafts_created   ON document_drafts (created_at);
