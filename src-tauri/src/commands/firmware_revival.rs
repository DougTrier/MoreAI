// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/firmware_revival.rs — Phase 42 AI Firmware & Hardware Revival Engine
//! ==============================================================================
//! 42A: Hardware fingerprint registration — links Ph 38/39/40/41 context.
//! 42B: Multi-agent firmware analysis — architecture, bootloader, radio cal,
//!      capability reconstruction via local LLM.
//! 42C: Modern firmware synthesis — kernel config, BSP, partition map, flash
//!      procedure; Phase 34 adversary review; Phase 20B human approval gate.
//! 42D: Flash script generation + Phase 37 audit chain on approval.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

// ── Data structures ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirmwareRevivalSession {
    pub id: String,
    pub device_id: Option<String>,
    pub part_id: Option<String>,
    pub schema_id: Option<String>,
    pub adapter_id: Option<String>,
    pub session_name: String,
    pub chipset: String,
    pub architecture: String,
    pub flash_size_mb: Option<f64>,
    pub ram_size_mb: Option<f64>,
    pub bootloader_type: String,
    pub interface_type: String,
    pub connection_string: String,
    pub flash_dump_path: Option<String>,
    pub firmware_fingerprint: Option<serde_json::Value>,
    pub cal_data_notes: String,
    pub analysis_report: Option<serde_json::Value>,
    pub firmware_plan: Option<serde_json::Value>,
    pub build_script: Option<String>,
    pub adversary_verdict: Option<String>,
    pub adversary_report: Option<serde_json::Value>,
    pub simulation_verdict: Option<String>,
    pub human_approved: bool,
    pub approved_at: Option<String>,
    pub audit_entry_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn map_session(row: &sqlx::sqlite::SqliteRow) -> FirmwareRevivalSession {
    FirmwareRevivalSession {
        id: row.get("id"),
        device_id: row.try_get("device_id").unwrap_or_default(),
        part_id: row.try_get("part_id").unwrap_or_default(),
        schema_id: row.try_get("schema_id").unwrap_or_default(),
        adapter_id: row.try_get("adapter_id").unwrap_or_default(),
        session_name: row.get("session_name"),
        chipset: row.get("chipset"),
        architecture: row.get("architecture"),
        flash_size_mb: row.try_get("flash_size_mb").unwrap_or_default(),
        ram_size_mb: row.try_get("ram_size_mb").unwrap_or_default(),
        bootloader_type: row.get("bootloader_type"),
        interface_type: row.get("interface_type"),
        connection_string: row.get("connection_string"),
        flash_dump_path: row.try_get("flash_dump_path").unwrap_or_default(),
        firmware_fingerprint: row.try_get::<String, _>("firmware_fingerprint").ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        cal_data_notes: row.get("cal_data_notes"),
        analysis_report: row.try_get::<String, _>("analysis_report").ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        firmware_plan: row.try_get::<String, _>("firmware_plan").ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        build_script: row.try_get("build_script").unwrap_or_default(),
        adversary_verdict: row.try_get("adversary_verdict").unwrap_or_default(),
        adversary_report: row.try_get::<String, _>("adversary_report").ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        simulation_verdict: row.try_get("simulation_verdict").unwrap_or_default(),
        human_approved: row.get::<i64, _>("human_approved") != 0,
        approved_at: row.try_get("approved_at").unwrap_or_default(),
        audit_entry_id: row.try_get("audit_entry_id").unwrap_or_default(),
        status: row.get("status"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

async fn call_ollama(endpoint: &str, model: &str, prompt: &str, max_tokens: u32)
    -> Result<String, String>
{
    let body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false,
        "options": {"temperature": 0.1, "num_predict": max_tokens}
    });
    let resp = reqwest::Client::new()
        .post(format!("{}/api/chat", endpoint.trim_end_matches('/')))
        .json(&body)
        .timeout(std::time::Duration::from_secs(300))
        .send().await
        .map_err(|e| format!("LLM request failed: {e}"))?;
    if !resp.status().is_success() {
        let s = resp.status();
        let t = resp.text().await.unwrap_or_default();
        return Err(format!("Ollama {s}: {t}"));
    }
    let v: serde_json::Value = resp.json().await
        .map_err(|e| format!("Parse error: {e}"))?;
    Ok(v.get("message").and_then(|m| m.get("content"))
        .and_then(|c| c.as_str()).unwrap_or("").to_string())
}

async fn resolve_model(pool: &sqlx::SqlitePool, model_id: &str)
    -> Result<(String, String), String>
{
    let row = sqlx::query("SELECT endpoint_url, model_name FROM models WHERE id = ?")
        .bind(model_id)
        .fetch_optional(pool).await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Model '{model_id}' not found"))?;
    Ok((row.get("endpoint_url"), row.get("model_name")))
}

/// Strip markdown code fences and attempt JSON parse.
fn parse_llm_json(raw: &str) -> serde_json::Value {
    let stripped = if let Some(start) = raw.find("```json") {
        let after = &raw[start + 7..];
        after.find("```").map(|e| &after[..e]).unwrap_or(after)
    } else if let Some(start) = raw.find("```") {
        let after = &raw[start + 3..];
        after.find("```").map(|e| &after[..e]).unwrap_or(after)
    } else {
        raw
    };

    // Try full stripped text first, then find first { ... } block
    serde_json::from_str(stripped.trim())
        .or_else(|_| {
            let s = stripped.trim();
            let start = s.find('{').unwrap_or(0);
            let end = s.rfind('}').map(|i| i + 1).unwrap_or(s.len());
            serde_json::from_str(&s[start..end])
        })
        .unwrap_or(serde_json::json!({ "raw": raw }))
}

/// Load the raw_extracted_text from hardware_schemas for context injection.
async fn load_schema_text(pool: &sqlx::SqlitePool, schema_id: &str) -> String {
    sqlx::query("SELECT raw_extracted_text FROM hardware_schemas WHERE id = ?")
        .bind(schema_id)
        .fetch_optional(pool).await
        .ok().flatten()
        .map(|r| r.get::<String, _>("raw_extracted_text"))
        .unwrap_or_default()
}

// ── 42A: register_revival_session ─────────────────────────────────────────────

#[tauri::command]
pub async fn register_revival_session(
    state: tauri::State<'_, AppState>,
    session_name: String,
    chipset: String,
    architecture: String,
    flash_size_mb: Option<f64>,
    ram_size_mb: Option<f64>,
    bootloader_type: String,
    interface_type: String,
    connection_string: String,
    device_id: Option<String>,
    part_id: Option<String>,
    schema_id: Option<String>,
    adapter_id: Option<String>,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO firmware_sessions
            (id, device_id, part_id, schema_id, adapter_id,
             session_name, chipset, architecture, flash_size_mb, ram_size_mb,
             bootloader_type, interface_type, connection_string, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'registered',?,?)"
    )
    .bind(&id)
    .bind(&device_id).bind(&part_id).bind(&schema_id).bind(&adapter_id)
    .bind(&session_name).bind(&chipset).bind(&architecture)
    .bind(flash_size_mb).bind(ram_size_mb)
    .bind(&bootloader_type).bind(&interface_type).bind(&connection_string)
    .bind(&now).bind(&now)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&row))
}

