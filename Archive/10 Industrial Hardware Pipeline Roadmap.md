# Industrial Hardware Pipeline Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** All 6 phases substantially built · 3 gaps closed in this session  

> **Core thesis:** More AI is an "AI Industrial Archaeologist." Connect any legacy hardware — photo it, scan its documentation, bridge its protocol, generate its driver, revive its firmware. Cursor and Copilot will never build this. Doug's industrial digitalization background is a genuine competitive moat.

---

## Pipeline Overview

```
[Photo of hardware]
        │
        ▼ Phase 38 — Multimodal Hardware Vision
[HardwarePart struct: VID, part number, form factor, protocols]
        │
        ▼ Phase 39 — Technical Schema Extractor
[HardwareSchema: register maps, protocol specs, timing diagrams]
        │
        ▼ Phase 35 — Industrial Digital Twin Mirror
[AAS/AAS4J context injected into IDE — code grounded in real hardware]
        │
        ▼ Phase 40 — Legacy Protocol Bridge
[Protocol adapter: RS-232/Modbus/Profibus → synthesized Rust driver]
        │                  │
        ▼                  ▼
Phase 41                Phase 42
Universal Hardware    AI Firmware &
Bridge               Hardware Revival
(live USB/PnP)       (flash dump → new firmware)
```

---

## Phase 35 — Industrial Digital Twin Mirror

**Status:** Substantially built (migrations 0058 + Phase 27 scanner integration)

### What it is

More AI's IDE is augmented with AAS (Asset Administration Shell / IEC 63278) context so every agent generating code for industrial hardware is grounded in real hardware constraints.

### Sub-phases

**35A — AAS Connector:**
- Connects to local Basyx/AAS4J AAS servers (local-first, AI-13)
- Pulls asset capabilities: RAM, flash, cycle time, protocol support, safety category
- These become `HardwareConstraints` in the IDE's Developer Context (Phase 27)

**35B — IDE Context Injection:**
- IDE system prompt augmented with real hardware constraints
- Agent-generated code evaluated against: cycle time budget, memory budget, protocol support
- "This function allocates 8 KB — your target has 16 KB flash total" type warnings

**35C — Phase 33 Integration:**
- World Model simulation gains a 4th layer: AAS-grounded constraint checking
- Validates flash/RAM fit, cycle time budget, safety interlock requirements before execution

**35D — Asset Pack Export:**
- Export AAS Submodel (IEC 63278 OperationData format) for any IDTA-compliant repository
- Enables sharing digital twin context with industrial partners

### Database: migration 0058

```sql
-- digital_twins, aas_assets, hardware_constraints tables
-- (see 0058_digital_twin.sql)
```

### Dependencies
- Phase 19B (MCP for AAS data ingestion from external servers)
- Phase 27 ✅ (Developer Context Profile — base context injection pipeline)
- Phase 33 (simulation needs hardware constraints for Layer 4)

---

## Phase 38 — Multimodal Hardware Vision

**Status:** Substantially built (migration 0061)

### What it is

The entry point of the recovery pipeline. User photographs legacy hardware (board, connector panel, nameplate) and the AI extracts all identifying information.

### Processing pipeline

```
Photo (JPG/PNG)
        │
        ▼ VLM (LLaVA/InternVL/Qwen-VL via Ollama — local-first)
        
OCR extraction:
  manufacturer, model number, part number, revision
  electrical ratings (voltage, current, frequency)
  
Form factor recognition:
  connector types (DB9, RJ45, DIN, terminal block)
  board layout indicators
  component packages (DIP, SOIC, QFP)

Protocol clue extraction:
  visible interface chips (MAX232, SN75176B → RS-232/RS-485)
  bus connector patterns (CAN, Profibus, DeviceNet)
  proprietary markings
  
Confidence scoring per field:
  < 0.8 → flagged for human review
  >= 0.8 → auto-accepted into HardwarePart struct

Fallback:
  Low-confidence fields → MCP web search (Phase 19B, opt-in)
  Human approves before any web lookup
```

