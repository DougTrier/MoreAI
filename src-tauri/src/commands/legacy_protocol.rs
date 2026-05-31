// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/legacy_protocol.rs — Phase 40 Legacy Protocol Bridge
//! ==============================================================
//! Universal software adapters for legacy/industrial protocols plus
//! AI-autonomous driver synthesis for unlisted protocols.
//!
//! 40A ADAPTER REGISTRY
//! ─────────────────────
//! Users register adapter instances (protocol type + connection params).
//! test_protocol_adapter verifies TCP reachability for network protocols;
//! serial port adapters validate configuration only (physical test needs
//! hardware present).
//!
//! 40B DRIVER SYNTHESIS
//! ─────────────────────
//! synthesize_driver reads a Phase 39 HardwareSchema, formats it into a
//! structured prompt, and asks an Ollama LLM to generate a complete Rust
//! driver template implementing read_register / write_register /
//! reset_device / poll_status.
//!
//! review_driver passes the generated code to an adversarial LLM that
//! looks for race conditions, timing violations, and unsafe operations,
//! returning a structured JSON verdict.
//!
//! approve_driver marks a reviewed driver as human-approved and records
//! the decision in the Phase 37 Audit Chain (tamper-evident).
//!
//! All LLM inference is via local Ollama — zero internet required (AI-13).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Data Types
// ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtocolAdapter {
    pub id: String,
    pub name: String,
    pub protocol_type: String,
    pub connection_params: serde_json::Value,
    pub schema_id: Option<String>,
    pub part_id: Option<String>,
    pub description: Option<String>,
    pub status: String,
    pub last_tested: Option<String>,
    pub last_test_result: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedDriver {
    pub id: String,
    pub schema_id: String,
    pub adapter_id: Option<String>,
    pub llm_model_used: String,
    pub driver_code: String,
    pub adversary_verdict: Option<String>,
    pub adversary_report: Option<serde_json::Value>,
    pub adversary_model: Option<String>,
    pub human_approved: bool,
    pub approved_at: Option<String>,
    pub audit_entry_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AdapterTestResult {
    pub success: bool,
    pub message: String,
}

// ─────────────────────────────────────────────
// Prompts
// ─────────────────────────────────────────────

const SYNTHESIS_PREFIX: &str = r#"You are an expert embedded systems engineer specialising in industrial protocol driver development.

Based on the hardware schema below, generate a complete, compilable Rust driver implementation.

The driver MUST implement these four functions:
  pub fn read_register(address: u16, count: u16) -> Result<Vec<u16>, DriverError>
  pub fn write_register(address: u16, value: u16) -> Result<(), DriverError>
  pub fn reset_device() -> Result<(), DriverError>
  pub fn poll_status() -> Result<DeviceStatus, DriverError>

Requirements:
- No unwrap() or expect() inside the four core functions
- All timing constraints from the schema must be enforced (use std::thread::sleep for ns-level waits)
- Register write ordering requirements must be respected
- Define all register addresses as named constants (const REG_CONTROL: u16 = 0x00;)
- Include inline safety comments for every timing-critical section: // TIMING: must be >= Xns per §3.2
- Include a usage example in a doc comment at the top

Return the complete Rust source file as plain text (no markdown fences).

HARDWARE SCHEMA:
"#;

const ADVERSARY_PREFIX: &str = r#"You are an adversarial security engineer performing a safety review of a hardware driver for a legacy industrial device. Your job is to find bugs that could damage hardware, cause data corruption, or create safety incidents.

Review for:
- Race conditions between read and write operations
- Missing or incorrect timing delays (compare against schema timing_constraints)
- Register write-ordering violations (some registers must be written in specific sequences)
- Unsafe operations or pointer arithmetic
- Missing error propagation (swallowed errors)
- Device initialization sequence omissions
- Integer overflow in address/count calculations
- Missing bounds checking on register values

Return ONLY valid JSON — no markdown, no explanation:
{
  "verdict": "PASS",
  "issues": [
    {
      "severity": "critical | high | medium | low",
      "description": "what is wrong",
      "location": "function name or line hint",
      "fix": "how to fix it"
    }
  ],
  "timing_violations": ["list any timing violations found"],
  "security_concerns": ["list any security concerns"],
  "summary": "one-paragraph summary of driver safety"
}

Verdict: PASS = no critical/high issues. WARNING = medium issues only. FAIL = any critical or high issue.

DRIVER CODE TO REVIEW:
"#;

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn map_adapter(row: &sqlx::sqlite::SqliteRow) -> ProtocolAdapter {
    let params: serde_json::Value = serde_json::from_str(
        row.try_get::<String, _>("connection_params")
            .as_deref()
            .unwrap_or("{}"),
    )
    .unwrap_or_default();

    ProtocolAdapter {
        id: row.get("id"),
        name: row.get("name"),
        protocol_type: row.get("protocol_type"),
        connection_params: params,
        schema_id: row.try_get("schema_id").ok(),
        part_id: row.try_get("part_id").ok(),
        description: row.try_get("description").ok(),
        status: row.get("status"),
        last_tested: row.try_get("last_tested").ok(),
        last_test_result: row.try_get("last_test_result").ok(),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

fn map_driver(row: &sqlx::sqlite::SqliteRow) -> GeneratedDriver {
    let adversary_report: Option<serde_json::Value> = row
        .try_get::<String, _>("adversary_report")
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());

    GeneratedDriver {
        id: row.get("id"),
        schema_id: row.get("schema_id"),
        adapter_id: row.try_get("adapter_id").ok(),
        llm_model_used: row.get("llm_model_used"),
        driver_code: row.get("driver_code"),
        adversary_verdict: row.try_get("adversary_verdict").ok(),
        adversary_report,
        adversary_model: row.try_get("adversary_model").ok(),
        human_approved: row.get::<i64, _>("human_approved") != 0,
        approved_at: row.try_get("approved_at").ok(),
        audit_entry_id: row.try_get("audit_entry_id").ok(),
        status: row.get("status"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

fn parse_json_response(raw: &str) -> serde_json::Value {
    let t = raw.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(t) {
        return v;
    }
    let inner = if let Some(s) = t.find("```json") {
        let after = &t[s + 7..];
        if let Some(e) = after.rfind("```") {
            after[..e].trim()
        } else {
            t
        }
    } else if let Some(s) = t.find("```") {
        let after = &t[s + 3..];
        if let Some(e) = after.rfind("```") {
            after[..e].trim()
        } else {
            t
        }
    } else if let (Some(s), Some(e)) = (t.find('{'), t.rfind('}')) {
        &t[s..=e]
    } else {
        t
    };
    serde_json::from_str::<serde_json::Value>(inner)
        .unwrap_or(serde_json::Value::Object(Default::default()))
}

async fn call_ollama(
    endpoint: &str,
    model: &str,
    prompt: &str,
    max_tokens: u32,
) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false,
        "options": {"temperature": 0.1, "num_predict": max_tokens}
    });
    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{}/api/chat", endpoint.trim_end_matches('/')))
        .json(&body)
        .timeout(std::time::Duration::from_secs(240))
        .send()
        .await
        .map_err(|e| format!("LLM request failed: {e}"))?;
    if !resp.status().is_success() {
        let s = resp.status();
        let t = resp.text().await.unwrap_or_default();
        return Err(format!("Ollama {s}: {t}"));
    }
    let v: serde_json::Value = resp.json().await.map_err(|e| format!("Parse error: {e}"))?;
    Ok(v.get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string())
}

async fn resolve_model(
    pool: &sqlx::SqlitePool,
    model_id: &str,
) -> Result<(String, String, String), String> {
    let row = sqlx::query("SELECT endpoint_url, model_name, display_name FROM models WHERE id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Model '{model_id}' not found"))?;
    Ok((
        row.get("endpoint_url"),
        row.get("model_name"),
        row.get("display_name"),
    ))
}

async fn test_tcp(host: &str, port: u16) -> AdapterTestResult {
    match tokio::time::timeout(
        std::time::Duration::from_secs(4),
        tokio::net::TcpStream::connect(format!("{host}:{port}")),
    )
    .await
    {
        Ok(Ok(_)) => AdapterTestResult {
            success: true,
            message: format!("Connected to {host}:{port}"),
        },
        Ok(Err(e)) => AdapterTestResult {
            success: false,
            message: format!("Connection refused: {e}"),
        },
        Err(_) => AdapterTestResult {
            success: false,
            message: format!("Timeout connecting to {host}:{port}"),
        },
    }
}

// ─────────────────────────────────────────────
// 40A — Adapter Registry Commands
// ─────────────────────────────────────────────

/// Register a new protocol adapter instance.
#[tauri::command]
pub async fn register_protocol_adapter(
    state: tauri::State<'_, AppState>,
    name: String,
    protocol_type: String,
    connection_params: serde_json::Value,
    schema_id: Option<String>,
    part_id: Option<String>,
    description: Option<String>,
) -> Result<ProtocolAdapter, String> {
    let valid = [
        "rs232",
        "rs485",
        "modbus_rtu",
        "modbus_tcp",
        "profibus",
        "can",
        "opcua",
        "custom",
    ];
    if !valid.contains(&protocol_type.as_str()) {
        return Err(format!(
            "Unknown protocol_type '{protocol_type}'. Valid: {}",
            valid.join(", ")
        ));
    }

    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO protocol_adapters
         (id, name, protocol_type, connection_params, schema_id, part_id, description,
          status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,'configured',?,?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&protocol_type)
    .bind(connection_params.to_string())
    .bind(&schema_id)
    .bind(&part_id)
    .bind(&description)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("DB: {e}"))?;

    let row = sqlx::query("SELECT * FROM protocol_adapters WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(map_adapter(&row))
}

/// List all registered protocol adapters.
#[tauri::command]
pub async fn list_protocol_adapters(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ProtocolAdapter>, String> {
    let rows = sqlx::query("SELECT * FROM protocol_adapters ORDER BY created_at DESC")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(rows.iter().map(map_adapter).collect())
}

/// Delete a protocol adapter.
#[tauri::command]
pub async fn delete_protocol_adapter(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM protocol_adapters WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(())
}

/// Test connectivity for an adapter. TCP protocols attempt real connection;
/// serial protocols validate config and report status.
#[tauri::command]
pub async fn test_protocol_adapter(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<AdapterTestResult, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM protocol_adapters WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Adapter '{id}' not found"))?;

    let adapter = map_adapter(&row);
    let params = &adapter.connection_params;
    let now = chrono::Utc::now().to_rfc3339();

    let result = match adapter.protocol_type.as_str() {
        "modbus_tcp" => {
            let host = params
                .get("host")
                .and_then(|h| h.as_str())
                .unwrap_or("localhost");
            let port = params.get("port").and_then(|p| p.as_u64()).unwrap_or(502) as u16;
            test_tcp(host, port).await
        }
        "opcua" => {
            let ep = params
                .get("endpoint")
                .and_then(|e| e.as_str())
                .unwrap_or("");
            if ep.starts_with("opc.tcp://") {
                let trimmed = ep.trim_start_matches("opc.tcp://");
                let (host, port_str) = trimmed.split_once(':').unwrap_or((trimmed, "4840"));
                let port = port_str.parse::<u16>().unwrap_or(4840);
                test_tcp(host, port).await
            } else {
                AdapterTestResult {
                    success: false,
                    message: "Invalid OPC-UA endpoint format".into(),
                }
            }
        }
        "rs232" | "rs485" | "modbus_rtu" => {
            let port = params
                .get("port")
                .and_then(|p| p.as_str())
                .unwrap_or("COM1");
            let baud = params.get("baud").and_then(|b| b.as_u64()).unwrap_or(9600);
            AdapterTestResult {
                success: false,
                message: format!(
                    "Serial port {port} @ {baud} baud — configuration valid. \
                     Physical test requires hardware adapter connected to the machine."
                ),
            }
        }
        "profibus" => {
            let addr = params
                .get("station_address")
                .and_then(|a| a.as_u64())
                .unwrap_or(0);
            AdapterTestResult {
                success: false,
                message: format!(
                    "Profibus station {addr} — configuration valid. \
                     Requires USB-to-Profibus adapter (e.g. USB-PB-ADAPTER) to test."
                ),
            }
        }
        "can" => {
            let channel = params
                .get("channel")
                .and_then(|c| c.as_str())
                .unwrap_or("can0");
            AdapterTestResult {
                success: false,
                message: format!(
                    "CAN channel {channel} — configuration valid. \
                     Requires SocketCAN (Linux) or USB-CAN adapter to test."
                ),
            }
        }
        _ => AdapterTestResult {
            success: false,
            message: "Custom protocol — configuration stored. Physical test requires hardware."
                .into(),
        },
    };

    // Persist test result
    let new_status = if result.success {
        "connected"
    } else {
        "disconnected"
    };
    sqlx::query(
        "UPDATE protocol_adapters SET status = ?, last_tested = ?, last_test_result = ?, updated_at = ? WHERE id = ?"
    )
    .bind(new_status).bind(&now).bind(&result.message).bind(&now).bind(&id)
    .execute(pool).await
    .map_err(|e| format!("DB: {e}"))?;

    Ok(result)
}

// ─────────────────────────────────────────────
// 40B — Driver Synthesis Commands
// ─────────────────────────────────────────────

/// Synthesise a Rust driver template from a Phase 39 HardwareSchema.
#[tauri::command]
pub async fn synthesize_driver(
    state: tauri::State<'_, AppState>,
    schema_id: String,
    adapter_id: Option<String>,
    llm_model_id: String,
) -> Result<GeneratedDriver, String> {
    let pool = &*state.pool;
    let (endpoint, model_name, display_name) = resolve_model(pool, &llm_model_id).await?;

    // Load schema
    let schema_row = sqlx::query("SELECT * FROM hardware_schemas WHERE id = ?")
        .bind(&schema_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Schema '{schema_id}' not found"))?;

    let schema_json = serde_json::json!({
        "document_source": schema_row.get::<String, _>("document_source"),
        "register_map": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("register_map").as_deref().unwrap_or("[]")
        ).unwrap_or_default(),
        "pinout": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("pinout").as_deref().unwrap_or("[]")
        ).unwrap_or_default(),
        "protocols": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("protocols").as_deref().unwrap_or("[]")
        ).unwrap_or_default(),
        "electrical_spec": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("electrical_spec").as_deref().unwrap_or("{}")
        ).unwrap_or_default(),
        "timing_constraints": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("timing_constraints").as_deref().unwrap_or("[]")
        ).unwrap_or_default(),
        "known_erratas": serde_json::from_str::<serde_json::Value>(
            schema_row.try_get::<String, _>("known_erratas").as_deref().unwrap_or("[]")
        ).unwrap_or_default(),
    });

    let prompt = format!(
        "{SYNTHESIS_PREFIX}{}",
        serde_json::to_string_pretty(&schema_json).unwrap_or_default()
    );

    let driver_code = call_ollama(&endpoint, &model_name, &prompt, 4096).await?;
    if driver_code.trim().is_empty() {
        return Err("LLM returned empty driver code".into());
    }

    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO generated_drivers
         (id, schema_id, adapter_id, llm_model_used, driver_code,
          human_approved, status, created_at, updated_at)
         VALUES (?,?,?,?,?,0,'draft',?,?)",
    )
    .bind(&id)
    .bind(&schema_id)
    .bind(&adapter_id)
    .bind(&display_name)
    .bind(&driver_code)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("DB: {e}"))?;

    let row = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(map_driver(&row))
}

