// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! digital_twin.rs — Phase 35: Industrial Digital Twin Mirror
//! ============================================================
//! AAS (Asset Administration Shell / IEC 63278 / IDTA) connector.
//! Connects to local Basyx/Eclipse AAS4J servers (or any IDTA-compliant
//! REST endpoint) and extracts hardware constraints for IDE context injection.
//!
//! Two modes:
//!   Auto mode — fetches from a configured AAS REST server
//!   Manual mode — user manually enters hardware constraints; no server required
//!
//! When an asset is activated, IdeWorkspace calls `get_active_digital_twin` to
//! retrieve a formatted context block injected into the IDE system prompt.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct AasConnection {
    pub id: String,
    pub name: String,
    pub url: String,
    pub auth_type: String,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct HardwareConstraints {
    pub cpu_arch: Option<String>,
    pub ram_kb: Option<i64>,
    pub flash_kb: Option<i64>,
    pub cycle_time_ms: Option<i64>,
    pub safety_category: Option<String>,
    pub communication_protocols: Vec<String>,
    pub capability_set: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AasAsset {
    pub id: String,
    pub connection_id: Option<String>,
    pub aas_id: String,
    pub asset_id: String,
    pub asset_type: String,
    pub display_name: String,
    pub constraints: HardwareConstraints,
    pub active: bool,
    pub last_synced: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct CreateAssetInput {
    pub connection_id: Option<String>,
    pub aas_id: String,
    pub asset_id: String,
    pub asset_type: String,
    pub display_name: String,
    pub cpu_arch: Option<String>,
    pub ram_kb: Option<i64>,
    pub flash_kb: Option<i64>,
    pub cycle_time_ms: Option<i64>,
    pub safety_category: Option<String>,
    pub protocols: Vec<String>,
    pub capability_set: Vec<String>,
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn parse_asset(row: &sqlx::sqlite::SqliteRow) -> AasAsset {
    let protocols_json: String = row.try_get("protocols").unwrap_or_default();
    let capability_json: String = row.try_get("capability_set").unwrap_or_default();
    let protocols: Vec<String> = serde_json::from_str(&protocols_json).unwrap_or_default();
    let capabilities: Vec<String> = serde_json::from_str(&capability_json).unwrap_or_default();
    let active: i64 = row.try_get("active").unwrap_or(0);

    AasAsset {
        id: row.try_get("id").unwrap_or_default(),
        connection_id: row.try_get("connection_id").unwrap_or_default(),
        aas_id: row.try_get("aas_id").unwrap_or_default(),
        asset_id: row.try_get("asset_id").unwrap_or_default(),
        asset_type: row.try_get("asset_type").unwrap_or_default(),
        display_name: row.try_get("display_name").unwrap_or_default(),
        constraints: HardwareConstraints {
            cpu_arch: row.try_get("cpu_arch").unwrap_or_default(),
            ram_kb: row.try_get("ram_kb").unwrap_or_default(),
            flash_kb: row.try_get("flash_kb").unwrap_or_default(),
            cycle_time_ms: row.try_get("cycle_time_ms").unwrap_or_default(),
            safety_category: row.try_get("safety_category").unwrap_or_default(),
            communication_protocols: protocols,
            capability_set: capabilities,
        },
        active: active == 1,
        last_synced: row.try_get("last_synced").unwrap_or_default(),
        created_at: row.try_get("created_at").unwrap_or_default(),
    }
}

/// Build the IDE context injection block for an active asset.
pub fn format_ide_context_block(asset: &AasAsset) -> String {
    let c = &asset.constraints;
    let mut lines: Vec<String> = vec![
        format!("=== DIGITAL TWIN CONTEXT ==="),
        format!(
            "Target Asset: {} ({})",
            asset.display_name, asset.asset_type
        ),
        format!("AAS ID: {}", asset.aas_id),
    ];

    if let Some(cpu) = &c.cpu_arch {
        lines.push(format!("CPU Architecture: {}", cpu));
    }
    if let Some(ram) = c.ram_kb {
        lines.push(format!("RAM: {} KB", ram));
    }
    if let Some(flash) = c.flash_kb {
        lines.push(format!("Flash: {} KB", flash));
    }
    if let Some(cycle) = c.cycle_time_ms {
        lines.push(format!("PLC Scan Cycle Time Budget: {}ms — do not generate code that blocks synchronously for more than {}ms.", cycle, cycle / 2));
    }
    if let Some(safety) = &c.safety_category {
        lines.push(format!("Safety Category: {} — any output affecting safety-rated I/O MUST include explicit interlock logic.", safety));
    }
    if !c.communication_protocols.is_empty() {
        lines.push(format!(
            "Supported Protocols: {}",
            c.communication_protocols.join(", ")
        ));
        lines.push(format!(
            "CONSTRAINT: Only generate networking code using the listed supported protocols."
        ));
    }
    if !c.capability_set.is_empty() {
        lines.push(format!(
            "Asset Capabilities: {}",
            c.capability_set.join(", ")
        ));
    }
    lines.push(format!("=== END DIGITAL TWIN CONTEXT ==="));

    lines.join("\n")
}

// ── AAS Server Fetch ───────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[allow(dead_code)]
struct AasShellResponse {
    id: Option<String>,
    #[serde(rename = "assetInformation")]
    asset_information: Option<serde_json::Value>,
    submodels: Option<Vec<serde_json::Value>>,
}

/// `accept_self_signed` must be explicitly `true` by callers that connect to
/// industrial equipment with self-signed TLS certificates. When `true`, a
/// warning is emitted so the bypass appears in logs/traces. Default is `false`.
async fn fetch_aas_shells(
    url: &str,
    auth_type: &str,
    auth_value: &str,
    accept_self_signed: bool,
) -> Result<Vec<serde_json::Value>, String> {
    if accept_self_signed {
        tracing::warn!(
            url = url,
            "TLS certificate verification disabled for AAS connection — \
             acceptable only for industrial equipment with self-signed certs"
        );
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .danger_accept_invalid_certs(accept_self_signed)
        .build()
        .map_err(|e| e.to_string())?;

    let base = url.trim_end_matches('/');
    let shells_url = format!("{}/shells", base);

    let mut req = client.get(&shells_url);
    if auth_type == "basic" && !auth_value.is_empty() {
        req = req.header("Authorization", format!("Basic {}", auth_value));
    } else if auth_type == "bearer" && !auth_value.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", auth_value));
    }

    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("AAS server returned HTTP {}", resp.status()));
    }

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    // IDTA REST spec: response is { result: [...] } or directly [...]
    let shells = if let Some(arr) = body.as_array() {
        arr.clone()
    } else if let Some(result) = body.get("result").and_then(|v| v.as_array()) {
        result.clone()
    } else {
        Vec::new()
    };

    Ok(shells)
}

fn extract_hardware_constraints(shells: &[serde_json::Value]) -> HardwareConstraints {
    // Best-effort extraction from common AAS submodel patterns.
    // Looks for TechnicalData submodel with common idShort patterns.
    let mut c = HardwareConstraints {
        cpu_arch: None,
        ram_kb: None,
        flash_kb: None,
        cycle_time_ms: None,
        safety_category: None,
        communication_protocols: Vec::new(),
        capability_set: Vec::new(),
    };

    for shell in shells {
        let submodels = shell
            .get("submodels")
            .and_then(|s| s.as_array())
            .cloned()
            .unwrap_or_default();

        for submodel in &submodels {
            let submodel_elements = submodel
                .get("submodelElements")
                .and_then(|e| e.as_array())
                .cloned()
                .unwrap_or_default();

            for elem in &submodel_elements {
                let id_short = elem
                    .get("idShort")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let value = elem.get("value").and_then(|v| v.as_str()).unwrap_or("");

                match id_short.as_str() {
                    "cpuarchitecture" | "cpu_architecture" | "processortype" => {
                        c.cpu_arch = Some(value.to_string());
                    }
                    "ramsize" | "ram_kb" | "memorykb" | "workingmemory" => {
                        if let Ok(n) = value.parse::<i64>() {
                            c.ram_kb = Some(n);
                        }
                    }
                    "flashsize" | "flash_kb" | "storagekb" | "programmemory" => {
                        if let Ok(n) = value.parse::<i64>() {
                            c.flash_kb = Some(n);
                        }
                    }
                    "cycletime" | "cycle_time_ms" | "scancycletime" => {
                        if let Ok(n) = value.parse::<i64>() {
                            c.cycle_time_ms = Some(n);
                        }
                    }
                    "safetycategory" | "safety_category" | "silrating" | "plrating" => {
                        c.safety_category = Some(value.to_string());
                    }
                    "communicationinterfaces" | "protocols" | "communicationprotocols" => {
                        c.communication_protocols = value
                            .split(',')
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                    _ => {}
                }
            }
        }
    }
    c
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn add_aas_connection(
    state: State<'_, AppState>,
    name: String,
    url: String,
    auth_type: String,
    auth_value: String,
) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let valid = ["none", "basic", "bearer"];
    if !valid.contains(&auth_type.as_str()) {
        return Err("auth_type must be none, basic, or bearer".into());
    }

    sqlx::query(
        "INSERT INTO aas_connections (id, name, url, auth_type, auth_value)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&url)
    .bind(&auth_type)
    .bind(&auth_value)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_aas_connections(
    state: State<'_, AppState>,
) -> Result<Vec<AasConnection>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, url, auth_type, enabled, created_at FROM aas_connections ORDER BY created_at"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            let enabled: i64 = r.try_get("enabled").unwrap_or(1);
            AasConnection {
                id: r.try_get("id").unwrap_or_default(),
                name: r.try_get("name").unwrap_or_default(),
                url: r.try_get("url").unwrap_or_default(),
                auth_type: r.try_get("auth_type").unwrap_or_default(),
                enabled: enabled == 1,
                created_at: r.try_get("created_at").unwrap_or_default(),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn remove_aas_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM aas_connections WHERE id = ?")
        .bind(&connection_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM aas_assets WHERE connection_id = ?")
        .bind(&connection_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn test_aas_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<serde_json::Value, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query("SELECT url, auth_type, auth_value FROM aas_connections WHERE id = ?")
        .bind(&connection_id)
        .fetch_one(pool)
        .await
        .map_err(|_| "Connection not found".to_string())?;

    let url: String = row.try_get("url").unwrap_or_default();
    let auth_type: String = row.try_get("auth_type").unwrap_or_default();
    let auth_value: String = row.try_get("auth_value").unwrap_or_default();

    match fetch_aas_shells(&url, &auth_type, &auth_value, true).await {
        Ok(shells) => Ok(serde_json::json!({
            "ok": true,
            "shell_count": shells.len(),
            "message": format!("Connected — {} AAS shells found", shells.len()),
        })),
        Err(e) => Ok(serde_json::json!({
            "ok": false,
            "message": e,
        })),
    }
}

#[tauri::command]
pub async fn sync_aas_assets(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<Vec<AasAsset>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query("SELECT url, auth_type, auth_value FROM aas_connections WHERE id = ?")
        .bind(&connection_id)
        .fetch_one(pool)
        .await
        .map_err(|_| "Connection not found".to_string())?;

    let url: String = row.try_get("url").unwrap_or_default();
    let auth_type: String = row.try_get("auth_type").unwrap_or_default();
    let auth_value: String = row.try_get("auth_value").unwrap_or_default();

    let shells = fetch_aas_shells(&url, &auth_type, &auth_value, true).await?;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut result: Vec<AasAsset> = Vec::new();

    for shell in &shells {
        let aas_id = shell
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string();
        let asset_id = shell
            .get("assetInformation")
            .and_then(|ai| ai.get("globalAssetId"))
            .and_then(|v| v.as_str())
            .unwrap_or(&aas_id)
            .to_string();
        let display_name = shell
            .get("displayName")
            .and_then(|dn| dn.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or(&aas_id)
            .to_string();
        let asset_type = shell
            .get("assetInformation")
            .and_then(|ai| ai.get("assetKind"))
            .and_then(|v| v.as_str())
            .unwrap_or("Instance")
            .to_string();

        let c = extract_hardware_constraints(std::slice::from_ref(shell));
        let protocols_json = serde_json::to_string(&c.communication_protocols).unwrap_or_default();
        let caps_json = serde_json::to_string(&c.capability_set).unwrap_or_default();
        let submodels_json = shell
            .get("submodels")
            .map(|s| s.to_string())
            .unwrap_or_else(|| "[]".into());

        // Upsert by (connection_id, aas_id)
        let existing: Option<String> =
            sqlx::query("SELECT id FROM aas_assets WHERE connection_id = ? AND aas_id = ?")
                .bind(&connection_id)
                .bind(&aas_id)
                .fetch_optional(pool)
                .await
                .map_err(|e| e.to_string())?
                .map(|r| r.try_get("id").unwrap_or_default());

        let asset_db_id = if let Some(existing_id) = existing {
            sqlx::query(
                "UPDATE aas_assets SET display_name=?, asset_type=?, cpu_arch=?, ram_kb=?, flash_kb=?,
                 cycle_time_ms=?, safety_category=?, protocols=?, capability_set=?, submodels_json=?, last_synced=?
                 WHERE id=?"
            )
            .bind(&display_name).bind(&asset_type)
            .bind(&c.cpu_arch).bind(c.ram_kb).bind(c.flash_kb).bind(c.cycle_time_ms).bind(&c.safety_category)
            .bind(&protocols_json).bind(&caps_json).bind(&submodels_json).bind(&now)
            .bind(&existing_id)
            .execute(pool).await.map_err(|e| e.to_string())?;
            existing_id
        } else {
            let new_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO aas_assets (id, connection_id, aas_id, asset_id, display_name, asset_type,
                 cpu_arch, ram_kb, flash_kb, cycle_time_ms, safety_category, protocols, capability_set, submodels_json, last_synced)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
            )
            .bind(&new_id).bind(&connection_id).bind(&aas_id).bind(&asset_id)
            .bind(&display_name).bind(&asset_type)
            .bind(&c.cpu_arch).bind(c.ram_kb).bind(c.flash_kb).bind(c.cycle_time_ms).bind(&c.safety_category)
            .bind(&protocols_json).bind(&caps_json).bind(&submodels_json).bind(&now)
            .execute(pool).await.map_err(|e| e.to_string())?;
            new_id
        };

        result.push(AasAsset {
            id: asset_db_id,
            connection_id: Some(connection_id.clone()),
            aas_id,
            asset_id,
            display_name,
            asset_type,
            constraints: c,
            active: false,
            last_synced: Some(now.clone()),
            created_at: now.clone(),
        });
    }

    Ok(result)
}

#[tauri::command]
pub async fn create_manual_asset(
    state: State<'_, AppState>,
    input: CreateAssetInput,
) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let protocols_json = serde_json::to_string(&input.protocols).unwrap_or_default();
    let caps_json = serde_json::to_string(&input.capability_set).unwrap_or_default();

    sqlx::query(
        "INSERT INTO aas_assets (id, connection_id, aas_id, asset_id, display_name, asset_type,
         cpu_arch, ram_kb, flash_kb, cycle_time_ms, safety_category, protocols, capability_set, submodels_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'{}')"
    )
    .bind(&id).bind(&input.connection_id).bind(&input.aas_id).bind(&input.asset_id)
    .bind(&input.display_name).bind(&input.asset_type)
    .bind(&input.cpu_arch).bind(input.ram_kb).bind(input.flash_kb).bind(input.cycle_time_ms).bind(&input.safety_category)
    .bind(&protocols_json).bind(&caps_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_aas_assets(state: State<'_, AppState>) -> Result<Vec<AasAsset>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, connection_id, aas_id, asset_id, display_name, asset_type,
         cpu_arch, ram_kb, flash_kb, cycle_time_ms, safety_category, protocols, capability_set, active, last_synced, created_at
         FROM aas_assets ORDER BY created_at DESC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.iter().map(|r| parse_asset(r)).collect())
}

#[tauri::command]
pub async fn activate_digital_twin(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    // Deactivate all, then activate the selected one
    sqlx::query("UPDATE aas_assets SET active = 0")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("UPDATE aas_assets SET active = 1 WHERE id = ?")
        .bind(&asset_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn deactivate_digital_twin(state: State<'_, AppState>) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    sqlx::query("UPDATE aas_assets SET active = 0")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_active_digital_twin(
    state: State<'_, AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, connection_id, aas_id, asset_id, display_name, asset_type,
         cpu_arch, ram_kb, flash_kb, cycle_time_ms, safety_category, protocols, capability_set, active, last_synced, created_at
         FROM aas_assets WHERE active = 1 LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let Some(r) = row else {
        return Ok(None);
    };
    let asset = parse_asset(&r);
    let context_block = format_ide_context_block(&asset);

    Ok(Some(serde_json::json!({
        "asset": asset,
        "ide_context_block": context_block,
    })))
}

#[tauri::command]
pub async fn delete_aas_asset(state: State<'_, AppState>, asset_id: String) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM aas_assets WHERE id = ?")
        .bind(&asset_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
