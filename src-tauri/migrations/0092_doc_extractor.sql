-- Migration 0092 — Doc Extractor
-- Tables for the document-to-Excel extraction pipeline.

CREATE TABLE IF NOT EXISTS doc_extraction_jobs (
    id           TEXT    PRIMARY KEY NOT NULL,
    folder_path  TEXT    NOT NULL,
    excel_path   TEXT    NOT NULL,
    schema_json  TEXT    NOT NULL DEFAULT '{}',
    field_instructions TEXT NOT NULL DEFAULT '{}',
    status       TEXT    NOT NULL DEFAULT 'pending',   -- pending|running|done|error|cancelled
    file_count   INTEGER NOT NULL DEFAULT 0,
    done_count   INTEGER NOT NULL DEFAULT 0,
    error_count  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS doc_extraction_files (
    id           TEXT    PRIMARY KEY NOT NULL,
    job_id       TEXT    NOT NULL REFERENCES doc_extraction_jobs(id) ON DELETE CASCADE,
    file_path    TEXT    NOT NULL,
    file_name    TEXT    NOT NULL,
    extension    TEXT    NOT NULL,
    sha256       TEXT    NOT NULL DEFAULT '',
    parse_status TEXT    NOT NULL DEFAULT 'pending',  -- pending|done|error|skipped
    ocr_used     INTEGER NOT NULL DEFAULT 0,
    quality_score REAL   NOT NULL DEFAULT 1.0,
    error_msg    TEXT
);

CREATE TABLE IF NOT EXISTS doc_extraction_results (
    id              TEXT    PRIMARY KEY NOT NULL,
    job_id          TEXT    NOT NULL REFERENCES doc_extraction_jobs(id) ON DELETE CASCADE,
    file_id         TEXT    NOT NULL REFERENCES doc_extraction_files(id) ON DELETE CASCADE,
    field_name      TEXT    NOT NULL,
    extracted_value TEXT,
    confidence      REAL    NOT NULL DEFAULT 0.0,
    evidence_text   TEXT,
    evidence_page   INTEGER,
    extraction_tier TEXT    NOT NULL DEFAULT 'llm',  -- regex|llm|manual
    review_status   TEXT    NOT NULL DEFAULT 'auto', -- auto|approved|rejected|edited
    user_value      TEXT
);

CREATE TABLE IF NOT EXISTS doc_extraction_corrections (
    id              TEXT    PRIMARY KEY NOT NULL,
    field_name      TEXT    NOT NULL,
    document_type   TEXT    NOT NULL DEFAULT 'unknown',
    original_value  TEXT,
    corrected_value TEXT    NOT NULL,
    created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_extraction_files_job        ON doc_extraction_files(job_id);
CREATE INDEX IF NOT EXISTS idx_extraction_results_job      ON doc_extraction_results(job_id);
CREATE INDEX IF NOT EXISTS idx_extraction_results_file     ON doc_extraction_results(file_id);
CREATE INDEX IF NOT EXISTS idx_extraction_results_review   ON doc_extraction_results(review_status);
CREATE INDEX IF NOT EXISTS idx_extraction_corrections_field ON doc_extraction_corrections(field_name, document_type);
