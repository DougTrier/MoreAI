// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! image_editor.rs — More AI Picture Editor backend (port 7871)
//! ==============================================================
//! Manages the Python image_server.py subprocess and exposes Tauri
//! commands for GPU detection, background removal, upscaling, and
//! screen capture.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../image_server.py");
const SERVER_PORT: u16 = 7871;
static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn api_url(path: &str) -> String {
    format!("http://127.0.0.1:{SERVER_PORT}{path}")
}

// ── Server lifecycle ──────────────────────────────────────────────────────────

async fn server_alive() -> bool {
    super::python_sidecar::server_alive(SERVER_PORT, "image_server").await
}

async fn write_script(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    super::python_sidecar::write_script_if_changed(
        &dir,
        "image_server.py",
        SERVER_SCRIPT.as_bytes(),
    )
    .await
}

/// Start the image processing server, auto-installing dependencies if needed.
/// IMG-8-1
#[tauri::command]
pub async fn start_image_server(app: AppHandle) -> Result<(), String> {
    if server_alive().await {
        return Ok(());
    }

    let _ = app.emit(
        "image:progress",
        serde_json::json!({ "msg": "Starting Image server…" }),
    );

    let python = super::python_sidecar::get_preferred_python(&app).await?;
    let script = write_script(&app).await?;

    // In dev: auto-install if missing. In production these are bundled in python_env.zip.
    // rembg and Pillow are included via build-release.ps1.
    let minimal_deps = ["fastapi", "uvicorn", "PIL"];
    for dep in &minimal_deps {
        let check = std::process::Command::new(&python)
            .args(["-c", &format!("import {}", dep.to_lowercase())])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !check {
            let _ = app.emit(
                "image:progress",
                serde_json::json!({ "msg": format!("Installing {dep} (dev only)…") }),
            );
            let pkg = if *dep == "PIL" { "Pillow" } else { dep };
            std::process::Command::new(&python)
                .args(["-m", "pip", "install", "--quiet", pkg])
                .status()
                .ok();
        }
    }

    #[cfg(target_os = "windows")]
    let mut child = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new(&python)
            .arg(&script)
            .arg("--token")
            .arg(crate::server_auth::get_session_token()) // CAT-5-002
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?
    };
    #[cfg(not(target_os = "windows"))]
    let mut child = std::process::Command::new(&python)
        .arg(&script)
        .arg("--token")
        .arg(crate::server_auth::get_session_token()) // CAT-5-002
        .spawn()
        .map_err(|e| e.to_string())?;

    let pid = child.id();
    if let Ok(mut g) = SERVER_PID.lock() {
        *g = Some(pid);
    }
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Image Server");
    std::thread::spawn(move || {
        let _ = child.wait();
        crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        if let Ok(mut slot) = SERVER_PID.lock() {
            if *slot == Some(pid) {
                *slot = None;
            }
        }
    });

    for i in 0..60u32 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if server_alive().await {
            let _ = app.emit(
                "image:progress",
                serde_json::json!({ "msg": "Image server ready ✓" }),
            );
            return Ok(());
        }
        if i % 10 == 9 {
            let _ = app.emit(
                "image:progress",
                serde_json::json!({ "msg": format!("Waiting… {}s", (i+1)/2) }),
            );
        }
    }
    Err("Image server failed to start within 30 s.".into())
}

/// Check if image server is alive. IMG-8-2
#[tauri::command]
pub async fn image_server_health() -> bool {
    server_alive().await
}

/// Build an authenticated reqwest client for the image server. CAT-5-002
fn auth_client(timeout: Duration) -> Result<reqwest::Client, String> {
    super::python_sidecar::auth_client(timeout)
}

/// Stop the image server.
#[tauri::command]
pub async fn stop_image_server() -> Result<(), String> {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            #[cfg(target_os = "windows")]
            std::process::Command::new("taskkill")
                .args(["/F", "/PID", &pid.to_string()])
                .output()
                .ok();
            #[cfg(not(target_os = "windows"))]
            std::process::Command::new("kill")
                .args(["-9", &pid.to_string()])
                .output()
                .ok();
            crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        }
    }
    Ok(())
}