#[tauri::command]
pub async fn list_revival_sessions(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<FirmwareRevivalSession>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query("SELECT * FROM firmware_sessions ORDER BY created_at DESC")
        .fetch_all(pool).await
        .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(map_session).collect())
}

#[tauri::command]
pub async fn get_revival_session(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{id}' not found"))?;
    Ok(map_session(&row))
}

#[tauri::command]
pub async fn delete_revival_session(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM firmware_sessions WHERE id = ?")
        .bind(&id).execute(pool).await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── 42B: analyze_firmware ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn analyze_firmware(
    state: tauri::State<'_, AppState>,
    session_id: String,
    model_id: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{session_id}' not found"))?;
    let session = map_session(&row);

    // Load schema text if linked
    let schema_text = if let Some(ref sid) = session.schema_id {
        let t = load_schema_text(pool, sid).await;
        if t.is_empty() { "No schema text available.".to_string() }
        else { t[..t.len().min(4000)].to_string() }
    } else {
        "No hardware schema linked.".to_string()
    };

    let (endpoint, model_name) = resolve_model(pool, &model_id).await?;

    let prompt = format!(
        "You are a firmware reverse engineering expert analyzing a legacy embedded device for revival.\n\n\
         DEVICE FINGERPRINT:\n\
         - Session: {session_name}\n\
         - Chipset: {chipset}\n\
         - Architecture: {arch}\n\
         - Flash Size: {flash} MB\n\
         - RAM Size: {ram} MB\n\
         - Bootloader: {boot}\n\
         - Interface: {iface}\n\
         - Connection: {conn}\n\n\
         HARDWARE SCHEMA CONTEXT:\n{schema}\n\n\
         Perform comprehensive firmware analysis. Return a JSON object with exactly these keys:\n\
         {{\n\
           \"architecture_analysis\": {{\n\
             \"cpu_core\": \"<e.g. MIPS 4KEc>\",\n\
             \"endianness\": \"big|little\",\n\
             \"expected_kernel_range\": \"<e.g. 2.6.x - 5.x>\",\n\
             \"toolchain\": \"<e.g. mips-openwrt-linux-musl>\"\n\
           }},\n\
           \"bootloader_profile\": {{\n\
             \"type\": \"{boot}\",\n\
             \"recovery_method\": \"<e.g. TFTP failsafe, JTAG>\",\n\
             \"flash_layout_hint\": \"<partition structure>\",\n\
             \"boot_args_format\": \"<example boot args>\"\n\
           }},\n\
           \"radio_calibration\": {{\n\
             \"partition_name\": \"<e.g. ART, NVRAM>\",\n\
             \"offset_hint\": \"<e.g. 0x3f0000>\",\n\
             \"format\": \"<e.g. ART/EEPROM/NVRAM>\",\n\
             \"critical_data\": [\"MAC address\", \"Board ID\", \"RF calibration\"],\n\
             \"preservation_strategy\": \"<exact steps to extract and reinsert>\"\n\
           }},\n\
           \"capabilities\": {{\n\
             \"wireless_bands\": [\"2.4GHz\"],\n\
             \"switch_ports\": 0,\n\
             \"usb_ports\": 0,\n\
             \"gpio_count\": 0,\n\
             \"serial_console\": true\n\
           }},\n\
           \"openwrt_assessment\": {{\n\
             \"target\": \"<e.g. ath79/generic>\",\n\
             \"closest_device\": \"<device name if known>\",\n\
             \"missing_bsp_components\": [\"<component>\"],\n\
             \"estimated_effort\": \"low|medium|high\"\n\
           }},\n\
           \"risks\": [\"<risk description>\"]\n\
         }}\n\
         Return ONLY the JSON object. No explanation.",
        session_name = session.session_name,
        chipset      = session.chipset,
        arch         = session.architecture,
        flash        = session.flash_size_mb.map(|f| f.to_string()).unwrap_or_else(|| "unknown".to_string()),
        ram          = session.ram_size_mb.map(|r| r.to_string()).unwrap_or_else(|| "unknown".to_string()),
        boot         = session.bootloader_type,
        iface        = session.interface_type,
        conn         = session.connection_string,
        schema       = schema_text,
    );

    let raw = call_ollama(&endpoint, &model_name, &prompt, 2048).await?;
    let report = parse_llm_json(&raw);
    let report_json = serde_json::to_string(&report).unwrap_or_default();

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE firmware_sessions SET analysis_report=?, status='analyzed', updated_at=? WHERE id=?"
    )
    .bind(&report_json).bind(&now).bind(&session_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&updated))
}

