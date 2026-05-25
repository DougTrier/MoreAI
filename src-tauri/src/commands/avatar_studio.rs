// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// avatar_server.py embedded below — rebuild triggers on .py change

//! commands/avatar_studio.rs — Phase 18 AI Avatar & Motion Studio
//! ================================================================
//! Manages avatar_server.py (port 7870) and routes SSE generation
//! streams to the Tauri frontend.
//!
//! Features:
//!   18A — AI Talking Avatar: photo + audio → lip-synced mp4 (SadTalker / MuseTalk)
//!   18B — Motion Capture: video → BVH / JSON animation data (MediaPipe Holistic)
//!   18C — Character Animation Pipeline: script → voice → avatar video
//!   History — SQLite-backed job history for avatar and motion capture runs

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../avatar_server.py");
const SERVER_PORT:   u16  = 7870;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/") }
fn avatar_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/generate_avatar") }
fn motion_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/extract_motion") }
fn pipeline_url() -> String { format!("http://127.0.0.1:{SERVER_PORT}/run_pipeline") }
fn outputs_url()  -> String { format!("http://127.0.0.1:{SERVER_PORT}/outputs_list") }

// ── Event emitters ────────────────────────────────────────────────────────────

fn emit_progress(app: &tauri::AppHandle, session_id: &str, payload: serde_json::Value) {
    let _ = app.emit(&format!("avatar:progress:{session_id}"), payload);
}
fn emit_done(app: &tauri::AppHandle, session_id: &str, payload: serde_json::Value) {
    let _ = app.emit(&format!("avatar:done:{session_id}"), payload);
}
fn emit_error(app: &tauri::AppHandle, session_id: &str, msg: impl Into<String>) {
    let _ = app.emit(&format!("avatar:error:{session_id}"), serde_json::json!({ "error": msg.into() }));
}
fn emit_install(app: &tauri::AppHandle, msg: impl Into<String>) {
    let _ = app.emit("avatar:install", serde_json::json!({ "msg": msg.into() }));
}

// ── Server lifecycle ──────────────────────────────────────────────────────────

async fn server_alive() -> bool {
    let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(2)).build() else {
        return false;
    };
    c.get(health_url()).send().await.is_ok()
}

fn no_window_cmd(prog: &str) -> std::process::Command {
    let mut c = std::process::Command::new(prog);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x08000000); }
    c
}

fn no_window_tokio(prog: impl AsRef<std::ffi::OsStr>) -> tokio::process::Command {
    let mut c = tokio::process::Command::new(prog);
    #[cfg(windows)] { c.creation_flags(0x08000000); }
    c
}

fn pid_on_port(port: u16) -> Option<u32> {
    #[cfg(target_os = "windows")] {
        let out = no_window_cmd("netstat").args(["-ano"]).output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let needle = format!(":{port} ");
        for line in text.lines() {
            if line.contains(&needle) && line.to_uppercase().contains("LISTENING") {
                if let Some(pid) = line.split_whitespace().last().and_then(|s| s.parse::<u32>().ok()) {
                    if pid != 0 { return Some(pid); }
                }
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))] {
        let out = std::process::Command::new("lsof").args(["-ti", &format!(":{port}")]).output().ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse::<u32>().ok()
    }
}

fn kill_process(pid: u32) {
    #[cfg(target_os = "windows")] {
        let _ = no_window_cmd("taskkill").args(["/F", "/PID", &pid.to_string()]).status();
    }
    #[cfg(not(target_os = "windows"))] {
        let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
}

fn kill_server() {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() { kill_process(pid); }
    }
    if let Some(pid) = pid_on_port(SERVER_PORT) { kill_process(pid); }
}

async fn runs_ok(cmd: &str, args: &[&str]) -> bool {
    no_window_tokio(cmd).args(args).status().await.map_or(false, |s| s.success())
}
async fn runs_ok_path(cmd: &Path, args: &[&str]) -> bool {
    no_window_tokio(cmd).args(args).status().await.map_or(false, |s| s.success())
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await { return Ok(PathBuf::from(cmd)); }
    }
    let embedded = app.path().app_data_dir().map_err(|e| e.to_string())?
        .join("python_embed").join("python.exe");
    if embedded.exists() { return Ok(embedded); }
    Err("Python 3.10+ required.".to_string())
}

async fn pip(py: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd_args = vec!["-m", "pip", "install", "--quiet"];
    cmd_args.extend_from_slice(args);
    let ok = no_window_tokio(py).args(&cmd_args)
        .env("PYTHONUTF8", "1").status().await
        .map_err(|e| format!("pip: {e}"))?.success();
    if ok { Ok(()) } else { Err("pip non-zero exit".to_string()) }
}

async fn ensure_deps(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let fast = "import fastapi; import uvicorn; import PIL";
    if runs_ok_path(py, &["-c", fast]).await { return Ok(()); }
    emit_install(app, "Installing avatar studio packages (fastapi, Pillow — one-time)…");
    pip(py, &["fastapi", "uvicorn", "Pillow", "pyttsx3"]).await
        .map_err(|e| format!("Package install failed: {e}"))?;
    emit_install(app, "Avatar studio packages installed ✓");
    Ok(())
}

