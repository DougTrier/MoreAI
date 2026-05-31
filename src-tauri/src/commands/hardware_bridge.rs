// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/hardware_bridge.rs — Phase 41 Universal Hardware Bridge
//! =================================================================
//! 41A: Background USB/PnP monitor (PowerShell WMI polling, 10 s interval)
//!      emits hardware:connected / hardware:disconnected Tauri events.
//! 41B: Capability profile builder — VID/PID known profiles + USB class map.
//! 41C: Guided app synthesis — LLM-generated Rust driver per template.
//! 41D: Device Protocol Sandbox — static analysis before approval.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::Emitter;
use uuid::Uuid;

// ── Prevent the background monitor from starting twice ───────────────────────

static MONITOR_STARTED: std::sync::OnceLock<()> = std::sync::OnceLock::new();

// ── Data structures ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedDevice {
    pub id: String,
    pub friendly_name: String,
    pub vid: Option<String>,
    pub pid: Option<String>,
    pub class_guid: String,
    pub class_name: String,
    pub manufacturer: String,
    pub driver: String,
    pub connection: String,
    pub status: String,
    pub profile_id: Option<String>,
    pub first_seen: String,
    pub last_seen: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceCapabilityProfile {
    pub id: String,
    pub device_id: String,
    pub friendly_name: String,
    pub manufacturer: String,
    pub capabilities: Vec<String>,
    pub prerequisites: Vec<String>,
    pub met_prereqs: Vec<bool>,
    pub confidence: f32,
    pub source: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynthesizedApp {
    pub id: String,
    pub device_id: String,
    pub template_name: String,
    pub generated_code: String,
    pub llm_model_used: String,
    pub sandbox_verdict: Option<String>,
    pub sandbox_report: Option<serde_json::Value>,
    pub adversary_verdict: Option<String>,
    pub adversary_report: Option<serde_json::Value>,
    pub human_approved: bool,
    pub approved_at: Option<String>,
    pub audit_entry_id: Option<String>,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynthesisTemplate {
    pub name: String,
    pub label: String,
    pub description: String,
}

/// Raw JSON shape returned by PowerShell ConvertTo-Json for Win32_PnPEntity
#[derive(Debug, Clone, Deserialize)]
struct PnpRaw {
    #[serde(rename = "DeviceID", default)]
    device_id: Option<String>,
    #[serde(rename = "Caption", default)]
    caption: Option<String>,
    #[serde(rename = "ClassGuid", default)]
    class_guid: Option<String>,
    #[serde(rename = "Manufacturer", default)]
    manufacturer: Option<String>,
    #[serde(rename = "PNPDeviceID", default)]
    pnp_device_id: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn extract_vid_pid(pnp_id: &str) -> (Option<String>, Option<String>) {
    let upper = pnp_id.to_uppercase();
    let vid = upper
        .find("VID_")
        .and_then(|pos| upper[pos + 4..].get(..4))
        .map(str::to_string);
    let pid = upper
        .find("PID_")
        .and_then(|pos| upper[pos + 4..].get(..4))
        .map(str::to_string);
    (vid, pid)
}

fn detect_connection(pnp_id: &str) -> &'static str {
    let up = pnp_id.to_uppercase();
    if up.starts_with("USB\\") {
        "USB"
    } else if up.starts_with("BTHENUM\\") || up.starts_with("BTH\\") {
        "Bluetooth"
    } else if up.starts_with("ACPI\\") {
        "ACPI"
    } else if up.starts_with("PCI\\") {
        "PCI"
    } else if up.starts_with("ROOT\\") {
        "System"
    } else {
        "Other"
    }
}

fn guid_to_class(guid: &str) -> &'static str {
    match guid.to_uppercase().as_str() {
        "{36FC9E60-C465-11CF-8056-444553540000}" => "USB",
        "{4D36E978-E325-11CE-BFC1-08002BE10318}" => "Ports",
        "{745A17A0-74D3-11D0-B6FE-00A0C90F57DA}" => "HIDClass",
        "{4D36E96B-E325-11CE-BFC1-08002BE10318}" => "Keyboard",
        "{4D36E96F-E325-11CE-BFC1-08002BE10318}" => "Mouse",
        "{4D36E967-E325-11CE-BFC1-08002BE10318}" => "DiskDrive",
        "{E0CBF06C-CD8B-4647-BB8A-263B43F0F974}" => "Bluetooth",
        "{4D36E972-E325-11CE-BFC1-08002BE10318}" => "Net",
        "{4D36E96C-E325-11CE-BFC1-08002BE10318}" => "Media",
        "{6BDD1FC6-810F-11D0-BEC7-08002BE2092F}" => "Image",
        "{3ABF6F2D-71C4-462A-8A92-1E6861E6AF27}" => "WPD",
        _ => "Unknown",
    }
}

fn pnp_to_device(raw: &PnpRaw) -> DetectedDevice {
    let id = raw
        .device_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let pnp_id = raw.pnp_device_id.as_deref().unwrap_or("");
    let (vid, pid) = extract_vid_pid(pnp_id);
    let connection = detect_connection(pnp_id).to_string();
    let guid = raw.class_guid.clone().unwrap_or_default();
    let class_name = guid_to_class(&guid).to_string();
    let now = chrono::Utc::now().to_rfc3339();
    DetectedDevice {
        id,
        friendly_name: raw
            .caption
            .clone()
            .unwrap_or_else(|| "Unknown Device".to_string()),
        vid,
        pid,
        class_guid: guid,
        class_name,
        manufacturer: raw.manufacturer.clone().unwrap_or_default(),
        driver: String::new(),
        connection,
        status: "connected".to_string(),
        profile_id: None,
        first_seen: now.clone(),
        last_seen: now,
    }
}

async fn upsert_device(pool: &sqlx::SqlitePool, d: &DetectedDevice) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO detected_devices
            (id, friendly_name, vid, pid, class_guid, class_name, manufacturer, driver,
             connection, status, first_seen, last_seen)
         VALUES (?,?,?,?,?,?,?,?,?,'connected',?,?)
         ON CONFLICT(id) DO UPDATE SET
            friendly_name = excluded.friendly_name,
            status        = 'connected',
            last_seen     = excluded.last_seen",
    )
    .bind(&d.id)
    .bind(&d.friendly_name)
    .bind(&d.vid)
    .bind(&d.pid)
    .bind(&d.class_guid)
    .bind(&d.class_name)
    .bind(&d.manufacturer)
    .bind(&d.driver)
    .bind(&d.connection)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn query_pnp_devices() -> Result<Vec<PnpRaw>, String> {
    let ps = "@(Get-WmiObject -Class Win32_PnPEntity | \
        Where-Object { $_.PNPDeviceID -match '^(USB|BTH|BTHENUM|HID|FTDI)' } | \
        Select-Object -First 150 DeviceID,Caption,ClassGuid,Manufacturer,PNPDeviceID) | \
        ConvertTo-Json -Compress -Depth 1";

    let mut ps_cmd = tokio::process::Command::new("powershell");
    ps_cmd.args(["-NoProfile", "-NonInteractive", "-Command", ps]);
    #[cfg(windows)]
    ps_cmd.creation_flags(0x08000000);
    let output = ps_cmd
        .output()
        .await
        .map_err(|e| format!("PowerShell spawn failed: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let trimmed = stdout.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return Ok(vec![]);
    }

    if trimmed.starts_with('[') {
        serde_json::from_str(trimmed).map_err(|e| format!("JSON parse: {e}"))
    } else if trimmed.starts_with('{') {
        let single: PnpRaw =
            serde_json::from_str(trimmed).map_err(|e| format!("JSON parse single: {e}"))?;
        Ok(vec![single])
    } else {
        Ok(vec![])
    }
}

fn map_device(row: &sqlx::sqlite::SqliteRow) -> DetectedDevice {
    DetectedDevice {
        id: row.get("id"),
        friendly_name: row.get("friendly_name"),
        vid: row.try_get("vid").unwrap_or_default(),
        pid: row.try_get("pid").unwrap_or_default(),
        class_guid: row.get("class_guid"),
        class_name: row.get("class_name"),
        manufacturer: row.get("manufacturer"),
        driver: row.get("driver"),
        connection: row.get("connection"),
        status: row.get("status"),
        profile_id: row.try_get("profile_id").unwrap_or_default(),
        first_seen: row.get("first_seen"),
        last_seen: row.get("last_seen"),
    }
}

fn map_profile(row: &sqlx::sqlite::SqliteRow) -> DeviceCapabilityProfile {
    DeviceCapabilityProfile {
        id: row.get("id"),
        device_id: row.get("device_id"),
        friendly_name: row.get("friendly_name"),
        manufacturer: row.get("manufacturer"),
        capabilities: serde_json::from_str(&row.get::<String, _>("capabilities"))
            .unwrap_or_default(),
        prerequisites: serde_json::from_str(&row.get::<String, _>("prerequisites"))
            .unwrap_or_default(),
        met_prereqs: serde_json::from_str(&row.get::<String, _>("met_prereqs")).unwrap_or_default(),
        confidence: row.get::<f64, _>("confidence") as f32,
        source: row.get("source"),
        created_at: row.get("created_at"),
    }
}

fn map_app(row: &sqlx::sqlite::SqliteRow) -> SynthesizedApp {
    SynthesizedApp {
        id: row.get("id"),
        device_id: row.get("device_id"),
        template_name: row.get("template_name"),
        generated_code: row.get("generated_code"),
        llm_model_used: row.get("llm_model_used"),
        sandbox_verdict: row.try_get("sandbox_verdict").unwrap_or_default(),
        sandbox_report: row
            .try_get::<String, _>("sandbox_report")
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        adversary_verdict: row.try_get("adversary_verdict").unwrap_or_default(),
        adversary_report: row
            .try_get::<String, _>("adversary_report")
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok()),
        human_approved: row.get::<i64, _>("human_approved") != 0,
        approved_at: row.try_get("approved_at").unwrap_or_default(),
        audit_entry_id: row.try_get("audit_entry_id").unwrap_or_default(),
        status: row.get("status"),
        created_at: row.get("created_at"),
    }
}