// ── 42C: synthesize_firmware_plan ─────────────────────────────────────────────

#[tauri::command]
pub async fn synthesize_firmware_plan(
    state: tauri::State<'_, AppState>,
    session_id: String,
    model_id: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{session_id}' not found"))?;
    let session = map_session(&row);

    if session.analysis_report.is_none() {
        return Err("Run firmware analysis (42B) before synthesizing a plan".to_string());
    }

    let analysis_str = session.analysis_report.as_ref()
        .map(|v| serde_json::to_string_pretty(v).unwrap_or_default())
        .unwrap_or_default();

    let (endpoint, model_name) = resolve_model(pool, &model_id).await?;

    let prompt = format!(
        "You are an embedded Linux firmware developer generating a revival build plan.\n\n\
         SESSION: {session_name}\n\
         DEVICE:\n\
         - Chipset: {chipset} | Architecture: {arch}\n\
         - Flash: {flash} MB | RAM: {ram} MB\n\
         - Bootloader: {boot} | Interface: {iface}\n\n\
         ANALYSIS REPORT:\n{analysis}\n\n\
         Generate a complete firmware revival plan as a JSON object with exactly these keys:\n\
         {{\n\
           \"kernel_config\": {{\n\
             \"CONFIG_MIPS\": \"y\",\n\
             \"CONFIG_ATH79\": \"y\",\n\
             \"<key>\": \"<value>\"\n\
           }},\n\
           \"device_tree_notes\": \"<DTS nodes required: clocks, MTD, network, GPIO, flash>\",\n\
           \"partition_map\": [\n\
             {{\"name\": \"u-boot\", \"offset\": \"0x000000\", \"size\": \"0x040000\", \"type\": \"bootloader\"}},\n\
             {{\"name\": \"firmware\", \"offset\": \"0x040000\", \"size\": \"0x3b0000\", \"type\": \"firmware\"}},\n\
             {{\"name\": \"ART\", \"offset\": \"0x3f0000\", \"size\": \"0x010000\", \"type\": \"calibration\"}}\n\
           ],\n\
           \"bsp_patches\": [\"<patch description>\"],\n\
           \"cal_data_preservation\": [\n\
             \"Step 1: ...\",\n\
             \"Step 2: ...\"\n\
           ],\n\
           \"build_commands\": [\n\
             \"git clone https://github.com/openwrt/openwrt.git\",\n\
             \"cd openwrt && ./scripts/feeds update -a\",\n\
             \"make menuconfig\",\n\
             \"make -j$(nproc)\"\n\
           ],\n\
           \"flash_procedure\": {{\n\
             \"{iface}\": [\n\
               \"Step 1: ...\",\n\
               \"Step 2: ...\"\n\
             ]\n\
           }},\n\
           \"verification_tests\": [\n\
             \"ping <gateway>\",\n\
             \"iw dev wlan0 scan | grep SSID\"\n\
           ],\n\
           \"security_notes\": \"<WPA3, nftables, ASLR, stack-protector settings>\"\n\
         }}\n\n\
         SECURITY REQUIREMENTS:\n\
         - Preserve original MAC addresses and radio calibration data exactly\n\
         - No hardcoded credentials in configs\n\
         - WPA3-capable wireless\n\
         - nftables firewall (not iptables)\n\
         - Enable kernel stack protector and ASLR\n\n\
         Return ONLY the JSON object. No explanation.",
        session_name = session.session_name,
        chipset      = session.chipset,
        arch         = session.architecture,
        flash        = session.flash_size_mb.map(|f| f.to_string()).unwrap_or_else(|| "?".to_string()),
        ram          = session.ram_size_mb.map(|r| r.to_string()).unwrap_or_else(|| "?".to_string()),
        boot         = session.bootloader_type,
        iface        = session.interface_type,
        analysis     = &analysis_str[..analysis_str.len().min(3000)],
    );

    let raw = call_ollama(&endpoint, &model_name, &prompt, 4096).await?;
    let plan = parse_llm_json(&raw);
    let plan_json = serde_json::to_string(&plan).unwrap_or_default();

    // Build a human-readable flash script from the plan
    let script = build_flash_script(&plan, &session);

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE firmware_sessions SET firmware_plan=?, build_script=?, status='planned', updated_at=? WHERE id=?"
    )
    .bind(&plan_json).bind(&script).bind(&now).bind(&session_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&updated))
}

