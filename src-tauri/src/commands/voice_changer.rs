// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/voice_changer.rs — Real-Time Voice Changer Backend
//! =============================================================
//! Manages the voice_changer_server.py subprocess (port 7865) and routes
//! voice changing commands through it.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const SERVER_SCRIPT: &str = include_str!("../../../voice_changer_server.py");
const SERVER_PORT: u16 = 7865;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
}

fn devices_url() -> String {
    format!("http://127.0.0.1:{}/devices", SERVER_PORT)
}

fn start_url() -> String {
    format!("http://127.0.0.1:{}/start", SERVER_PORT)
}

fn stop_url() -> String {
    format!("http://127.0.0.1:{}/stop", SERVER_PORT)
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
    let p = dir.join("voice_changer_server.py");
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

async fn ensure_deps(py: &Path) -> Result<(), String> {
    let check = r#"import pyaudio; import fastapi; import uvicorn"#;
    if runs_ok_args(py, &["-c", check]).await {
        return Ok(());
    }

    pip_install(py, &["pyaudio", "fastapi", "uvicorn", "numpy"])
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
        ensure_deps(&py).await?;
        let script = extract_server_script(app)?;
        launch_server(&script, &py)?;

        for _ in 0..30 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await {
                return Ok(());
            }
        }
        return Err("Voice Changer server did not start in 30 seconds.".to_string());
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct AudioDevice {
    pub id: i32,
    pub name: String,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct AudioDevicesResponse {
    pub inputs: Vec<AudioDevice>,
    pub outputs: Vec<AudioDevice>,
}

#[tauri::command]
pub async fn get_audio_devices(app: tauri::AppHandle) -> Result<AudioDevicesResponse, String> {
    ensure_server_running(&app).await?;

    let client = reqwest::Client::new();
    let res = client
        .get(devices_url())
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !res.status().is_success() {
        return Err("Failed to get audio devices".to_string());
    }

    res.json::<AudioDevicesResponse>()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_voice_changer(
    app: tauri::AppHandle,
    input_device_id: i32,
    output_device_id: i32,
    voice_profile_path: Option<String>,
    preset_voice: Option<String>,
) -> Result<(), String> {
    ensure_server_running(&app).await?;

    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "input_device_id": input_device_id,
        "output_device_id": output_device_id,
        "voice_profile_path": voice_profile_path.unwrap_or_default(),
        "preset_voice": preset_voice.unwrap_or_default()
    });

    let res = client
        .post(start_url())
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !res.status().is_success() {
        let msg = res.text().await.unwrap_or_default();
        return Err(format!("Failed to start voice changer: {}", msg));
    }

    Ok(())
}

#[tauri::command]
pub async fn stop_voice_changer(app: tauri::AppHandle) -> Result<(), String> {
    ensure_server_running(&app).await?;

    let client = reqwest::Client::new();
    let _ = client.post(stop_url()).send().await;
    Ok(())
}

#[tauri::command]
pub async fn kill_voice_changer_server() -> Result<(), String> {
    kill_server();
    Ok(())
}