fn extract_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("avatar_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut child = no_window_cmd(&py.to_string_lossy()).arg(script).spawn()
        .map_err(|e| format!("Cannot start avatar server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| { eprintln!("[MUTEX-POISON] {}:{}", file!(), line!()); e.into_inner() }) = Some(pid);
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

async fn ensure_server(app: &tauri::AppHandle) -> Result<(), String> {
    if server_alive().await { return Ok(()); }
    emit_install(app, "Starting avatar studio engine…");
    let py     = get_python(app).await?;
    ensure_deps(app, &py).await?;
    let script = extract_script(app)?;
    launch_server(&script, &py)?;
    for i in 0..60u32 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if server_alive().await {
            emit_install(app, "Avatar studio engine ready ✓");
            return Ok(());
        }
        if i == 10 { emit_install(app, "Checking for SadTalker / MuseTalk…"); }
    }
    Err("Avatar server did not start in 60 seconds.".to_string())
}

// ── SSE consumer ──────────────────────────────────────────────────────────────

async fn consume_sse(
    app: tauri::AppHandle,
    session_id: String,
    url: String,
    body: serde_json::Value,
) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(1800))
        .build()
        .unwrap_or_default();

    let resp = match client.post(&url).json(&body).send().await {
        Ok(r) => r,
        Err(e) => { emit_error(&app, &session_id, e.to_string()); return; }
    };

    let mut buf = String::new();
    let mut bytes = resp.bytes_stream();
    use futures::StreamExt;

    while let Some(Ok(chunk)) = bytes.next().await {
        buf.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buf.find("\n\n") {
            let line = buf[..pos].trim().to_string();
            buf.drain(..pos + 2);
            if let Some(json_str) = line.strip_prefix("data: ") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
                    let status = v["status"].as_str().unwrap_or("");
                    match status {
                        "done"  => { emit_done(&app, &session_id, v); return; }
                        "error" => { emit_error(&app, &session_id, v["error"].as_str().unwrap_or("Unknown error")); return; }
                        _       => { emit_progress(&app, &session_id, v); }
                    }
                }
            }
        }
    }
}

// ── Serialisable types ────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct AvatarRecord {
    pub id:          String,
    pub image_path:  String,
    pub audio_path:  String,
    pub style:       String,
    pub output_path: String,
    pub file_name:   String,
    pub demo_mode:   bool,
    pub created_at:  String,
}

#[derive(Serialize, Deserialize)]
pub struct MotionRecord {
    pub id:            String,
    pub video_path:    String,
    pub output_path:   String,
    pub file_name:     String,
    pub output_format: String,
    pub demo_mode:     bool,
    pub created_at:    String,
}

#[derive(Serialize, Deserialize)]
pub struct OutputFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub ext:  String,
}

// ── Public commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn ensure_avatar_server(app: tauri::AppHandle) -> Result<(), String> {
    ensure_server(&app).await
}

#[tauri::command]
pub async fn stop_avatar_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

#[tauri::command]
pub async fn generate_talking_avatar(
    app: tauri::AppHandle,
    session_id: String,
    image_path: String,
    audio_path: String,
    style: Option<String>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id": session_id,
        "image_path": image_path,
        "audio_path": audio_path,
        "style":      style.unwrap_or_else(|| "realistic".to_string()),
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, avatar_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn extract_motion_capture(
    app: tauri::AppHandle,
    session_id: String,
    video_path: String,
    output_format: Option<String>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id":    session_id,
        "video_path":    video_path,
        "output_format": output_format.unwrap_or_else(|| "bvh".to_string()),
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, motion_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn run_character_pipeline(
    app: tauri::AppHandle,
    session_id: String,
    script: String,
    voice_file: Option<String>,
    image_file: Option<String>,
    style: Option<String>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id": session_id,
        "script":     script,
        "voice_file": voice_file,
        "image_file": image_file,
        "style":      style.unwrap_or_else(|| "realistic".to_string()),
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, pipeline_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn list_avatar_outputs(app: tauri::AppHandle) -> Result<Vec<OutputFile>, String> {
    ensure_server(&app).await?;
    let client = reqwest::Client::builder().timeout(Duration::from_secs(5)).build().unwrap_or_default();
    let resp   = client.get(outputs_url()).send().await.map_err(|e| e.to_string())?;
    let files  = resp.json::<Vec<OutputFile>>().await.map_err(|e| e.to_string())?;
    Ok(files)
}

#[tauri::command]
pub async fn get_avatar_history(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<AvatarRecord>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, image_path, audio_path, style, output_path, file_name, demo_mode, created_at
         FROM avatar_jobs ORDER BY created_at DESC LIMIT 100"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    use sqlx::Row;
    let records = rows.iter().map(|r| AvatarRecord {
        id:          r.get("id"),
        image_path:  r.get("image_path"),
        audio_path:  r.get("audio_path"),
        style:       r.get("style"),
        output_path: r.get("output_path"),
        file_name:   r.get("file_name"),
        demo_mode:   r.get::<i64, _>("demo_mode") != 0,
        created_at:  r.get("created_at"),
    }).collect();
    Ok(records)
}

#[tauri::command]
pub async fn get_motion_history(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<MotionRecord>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, video_path, output_path, file_name, output_format, demo_mode, created_at
         FROM motion_captures ORDER BY created_at DESC LIMIT 100"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    use sqlx::Row;
    let records = rows.iter().map(|r| MotionRecord {
        id:            r.get("id"),
        video_path:    r.get("video_path"),
        output_path:   r.get("output_path"),
        file_name:     r.get("file_name"),
        output_format: r.get("output_format"),
        demo_mode:     r.get::<i64, _>("demo_mode") != 0,
        created_at:    r.get("created_at"),
    }).collect();
    Ok(records)
}

#[tauri::command]
pub fn open_avatar_outputs_folder(app: tauri::AppHandle) -> Result<(), String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir  = base.parent()
        .unwrap_or(&base)
        .join("more-ai-by-trier-os")
        .join("avatar_studio");
    let _ = std::fs::create_dir_all(&dir);

    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(&dir).spawn().map_err(|e| e.to_string())?;

    Ok(())
}