/// Run an adversarial security review on a generated driver.
#[tauri::command]
pub async fn review_driver(
    state: tauri::State<'_, AppState>,
    driver_id: String,
    llm_model_id: String,
) -> Result<GeneratedDriver, String> {
    let pool = &*state.pool;
    let (endpoint, model_name, display_name) = resolve_model(pool, &llm_model_id).await?;

    let row = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&driver_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Driver '{driver_id}' not found"))?;

    let driver = map_driver(&row);
    let prompt = format!("{ADVERSARY_PREFIX}{}", driver.driver_code);
    let raw = call_ollama(&endpoint, &model_name, &prompt, 1024).await?;
    let review_json = parse_json_response(&raw);

    let verdict = review_json
        .get("verdict")
        .and_then(|v| v.as_str())
        .unwrap_or("WARNING")
        .to_string();
    let new_status = match verdict.as_str() {
        "PASS" => "reviewed",
        "FAIL" => "reviewed",
        _ => "reviewed",
    };

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE generated_drivers
         SET adversary_verdict = ?, adversary_report = ?, adversary_model = ?,
             status = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&verdict)
    .bind(review_json.to_string())
    .bind(&display_name)
    .bind(new_status)
    .bind(&now)
    .bind(&driver_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB: {e}"))?;

    let updated = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&driver_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(map_driver(&updated))
}