// ── 41B: Capability profile builder ──────────────────────────────────────────

struct ProfileDraft {
    capabilities: Vec<&'static str>,
    prerequisites: Vec<&'static str>,
    confidence: f32,
    source: &'static str,
}

fn exe_on_path(name: &str) -> bool {
    let mut c = std::process::Command::new(name);
    c.arg("--version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.status().is_ok()
}

#[cfg(windows)]
fn winreg_key_exists(path: &str) -> bool {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(path).is_ok()
}
#[cfg(not(windows))]
fn winreg_key_exists(_path: &str) -> bool {
    false
}

fn draft_profile(device: &DetectedDevice) -> ProfileDraft {
    let vid_up = device.vid.as_deref().unwrap_or("").to_uppercase();

    if vid_up == "05AC" {
        return ProfileDraft {
            capabilities: vec!["file_transfer", "photo_backup", "media_sync"],
            prerequisites: vec!["Apple Mobile Device Support driver"],
            confidence: 0.95,
            source: "known_profile",
        };
    }
    if vid_up == "18D1" {
        return ProfileDraft {
            capabilities: vec!["file_transfer", "adb_shell", "screen_mirror"],
            prerequisites: vec!["ADB (Android Debug Bridge) on PATH"],
            confidence: 0.92,
            source: "known_profile",
        };
    }
    if ["2341", "1B4F", "239A", "04D8", "1EAF"].contains(&vid_up.as_str()) {
        return ProfileDraft {
            capabilities: vec!["serial_comms", "ota_flash", "sensor_logging"],
            prerequisites: vec![],
            confidence: 0.90,
            source: "known_profile",
        };
    }
    if ["0403", "1A86", "10C4", "067B", "04B4"].contains(&vid_up.as_str()) {
        return ProfileDraft {
            capabilities: vec!["serial_comms", "data_logging", "protocol_analysis"],
            prerequisites: vec![],
            confidence: 0.88,
            source: "known_profile",
        };
    }

    match device.class_name.as_str() {
        "DiskDrive" => ProfileDraft {
            capabilities: vec!["file_storage", "mass_storage", "encrypted_backup"],
            prerequisites: vec![],
            confidence: 0.85,
            source: "class_map",
        },
        "HIDClass" => ProfileDraft {
            capabilities: vec!["human_interface", "input_mapping", "macro_recording"],
            prerequisites: vec![],
            confidence: 0.80,
            source: "class_map",
        },
        "Ports" => ProfileDraft {
            capabilities: vec!["serial_comms", "data_logging"],
            prerequisites: vec![],
            confidence: 0.82,
            source: "class_map",
        },
        "Net" => ProfileDraft {
            capabilities: vec!["network_interface", "packet_capture"],
            prerequisites: vec![],
            confidence: 0.75,
            source: "class_map",
        },
        "Media" => ProfileDraft {
            capabilities: vec!["audio_playback", "audio_capture"],
            prerequisites: vec![],
            confidence: 0.78,
            source: "class_map",
        },
        "Image" | "WPD" => ProfileDraft {
            capabilities: vec!["photo_capture", "image_transfer"],
            prerequisites: vec![],
            confidence: 0.75,
            source: "class_map",
        },
        "Bluetooth" => ProfileDraft {
            capabilities: vec!["wireless_comms", "ble_peripheral"],
            prerequisites: vec![],
            confidence: 0.70,
            source: "class_map",
        },
        _ => ProfileDraft {
            capabilities: vec!["generic_usb"],
            prerequisites: vec![],
            confidence: 0.40,
            source: "class_map",
        },
    }
}

fn check_prereqs(prereqs: &[&'static str]) -> Vec<bool> {
    prereqs
        .iter()
        .map(|p| {
            if p.contains("ADB") {
                exe_on_path("adb")
            } else if p.contains("Apple Mobile Device") {
                winreg_key_exists(r"SOFTWARE\Apple Inc.\Apple Mobile Device Support")
            } else {
                false
            }
        })
        .collect()
}

// ── 41D: Device Protocol Sandbox ─────────────────────────────────────────────

#[derive(Serialize)]
struct SandboxReport {
    violations: Vec<String>,
    warnings: Vec<String>,
    allowed_calls: Vec<String>,
}

fn sandbox_analyze(code: &str, vid: Option<&str>) -> (String, SandboxReport) {
    let mut violations = Vec::new();
    let mut warnings = Vec::new();
    let mut allowed = Vec::new();

    let violation_patterns: &[(&str, &str)] = &[
        ("TcpStream::connect", "Network TCP connection"),
        ("TcpListener::bind", "Network TCP listener"),
        ("UdpSocket::bind", "Network UDP socket"),
        ("reqwest::", "HTTP client call"),
        ("hyper::", "HTTP server/client call"),
        ("Command::new(", "Process spawn"),
        ("std::process::Command", "Process spawn"),
        ("tokio::process::", "Async process spawn"),
        ("winreg::", "Windows Registry access"),
        ("HKEY_LOCAL_MACHINE", "Windows Registry access"),
        ("HKEY_CURRENT_USER", "Windows Registry access"),
        ("C:\\\\Windows\\\\", "System directory access"),
        ("C:\\\\Program Files", "Program Files access"),
    ];

    for (pattern, label) in violation_patterns {
        if code.contains(pattern) {
            violations.push(format!("{label}: `{pattern}`"));
        }
    }

    let warning_patterns: &[(&str, &str)] = &[
        ("std::env::vars()", "All environment variables enumerated"),
        ("std::env::var(\"PATH\")", "PATH read"),
        ("std::env::var(\"HOME\")", "HOME directory read"),
        ("unsafe {", "Unsafe block — review carefully"),
    ];

    for (pattern, label) in warning_patterns {
        if code.contains(pattern) {
            warnings.push(label.to_string());
        }
    }

    if let Some(v) = vid {
        if !v.is_empty() && !code.to_uppercase().contains(&v.to_uppercase()) {
            warnings.push(format!(
                "Device VID {v} not referenced — code may access arbitrary devices"
            ));
        }
    }

    for (pattern, label) in &[
        ("serialport", "serialport crate"),
        ("hidapi", "hidapi crate"),
        ("rusb", "rusb crate"),
        ("libusb", "libusb binding"),
    ] {
        if code.contains(pattern) {
            allowed.push(label.to_string());
        }
    }

    let verdict = if !violations.is_empty() {
        "violation"
    } else if !warnings.is_empty() {
        "warning"
    } else {
        "clean"
    };

    (
        verdict.to_string(),
        SandboxReport {
            violations,
            warnings,
            allowed_calls: allowed,
        },
    )
}

// ── LLM helpers ───────────────────────────────────────────────────────────────

async fn call_ollama(endpoint: &str, model: &str, prompt: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false,
        "options": {"temperature": 0.1, "num_predict": 4096}
    });
    let resp = reqwest::Client::new()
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
) -> Result<(String, String), String> {
    let row = sqlx::query("SELECT endpoint_url, model_name FROM models WHERE id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB: {e}"))?
        .ok_or_else(|| format!("Model '{model_id}' not found"))?;
    Ok((row.get("endpoint_url"), row.get("model_name")))
}