// ── GPU info ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct GpuInfo {
    pub gpu_name: String,
    pub vram_gb: f64,
    pub has_cuda: bool,
}

/// Get GPU/VRAM information. IMG-8-6
#[tauri::command]
pub async fn get_image_gpu_info(app: AppHandle) -> Result<GpuInfo, String> {
    if !server_alive().await {
        start_image_server(app).await?;
    }
    let client = auth_client(Duration::from_secs(10))?;
    let resp: serde_json::Value = client
        .get(api_url("/gpu_info"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(GpuInfo {
        gpu_name: resp["gpu_name"].as_str().unwrap_or("Unknown").to_string(),
        vram_gb: resp["vram_gb"].as_f64().unwrap_or(0.0),
        has_cuda: resp["has_cuda"].as_bool().unwrap_or(false),
    })
}

// ── Image processing ──────────────────────────────────────────────────────────

async fn image_to_b64(path: &str) -> Result<String, String> {
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| format!("Cannot read image: {e}"))?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

async fn b64_to_png(b64: &str, dest: &std::path::Path) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| e.to_string())?;
    tokio::fs::write(dest, &bytes)
        .await
        .map_err(|e| e.to_string())
}

/// Remove background from an image using U2Net (CPU). IMG-8-3
#[tauri::command]
pub async fn remove_background(app: AppHandle, image_path: String) -> Result<String, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    let b64 = image_to_b64(&image_path).await?;
    let client = auth_client(Duration::from_secs(120))?;
    let resp: serde_json::Value = client
        .post(api_url("/remove_background"))
        .json(&serde_json::json!({ "image_b64": b64 }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if !resp["success"].as_bool().unwrap_or(false) {
        return Err(resp["error"]
            .as_str()
            .unwrap_or("Background removal failed")
            .to_string());
    }

    let result_b64 = resp["image_b64"].as_str().ok_or("No result image")?;
    let out_path = {
        let input = std::path::Path::new(&image_path);
        let stem = input.file_stem().unwrap_or_default().to_string_lossy();
        let dir = input.parent().unwrap_or(std::path::Path::new("."));
        dir.join(format!("{stem}_nobg.png"))
    };
    b64_to_png(result_b64, &out_path).await?;
    Ok(out_path.to_string_lossy().to_string())
}

/// Upscale an image 2× or 4×. IMG-8-4
#[tauri::command]
pub async fn upscale_image(
    app: AppHandle,
    image_path: String,
    scale: u32,
) -> Result<String, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    let b64 = image_to_b64(&image_path).await?;
    let client = auth_client(Duration::from_secs(300))?;
    let resp: serde_json::Value = client
        .post(api_url("/upscale"))
        .json(&serde_json::json!({ "image_b64": b64, "scale": scale }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if !resp["success"].as_bool().unwrap_or(false) {
        return Err(resp["error"]
            .as_str()
            .unwrap_or("Upscale failed")
            .to_string());
    }

    let result_b64 = resp["image_b64"].as_str().ok_or("No result image")?;
    let out_path = {
        let input = std::path::Path::new(&image_path);
        let stem = input.file_stem().unwrap_or_default().to_string_lossy();
        let dir = input.parent().unwrap_or(std::path::Path::new("."));
        dir.join(format!("{stem}_x{scale}.png"))
    };
    b64_to_png(result_b64, &out_path).await?;
    Ok(out_path.to_string_lossy().to_string())
}

/// Apply image adjustments (brightness, contrast, saturation, temperature, sharpness). IMG-8-5
#[tauri::command]
pub async fn adjust_image(
    app: AppHandle,
    image_path: String,
    brightness: f64,
    contrast: f64,
    saturation: f64,
    temperature: f64,
    sharpness: f64,
) -> Result<String, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    let b64 = image_to_b64(&image_path).await?;
    let client = auth_client(Duration::from_secs(60))?;
    let resp: serde_json::Value = client
        .post(api_url("/adjust"))
        .json(&serde_json::json!({
            "image_b64": b64,
            "brightness": brightness, "contrast": contrast,
            "saturation": saturation, "temperature": temperature,
            "sharpness": sharpness
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if !resp["success"].as_bool().unwrap_or(false) {
        return Err(resp["error"]
            .as_str()
            .unwrap_or("Adjust failed")
            .to_string());
    }

    let result_b64 = resp["image_b64"].as_str().ok_or("No result image")?;
    let out_path = {
        let input = std::path::Path::new(&image_path);
        let stem = input.file_stem().unwrap_or_default().to_string_lossy();
        let dir = input.parent().unwrap_or(std::path::Path::new("."));
        dir.join(format!("{stem}_adjusted.png"))
    };
    b64_to_png(result_b64, &out_path).await?;
    Ok(out_path.to_string_lossy().to_string())
}

/// List available AI models and their download status.
#[tauri::command]
pub async fn list_image_models(app: AppHandle) -> Result<serde_json::Value, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }
    let client = auth_client(Duration::from_secs(10))?;
    let resp = client
        .get(api_url("/models"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(resp)
}

/// Download a model with SSE progress events. IMG-4-I-7
#[tauri::command]
pub async fn download_image_model(app: AppHandle, model_name: String) -> Result<(), String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    use futures::StreamExt;
    let client = auth_client(Duration::from_secs(1800))?;
    let resp = client
        .post(api_url("/download_model"))
        .json(&serde_json::json!({ "model_name": model_name }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&data);
        for line in text.lines() {
            if let Some(json_str) = line.strip_prefix("data: ") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
                    let _ = app.emit("image:download_progress", &v);
                    if v["complete"].as_bool().unwrap_or(false) {
                        return Ok(());
                    }
                    if let Some(err) = v["error"].as_str() {
                        return Err(err.to_string());
                    }
                }
            }
        }
    }
    Ok(())
}

// ── Screen capture ────────────────────────────────────────────────────────────

/// Return the app data directory path for the frontend to construct temp paths.
#[tauri::command]
pub async fn get_app_data_dir(app: AppHandle) -> Result<String, String> {
    app.path()
        .app_data_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.to_string())
}

