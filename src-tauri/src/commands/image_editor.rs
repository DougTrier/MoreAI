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
use tauri::{AppHandle, Emitter, Manager, State};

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

async fn server_script_needs_refresh(app: &AppHandle) -> Result<bool, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = dir.join("image_server.py");
    match tokio::fs::read(&path).await {
        Ok(existing) => Ok(existing != SERVER_SCRIPT.as_bytes()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(format!("Cannot inspect image server script: {e}")),
    }
}

/// Start the image processing server, auto-installing dependencies if needed.
/// IMG-8-1
#[tauri::command]
pub async fn start_image_server(app: AppHandle) -> Result<(), String> {
    let script_needs_refresh = server_script_needs_refresh(&app).await?;
    if server_alive().await {
        if script_needs_refresh {
            let _ = app.emit(
                "image:progress",
                serde_json::json!({ "msg": "Refreshing Image server code..." }),
            );
            let _ = stop_image_server().await;
            for _ in 0..10u32 {
                if !server_alive().await {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            if server_alive().await {
                crate::commands::port_manager::force_kill_managed_port(app.clone(), SERVER_PORT)?;
            }
            for _ in 0..20u32 {
                if !server_alive().await {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            if server_alive().await {
                return Err(
                    "Image server is still running old code and could not be restarted.".into(),
                );
            }
        } else {
            return Ok(());
        }
    }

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
        let mut check_cmd = std::process::Command::new(&python);
        crate::commands::process_utils::hide_window(&mut check_cmd);
        let check = check_cmd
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
            let mut pip_cmd = std::process::Command::new(&python);
            crate::commands::process_utils::hide_window(&mut pip_cmd);
            pip_cmd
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

#[derive(Serialize, Deserialize)]
pub struct GenerateImageRequest {
    pub prompt: String,
    pub negative_prompt: Option<String>,
    pub model_name: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub steps: Option<u32>,
    pub cfg_scale: Option<f64>,
    pub seed: Option<i64>,
    pub source: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct GenerateOnlineImageRequest {
    pub model_id: String,
    pub prompt: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub seed: Option<i64>,
    pub source: Option<String>,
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

/// Return generation backend capability information for the Picture Editor.
#[tauri::command]
pub async fn get_image_generation_capabilities(
    app: AppHandle,
) -> Result<serde_json::Value, String> {
    if !server_alive().await {
        start_image_server(app).await?;
    }
    let client = auth_client(Duration::from_secs(10))?;
    let resp = client
        .get(api_url("/generation_capabilities"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(resp)
}

/// Install the local diffusion runtime after explicit user opt-in.
#[tauri::command]
pub async fn install_image_generation_runtime(app: AppHandle) -> Result<serde_json::Value, String> {
    if !server_alive().await {
        start_image_server(app).await?;
    }
    let client = auth_client(Duration::from_secs(1800))?;
    let resp: serde_json::Value = client
        .post(api_url("/install_generation_runtime"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    if !resp["success"].as_bool().unwrap_or(false) {
        return Err(resp["error"]
            .as_str()
            .unwrap_or("Local image runtime install failed")
            .to_string());
    }
    Ok(resp)
}

async fn image_to_b64(path: &str) -> Result<String, String> {
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| format!("Cannot read image: {e}"))?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

fn mime_for_image_path(path: &str) -> &'static str {
    match std::path::Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        _ => "image/png",
    }
}

/// Read a local image as a data URL so canvas export stays origin-clean.
#[tauri::command]
pub async fn image_file_data_url(image_path: String) -> Result<String, String> {
    let bytes = tokio::fs::read(&image_path)
        .await
        .map_err(|e| format!("Cannot read image for export: {e}"))?;
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!(
        "data:{};base64,{b64}",
        mime_for_image_path(&image_path)
    ))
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

/// Generate a new image from text or speech and cache the PNG plus metadata.
#[tauri::command]
pub async fn generate_image(
    app: AppHandle,
    request: GenerateImageRequest,
) -> Result<serde_json::Value, String> {
    if !server_alive().await {
        start_image_server(app.clone()).await?;
    }

    if request.prompt.trim().is_empty() {
        return Err("Prompt is required.".into());
    }

    let prompt_for_event = request.prompt.clone();
    let model_for_event = request.model_name.clone();
    let _ = app.emit(
        "image:generation_progress",
        serde_json::json!({
            "status": "running",
            "prompt": prompt_for_event,
            "model_name": model_for_event,
        }),
    );

    let client = auth_client(Duration::from_secs(1800))?;
    let resp = client
        .post(api_url("/generate"))
        .json(&request)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let value: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    if !value["success"].as_bool().unwrap_or(false) {
        let error = value["error"]
            .as_str()
            .unwrap_or("Image generation failed")
            .to_string();
        let _ = app.emit(
            "image:generation_progress",
            serde_json::json!({ "status": "error", "error": error }),
        );
        return Err(error);
    }

    let _ = app.emit(
        "image:generation_progress",
        serde_json::json!({
            "status": "complete",
            "generation_id": value["generation_id"],
            "image_path": value["image_path"],
            "engine": value["engine"],
            "warning": value["warning"],
        }),
    );

    Ok(value)
}

fn slug_for_filename(value: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in value.chars().flat_map(|c| c.to_lowercase()) {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 64 {
            break;
        }
    }
    out.trim_matches('-').to_string()
}

async fn resolve_model_api_key(
    model_id: &str,
    provider_type: &str,
    api_key_ref: &str,
) -> Result<String, String> {
    let mut refs = Vec::new();
    if !api_key_ref.trim().is_empty() {
        refs.push(api_key_ref.to_string());
    }
    refs.push(model_id.to_string());
    refs.push(format!("direct_key_{provider_type}"));
    refs.push(format!("{provider_type}_global"));
    if provider_type == "openai" {
        refs.push("openai_global".to_string());
    } else if provider_type == "google" {
        refs.push("google_api".to_string());
        refs.push("gemini_global".to_string());
        refs.push("gemini_api_key".to_string());
    } else if provider_type == "openrouter" {
        refs.push("openrouter_api_key".to_string());
    }

    for key_ref in refs {
        let key = crate::key_store::retrieve_key(&key_ref)
            .await
            .unwrap_or_default();
        if !key.trim().is_empty() {
            return Ok(key);
        }
    }
    Err(format!(
        "No API key is configured for provider '{provider_type}'. Add the key, then generate again."
    ))
}

fn openai_image_size(model_name: &str, width: u32, height: u32) -> String {
    let lower = model_name.to_ascii_lowercase();
    if lower.contains("dall-e-3") {
        if width > height {
            "1792x1024".to_string()
        } else if height > width {
            "1024x1792".to_string()
        } else {
            "1024x1024".to_string()
        }
    } else {
        let w = if width >= 1024 { 1024 } else { 512 };
        let h = if height >= 1024 { 1024 } else { 512 };
        format!("{w}x{h}")
    }
}

fn image_aspect_ratio(width: u32, height: u32) -> &'static str {
    if width > height.saturating_mul(5) / 4 {
        "16:9"
    } else if height > width.saturating_mul(5) / 4 {
        "9:16"
    } else if width > height {
        "4:3"
    } else if height > width {
        "3:4"
    } else {
        "1:1"
    }
}

fn route_is_openrouter(provider_type: &str, endpoint_url: &str, api_key_ref: &str) -> bool {
    provider_type == "openrouter"
        || api_key_ref == "openrouter_api_key"
        || endpoint_url.contains("openrouter.ai")
}

fn route_is_google(provider_type: &str, endpoint_url: &str) -> bool {
    provider_type == "google" || endpoint_url.contains("generativelanguage.googleapis.com")
}

fn is_openai_image_model_name(model_name: &str) -> bool {
    let lower = model_name.to_ascii_lowercase();
    lower.contains("dall-e") || lower.contains("gpt-image")
}

fn decode_data_url(value: &str) -> Option<Vec<u8>> {
    let comma = value.find(',')?;
    let (prefix, data) = value.split_at(comma);
    if !prefix.to_ascii_lowercase().starts_with("data:image/") {
        return None;
    }
    let b64 = data.trim_start_matches(',');
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(b64).ok()
}

fn find_http_url_in_text(text: &str) -> Option<String> {
    let start = text.find("https://").or_else(|| text.find("http://"))?;
    let tail = &text[start..];
    let end = tail
        .find(|ch: char| ch.is_whitespace() || ch == '"' || ch == '\'' || ch == ')' || ch == ']')
        .unwrap_or(tail.len());
    let url = tail[..end]
        .trim_end_matches(&[',', '.', ';'][..])
        .to_string();
    if url.starts_with("http://") || url.starts_with("https://") {
        Some(url)
    } else {
        None
    }
}

fn find_image_data_url(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => {
            if text.starts_with("data:image/") && decode_data_url(text).is_some() {
                Some(text.clone())
            } else {
                None
            }
        }
        serde_json::Value::Array(items) => items.iter().find_map(find_image_data_url),
        serde_json::Value::Object(map) => {
            for key in ["url", "image_url", "imageUrl"] {
                if let Some(found) = map.get(key).and_then(find_image_data_url) {
                    return Some(found);
                }
            }
            map.values().find_map(find_image_data_url)
        }
        _ => None,
    }
}

fn find_image_b64(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(_) => None,
        serde_json::Value::Array(items) => items.iter().find_map(find_image_b64),
        serde_json::Value::Object(map) => {
            for key in ["b64_json", "data", "base64"] {
                if let Some(text) = map.get(key).and_then(|v| v.as_str()) {
                    if !text.trim().is_empty() {
                        return Some(text.to_string());
                    }
                }
            }
            for key in ["inlineData", "inline_data", "image_url", "imageUrl"] {
                if let Some(found) = map.get(key).and_then(find_image_b64) {
                    return Some(found);
                }
            }
            map.values().find_map(find_image_b64)
        }
        _ => None,
    }
}

fn find_image_url(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => find_http_url_in_text(text),
        serde_json::Value::Array(items) => items.iter().find_map(find_image_url),
        serde_json::Value::Object(map) => {
            for key in ["url", "image_url", "imageUrl"] {
                if let Some(text) = map.get(key).and_then(|v| v.as_str()) {
                    if text.starts_with("http://") || text.starts_with("https://") {
                        return Some(text.to_string());
                    }
                }
            }
            map.values().find_map(find_image_url)
        }
        _ => None,
    }
}

async fn image_bytes_from_payload(
    client: &reqwest::Client,
    payload: &serde_json::Value,
) -> Result<Vec<u8>, String> {
    if let Some(data_url) = find_image_data_url(payload) {
        return decode_data_url(&data_url).ok_or_else(|| {
            "Hosted image response contained an invalid image data URL.".to_string()
        });
    }
    if let Some(b64) = find_image_b64(payload) {
        use base64::Engine;
        return base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Hosted image base64 decode failed: {e}"));
    }
    if let Some(url) = find_image_url(payload) {
        return download_image_bytes(client, &url).await;
    }
    Err("Hosted image generation did not return image bytes or an image URL.".into())
}

async fn download_image_bytes(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Image download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Image download failed with HTTP {}", resp.status()));
    }
    resp.bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| format!("Image download failed: {e}"))
}

/// Generate an image through a configured hosted image model.
#[tauri::command]
pub async fn generate_online_image(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    request: GenerateOnlineImageRequest,
) -> Result<serde_json::Value, String> {
    let prompt = request.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("Prompt is required.".into());
    }
    let model_id = request.model_id.clone();
    let source = request
        .source
        .clone()
        .unwrap_or_else(|| "typed".to_string());

    use sqlx::Row;

    let row = sqlx::query(
        "SELECT provider_type, endpoint_url, api_key_ref, model_name, display_name
         FROM models WHERE id = ? AND enabled = 1",
    )
    .bind(&model_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("Failed to load image model: {e}"))?
    .ok_or_else(|| "Selected image model was not found or is disabled.".to_string())?;

    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let endpoint_url: String = row.try_get("endpoint_url").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let display_name: String = row
        .try_get("display_name")
        .unwrap_or_else(|_| model_name.clone());
    let is_openrouter = route_is_openrouter(&provider_type, &endpoint_url, &api_key_ref);
    let is_google = route_is_google(&provider_type, &endpoint_url);

    let can_try_openai_images = !is_google
        && !is_openrouter
        && (provider_type == "openai"
            || provider_type == "custom_openai"
            || is_openai_image_model_name(&model_name));
    if !is_google && !is_openrouter && !can_try_openai_images {
        return Err(format!(
            "{display_name} is image-capable, but More AI does not have a safe hosted generator adapter for provider '{provider_type}' yet."
        ));
    }

    let api_key = resolve_model_api_key(&model_id, &provider_type, &api_key_ref).await?;
    let base = if endpoint_url.trim().is_empty() {
        if is_google {
            "https://generativelanguage.googleapis.com".to_string()
        } else if is_openrouter {
            "https://openrouter.ai/api/v1".to_string()
        } else {
            "https://api.openai.com/v1".to_string()
        }
    } else {
        endpoint_url.trim_end_matches('/').to_string()
    };

    let width = request.width.unwrap_or(1024);
    let height = request.height.unwrap_or(1024);
    let api_size = openai_image_size(&model_name, width, height);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let _ = app.emit(
        "image:generation_progress",
        serde_json::json!({
            "status": "running",
            "prompt": prompt.clone(),
            "model_name": model_name.clone(),
            "provider_type": provider_type.clone(),
            "route": "api",
        }),
    );

    let started = chrono::Utc::now();
    let bytes = if is_google {
        let bare_model = model_name.trim_start_matches("models/");
        let google_base = base
            .trim_end_matches("/v1beta/openai")
            .trim_end_matches("/v1beta")
            .trim_end_matches('/');
        let body = serde_json::json!({
            "contents": [{
                "role": "user",
                "parts": [{ "text": prompt.clone() }]
            }],
            "generationConfig": {
                "responseModalities": ["TEXT", "IMAGE"],
                "imageConfig": {
                    "aspectRatio": image_aspect_ratio(width, height)
                }
            }
        });
        let resp = client
            .post(format!(
                "{google_base}/v1beta/models/{bare_model}:generateContent"
            ))
            .header("x-goog-api-key", &api_key)
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Google image generation failed: {e}"))?;
        let status = resp.status();
        let payload: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Google image generation returned invalid JSON: {e}"))?;
        if !status.is_success() {
            let message = payload["error"]["message"]
                .as_str()
                .unwrap_or("Google image generation failed");
            let _ = app.emit(
                "image:generation_progress",
                serde_json::json!({ "status": "error", "error": message }),
            );
            return Err(message.to_string());
        }
        image_bytes_from_payload(&client, &payload).await?
    } else if is_openrouter {
        let mut body = serde_json::json!({
            "model": model_name.clone(),
            "messages": [{
                "role": "user",
                "content": prompt.clone()
            }],
            "modalities": ["image", "text"],
            "stream": false,
        });
        if let Some(object) = body.as_object_mut() {
            object.insert(
                "image_config".to_string(),
                serde_json::json!({
                    "aspect_ratio": image_aspect_ratio(width, height),
                    "size": api_size,
                }),
            );
        }
        let resp = client
            .post(format!("{base}/chat/completions"))
            .bearer_auth(&api_key)
            .header("HTTP-Referer", "https://more-ai.trier.os")
            .header("X-Title", "More AI by Trier OS")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("OpenRouter image generation failed: {e}"))?;
        let status = resp.status();
        let payload: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("OpenRouter image generation returned invalid JSON: {e}"))?;
        if !status.is_success() {
            let message = payload["error"]["message"]
                .as_str()
                .unwrap_or("OpenRouter image generation failed");
            let _ = app.emit(
                "image:generation_progress",
                serde_json::json!({ "status": "error", "error": message }),
            );
            return Err(message.to_string());
        }
        image_bytes_from_payload(&client, &payload).await?
    } else {
        let body = serde_json::json!({
            "model": model_name.clone(),
            "prompt": prompt.clone(),
            "n": 1,
            "size": api_size,
        });

        let resp = client
            .post(format!("{base}/images/generations"))
            .bearer_auth(&api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Hosted image generation failed: {e}"))?;

        let status = resp.status();
        let payload: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Hosted image generation returned invalid JSON: {e}"))?;
        if !status.is_success() {
            let message = payload["error"]["message"]
                .as_str()
                .unwrap_or("Hosted image generation failed");
            let _ = app.emit(
                "image:generation_progress",
                serde_json::json!({ "status": "error", "error": message }),
            );
            return Err(message.to_string());
        }
        image_bytes_from_payload(&client, &payload).await?
    };

    let generation_id = uuid::Uuid::new_v4().to_string();
    let day_dir = dirs::home_dir()
        .ok_or("Cannot resolve home directory for generation cache")?
        .join(".more_ai")
        .join("image_generations")
        .join(chrono::Local::now().format("%Y-%m-%d").to_string());
    tokio::fs::create_dir_all(&day_dir)
        .await
        .map_err(|e| format!("Cannot create image generation cache: {e}"))?;
    let stem = format!(
        "{}_{}_{}",
        chrono::Local::now().format("%H%M%S"),
        slug_for_filename(&prompt),
        &generation_id[..8]
    );
    let image_path = day_dir.join(format!("{stem}.png"));
    let metadata_path = day_dir.join(format!("{stem}.json"));
    tokio::fs::write(&image_path, bytes)
        .await
        .map_err(|e| format!("Cannot write hosted image: {e}"))?;

    let duration_ms = (chrono::Utc::now() - started).num_milliseconds();
    let fingerprint = {
        let stable = serde_json::json!({
            "generation_type": "txt2img",
            "prompt": prompt.clone(),
            "model_name": model_name.clone(),
            "model_id": model_id.clone(),
            "provider_type": provider_type.clone(),
            "width": width,
            "height": height,
            "source": source.clone(),
        });
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(stable.to_string().as_bytes());
        hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    };

    let metadata = serde_json::json!({
        "success": true,
        "generation_id": generation_id,
        "generation_type": "txt2img",
        "fingerprint": fingerprint,
        "prompt": prompt.clone(),
        "negative_prompt": "",
        "model_id": model_id.clone(),
        "model_name": model_name.clone(),
        "provider_type": provider_type.clone(),
        "engine": "hosted_api",
        "is_real_model": true,
        "seed": request.seed.unwrap_or(0),
        "width": width,
        "height": height,
        "api_size": api_size,
        "steps": 0,
        "cfg_scale": 0,
        "source": source.clone(),
        "image_path": image_path.to_string_lossy(),
        "metadata_path": metadata_path.to_string_lossy(),
        "duration_ms": duration_ms,
        "created_at": chrono::Utc::now().to_rfc3339(),
        "warning": null,
    });
    tokio::fs::write(
        &metadata_path,
        serde_json::to_vec_pretty(&metadata).map_err(|e| e.to_string())?,
    )
    .await
    .map_err(|e| format!("Cannot write hosted image metadata: {e}"))?;

    let _ = app.emit(
        "image:generation_progress",
        serde_json::json!({
            "status": "complete",
            "generation_id": metadata["generation_id"],
            "image_path": metadata["image_path"],
            "engine": "hosted_api",
        }),
    );

    Ok(metadata)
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

    let mut cap_cmd = tokio::process::Command::new(&python);
    crate::commands::process_utils::hide_window_tokio(&mut cap_cmd);
    let output = cap_cmd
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

    let mut win_cmd = tokio::process::Command::new(&python);
    crate::commands::process_utils::hide_window_tokio(&mut win_cmd);
    let output = win_cmd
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
