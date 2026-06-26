// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/sfx.rs — AI Sound FX Generator Backend
//! =================================================
//! Manages the sfx_server.py subprocess (port 7866) and routes SSE streams
//! to the Tauri frontend.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../sfx_server.py");
const SERVER_PORT: u16 = 7866;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
}

fn generate_url(session_id: &str) -> String {
    format!(
        "http://127.0.0.1:{}/generate?session_id={}",
        SERVER_PORT, session_id
    )
}

async fn server_alive() -> bool {
    let Ok(c) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    c.get(health_url()).send().await.is_ok()
}

fn kill_process(pid: u32) -> Result<(), String> {
    std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .output()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn kill_server() {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            let _ = kill_process(pid);
            crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        }
    }
}

fn extract_server_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("sfx_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::commands::python_sidecar::get_preferred_python(app).await
}

async fn ensure_deps(py: &Path, app: &tauri::AppHandle) -> Result<(), String> {
    crate::commands::python_sidecar::require_python_imports(
        py,
        "sound effects sidecar",
        &["fastapi", "uvicorn", "pydantic"],
    )
    .await?;
    let _ = app.emit(
        "sfx:install",
        serde_json::json!({ "msg": "SFX dependencies ready" }),
    );
    Ok(())
}
fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new(py);
    crate::commands::process_utils::hide_window(&mut cmd);
    let mut child = cmd
        .arg(script)
        .spawn()
        .map_err(|e| format!("Cannot start server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Sound FX Engine");
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || {
        let _ = child.wait();
        crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        if let Ok(mut slot) = SERVER_PID.lock() {
            if *slot == Some(pid) {
                *slot = None;
            }
        }
    });
    Ok(())
}

async fn ensure_server_running(app: &tauri::AppHandle) -> Result<(), String> {
    if !server_alive().await {
        let py = get_python(app).await?;
        ensure_deps(&py, app).await?;
        let script = extract_server_script(app)?;
        launch_server(&script, &py)?;

        for _ in 0..30 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await {
                return Ok(());
            }
        }
        return Err("SFX server did not start in 30 seconds.".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn generate_sfx(
    app: tauri::AppHandle,
    session_id: String,
    prompt: String,
    duration_secs: u32,
    variations: u32,
) -> Result<(), String> {
    let _ = app.emit(
        &format!("sfx:progress:{session_id}"),
        serde_json::json!({
            "status": "Checking server...",
            "step": 0,
            "total": 100
        }),
    );

    if let Err(e) = ensure_server_running(&app).await {
        let _ = app.emit(
            &format!("sfx:error:{session_id}"),
            serde_json::json!({ "error": e }),
        );
        return Err(e);
    }

    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::new();
        let body = serde_json::json!({
            "prompt": prompt,
            "duration_secs": duration_secs,
            "variations": variations
        });

        match client
            .post(generate_url(&session_id))
            .json(&body)
            .send()
            .await
        {
            Ok(mut res) => {
                while let Ok(Some(chunk)) = res.chunk().await {
                    let text = String::from_utf8_lossy(&chunk);
                    for line in text.lines() {
                        if line.starts_with("data: ") {
                            let json_str = &line[6..];
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
                                if v["status"] == "done" {
                                    let _ = app.emit(&format!("sfx:done:{session_id}"), v);
                                    return;
                                } else if v["status"] == "error" {
                                    let _ = app.emit(&format!("sfx:error:{session_id}"), v);
                                    return;
                                } else {
                                    let _ = app.emit(&format!("sfx:progress:{session_id}"), v);
                                }
                            }
                        }
                    }
                }
            }
            Err(e) => {
                let _ = app.emit(
                    &format!("sfx:error:{session_id}"),
                    serde_json::json!({ "error": e.to_string() }),
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn stop_sfx_server() -> Result<(), String> {
    kill_server();
    Ok(())
}