### Output: HardwarePart struct

```json
{
  "manufacturer": "Allen-Bradley",
  "model_number": "1747-L20B",
  "part_number": "Series E",
  "form_factor": "PLC rack module",
  "protocols": ["DH+", "RS-232"],
  "electrical_ratings": {"voltage": "24VDC", "current": "1.2A"},
  "confidence": {"manufacturer": 0.97, "model_number": 0.91, "protocols": 0.78}
}
```

### Database: migration 0061

```sql
-- hardware_parts, vision_extraction_jobs tables
-- (see 0061_hardware_vision.sql)
```

### Commands (hardware_vision.rs)
- `scan_hardware_photo(image_path, model_id) → HardwarePart`
- `list_hardware_parts() → Vec<HardwarePart>`
- `get_hardware_part(id) → HardwarePart`
- `update_hardware_part(...)` — human correction flow

---

## Phase 39 — Technical Schema Extractor

**Status:** Substantially built (migration 0062)

### What it is

Extracts structured technical specifications from PDFs, scanned datasheets, and technical manuals. Converts legacy documentation into machine-readable register maps, protocol specifications, and timing diagrams that feed into driver synthesis.

### Extraction targets

| Document type | Extracted data | Output |
|---|---|---|
| Register map tables | Register address, bit fields, R/W/RW, default, description | `RegisterMap` struct |
| Protocol specs | Message format, timing, baud rates, parity, handshaking | `ProtocolSpec` struct |
| Command set tables | Command byte, parameters, response format, timeout | `CommandSet` struct |
| Timing diagrams | Setup time, hold time, clock frequency, signal polarity | `TimingSpec` struct |
| Error code tables | Error code, condition, recovery procedure | `ErrorCodeTable` struct |

### Pipeline

```
PDF / scan file
        │
        ▼ doc_extractor_server.py (port 7869) — OCR + layout analysis
        │
        ▼ LLM extraction (local Ollama model)
          Structured JSON extraction per table/section
        │
        ▼ Schema validation + confidence scoring
        │
        ▼ HardwareSchema struct stored in hardware_schemas table
```

### Database: migration 0062

```sql
-- hardware_schemas, register_maps, protocol_specs tables
-- (see 0062_hardware_schema.sql)
```

### Commands (hardware_schema.rs)
- `extract_hardware_schema(document_path, part_id?, model_id) → HardwareSchema`
- `list_hardware_schemas() → Vec<HardwareSchema>`
- `get_hardware_schema(id) → HardwareSchema`

---

## Phase 40 — Legacy Protocol Bridge

**Status:** Substantially built (migration 0063) · **Driver deployment gap closed**

### What it is

Synthesizes Rust driver code for any protocol identified in Phase 38/39 and deploys it as a compiled binary. The "AI Industrial Archaeologist" core: give it a legacy protocol spec and it produces working code.

### Sub-phases

**40A — Protocol Adapters:**
- RS-232 serial adapter (serialport crate)
- Modbus RTU/TCP adapter (tokio-modbus crate)  
- Profibus DP adapter (profibus-dp crate)
- Custom/proprietary protocol adapter (LLM-generated from Phase 39 spec)

**40B — Driver Synthesis:**
- LLM generates Rust driver code from HardwareSchema register maps + ProtocolSpec
- Phase 34 adversary review validates generated code before storage
- Synthesized code stored in `synthesized_apps` table

**40C — Driver Deployment (gap now closed):**
- `compile_driver(app_id)` — writes Cargo project, runs `cargo build --release`
- Background watcher thread monitors compilation, reports progress
- `get_driver_compile_status()` — poll compilation state
- `cancel_driver_compile()` — kill build process
- `list_compiled_drivers()` — all successfully compiled drivers
- Compiled binary path persisted back to `synthesized_apps.sandbox_report` JSON

### Database: migration 0063

```sql
-- protocol_adapters, synthesized_drivers tables
-- (see 0063_legacy_protocol.sql)
```

