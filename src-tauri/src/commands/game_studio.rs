// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/game_studio.rs — Phase 17 Game & Asset Creation Studio
//! =================================================================
//! Manages game_asset_server.py (port 7869) and routes SSE generation
//! streams to the Tauri frontend.
//!
//! Features:
//!   17A — Sprite sheet generation (N×M tiled grid via SD)
//!   17B — Seamless texture generation
//!   17C — UI element batch generation
//!   17D — Synthetic dataset creator (COCO JSON / YOLO / CSV)
//!   Asset Pack Manager — SQLite-backed pack/asset organizer + ZIP export

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../game_asset_server.py");
const SERVER_PORT:   u16  = 7869;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/") }
fn assets_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/assets") }
fn sprite_url()   -> String { format!("http://127.0.0.1:{SERVER_PORT}/generate_sprite") }
fn texture_url()  -> String { format!("http://127.0.0.1:{SERVER_PORT}/generate_texture") }
fn ui_url()       -> String { format!("http://127.0.0.1:{SERVER_PORT}/generate_ui") }
fn dataset_url()  -> String { format!("http://127.0.0.1:{SERVER_PORT}/generate_dataset") }

fn emit_progress(app: &tauri::AppHandle, session_id: &str, payload: serde_json::Value) {
    let _ = app.emit(&format!("game:progress:{session_id}"), payload);
}
fn emit_done(app: &tauri::AppHandle, session_id: &str, payload: serde_json::Value) {
    let _ = app.emit(&format!("game:done:{session_id}"), payload);
}
fn emit_error(app: &tauri::AppHandle, session_id: &str, msg: impl Into<String>) {
    let _ = app.emit(&format!("game:error:{session_id}"), serde_json::json!({ "error": msg.into() }));
}
fn emit_install(app: &tauri::AppHandle, msg: impl Into<String>) {
    let _ = app.emit("game:install", serde_json::json!({ "msg": msg.into() }));
}

async fn server_alive() -> bool {
    let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(2)).build() else {
        return false;
    };
    c.get(health_url()).send().await.is_ok()
}

fn pid_on_port(port: u16) -> Option<u32> {
    #[cfg(target_os = "windows")] {
        let out = std::process::Command::new("netstat").args(["-ano"]).output().ok()?;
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
        let _ = std::process::Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).status();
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
    tokio::process::Command::new(cmd).args(args).status().await.map_or(false, |s| s.success())
}
async fn runs_ok_path(cmd: &Path, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd).args(args).status().await.map_or(false, |s| s.success())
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
    let ok = tokio::process::Command::new(py).args(&cmd_args)
        .env("PYTHONUTF8", "1").status().await
        .map_err(|e| format!("pip: {e}"))?.success();
    if ok { Ok(()) } else { Err("pip non-zero exit".to_string()) }
}

async fn ensure_deps(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let fast = "import fastapi; import uvicorn; import PIL";
    if runs_ok_path(py, &["-c", fast]).await { return Ok(()); }
    emit_install(app, "Installing game asset packages (fastapi, Pillow — one-time)…");
    pip(py, &["fastapi", "uvicorn", "Pillow", "numpy"]).await
        .map_err(|e| format!("Package install failed: {e}"))?;
    emit_install(app, "Game asset packages installed ✓");
    Ok(())
}

