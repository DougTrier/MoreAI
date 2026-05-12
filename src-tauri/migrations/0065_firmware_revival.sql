-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Phase 42 — AI Firmware & Hardware Revival Engine
-- Tracks the full 42A→42B→42C→42D pipeline per legacy device

CREATE TABLE IF NOT EXISTS firmware_sessions (
    id                   TEXT PRIMARY KEY,
    -- Links to upstream pipeline phases (all nullable — can register without them)
    device_id            TEXT,    -- Phase 41 detected_devices
    part_id              TEXT,    -- Phase 38 hardware_parts
    schema_id            TEXT,    -- Phase 39 hardware_schemas
    adapter_id           TEXT,    -- Phase 40 protocol_adapters

    -- 42A: Hardware fingerprint
    session_name         TEXT NOT NULL,
    chipset              TEXT NOT NULL DEFAULT '',
    architecture         TEXT NOT NULL DEFAULT '',  -- mips|arm|x86|powerpc|riscv
    flash_size_mb        REAL,
    ram_size_mb          REAL,
    bootloader_type      TEXT NOT NULL DEFAULT '',  -- uboot|redboot|cfe|adam2|proprietary
    interface_type       TEXT NOT NULL DEFAULT '',  -- usb_serial|jtag|uart|ethernet
    connection_string    TEXT NOT NULL DEFAULT '',  -- COM port, IP address, OpenOCD cfg
    flash_dump_path      TEXT,                      -- path to raw flash dump if available
    firmware_fingerprint TEXT,                      -- JSON: chipset, bootloader, radios, GPIO

    -- 42B: Firmware analysis
    cal_data_notes       TEXT NOT NULL DEFAULT '',
    analysis_report      TEXT,    -- JSON from analyze_firmware

    -- 42C: Firmware synthesis
    firmware_plan        TEXT,    -- JSON from synthesize_firmware_plan
    build_script         TEXT,    -- formatted shell commands

    -- Governance gates
    adversary_verdict    TEXT,    -- PASS|WARN|FAIL
    adversary_report     TEXT,    -- JSON
    simulation_verdict   TEXT,    -- pass|warn|fail
    human_approved       INTEGER NOT NULL DEFAULT 0,
    approved_at          TEXT,
    audit_entry_id       TEXT,

    status               TEXT NOT NULL DEFAULT 'registered',
    -- registered|analyzed|planned|reviewed|approved|building|flashed|verified|failed
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_firmware_sessions_device ON firmware_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_firmware_sessions_status ON firmware_sessions(status);