/// Render a human-readable shell script from the firmware plan JSON.
fn build_flash_script(plan: &serde_json::Value, session: &FirmwareRevivalSession) -> String {
    let mut script = format!(
        "#!/bin/sh\n# More AI Firmware Revival Script\n# Session: {}\n# Chipset: {} | Arch: {}\n# Interface: {} | Connection: {}\n\n",
        session.session_name, session.chipset, session.architecture,
        session.interface_type, session.connection_string
    );

    // Cal data preservation
    if let Some(steps) = plan.get("cal_data_preservation").and_then(|v| v.as_array()) {
        script.push_str("## STEP 1: Radio Calibration Data Preservation\n");
        for (i, s) in steps.iter().enumerate() {
            let step = s.as_str().unwrap_or_default();
            script.push_str(&format!("# {}: {step}\n", i + 1));
        }
        script.push('\n');
    }

    // Build commands
    if let Some(cmds) = plan.get("build_commands").and_then(|v| v.as_array()) {
        script.push_str("## STEP 2: Build Firmware\n");
        for cmd in cmds {
            script.push_str(&format!("{}\n", cmd.as_str().unwrap_or_default()));
        }
        script.push('\n');
    }

    // Flash procedure for the session's interface type
    if let Some(flash_map) = plan.get("flash_procedure").and_then(|v| v.as_object()) {
        script.push_str(&format!("## STEP 3: Flash via {} ({})\n", session.interface_type, session.connection_string));
        let iface_steps = flash_map.get(&session.interface_type)
            .or_else(|| flash_map.values().next());
        if let Some(steps) = iface_steps.and_then(|v| v.as_array()) {
            for (i, s) in steps.iter().enumerate() {
                let step = s.as_str().unwrap_or_default();
                script.push_str(&format!("# {}: {step}\n", i + 1));
            }
        }
        script.push('\n');
    }

    // Verification
    if let Some(tests) = plan.get("verification_tests").and_then(|v| v.as_array()) {
        script.push_str("## STEP 4: Verify Boot\n");
        for t in tests {
            script.push_str(&format!("{}\n", t.as_str().unwrap_or_default()));
        }
        script.push('\n');
    }

    script
}