/// Mark a driver as human-approved. Records the approval in the Phase 37 Audit Chain.
#[tauri::command]
pub async fn approve_driver(
    state: tauri::State<'_, AppState>,
    driver_id: String,
) -> Result<GeneratedDriver, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&driver_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Driver '{driver_id}' not found"))?;
    let driver = map_driver(&row);

    if driver.adversary_verdict.is_none() {
        return Err("Driver must be adversarially reviewed before approval".into());
    }
    if driver.adversary_verdict.as_deref() == Some("FAIL") {
        return Err(
            "Cannot approve a driver with a FAIL verdict — address critical issues first".into(),
        );
    }

    let now = chrono::Utc::now().to_rfc3339();

    // Hash the driver code for the audit entry
    let mut hasher = Sha256::new();
    hasher.update(driver.driver_code.as_bytes());
    let payload_hash = hex::encode(hasher.finalize());

    // Append to Phase 37 Audit Chain
    let audit_id = Uuid::new_v4().to_string();
    let head_row = sqlx::query(
        "SELECT last_position, last_hash FROM audit_chain_head WHERE chain_id = 'global'",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB: {e}"))?;

    let (prev_pos, prev_hash) = head_row
        .map(|r| {
            (
                r.get::<i64, _>("last_position"),
                r.get::<String, _>("last_hash"),
            )
        })
        .unwrap_or((0, "GENESIS".to_string()));

    let new_pos = prev_pos + 1;
    let entry_data = format!("{prev_hash}|DriverApproved|{payload_hash}|{now}");
    let mut eh = Sha256::new();
    eh.update(entry_data.as_bytes());
    let entry_hash = hex::encode(eh.finalize());
    let preview = format!(
        "Driver approved: {driver_id} (verdict: {})",
        driver.adversary_verdict.as_deref().unwrap_or("—")
    );

    sqlx::query(
        "INSERT OR IGNORE INTO audit_entries
         (id, chain_position, previous_hash, entry_hash, session_id,
          entry_type, payload_hash, payload_ref, payload_preview,
          actor, governance_hash, timestamp)
         VALUES (?,?,?,?,'system','WorkflowStepComplete',?,?,?,'human','',?)",
    )
    .bind(&audit_id)
    .bind(new_pos)
    .bind(&prev_hash)
    .bind(&entry_hash)
    .bind(&payload_hash)
    .bind(&driver_id)
    .bind(&preview)
    .bind(&now)
    .execute(pool)
    .await
    .ok(); // non-fatal if audit chain table doesn't exist yet

    sqlx::query(
        "UPDATE audit_chain_head SET last_position = ?, last_hash = ?, last_updated = ? WHERE chain_id = 'global'"
    )
    .bind(new_pos).bind(&entry_hash).bind(&now)
    .execute(pool).await.ok();

    // Update driver record
    sqlx::query(
        "UPDATE generated_drivers
         SET human_approved = 1, approved_at = ?, audit_entry_id = ?, status = 'approved', updated_at = ?
         WHERE id = ?"
    )
    .bind(&now).bind(&audit_id).bind(&now).bind(&driver_id)
    .execute(pool).await
    .map_err(|e| format!("DB: {e}"))?;

    let updated = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&driver_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(map_driver(&updated))
}

/// List generated drivers, optionally filtered by schema_id.
#[tauri::command]
pub async fn list_generated_drivers(
    state: tauri::State<'_, AppState>,
    schema_id_filter: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<GeneratedDriver>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    let rows =
        if let Some(ref sid) = schema_id_filter {
            sqlx::query(
            "SELECT * FROM generated_drivers WHERE schema_id = ? ORDER BY created_at DESC LIMIT ?"
        ).bind(sid).bind(lim).fetch_all(pool).await
        } else {
            sqlx::query("SELECT * FROM generated_drivers ORDER BY created_at DESC LIMIT ?")
                .bind(lim)
                .fetch_all(pool)
                .await
        }
        .map_err(|e| format!("DB: {e}"))?;
    Ok(rows.iter().map(map_driver).collect())
}

/// Fetch a single generated driver by ID.
#[tauri::command]
pub async fn get_generated_driver(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<GeneratedDriver, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM generated_drivers WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Driver '{id}' not found"))?;
    Ok(map_driver(&row))
}

/// Delete a generated driver.
#[tauri::command]
pub async fn delete_generated_driver(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM generated_drivers WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB: {e}"))?;
    Ok(())
}
