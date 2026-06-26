// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/bridge_agent.rs — Phase 19 Bridge Agent & Distributed Compute
//! ========================================================================
//! Two roles:
//!   Local server — launch more-ai-bridge.exe on this machine; other machines
//!                  connect to it as an OpenAI-compatible relay.
//!   Remote nodes — store and probe other machines running more-ai-bridge, so
//!                  they appear as named models in the Model Registry.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::AppState;

// ── Static process state ──────────────────────────────────────────────────────
// AUDIT-CRIT-017 fix: std::sync::Mutex statics replaced with lock-free atomics
// and OnceLock<RwLock> to prevent blocking Tokio worker threads.
// BRIDGE_PID: 0 = no process, non-zero = OS process ID
// BRIDGE_PORT: 0 = not running, non-zero = bound port
static BRIDGE_PID: AtomicU32 = AtomicU32::new(0);
static BRIDGE_PORT: AtomicU32 = AtomicU32::new(0);
static BRIDGE_API_KEY: std::sync::OnceLock<std::sync::RwLock<Option<String>>> =
    std::sync::OnceLock::new();

fn bridge_key_lock() -> &'static std::sync::RwLock<Option<String>> {
    BRIDGE_API_KEY.get_or_init(|| std::sync::RwLock::new(None))
}

// ── Data structures ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BridgeNodeRow {
    pub id: String,
    pub name: String,
    pub url: String,
    pub api_key: String,
    pub cert_fingerprint: Option<String>,
    pub upstream_url: Option<String>,
    pub model_alias: Option<String>,
    pub status: String,
    pub last_checked_at: Option<String>,
    pub latency_ms: Option<i64>,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct BridgeTestResult {
    pub reachable: bool,
    pub version: Option<String>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct LocalBridgeStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub api_key: String,
    pub url: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/// Validates that a user-supplied bridge URL is safe to contact:
/// - must be HTTPS (prevents protocol injection and cleartext leakage)
/// - must not target localhost/127.0.0.1/::1 (prevents SSRF to local services)
fn validate_bridge_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| format!("Invalid URL: '{}'", url))?;

    if parsed.scheme() != "https" {
        return Err("Bridge URL must use HTTPS".to_string());
    }

    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if matches!(
        host.as_str(),
        "localhost" | "127.0.0.1" | "::1" | "[::1]" | "0.0.0.0"
    ) {
        return Err("Bridge URL cannot target localhost".to_string());
    }

    Ok(())
}

/// Secure client for remote bridge connections — verifies TLS certificates.
fn secure_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_default()
}

/// Localhost-only client used exclusively to health-check our own bridge
/// process at 127.0.0.1. Self-signed cert accepted because we own the process.
fn localhost_client() -> reqwest::Client {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_default()
}

fn find_bridge_binary() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;

    // Production: bundled alongside the main executable
    let prod = exe_dir.join("more-ai-bridge.exe");
    if prod.exists() {
        return Some(prod);
    }

    // Development: workspace-root/more-ai-bridge/target/{debug,release}/
    let workspace = exe_dir.parent()?.parent()?.parent()?;
    let bridge_dir = workspace.join("more-ai-bridge").join("target");

    let debug = bridge_dir.join("debug").join("more-ai-bridge.exe");
    if debug.exists() {
        return Some(debug);
    }

    let release = bridge_dir.join("release").join("more-ai-bridge.exe");
    if release.exists() {
        return Some(release);
    }

    None
}

async fn write_bridge_config(
    port: u16,
    api_key: &str,
    upstream_url: &str,
    allowed_models: &[String],
) -> Result<(), String> {
    let home = dirs::home_dir().ok_or("Cannot locate home directory")?;
    let dir = home.join(".more_ai");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;

    // Validate upstream URL before writing to config
    if !upstream_url.is_empty() {
        validate_bridge_url(upstream_url)?;
    }

    let cfg = serde_json::json!({
        "enabled": true,
        "host": "127.0.0.1",
        "port": port,
        "api_key": api_key,
        "allowed_models": allowed_models,
        "shareable": true,
        "cost_tier": "free",
        "upstream_url": upstream_url,
        "limits": {
            "requests_per_minute": 20,
            "max_tokens_per_request": 8192,
            "daily_tokens_cap": 500000
        }
    });

    tokio::fs::write(
        dir.join("bridge_config.json"),
        serde_json::to_string_pretty(&cfg).unwrap_or_else(|_| "{}".to_string()),
    )
    .await
    .map_err(|e| e.to_string())
}