// ── 41A: Background monitor ───────────────────────────────────────────────────

async fn monitor_loop(app: tauri::AppHandle, pool: sqlx::SqlitePool) {
    let mut prev_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    // Seed initial state without emitting events
    if let Ok(rows) = query_pnp_devices().await {
        for r in &rows {
            if let Some(id) = &r.device_id {
                let d = pnp_to_device(r);
                let _ = upsert_device(&pool, &d).await;
                prev_ids.insert(id.clone());
            }
        }
    }

    loop {
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        let Ok(rows) = query_pnp_devices().await else {
            continue;
        };

        let mut current_ids = std::collections::HashSet::new();
        for r in &rows {
            if let Some(id) = &r.device_id {
                current_ids.insert(id.clone());
                if !prev_ids.contains(id) {
                    let d = pnp_to_device(r);
                    let _ = upsert_device(&pool, &d).await;
                    let _ = app.emit("hardware:connected", &d);
                }
            }
        }

        let now = chrono::Utc::now().to_rfc3339();
        for old_id in &prev_ids {
            if !current_ids.contains(old_id) {
                let _ = sqlx::query(
                    "UPDATE detected_devices SET status='disconnected', last_seen=? WHERE id=?",
                )
                .bind(&now)
                .bind(old_id)
                .execute(&pool)
                .await;
                let _ = app.emit(
                    "hardware:disconnected",
                    serde_json::json!({"device_id": old_id, "timestamp": now}),
                );
            }
        }
        prev_ids = current_ids;
    }
}