// ── Phase 34 adversary review of firmware plan ────────────────────────────────

#[tauri::command]
pub async fn run_firmware_adversary_review(
    state: tauri::State<'_, AppState>,
    session_id: String,
    model_id: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{session_id}' not found"))?;
    let session = map_session(&row);

    if session.firmware_plan.is_none() {
        return Err("Synthesize a firmware plan (42C) before running adversary review".to_string());
    }

    let plan_str = session.firmware_plan.as_ref()
        .map(|v| serde_json::to_string_pretty(v).unwrap_or_default())
        .unwrap_or_default();

    let (endpoint, model_name) = resolve_model(pool, &model_id).await?;

    let prompt = format!(
        "You are a firmware security analyst performing an adversary review.\n\n\
         DEVICE: {} | Chipset: {} | Architecture: {}\n\n\
         FIRMWARE PLAN:\n{}\n\n\
         Review this plan for:\n\
         1. Security regressions vs modern embedded Linux (missing ASLR, stack-protector, etc.)\n\
         2. Known CVEs in specified kernel config options\n\
         3. Unsafe flash procedures that could brick the device or corrupt radio calibration\n\
         4. Missing security hardening options\n\
         5. Credential or key handling issues\n\
         6. Radio power limit compliance risks\n\
         7. MTD partition map errors that could overwrite bootloader or cal data\n\n\
         Return ONLY this JSON:\n\
         {{\n\
           \"verdict\": \"PASS\"|\"WARN\"|\"FAIL\",\n\
           \"issues\": [\"<specific issue description>\"],\n\
           \"recommendations\": [\"<specific recommendation>\"]\n\
         }}\n\
         PASS = safe to proceed. WARN = human must review issues. FAIL = plan must be revised.",
        session.session_name, session.chipset, session.architecture,
        &plan_str[..plan_str.len().min(3500)],
    );

    let raw = call_ollama(&endpoint, &model_name, &prompt, 1024).await?;
    let report = parse_llm_json(&raw);
    let verdict = report.get("verdict").and_then(|v| v.as_str())
        .unwrap_or("WARN").to_string();
    let report_json = serde_json::to_string(&report).unwrap_or_default();

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE firmware_sessions SET adversary_verdict=?, adversary_report=?, status='reviewed', updated_at=? WHERE id=?"
    )
    .bind(&verdict).bind(&report_json).bind(&now).bind(&session_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&updated))
}

// ── Phase 20B approval + Phase 37 audit chain ─────────────────────────────────