fn extract_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("game_asset_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut child = std::process::Command::new(py).arg(script).spawn()
        .map_err(|e| format!("Cannot start game asset server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| { eprintln!("[MUTEX-POISON] {}:{}", file!(), line!()); e.into_inner() }) = Some(pid);
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

async fn ensure_server(app: &tauri::AppHandle) -> Result<(), String> {
    if server_alive().await { return Ok(()); }
    emit_install(app, "Starting game asset engine…");
    let py     = get_python(app).await?;
    ensure_deps(app, &py).await?;
    let script = extract_script(app)?;
    launch_server(&script, &py)?;
    for i in 0..60u32 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if server_alive().await {
            emit_install(app, "Game asset engine ready ✓");
            return Ok(());
        }
        if i == 10 { emit_install(app, "Loading image model…"); }
    }
    Err("Game asset server did not start in 60 seconds.".to_string())
}

// ── SSE consumer ─────────────────────────────────────────────────────────────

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

// ── Public commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn ensure_game_asset_server(app: tauri::AppHandle) -> Result<(), String> {
    ensure_server(&app).await
}

#[tauri::command]
pub async fn stop_game_asset_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

#[tauri::command]
pub async fn generate_sprite_sheet(
    app: tauri::AppHandle,
    session_id: String,
    prompt: String,
    cols: Option<u32>,
    rows: Option<u32>,
    cell_size: Option<u32>,
    style: Option<String>,
    seed: Option<u64>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id": session_id,
        "prompt":     prompt,
        "cols":       cols.unwrap_or(4),
        "rows":       rows.unwrap_or(4),
        "cell_size":  cell_size.unwrap_or(128),
        "style":      style.unwrap_or_default(),
        "seed":       seed,
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, sprite_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn generate_texture(
    app: tauri::AppHandle,
    session_id: String,
    prompt: String,
    size: Option<u32>,
    seamless: Option<bool>,
    seed: Option<u64>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id": session_id,
        "prompt":     prompt,
        "size":       size.unwrap_or(512),
        "seamless":   seamless.unwrap_or(true),
        "seed":       seed,
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, texture_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn generate_ui_elements(
    app: tauri::AppHandle,
    session_id: String,
    prompt: String,
    element_type: Option<String>,
    count: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<u64>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id":   session_id,
        "prompt":       prompt,
        "element_type": element_type.unwrap_or_else(|| "button".to_string()),
        "count":        count.unwrap_or(6),
        "width":        width.unwrap_or(256),
        "height":       height.unwrap_or(64),
        "seed":         seed,
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, ui_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn generate_dataset(
    app: tauri::AppHandle,
    session_id: String,
    description: String,
    count: Option<u32>,
    output_format: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<u64>,
) -> Result<(), String> {
    ensure_server(&app).await?;
    let body = serde_json::json!({
        "session_id":    session_id,
        "description":   description,
        "count":         count.unwrap_or(10),
        "output_format": output_format.unwrap_or_else(|| "coco_json".to_string()),
        "width":         width.unwrap_or(256),
        "height":        height.unwrap_or(256),
        "seed":          seed,
    });
    let app2 = app.clone();
    let sid2 = session_id.clone();
    tauri::async_runtime::spawn(async move {
        consume_sse(app2, sid2, dataset_url(), body).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn list_generated_assets() -> Result<Vec<AssetFile>, String> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build()
        .map_err(|e| e.to_string())?;
    if !server_alive().await { return Ok(vec![]); }
    let resp = client.get(assets_url()).send().await
        .map_err(|e| format!("Cannot reach server: {e}"))?;
    #[derive(Deserialize)] struct Outer { assets: Vec<AssetFile> }
    let outer: Outer = resp.json().await.map_err(|e| format!("Invalid response: {e}"))?;
    Ok(outer.assets)
}

// ── Asset Pack Manager ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn create_asset_pack(
    state: tauri::State<'_, crate::AppState>,
    name: String,
    description: String,
    pack_type: String,
) -> Result<AssetPack, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO asset_packs (id, name, description, pack_type) VALUES (?,?,?,?)"
    ).bind(&id).bind(&name).bind(&description).bind(&pack_type)
     .execute(pool).await.map_err(|e| e.to_string())?;
    Ok(AssetPack { id, name, description, pack_type, asset_count: 0, export_path: None, created_at: String::new() })
}

#[tauri::command]
pub async fn list_asset_packs(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<AssetPack>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, description, pack_type, asset_count, export_path, created_at FROM asset_packs ORDER BY created_at DESC"
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;
    Ok(rows.iter().map(|r| AssetPack {
        id:          r.get("id"),
        name:        r.get("name"),
        description: r.get("description"),
        pack_type:   r.get("pack_type"),
        asset_count: r.get("asset_count"),
        export_path: r.get("export_path"),
        created_at:  r.get("created_at"),
    }).collect())
}

#[tauri::command]
pub async fn add_asset_to_pack(
    state: tauri::State<'_, crate::AppState>,
    pack_id: String,
    file_path: String,
    file_name: String,
    asset_type: String,
    prompt: String,
    tags: String,
    width_px: Option<i64>,
    height_px: Option<i64>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let w = width_px.unwrap_or(0);
    let h = height_px.unwrap_or(0);
    sqlx::query(
        "INSERT INTO game_assets (id, pack_id, asset_type, prompt, file_path, file_name, tags, width_px, height_px) VALUES (?,?,?,?,?,?,?,?,?)"
    ).bind(&id).bind(&pack_id).bind(&asset_type).bind(&prompt).bind(&file_path)
     .bind(&file_name).bind(&tags).bind(w).bind(h)
     .execute(pool).await.map_err(|e| e.to_string())?;
    sqlx::query("UPDATE asset_packs SET asset_count = asset_count + 1 WHERE id = ?")
        .bind(&pack_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn list_pack_assets(
    state: tauri::State<'_, crate::AppState>,
    pack_id: String,
) -> Result<Vec<GameAsset>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, pack_id, asset_type, prompt, file_path, file_name, tags, width_px, height_px, created_at FROM game_assets WHERE pack_id = ? ORDER BY created_at DESC"
    ).bind(&pack_id).fetch_all(pool).await.map_err(|e| e.to_string())?;
    Ok(rows.iter().map(|r| GameAsset {
        id:         r.get("id"),
        pack_id:    r.get("pack_id"),
        asset_type: r.get("asset_type"),
        prompt:     r.get("prompt"),
        file_path:  r.get("file_path"),
        file_name:  r.get("file_name"),
        tags:       r.get("tags"),
        width_px:   r.get("width_px"),
        height_px:  r.get("height_px"),
        created_at: r.get("created_at"),
    }).collect())
}

#[tauri::command]
pub async fn export_asset_pack(
    state: tauri::State<'_, crate::AppState>,
    pack_id: String,
) -> Result<String, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    // Fetch pack info
    let pack_row = sqlx::query("SELECT name FROM asset_packs WHERE id = ?")
        .bind(&pack_id).fetch_one(pool).await.map_err(|e| e.to_string())?;
    let pack_name: String = pack_row.get("name");

    // Fetch all asset paths
    let asset_rows = sqlx::query("SELECT file_path, file_name FROM game_assets WHERE pack_id = ?")
        .bind(&pack_id).fetch_all(pool).await.map_err(|e| e.to_string())?;

    let export_dir = dirs::document_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("MoreAI").join("GameAssets");
    std::fs::create_dir_all(&export_dir).map_err(|e| format!("mkdir: {e}"))?;

    let safe_name: String = pack_name.chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let ts = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let zip_path = export_dir.join(format!("{safe_name}_{ts}.zip"));

    let file = std::fs::File::create(&zip_path).map_err(|e| format!("Cannot create zip: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    for row in &asset_rows {
        let file_path: String = row.get("file_path");
        let file_name: String = row.get("file_name");
        if let Ok(data) = std::fs::read(&file_path) {
            let _ = zip.start_file(&file_name, opts);
            use std::io::Write;
            let _ = zip.write_all(&data);
        }
    }
    zip.finish().map_err(|e| format!("ZIP finalize: {e}"))?;

    sqlx::query("UPDATE asset_packs SET export_path = ? WHERE id = ?")
        .bind(zip_path.to_string_lossy().as_ref()).bind(&pack_id)
        .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(zip_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn delete_asset_pack(
    state: tauri::State<'_, crate::AppState>,
    pack_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM asset_packs WHERE id = ?")
        .bind(&pack_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_game_assets_folder() -> Result<(), String> {
    let dir = {
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        if local.is_empty() {
            dirs::home_dir().unwrap_or_default().join(".local").join("share")
        } else {
            std::path::PathBuf::from(local)
        }
    }.join("more-ai-by-trier-os").join("game_assets");
    #[cfg(target_os = "windows")]
    { let _ = std::process::Command::new("explorer").arg(&dir).spawn(); }
    #[cfg(target_os = "macos")]
    { let _ = std::process::Command::new("open").arg(&dir).spawn(); }
    #[cfg(target_os = "linux")]
    { let _ = std::process::Command::new("xdg-open").arg(&dir).spawn(); }
    Ok(())
}

// ── Data types ────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct AssetFile {
    pub name:     String,
    pub path:     String,
    pub size_kb:  f64,
    pub modified: f64,
}

#[derive(Serialize, Deserialize)]
pub struct AssetPack {
    pub id:          String,
    pub name:        String,
    pub description: String,
    pub pack_type:   String,
    pub asset_count: i64,
    pub export_path: Option<String>,
    pub created_at:  String,
}

#[derive(Serialize, Deserialize)]
pub struct GameAsset {
    pub id:         String,
    pub pack_id:    Option<String>,
    pub asset_type: String,
    pub prompt:     String,
    pub file_path:  String,
    pub file_name:  String,
    pub tags:       String,
    pub width_px:   i64,
    pub height_px:  i64,
    pub created_at: String,
}
