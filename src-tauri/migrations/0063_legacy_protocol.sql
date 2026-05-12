-- 0063_legacy_protocol.sql
-- Phase 40 — Legacy Protocol Bridge
-- Protocol adapter registry + AI-synthesized driver store
-- Feeds: Phase 41 (hardware bridge), Phase 37 (audit chain records every approval)

CREATE TABLE IF NOT EXISTS protocol_adapters (
    id                  TEXT    PRIMARY KEY,
    name                TEXT    NOT NULL,
    protocol_type       TEXT    NOT NULL,  -- rs232|rs485|modbus_rtu|modbus_tcp|profibus|can|opcua|custom
    connection_params   TEXT    NOT NULL DEFAULT '{}',  -- JSON: host/port/baud/slave_id etc.
    schema_id           TEXT,              -- nullable FK → hardware_schemas (Phase 39)
    part_id             TEXT,              -- nullable FK → hardware_parts (Phase 38)
    description         TEXT,
    status              TEXT    NOT NULL DEFAULT 'configured', -- configured|connected|error|disconnected
    last_tested         TEXT,
    last_test_result    TEXT,
    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS generated_drivers (
    id                  TEXT    PRIMARY KEY,
    schema_id           TEXT    NOT NULL,  -- source HardwareSchema (Phase 39)
    adapter_id          TEXT,              -- linked ProtocolAdapter (optional)
    llm_model_used      TEXT    NOT NULL,
    driver_code         TEXT    NOT NULL,  -- LLM-generated Rust driver template
    adversary_verdict   TEXT,             -- PASS | FAIL | WARNING
    adversary_report    TEXT,             -- JSON: full adversarial review
    adversary_model     TEXT,
    human_approved      INTEGER NOT NULL DEFAULT 0,
    approved_at         TEXT,
    audit_entry_id      TEXT,             -- Phase 37 chain entry recorded at approval
    status              TEXT    NOT NULL DEFAULT 'draft', -- draft|reviewed|approved|deployed
    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_protocol_adapters_schema ON protocol_adapters(schema_id) WHERE schema_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_generated_drivers_schema  ON generated_drivers(schema_id);