#[tauri::command]
pub async fn approve_firmware_plan(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{session_id}' not found"))?;
    let session = map_session(&row);

    if session.firmware_plan.is_none() {
        return Err("Cannot approve: no firmware plan exists".to_string());
    }
    if session.adversary_verdict.as_deref() == Some("FAIL") {
        return Err("Cannot approve: adversary review returned FAIL — plan must be revised".to_string());
    }

    // SHA-256 of the firmware plan for audit chain
    use sha2::{Digest, Sha256};
    let plan_bytes = session.firmware_plan.as_ref()
        .map(|v| v.to_string()).unwrap_or_default();
    let plan_hash = hex::encode(Sha256::digest(plan_bytes.as_bytes()));

    // Fetch current chain head
    let head_row = sqlx::query(
        "SELECT id, entry_hash FROM audit_entries ORDER BY sequence_number DESC LIMIT 1"
    )
    .fetch_optional(pool).await
    .map_err(|e| e.to_string())?;

    let (prev_id, prev_hash): (String, String) = head_row.as_ref()
        .map(|r| (r.get("id"), r.get("entry_hash")))
        .unwrap_or_default();

    let audit_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let seq: i64 = sqlx::query(
        "SELECT COALESCE(MAX(sequence_number), 0) + 1 FROM audit_entries"
    )
    .fetch_one(pool).await
    .map(|r| r.get::<i64, _>(0))
    .unwrap_or(1);

    let entry_hash = hex::encode(Sha256::digest(
        format!("{prev_hash}{plan_hash}firmware_plan_approval{now}").as_bytes()
    ));

    sqlx::query(
        "INSERT INTO audit_entries
            (id, sequence_number, action_type, actor, subject_id, subject_type,
             payload_hash, entry_hash, prev_entry_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)"
    )
    .bind(&audit_id).bind(seq)
    .bind("firmware_plan_approved").bind("human")
    .bind(&session_id).bind("firmware_session")
    .bind(&plan_hash).bind(&entry_hash)
    .bind(if prev_id.is_empty() { None } else { Some(&prev_id) })
    .bind(&now)
    .execute(pool).await
    .map_err(|e| format!("Audit insert: {e}"))?;

    sqlx::query(
        "UPDATE firmware_sessions SET human_approved=1, approved_at=?, audit_entry_id=?, status='approved', updated_at=? WHERE id=?"
    )
    .bind(&now).bind(&audit_id).bind(&now).bind(&session_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&updated))
}

// ── 42D: generate_flash_script ────────────────────────────────────────────────

#[tauri::command]
pub async fn generate_flash_script(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_optional(pool).await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Session '{session_id}' not found"))?;
    let session = map_session(&row);

    if !session.human_approved {
        return Err("Flash script requires human approval (Phase 20B) first".to_string());
    }

    // Return cached build_script if present, otherwise rebuild from plan
    if let Some(script) = &session.build_script {
        if !script.is_empty() {
            return Ok(script.clone());
        }
    }

    let script = session.firmware_plan
        .as_ref()
        .map(|p| build_flash_script(p, &session))
        .unwrap_or_else(|| "# No firmware plan available".to_string());

    // Cache it
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query("UPDATE firmware_sessions SET build_script=?, updated_at=? WHERE id=?")
        .bind(&script).bind(&now).bind(&session_id)
        .execute(pool).await;

    Ok(script)
}

// ── update_session_status (for flash/verify lifecycle) ───────────────────────

#[tauri::command]
pub async fn update_revival_status(
    state: tauri::State<'_, AppState>,
    session_id: String,
    status: String,
) -> Result<FirmwareRevivalSession, String> {
    let pool = &*state.pool;
    let allowed = ["building", "flashed", "verified", "failed"];
    if !allowed.contains(&status.as_str()) {
        return Err(format!("Invalid status '{status}' — allowed: {}", allowed.join(", ")));
    }
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE firmware_sessions SET status=?, updated_at=? WHERE id=?")
        .bind(&status).bind(&now).bind(&session_id)
        .execute(pool).await
        .map_err(|e| e.to_string())?;
    let updated = sqlx::query("SELECT * FROM firmware_sessions WHERE id = ?")
        .bind(&session_id).fetch_one(pool).await
        .map_err(|e| e.to_string())?;
    Ok(map_session(&updated))
}