/// Called from lib.rs setup after DB init.
pub fn launch_hardware_monitor(app: tauri::AppHandle, pool: sqlx::SqlitePool) {
    if MONITOR_STARTED.set(()).is_err() {
        return;
    }
    tauri::async_runtime::spawn(monitor_loop(app, pool));
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn start_hardware_monitor(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if MONITOR_STARTED.set(()).is_err() {
        return Ok(());
    }
    let pool: sqlx::SqlitePool = (*state.pool).clone();
    tauri::async_runtime::spawn(monitor_loop(app, pool));
    Ok(())
}

#[tauri::command]
pub async fn enumerate_devices(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<DetectedDevice>, String> {
    let pool = &*state.pool;
    let rows = query_pnp_devices().await?;
    let mut devices = Vec::new();
    for r in &rows {
        if r.device_id.is_none() {
            continue;
        }
        let d = pnp_to_device(r);
        upsert_device(pool, &d).await?;
        devices.push(d);
    }
    Ok(devices)
}

#[tauri::command]
pub async fn list_detected_devices(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<DetectedDevice>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query("SELECT * FROM detected_devices ORDER BY last_seen DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(map_device).collect())
}

#[tauri::command]
pub async fn build_device_profile(
    state: tauri::State<'_, AppState>,
    device_id: String,
) -> Result<DeviceCapabilityProfile, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM detected_devices WHERE id = ?")
        .bind(&device_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Device '{device_id}' not found"))?;
    let device = map_device(&row);

    let draft = draft_profile(&device);
    let met = check_prereqs(&draft.prerequisites);

    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let caps_json = serde_json::to_string(&draft.capabilities).unwrap_or_default();
    let prereqs_json = serde_json::to_string(&draft.prerequisites).unwrap_or_default();
    let met_json = serde_json::to_string(&met).unwrap_or_default();

    sqlx::query(
        "INSERT OR IGNORE INTO device_capability_profiles
            (id, device_id, friendly_name, manufacturer, capabilities, prerequisites, met_prereqs, confidence, source, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)"
    )
    .bind(&id).bind(&device_id).bind(&device.friendly_name).bind(&device.manufacturer)
    .bind(&caps_json).bind(&prereqs_json).bind(&met_json)
    .bind(draft.confidence as f64).bind(draft.source).bind(&now)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    sqlx::query("UPDATE detected_devices SET profile_id=? WHERE id=?")
        .bind(&id)
        .bind(&device_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(DeviceCapabilityProfile {
        id,
        device_id,
        friendly_name: device.friendly_name,
        manufacturer: device.manufacturer,
        capabilities: draft.capabilities.iter().map(|s| s.to_string()).collect(),
        prerequisites: draft.prerequisites.iter().map(|s| s.to_string()).collect(),
        met_prereqs: met,
        confidence: draft.confidence,
        source: draft.source.to_string(),
        created_at: now,
    })
}

#[tauri::command]
pub async fn get_device_profile(
    state: tauri::State<'_, AppState>,
    device_id: String,
) -> Result<Option<DeviceCapabilityProfile>, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT * FROM device_capability_profiles WHERE device_id = ? ORDER BY created_at DESC LIMIT 1"
    )
    .bind(&device_id)
    .fetch_optional(pool).await
    .map_err(|e| e.to_string())?;
    Ok(row.as_ref().map(map_profile))
}

#[tauri::command]
pub fn get_synthesis_templates(class_name: String, vid: Option<String>) -> Vec<SynthesisTemplate> {
    let vid_up = vid.as_deref().unwrap_or("").to_uppercase();
    macro_rules! t {
        ($n:expr, $l:expr, $d:expr) => {
            SynthesisTemplate {
                name: $n.to_string(),
                label: $l.to_string(),
                description: $d.to_string(),
            }
        };
    }

    if vid_up == "05AC" {
        return vec![
            t!(
                "ios_file_transfer",
                "File Transfer UI",
                "Browse and transfer files from iPhone/iPad via AFC"
            ),
            t!(
                "ios_photo_backup",
                "Photo Backup",
                "Automated photo/video backup to local folder"
            ),
            t!(
                "ios_custom_sync",
                "Custom Sync App",
                "Bidirectional file sync with conflict resolution"
            ),
        ];
    }
    if vid_up == "18D1" {
        return vec![
            t!(
                "android_file_transfer",
                "File Transfer UI",
                "Browse Android filesystem via MTP"
            ),
            t!(
                "android_adb_bridge",
                "ADB Shell Bridge",
                "Execute ADB commands with governance log"
            ),
            t!(
                "android_screen_mirror",
                "Screen Mirror",
                "Mirror Android display via scrcpy"
            ),
        ];
    }
    if ["2341", "1B4F", "239A", "04D8", "1EAF"].contains(&vid_up.as_str()) {
        return vec![
            t!(
                "arduino_serial_monitor",
                "Serial Monitor",
                "Real-time serial output viewer"
            ),
            t!(
                "arduino_ota_flash",
                "OTA Flash Tool",
                "Upload firmware over serial"
            ),
            t!(
                "arduino_sensor_logger",
                "Sensor Logger",
                "Log and chart sensor data"
            ),
        ];
    }
    if ["0403", "1A86", "10C4", "067B", "04B4"].contains(&vid_up.as_str()) {
        return vec![
            t!(
                "serial_terminal",
                "Serial Terminal",
                "Interactive serial communication"
            ),
            t!(
                "protocol_analyzer",
                "Protocol Analyser",
                "Capture and decode serial frames"
            ),
            t!(
                "data_logger",
                "Data Logger",
                "Timestamped serial data to CSV"
            ),
        ];
    }

    match class_name.as_str() {
        "DiskDrive" => vec![
            t!(
                "file_browser",
                "File Browser",
                "Browse and manage files on device"
            ),
            t!("sync_tool", "Sync Tool", "Bidirectional file sync"),
            t!(
                "encrypted_backup",
                "Encrypted Backup",
                "AES-256 encrypted backup"
            ),
        ],
        "HIDClass" => vec![
            t!(
                "input_mapper",
                "Input Mapper",
                "Remap keys, buttons, and axes"
            ),
            t!(
                "macro_builder",
                "Macro Builder",
                "Record and replay input sequences"
            ),
            t!("device_tester", "Device Tester", "Test HID input events"),
        ],
        "Ports" => vec![
            t!(
                "serial_terminal",
                "Serial Terminal",
                "Interactive serial communication"
            ),
            t!(
                "protocol_analyzer",
                "Protocol Analyser",
                "Capture and decode serial frames"
            ),
            t!(
                "data_logger",
                "Data Logger",
                "Timestamped serial data logging"
            ),
        ],
        _ => vec![t!(
            "free_form",
            "Free-form App",
            "Custom app with Phase 38/39 schema as context"
        )],
    }
}

#[tauri::command]
pub async fn synthesize_device_app(
    state: tauri::State<'_, AppState>,
    device_id: String,
    template_name: String,
    model_id: String,
) -> Result<SynthesizedApp, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM detected_devices WHERE id = ?")
        .bind(&device_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Device '{device_id}' not found"))?;
    let device = map_device(&row);

    let templates = get_synthesis_templates(device.class_name.clone(), device.vid.clone());
    let tmpl = templates
        .iter()
        .find(|t| t.name == template_name)
        .ok_or_else(|| format!("Template '{template_name}' not found for this device class"))?;

    let (endpoint, model_name) = resolve_model(pool, &model_id).await?;

    let prompt =
        format!(
        "You are a Rust embedded systems developer generating governed device interaction code.\n\
         Generate a complete, working Rust program implementing:\n\n\
         TEMPLATE: {}\nDESCRIPTION: {}\n\n\
         DEVICE:\n\
         - Name: {}\n- VID: {}\n- PID: {}\n- Class: {}\n- Manufacturer: {}\n- Connection: {}\n\n\
         SECURITY REQUIREMENTS (mandatory):\n\
         1. Reference VID {} and PID {} as const values\n\
         2. Access ONLY this specific device — no other hardware\n\
         3. No filesystem access outside /tmp/ or device paths\n\
         4. No network calls\n5. No process spawning\n6. No registry access\n\
         7. Handle errors with descriptive messages\n\n\
         Use serialport, hidapi, or rusb crates as appropriate.\n\
         Output ONLY Rust source code. Begin with use declarations.",
        tmpl.label, tmpl.description,
        device.friendly_name,
        device.vid.as_deref().unwrap_or("N/A"),
        device.pid.as_deref().unwrap_or("N/A"),
        device.class_name, device.manufacturer, device.connection,
        device.vid.as_deref().unwrap_or("XXXX"),
        device.pid.as_deref().unwrap_or("XXXX"),
    );

    let code = call_ollama(&endpoint, &model_name, &prompt).await?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO synthesized_apps (id, device_id, template_name, generated_code, llm_model_used, status, created_at)
         VALUES (?,?,?,?,?,'draft',?)"
    )
    .bind(&id).bind(&device_id).bind(&template_name).bind(&code).bind(&model_name).bind(&now)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    Ok(SynthesizedApp {
        id,
        device_id,
        template_name,
        generated_code: code,
        llm_model_used: model_name,
        sandbox_verdict: None,
        sandbox_report: None,
        adversary_verdict: None,
        adversary_report: None,
        human_approved: false,
        approved_at: None,
        audit_entry_id: None,
        status: "draft".to_string(),
        created_at: now,
    })
}

#[tauri::command]
pub async fn sandbox_validate_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
) -> Result<SynthesizedApp, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT sa.*, dd.vid FROM synthesized_apps sa
         JOIN detected_devices dd ON sa.device_id = dd.id WHERE sa.id = ?",
    )
    .bind(&app_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("App '{app_id}' not found"))?;

    let app_rec = map_app(&row);
    let vid: Option<String> = row.try_get("vid").unwrap_or_default();

    let (verdict, report) = sandbox_analyze(&app_rec.generated_code, vid.as_deref());
    let report_json = serde_json::to_string(&report).unwrap_or_default();

    sqlx::query(
        "UPDATE synthesized_apps SET sandbox_verdict=?, sandbox_report=?, status='sandbox_reviewed' WHERE id=?"
    )
    .bind(&verdict).bind(&report_json).bind(&app_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM synthesized_apps WHERE id = ?")
        .bind(&app_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(map_app(&updated))
}

#[tauri::command]
pub async fn approve_synthesized_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
) -> Result<SynthesizedApp, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM synthesized_apps WHERE id = ?")
        .bind(&app_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("App '{app_id}' not found"))?;
    let app_rec = map_app(&row);

    if app_rec.sandbox_verdict.as_deref() == Some("violation") {
        return Err("Cannot approve: sandbox reported a scope violation".to_string());
    }

    use sha2::{Digest, Sha256};
    let code_hash = hex::encode(Sha256::digest(app_rec.generated_code.as_bytes()));

    let head_row = sqlx::query(
        "SELECT id, entry_hash FROM audit_entries ORDER BY sequence_number DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let (prev_id, prev_hash): (String, String) = head_row
        .as_ref()
        .map(|r| (r.get("id"), r.get("entry_hash")))
        .unwrap_or_default();

    let audit_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let seq: i64 = sqlx::query("SELECT COALESCE(MAX(sequence_number), 0) + 1 FROM audit_entries")
        .fetch_one(pool)
        .await
        .map(|r| r.get::<i64, _>(0))
        .unwrap_or(1);

    let entry_hash = hex::encode(Sha256::digest(
        format!("{prev_hash}{code_hash}synthesized_app_approval{now}").as_bytes(),
    ));

    sqlx::query(
        "INSERT INTO audit_entries (id, sequence_number, action_type, actor, subject_id, subject_type, payload_hash, entry_hash, prev_entry_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)"
    )
    .bind(&audit_id).bind(seq)
    .bind("synthesized_app_approved").bind("human")
    .bind(&app_id).bind("synthesized_app")
    .bind(&code_hash).bind(&entry_hash)
    .bind(if prev_id.is_empty() { None } else { Some(&prev_id) })
    .bind(&now)
    .execute(pool).await
    .map_err(|e| format!("Audit insert: {e}"))?;

    sqlx::query(
        "UPDATE synthesized_apps SET human_approved=1, approved_at=?, audit_entry_id=?, status='approved' WHERE id=?"
    )
    .bind(&now).bind(&audit_id).bind(&app_id)
    .execute(pool).await
    .map_err(|e| e.to_string())?;

    let updated = sqlx::query("SELECT * FROM synthesized_apps WHERE id = ?")
        .bind(&app_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(map_app(&updated))
}

#[tauri::command]
pub async fn list_synthesized_apps(
    state: tauri::State<'_, AppState>,
    device_id: Option<String>,
) -> Result<Vec<SynthesizedApp>, String> {
    let pool = &*state.pool;
    let rows = if let Some(ref did) = device_id {
        sqlx::query("SELECT * FROM synthesized_apps WHERE device_id = ? ORDER BY created_at DESC")
            .bind(did)
            .fetch_all(pool)
            .await
    } else {
        sqlx::query("SELECT * FROM synthesized_apps ORDER BY created_at DESC")
            .fetch_all(pool)
            .await
    }
    .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(map_app).collect())
}

#[tauri::command]
pub async fn delete_detected_device(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM synthesized_apps WHERE device_id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM device_capability_profiles WHERE device_id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM detected_devices WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
