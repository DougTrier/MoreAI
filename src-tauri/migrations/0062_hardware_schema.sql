-- 0062_hardware_schema.sql
-- Phase 39 — Technical Schema Extractor
-- PDF/scan datasheets → machine-readable HardwareSchema (register maps, pinouts, protocols)
-- Feeds Phase 40 (protocol adapter synthesis) and Phase 34 (adversarial driver verification)

CREATE TABLE IF NOT EXISTS hardware_schemas (
    id                  TEXT    PRIMARY KEY,
    part_id             TEXT,                          -- nullable FK → hardware_parts (Phase 38)
    document_source     TEXT    NOT NULL,              -- filename or origin URL
    document_hash       TEXT    NOT NULL DEFAULT '',   -- SHA-256 of source bytes
    document_type       TEXT    NOT NULL DEFAULT 'pdf', -- pdf | txt | html
    raw_extracted_text  TEXT,                          -- text pulled from the document
    register_map        TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{address, name, width, access, reset, desc}]
    pinout              TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{number, name, direction, desc}]
    protocols           TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{type, baud, framing, timing_ns, notes}]
    electrical_spec     TEXT    NOT NULL DEFAULT '{}',  -- JSON: {voltage_v, current_ma, signal_levels}
    timing_constraints  TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{name, setup_ns, hold_ns, propagation_ns}]
    known_erratas       TEXT    NOT NULL DEFAULT '[]',  -- JSON: [{title, description, workaround}]
    confidence_score    REAL    NOT NULL DEFAULT 0.0,
    llm_model_used      TEXT    NOT NULL DEFAULT '',
    extraction_notes    TEXT,
    status              TEXT    NOT NULL DEFAULT 'extracted', -- extracted | needs_review | confirmed
    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_hardware_schemas_part
    ON hardware_schemas(part_id)
    WHERE part_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hardware_schemas_hash
    ON hardware_schemas(document_hash);
