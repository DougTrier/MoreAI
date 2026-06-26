// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/voice_changer.rs - Voice Changer Demo Backend
//! =======================================================
//! Manages the voice_changer_server.py subprocess (port 7865) and routes
//! explicit demo passthrough commands through it. RVC inference is not wired.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const SERVER_SCRIPT: &str = include_str!("../../../voice_changer_server.py");
const SERVER_PORT: u16 = 7865;
const DEMO_ONLY_TARGET_ERROR: &str = "Voice Changer is demo-only in this build: real RVC inference is not implemented, so target voice profiles and presets cannot be applied.";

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

fn validate_demo_start_request(voice_profile_path: &str, preset_voice: &str) -> Result<(), String> {
    if !voice_profile_path.trim().is_empty() || !preset_voice.trim().is_empty() {
        return Err(DEMO_ONLY_TARGET_ERROR.to_string());
    }
    Ok(())
}

async fn server_alive() -> bool {
    let Ok(c) = crate::commands::python_sidecar::auth_client(Duration::from_secs(2)) else {
        return false;
    };
    c.get(health_url())
        .send()
        .await
        .map(|response| response.status().is_success())
        .unwrap_or(false)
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
    let p = dir.join("voice_changer_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::commands::python_sidecar::get_preferred_python(app).await
}

async fn ensure_deps(py: &Path) -> Result<(), String> {
    crate::commands::python_sidecar::require_python_imports(
        py,
        "voice changer sidecar",
        &["pyaudio", "fastapi", "uvicorn", "numpy"],
    )
    .await
}
fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new(py);
    crate::commands::process_utils::hide_window(&mut cmd);
    let mut child = cmd
        .arg(script)
        .arg("--token")
        .arg(crate::server_auth::get_session_token()) // CAT-5-002
        .spawn()
        .map_err(|e| format!("Cannot start server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Voice Changer");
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

#[derive(serde::Serialize, serde::Deserialize)]
pub struct VoiceChangerStartResponse {
    pub status: String,
    pub inference_backend: String,
    pub demo_mode: bool,
    pub message: String,
}

#[tauri::command]
pub async fn get_audio_devices(app: tauri::AppHandle) -> Result<AudioDevicesResponse, String> {
    ensure_server_running(&app).await?;

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(10))?;
    let res = client
        .get(devices_url())
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let status = res.status();
    if !status.is_success() {
        let msg = res.text().await.unwrap_or_default();
        let detail = msg.trim();
        if detail.is_empty() {
            return Err(format!("Failed to get audio devices: HTTP {}", status));
        }
        return Err(format!(
            "Failed to get audio devices: HTTP {}: {}",
            status, detail
        ));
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
) -> Result<VoiceChangerStartResponse, String> {
    let requested_voice_profile = voice_profile_path.unwrap_or_default();
    let requested_preset = preset_voice.unwrap_or_default();
    validate_demo_start_request(&requested_voice_profile, &requested_preset)?;

    ensure_server_running(&app).await?;

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(30))?;
    let body = serde_json::json!({
        "input_device_id": input_device_id,
        "output_device_id": output_device_id,
        "voice_profile_path": requested_voice_profile,
        "preset_voice": requested_preset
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

    let payload = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Failed to read voice changer response: {e}"))?;
    Ok(VoiceChangerStartResponse {
        status: payload
            .get("status")
            .and_then(|value| value.as_str())
            .unwrap_or("started")
            .to_string(),
        inference_backend: payload
            .get("inference_backend")
            .and_then(|value| value.as_str())
            .unwrap_or("unavailable")
            .to_string(),
        demo_mode: payload
            .get("demo_mode")
            .and_then(|value| value.as_bool())
            .unwrap_or(true),
        message: payload
            .get("message")
            .or_else(|| payload.get("note"))
            .and_then(|value| value.as_str())
            .unwrap_or("DEMO MODE: amplitude-only passthrough. No target voice is applied.")
            .to_string(),
    })
}

#[tauri::command]
pub async fn stop_voice_changer(app: tauri::AppHandle) -> Result<(), String> {
    ensure_server_running(&app).await?;

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(10))?;
    let _ = client.post(stop_url()).send().await;
    Ok(())
}

#[tauri::command]
pub async fn kill_voice_changer_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_free_demo_start_request_is_allowed() {
        assert!(validate_demo_start_request("", "").is_ok());
        assert!(validate_demo_start_request("   ", "\t").is_ok());
    }

    #[test]
    fn profile_backed_start_request_is_rejected() {
        let err = validate_demo_start_request("C:/voices/example.wav", "")
            .expect_err("profile-backed voice changer start should be rejected");
        assert!(err.contains("demo-only"));
        assert!(err.contains("RVC inference is not implemented"));
    }

    #[test]
    fn preset_start_request_is_rejected() {
        let err = validate_demo_start_request("", "robotic")
            .expect_err("preset voice changer start should be rejected");
        assert!(err.contains("target voice profiles and presets cannot be applied"));
    }
}