### Commands (legacy_protocol.rs + driver_deployer.rs)
- `synthesize_driver(part_id, schema_id, model_id)` — Phase 40B
- `compile_driver(app_id)` — Phase 40C ← NEW
- `get_driver_compile_status()` — Phase 40C ← NEW
- `cancel_driver_compile()` — Phase 40C ← NEW
- `list_compiled_drivers()` — Phase 40C ← NEW

---

## Phase 41 — Universal Hardware Bridge

**Status:** Substantially built (migration 0064)

### What it is

Live USB/PnP device monitoring, capability profiling, and guided app synthesis for any newly connected hardware.

### Sub-phases

**41A — USB/PnP Monitor:**
- Background PowerShell WMI polling (10-second interval)
- Emits `hardware:connected` / `hardware:disconnected` Tauri events
- VID/PID lookup against known device profiles

**41B — Capability Profile Builder:**
- From VID/PID + USB class: infer device capabilities
- Known profiles: HID keyboard/mouse, CDC serial, audio, mass storage, vendor-specific
- Confidence score per capability
- Profile stored in `device_capability_profiles` table

**41C — Guided App Synthesis:**
- LLM-generated Rust driver from capability profile + template
- Templates: serial monitor, HID event logger, audio capture, mass storage browser
- Phase 34 adversary sandbox validates before approval
- Human approval gate required before any synthesized app is stored

**41D — Device Protocol Sandbox:**
- Static analysis of synthesized code before human approval
- Checks: unsafe blocks, network calls, file system access outside allowed paths
- Sandbox verdict: PASS / HOLD (human review) / REJECT

### Database: migration 0064

```sql
-- detected_devices, device_capability_profiles, synthesized_apps tables
-- (see 0064_hardware_bridge.sql)
```

---

## Phase 42 — AI Firmware & Hardware Revival Engine

**Status:** Substantially built (migration 0065) · **2 gaps closed**

### What it is

The most powerful recovery operation: plug in a legacy device, dump its flash, and get AI-generated modern firmware with full audit chain compliance.

### Sub-phases

**42A — Hardware Fingerprint Registration:**
Links Phase 38/39/40/41 context into a `FirmwareRevivalSession`. Stores chipset, architecture, flash size, RAM, bootloader type, interface type, connection string.

**42B — Multi-Agent Firmware Analysis:**
Local LLM produces a structured `AnalysisReport` covering:
- CPU architecture + expected kernel range
- Bootloader profile + recovery method
- Radio calibration partition details
- Capability inventory (wireless, ethernet, USB, GPIO)
- OpenWrt target assessment

**42C — Modern Firmware Synthesis:**
From the analysis, LLM generates a complete `FirmwarePlan`:
- Kernel configuration (defconfig keys)
- Device tree notes (clocks, MTD, network, GPIO, flash)
- Partition map with offsets and sizes
- BSP patches needed
- Radio calibration preservation steps
- Build commands (full OpenWrt clone + configure + make)
- Flash procedure per interface type
- Verification tests

**42D — Flash Script Generation:**
Human-readable shell script from the approved plan. Requires `human_approved = true` (Phase 20B gate) and `adversary_verdict != "FAIL"`.

**Flash Dump Parsing (gap now closed):**
`parse_flash_dump(session_id)` reads the binary dump file at `flash_dump_path` and:
- Scans for 14 known partition signatures (U-Boot, SquashFS, JFFS2, ELF, gzip, LZMA, XZ, DTB, OpenWrt, TRX, Cramfs, CFE, and more)
- Returns structured partition map with offsets, sizes, types
- SHA-256 fingerprints the dump for audit chain
- Detects blank/erased regions (> 80% 0xFF bytes)
- Merges results with existing LLM analysis in `analysis_report`

`set_flash_dump_path(session_id, dump_path)` attaches a dump file to a session.