/// Capture the full screen to a temp PNG via Python PIL (cross-platform). IMG-8-7 (step 1)
/// The frontend then shows the screenshot with a drag-selection crop overlay.
#[tauri::command]
pub async fn capture_screen_to_temp(app: AppHandle) -> Result<String, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    let temp_path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(format!(
            "screen_cap_{}.png",
            chrono::Local::now().format("%Y%m%d_%H%M%S")
        ));

    // Use Python with PIL/Pillow for cross-platform screenshot
    let python = super::python_sidecar::get_preferred_python(&app).await?;
    let script = format!(
        "from PIL import ImageGrab; ImageGrab.grab(all_screens=True).save(r'{}')",
        temp_path.to_string_lossy().replace('\\', "/")
    );

    let output = tokio::process::Command::new(&python)
        .args(["-c", &script])
        .output()
        .await
        .map_err(|e| format!("Screen capture failed: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Screen capture error: {err}"));
    }

    if !temp_path.exists() {
        return Err("Screenshot file was not created.".into());
    }

    Ok(temp_path.to_string_lossy().to_string())
}

/// Capture the More AI app window using screen capture via Python PIL. IMG-8-8
/// Returns the temp file path; frontend handles Save As dialog.
#[tauri::command]
pub async fn capture_app_window(app: AppHandle) -> Result<String, String> {
    use tauri::Manager;

    // Get the window position/size for cropping
    let window = app
        .get_webview_window("main")
        .ok_or("Main window not found")?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;

    let temp = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(format!(
            "app_cap_{}.png",
            chrono::Local::now().format("%Y%m%d_%H%M%S")
        ));

    let python = super::python_sidecar::get_preferred_python(&app).await?;
    let script = format!(
        "from PIL import ImageGrab; img = ImageGrab.grab(bbox=({},{},{},{}), all_screens=True); img.save(r'{}')",
        pos.x, pos.y, pos.x + size.width as i32, pos.y + size.height as i32,
        temp.to_string_lossy().replace('\\', "/")
    );

    let output = tokio::process::Command::new(&python)
        .args(["-c", &script])
        .output()
        .await
        .map_err(|e| format!("Capture failed: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Window capture error: {err}"));
    }

    Ok(temp.to_string_lossy().to_string())
}
