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

fn pid_on_port(port: u16) -> Option<u32> {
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
        }
    }
    if let Some(pid) = pid_on_port(SERVER_PORT) {
        let _ = kill_process(pid);
    }
}

fn extract_server_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("sfx_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

async fn runs_ok(cmd: &str, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

async fn runs_ok_args(cmd: &Path, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await {
            return Ok(PathBuf::from(cmd));
        }
    }
    let embedded = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("python_embed")
        .join("python.exe");
    if embedded.exists() {
        return Ok(embedded);
    }
    Err("Python 3.10+ is required.".to_string())
}

async fn pip_install(py: &Path, packages: &[&str]) -> Result<(), String> {
    let mut args = vec!["-m", "pip", "install", "--quiet"];
    args.extend_from_slice(packages);
    let ok = tokio::process::Command::new(py)
        .args(&args)
        .env("PYTHONUTF8", "1")
        .status()
        .await
        .map_err(|e| format!("pip error: {e}"))?
        .success();
    if ok {
        Ok(())
    } else {
        Err("pip install failed".to_string())
    }
}

async fn ensure_deps(py: &Path, app: &tauri::AppHandle) -> Result<(), String> {
    let check = r#"import fastapi; import uvicorn"#;
    if runs_ok_args(py, &["-c", check]).await {
        return Ok(());
    }

    let _ = app.emit(
        "sfx:install",
        serde_json::json!({ "msg": "Installing SFX dependencies…" }),
    );
    pip_install(py, &["fastapi", "uvicorn", "pydantic"])
        .await
        .map_err(|e| format!("Package install: {e}"))?;

    Ok(())
}

fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut child = std::process::Command::new(py)
        .arg(script)
        .spawn()
        .map_err(|e| format!("Cannot start server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || {
        let _ = child.wait();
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