**Automated Firmware Build (gap now closed):**
`execute_firmware_build(session_id)` runs the approved plan's build commands:
- Requires `human_approved = true` (Phase 20B)
- Detects WSL2 availability (`wsl --list`)
- If WSL2 present: installs OpenWrt build prerequisites in WSL2, runs all build commands sequentially
- If WSL2 absent: returns clear instructions to install (`wsl --install -d Ubuntu`)
- Progress via `get_firmware_build_status()` (live polling)
- Locates output `.bin`/`.img` files in `~/openwrt/bin/`

### Gap status after this session

| Gap | Status |
|---|---|
| Driver deployment / OTA flash (Phase 40) | ✅ Closed — `compile_driver` + background watcher |
| Flash dump byte parsing (Phase 42) | ✅ Closed — `parse_flash_dump` with 14 magic-byte signatures |
| Automated firmware build execution (Phase 42) | ✅ Closed — `execute_firmware_build` via WSL2 |

### Database: migration 0065

```sql
-- firmware_sessions table (flash_dump_path, firmware_plan, build_script, human_approved, etc.)
-- (see 0065_firmware_revival.sql)
```

### Commands (firmware_revival.rs)

Existing:
- `register_revival_session` (42A)
- `analyze_firmware` (42B)
- `synthesize_firmware_plan` (42C)
- `run_firmware_adversary_review` (Phase 34 integration)
- `approve_firmware_plan` (Phase 20B + Phase 37 audit)
- `generate_flash_script` (42D)
- `update_revival_status`

New (gaps closed):
- `set_flash_dump_path` ← NEW
- `parse_flash_dump` ← NEW
- `execute_firmware_build` ← NEW
- `get_firmware_build_status` ← NEW

---

## Complete Command Surface

### voice_extractor.rs (Gate 13.1 — separate from hardware)
n/a (Voice Studio)

### hardware_vision.rs (Phase 38)
- `scan_hardware_photo`, `list_hardware_parts`, `get_hardware_part`, `update_hardware_part`

### hardware_schema.rs (Phase 39)
- `extract_hardware_schema`, `list_hardware_schemas`, `get_hardware_schema`

### legacy_protocol.rs (Phase 40)
- `synthesize_driver`, `test_protocol_adapter`, `review_driver`, `approve_driver`
- `list_generated_drivers`, `get_generated_driver`, `delete_generated_driver`

### driver_deployer.rs (Phase 40 gap — new)
- `compile_driver`, `get_driver_compile_status`, `cancel_driver_compile`, `list_compiled_drivers`

### hardware_bridge.rs (Phase 41)
- `start_hardware_monitor`, `enumerate_devices`, `list_detected_devices`
- `build_device_profile`, `get_device_profile`
- `get_synthesis_templates`, `synthesize_device_app`
- `sandbox_validate_app`, `approve_synthesized_app`
- `list_synthesized_apps`, `delete_detected_device`

### firmware_revival.rs (Phase 42)
- `register_revival_session`, `list_revival_sessions`, `get_revival_session`, `delete_revival_session`
- `analyze_firmware`, `synthesize_firmware_plan`
- `run_firmware_adversary_review`, `approve_firmware_plan`
- `generate_flash_script`, `update_revival_status`
- `set_flash_dump_path`, `parse_flash_dump` ← NEW
- `execute_firmware_build`, `get_firmware_build_status` ← NEW

---

## What This Enables

A maintenance engineer with More AI can:

1. **Photo the hardware nameplate** → AI identifies it (Phase 38)
2. **Drop in the datasheet PDF** → AI extracts register maps and protocol specs (Phase 39)
3. **Connect it via serial/Modbus/Profibus** → AI synthesizes and compiles a Rust driver (Phase 40)
4. **See it in the digital twin** → IDE knows its hardware constraints (Phase 35)
5. **Connect via USB** → AI profiles capabilities and synthesizes an app (Phase 41)
6. **Dump its flash, run revival** → AI generates modern OpenWrt firmware (Phase 42)

No other AI coding product in the market has this capability stack.