async fn wait_for_bridge(port: u16) -> bool {
    let client = localhost_client();
    let url = format!("https://127.0.0.1:{}/health", port);
    let end = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        if tokio::time::Instant::now() > end {
            return false;
        }
        if let Ok(r) = client.get(&url).send().await {
            if r.status().is_success() {
                return true;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}

fn kill_process(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
}

fn is_process_alive(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {}", pid), "/NH", "/FO", "CSV"])
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()),
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::path::Path::new(&format!("/proc/{}", pid)).exists()
    }
}

// ── Commands — Remote Node Registry ──────────────────────────────────────────

#[tauri::command]
pub async fn list_bridge_nodes(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<BridgeNodeRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, url, api_key, cert_fingerprint, upstream_url, model_alias,
                status, last_checked_at, latency_ms, created_at
         FROM bridge_nodes ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            use sqlx::Row;
            BridgeNodeRow {
                id: r.get("id"),
                name: r.get("name"),
                url: r.get("url"),
                api_key: r.get("api_key"),
                cert_fingerprint: r.get("cert_fingerprint"),
                upstream_url: r.get("upstream_url"),
                model_alias: r.get("model_alias"),
                status: r.get("status"),
                last_checked_at: r.get("last_checked_at"),
                latency_ms: r.get("latency_ms"),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn add_bridge_node(
    state: tauri::State<'_, AppState>,
    name: String,
    url: String,
    api_key: String,
    cert_fingerprint: Option<String>,
) -> Result<BridgeNodeRow, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query(
        "INSERT INTO bridge_nodes (id, name, url, api_key, cert_fingerprint, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'unknown', ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&url)
    .bind(&api_key)
    .bind(&cert_fingerprint)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(BridgeNodeRow {
        id,
        name,
        url,
        api_key,
        cert_fingerprint,
        upstream_url: None,
        model_alias: None,
        status: "unknown".to_string(),
        last_checked_at: None,
        latency_ms: None,
        created_at: now,
    })
}

#[tauri::command]
pub async fn remove_bridge_node(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM bridge_nodes WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn test_bridge_connection(url: String) -> Result<BridgeTestResult, String> {
    validate_bridge_url(&url)?;
    let client = secure_client();
    let target = format!("{}/health", url.trim_end_matches('/'));
    let start = std::time::Instant::now();

    match client.get(&target).send().await {
        Ok(r) if r.status().is_success() => {
            let ms = start.elapsed().as_millis() as u64;
            let body: serde_json::Value = r.json().await.unwrap_or_default();
            Ok(BridgeTestResult {
                reachable: true,
                version: body
                    .get("version")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                latency_ms: ms,
                error: None,
            })
        }
        Ok(r) => Ok(BridgeTestResult {
            reachable: false,
            version: None,
            latency_ms: start.elapsed().as_millis() as u64,
            error: Some(format!("HTTP {}", r.status())),
        }),
        Err(e) => Ok(BridgeTestResult {
            reachable: false,
            version: None,
            latency_ms: start.elapsed().as_millis() as u64,
            error: Some(e.to_string()),
        }),
    }
}

#[tauri::command]
pub async fn refresh_bridge_node(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<BridgeNodeRow, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, url, api_key, cert_fingerprint, upstream_url, model_alias,
                status, last_checked_at, latency_ms, created_at
         FROM bridge_nodes WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Node not found: {e}"))?;

    use sqlx::Row;
    let url: String = row.get("url");
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let test = test_bridge_connection(url.clone()).await?;
    let (new_status, new_latency) = if test.reachable {
        ("online".to_string(), Some(test.latency_ms as i64))
    } else {
        ("offline".to_string(), None)
    };

    sqlx::query(
        "UPDATE bridge_nodes SET status = ?, latency_ms = ?, last_checked_at = ? WHERE id = ?",
    )
    .bind(&new_status)
    .bind(new_latency)
    .bind(&now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(BridgeNodeRow {
        id: row.get("id"),
        name: row.get("name"),
        url,
        api_key: row.get("api_key"),
        cert_fingerprint: row.get("cert_fingerprint"),
        upstream_url: row.get("upstream_url"),
        model_alias: row.get("model_alias"),
        status: new_status,
        last_checked_at: Some(now),
        latency_ms: new_latency,
        created_at: row.get("created_at"),
    })
}

// ── Commands — Local Bridge Server ────────────────────────────────────────────

#[tauri::command]
pub async fn start_local_bridge(
    port: u16,
    api_key: String,
    upstream_url: String,
    allowed_models: Vec<String>,
) -> Result<LocalBridgeStatus, String> {
    if !upstream_url.is_empty() {
        validate_bridge_url(&upstream_url)?;
    }
    // Stop any existing bridge process first
    let existing_pid = BRIDGE_PID.load(Ordering::SeqCst);
    if existing_pid != 0 {
        kill_process(existing_pid);
        BRIDGE_PID.store(0, Ordering::SeqCst);
        BRIDGE_PORT.store(0, Ordering::SeqCst);
        *bridge_key_lock().write().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
    }

    let effective_key = if api_key.trim().is_empty() {
        format!("sk-bridge-{}", uuid::Uuid::new_v4())
    } else {
        api_key
    };

    let binary = find_bridge_binary().ok_or_else(|| {
        "more-ai-bridge.exe not found. Build it: cd more-ai-bridge && cargo build --release"
            .to_string()
    })?;

    write_bridge_config(port, &effective_key, &upstream_url, &allowed_models).await?;

    BRIDGE_PORT.store(port as u32, Ordering::SeqCst);
    *bridge_key_lock().write().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(effective_key.clone());

    // AUDIT-CRIT-012 fix: store Child handle instead of std::mem::forget.
    // The child is moved into a tokio::spawn watcher that calls wait() and
    // reaps the process on exit, preventing zombie/orphan process accumulation.
    let mut bridge_cmd = std::process::Command::new(&binary);
    crate::commands::process_utils::hide_window(&mut bridge_cmd);
    let mut child = bridge_cmd
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to launch more-ai-bridge: {e}"))?;

    let pid = child.id();
    BRIDGE_PID.store(pid, Ordering::SeqCst);

    // Reap the child process when it exits to prevent zombies.
    tokio::task::spawn_blocking(move || {
        let _ = child.wait();
        // Reset state when bridge exits unexpectedly.
        BRIDGE_PID.store(0, Ordering::SeqCst);
        BRIDGE_PORT.store(0, Ordering::SeqCst);
        *bridge_key_lock().write().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
    });

    let ready = wait_for_bridge(port).await;
    if !ready {
        kill_process(pid);
        BRIDGE_PID.store(0, Ordering::SeqCst);
        BRIDGE_PORT.store(0, Ordering::SeqCst);
        *bridge_key_lock().write().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        return Err("Bridge server did not respond within 15 seconds".to_string());
    }

    Ok(LocalBridgeStatus {
        running: true,
        port: Some(port),
        pid: Some(pid),
        api_key: effective_key,
        url: Some(format!("https://localhost:{}", port)),
    })
}

#[tauri::command]
pub async fn stop_local_bridge() -> Result<(), String> {
    let pid = BRIDGE_PID.load(Ordering::SeqCst);
    if pid != 0 {
        kill_process(pid);
        BRIDGE_PID.store(0, Ordering::SeqCst);
        BRIDGE_PORT.store(0, Ordering::SeqCst);
        *bridge_key_lock().write().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_local_bridge_status() -> Result<LocalBridgeStatus, String> {
    let pid = BRIDGE_PID.load(Ordering::SeqCst);
    let port_raw = BRIDGE_PORT.load(Ordering::SeqCst);
    let port_opt: Option<u16> = if port_raw == 0 {
        None
    } else {
        Some(port_raw as u16)
    };
    let key_opt: Option<String> = bridge_key_lock()
        .read()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone();

    if pid == 0 {
        return Ok(LocalBridgeStatus {
            running: false,
            port: None,
            pid: None,
            api_key: key_opt.unwrap_or_default(),
            url: None,
        });
    }

    if !is_process_alive(pid) {
        BRIDGE_PID.store(0, Ordering::SeqCst);
        BRIDGE_PORT.store(0, Ordering::SeqCst);
        *bridge_key_lock().write().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        return Ok(LocalBridgeStatus {
            running: false,
            port: None,
            pid: None,
            api_key: key_opt.unwrap_or_default(),
            url: None,
        });
    }

    Ok(LocalBridgeStatus {
        running: true,
        port: port_opt,
        pid: Some(pid),
        api_key: key_opt.unwrap_or_default(),
        url: port_opt.map(|p| format!("https://localhost:{}", p)),
    })
}
