// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! embedding_sidecar.rs — Local Embedding Server Manager (4-B)
//! =============================================================
//! Manages embedding_server.py on port 7877 (sentence-transformers,
//! all-MiniLM-L6-v2). Exposes Tauri commands:
//!
//!   start_embedding_server   — extract + launch, idempotent
//!   stop_embedding_server    — graceful kill
//!   build_embedding_index    — POST /build for a workspace
//!   embedding_server_status  — returns running/stopped + port
//!
//! The agent tool `semantic_search` in agent_tools.rs calls /search directly.

use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const SERVER_SCRIPT: &str = include_str!("../../../embedding_server.py");
const SERVER_PORT: u16 = 7877;
static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn api_url(path: &str) -> String {
    format!("http://127.0.0.1:{SERVER_PORT}{path}")
}

// ── Server lifecycle ──────────────────────────────────────────────────────────

async fn server_alive() -> bool {
    super::python_sidecar::server_alive(SERVER_PORT).await
}

fn pid_on_port(port: u16) -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("netstat")
            .args(["-ano"])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let needle = format!(":{port} ");
        for line in text.lines() {
            if line.contains(&needle) && line.to_uppercase().contains("LISTENING") {
                if let Some(pid) = line
                    .split_whitespace()
                    .last()
                    .and_then(|s| s.parse::<u32>().ok())
                {
                    if pid != 0 {
                        return Some(pid);
                    }
                }
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let out = std::process::Command::new("lsof")
            .args(["-ti", &format!(":{port}")])
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout)
            .trim()
            .parse::<u32>()
            .ok()
    }
}

fn kill_process(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status()
            .is_ok()
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .is_ok()
    }
}

fn get_python() -> Option<std::path::PathBuf> {
    // 1. Shared embedded python extracted by musicgen/other servers
    let embedded = dirs::home_dir()?
        .join(".more_ai")
        .join("python_embed")
        .join(if cfg!(windows) {
            "python.exe"
        } else {
            "bin/python3"
        });
    if embedded.exists() {
        return Some(embedded);
    }
    // 2. System python3 / python
    for candidate in ["python3", "python"] {
        if std::process::Command::new(candidate)
            .arg("--version")
            .output()
            .is_ok()
        {
            return Some(std::path::PathBuf::from(candidate));
        }
    }
    None
}

fn extract_script() -> Result<std::path::PathBuf, String> {
    let dir = dirs::home_dir()
        .ok_or("Cannot resolve home dir")?
        .join(".more_ai")
        .join("servers");
    super::python_sidecar::write_script_if_changed_sync(
        &dir,
        "embedding_server.py",
        SERVER_SCRIPT.as_bytes(),
    )
}

async fn wait_ready(secs: u64) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_secs(secs);
    while std::time::Instant::now() < deadline {
        if server_alive().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    false
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn start_embedding_server(app: AppHandle) -> Result<String, String> {
    if server_alive().await {
        return Ok(format!(
            "Embedding server already running on port {SERVER_PORT}"
        ));
    }

    // Kill any ghost process occupying the port
    if let Some(pid) = pid_on_port(SERVER_PORT) {
        kill_process(pid);
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    let python =
        get_python().ok_or("Python not found. Install Python 3.11 or let the app bootstrap it.")?;
    let script = extract_script()?;

    let child = std::process::Command::new(&python)
        .args([script.to_str().unwrap(), "--port", &SERVER_PORT.to_string()])
        .spawn()
        .map_err(|e| format!("Failed to start embedding server: {e}"))?;

    {
        let mut pid_slot = SERVER_PID.lock().unwrap();
        *pid_slot = Some(child.id());
    }

    let _ = app.emit(
        "embedding_server:starting",
        serde_json::json!({ "port": SERVER_PORT }),
    );

    if wait_ready(60).await {
        let _ = app.emit(
            "embedding_server:ready",
            serde_json::json!({ "port": SERVER_PORT }),
        );
        Ok(format!("Embedding server started on port {SERVER_PORT}"))
    } else {
        Err(format!(
            "Embedding server did not become ready within 60 s. \
             sentence-transformers may still be downloading the model (~80 MB on first run)."
        ))
    }
}

#[tauri::command]
pub async fn stop_embedding_server(app: AppHandle) -> Result<(), String> {
    let pid = { *SERVER_PID.lock().unwrap() };
    if let Some(pid) = pid {
        kill_process(pid);
        *SERVER_PID.lock().unwrap() = None;
    } else if let Some(pid) = pid_on_port(SERVER_PORT) {
        kill_process(pid);
    }
    let _ = app.emit(
        "embedding_server:stopped",
        serde_json::json!({ "port": SERVER_PORT }),
    );
    Ok(())
}

#[tauri::command]
pub async fn embedding_server_status() -> Result<serde_json::Value, String> {
    let running = server_alive().await;
    let pid = *SERVER_PID.lock().unwrap();
    Ok(serde_json::json!({
        "running": running,
        "port": SERVER_PORT,
        "pid": pid,
    }))
}

/// Build the embedding index for a workspace. Calls POST /build on the server.
/// If the server is not running, starts it first (idempotent).
#[tauri::command]
pub async fn build_embedding_index(
    app: AppHandle,
    workspace_root: String,
    index_path: Option<String>,
) -> Result<serde_json::Value, String> {
    // Ensure server is up
    if !server_alive().await {
        start_embedding_server(app.clone()).await?;
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300)) // large workspaces take time
        .build()
        .map_err(|e| e.to_string())?;

    let _ = app.emit(
        "embedding_server:building",
        serde_json::json!({
            "workspace_root": &workspace_root,
        }),
    );

    let resp = client
        .post(api_url("/build"))
        .json(&serde_json::json!({
            "workspace_root": workspace_root,
            "index_path": index_path,
        }))
        .send()
        .await
        .map_err(|e| format!("Embedding server request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("build_embedding_index HTTP {status}: {text}"));
    }

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let _ = app.emit("embedding_server:index_built", &body);
    Ok(body)
}
