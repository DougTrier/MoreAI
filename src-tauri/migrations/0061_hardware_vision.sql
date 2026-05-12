-- 0061_hardware_vision.sql
-- Phase 38 — Multimodal Hardware Vision
-- Photo → VLM (Ollama LLaVA/Qwen-VL/moondream) → structured HardwarePart
-- Entry point for the Legacy Hardware Recovery pipeline (Phases 38→39→40→41→42)

CREATE TABLE IF NOT EXISTS hardware_parts (
    id                  TEXT    PRIMARY KEY,
    vlm_model_used      TEXT    NOT NULL,
    image_filename      TEXT    NOT NULL DEFAULT '',
    manufacturer        TEXT,
    model_number        TEXT,
    part_number         TEXT,
    serial_number       TEXT,
    revision            TEXT,
    description         TEXT,
    form_factor         TEXT,
    connector_types     TEXT    NOT NULL DEFAULT '[]',   -- JSON array of strings
    protocol_clues      TEXT    NOT NULL DEFAULT '[]',   -- JSON array of strings
    electrical_ratings  TEXT    NOT NULL DEFAULT '{}',   -- JSON object {voltage,current,power,frequency}
    confidence_overall  REAL    NOT NULL DEFAULT 0.0,
    confidence_fields   TEXT    NOT NULL DEFAULT '{}',   -- JSON map field->score
    raw_vlm_response    TEXT,
    injected_to_ide     INTEGER NOT NULL DEFAULT 0,
    status              TEXT    NOT NULL DEFAULT 'identified',  -- identified | needs_review | confirmed
    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_hardware_parts_status
    ON hardware_parts(status);
