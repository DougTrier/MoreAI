// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// threed_server.py embedded below — rebuild triggers on .py change

//! commands/threed.rs — Local 3D Generation Studio Backend
//! =========================================================
//! Manages the threed_server.py subprocess (port 7867) and routes SSE streams
//! to the Tauri frontend.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, Emitter};

const SERVER_SCRIPT: &str = include_str!("../../../threed_server.py");
const SERVER_PORT:   u16  = 7867;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
}

fn generate_url(session_id: &str) -> String {
    format!("http://127.0.0.1:{}/generate?session_id={}", SERVER_PORT, session_id)
}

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

fn pid_on_port(port: u16) -> Option<u32> {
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

fn kill_process(pid: u32) -> Result<(), String> {
    no_window_cmd("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .output()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn kill_server() {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() { let _ = kill_process(pid); }
    }
    if let Some(pid) = pid_on_port(SERVER_PORT) { let _ = kill_process(pid); }
}

fn extract_server_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("threed_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

async fn runs_ok(cmd: &str, args: &[&str]) -> bool {
    let mut c = tokio::process::Command::new(cmd);
    c.args(args);
    #[cfg(windows)] { c.creation_flags(0x08000000); }
    c.output().await.map(|o| o.status.success()).unwrap_or(false)
}

async fn runs_ok_args(cmd: &Path, args: &[&str]) -> bool {
    let mut c = tokio::process::Command::new(cmd);
    c.args(args);
    #[cfg(windows)] { c.creation_flags(0x08000000); }
    c.output().await.map(|o| o.status.success()).unwrap_or(false)
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await { return Ok(PathBuf::from(cmd)); }
    }
    let embedded = app.path().app_data_dir()
        .map_err(|e| e.to_string())?
        .join("python_embed").join("python.exe");
    if embedded.exists() { return Ok(embedded); }
    Err("Python 3.10+ is required.".to_string())
}

async fn pip_install(py: &Path, packages: &[&str]) -> Result<(), String> {
    let mut args = vec!["-m", "pip", "install", "--quiet"];
    args.extend_from_slice(packages);
    let mut cmd = tokio::process::Command::new(py);
    cmd.args(&args).env("PYTHONUTF8", "1");
    #[cfg(windows)] { cmd.creation_flags(0x08000000); }
    let ok = cmd.status().await.map_err(|e| format!("pip error: {e}"))?.success();
    if ok { Ok(()) } else { Err("pip install failed".to_string()) }
}

async fn ensure_deps(py: &Path, app: &tauri::AppHandle) -> Result<(), String> {
    // Fast path: base deps already present (covers the common restart case)
    let base_check = "import fastapi; import uvicorn; import trimesh; import numpy";
    if runs_ok_args(py, &["-c", base_check]).await {
        return Ok(());
    }

    // Install the base packages required for the procedural path (pip only — no git).
    let _ = app.emit("threed:install", serde_json::json!({ "msg": "Installing 3D server base dependencies…" }));
    pip_install(py, &["fastapi", "uvicorn", "pydantic", "trimesh", "numpy", "PyMCubes", "rembg", "pillow", "scikit-image"]).await
        .map_err(|e| format!("Package install failed: {e}"))?;

    // TripoSR is optional — attempt git clone only if git is available.
    // If git is absent or offline, log and continue with the procedural path.
    let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let triposr_dir = app_dir.join("TripoSR");
    if !triposr_dir.exists() {
        let _ = app.emit("threed:install", serde_json::json!({
            "msg": "Attempting optional TripoSR install (neural image-to-3D path)…"
        }));
        let ok = runs_ok("git", &[
            "clone", "--depth=1",
            "https://github.com/VAST-AI-Research/TripoSR.git",
            triposr_dir.to_str().unwrap_or(""),
        ]).await;
        if !ok {
            let _ = app.emit("threed:install", serde_json::json!({
                "msg": "TripoSR clone skipped (git unavailable or offline). Procedural path active."
            }));
        }
    }

    Ok(())
}

fn server_log_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("threed_server.log"))
}

fn launch_server(script: &Path, py: &Path, log_path: Option<&Path>) -> Result<(), String> {
    let mut cmd = std::process::Command::new(py);
    cmd.arg(script);
    if let Some(lp) = log_path {
        if let Ok(f) = std::fs::File::create(lp) {
            if let Ok(f2) = f.try_clone() {
                cmd.stdout(Stdio::from(f)).stderr(Stdio::from(f2));
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| { eprintln!("[MUTEX-POISON] {}:{}", file!(), line!()); e.into_inner() }) = Some(pid);
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

fn read_last_log_lines(log_path: &Path, n: usize) -> String {
    std::fs::read_to_string(log_path)
        .unwrap_or_default()
        .lines()
        .rev()
        .take(n)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n")
}

pub async fn ensure_server_running(app: &tauri::AppHandle) -> Result<(), String> {
    if !server_alive().await {
        // Kill any zombie process holding port 7867 before starting a fresh one.
        // Without this, the new server fails to bind and exits immediately.
        if let Some(zombie) = pid_on_port(SERVER_PORT) {
            let _ = kill_process(zombie);
            tokio::time::sleep(Duration::from_millis(800)).await;
        }

        let py   = get_python(app).await?;
        ensure_deps(&py, app).await?;
        let script   = extract_server_script(app)?;
        let log_path = server_log_path(app);
        launch_server(&script, &py, log_path.as_deref())?;

        for i in 0..60u32 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await { return Ok(()); }
            if i == 15 {
                let _ = app.emit("threed:install", serde_json::json!({
                    "msg": "3D server starting (first launch loads dependencies — ~20s)…"
                }));
            }
        }

        // Server failed — attach last log lines so user can diagnose
        let diag = log_path
            .as_deref()
            .map(|p| read_last_log_lines(p, 6))
            .unwrap_or_default();

        return Err(if diag.trim().is_empty() {
            "3D server did not start in 60 seconds. Ensure Python 3.10+ is installed and in PATH.".to_string()
        } else {
            format!("3D server did not start in 60 seconds.\n\nServer log (last lines):\n{diag}")
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn generate_threed(
    app: tauri::AppHandle,
    session_id: String,
    mode: String,
    prompt: String,
    detail_level: i32,
    texture_quality: i32,
    shape_accuracy: i32,
    poly_count: i32,
    output_type: String,
    provider_id: Option<String>,
    generation_mode: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let pool = (*state.pool).clone();
    let _ = app.emit(&format!("threed:progress:{session_id}"), serde_json::json!({
        "status": "Checking 3D server...",
        "step": 0,
        "total": 100
    }));

    if let Err(e) = ensure_server_running(&app).await {
        let _ = app.emit(&format!("threed:error:{session_id}"), serde_json::json!({ "error": e }));
        return Err(e);
    }

    tauri::async_runtime::spawn(async move {
        // 5-minute connect timeout; the streaming read has no hard cap (large
        // models can take several minutes) but the server sends chunks, so a
        // stalled server surfaces through the chunk() loop, not a timeout.
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(300))
            .build()
            .unwrap_or_default();
        let mut model_params = serde_json::json!({});
        if generation_mode == "draft" {
            model_params = serde_json::json!({ "resolution": 32, "segments": 24, "texture": false });
        } else if generation_mode == "production" {
            model_params = serde_json::json!({ "resolution": 64, "segments": 96, "texture": true });
        } else if generation_mode == "game_asset" {
            model_params = serde_json::json!({ "resolution": 48, "segments": 64, "lod": true, "pivot_at_base": true });
        } else if generation_mode == "3d_print" {
            model_params = serde_json::json!({ "resolution": 64, "segments": 96, "watertight": true, "stl_output": true });
        }

        let body = serde_json::json!({
            "mode": mode,
            "prompt": prompt,
            "detail_level": detail_level,
            "texture_quality": texture_quality,
            "shape_accuracy": shape_accuracy,
            "poly_count": poly_count,
            "output_type": output_type,
            "provider_id": provider_id,
            "generation_mode": generation_mode,
            "model_params": model_params
        });

        match client.post(generate_url(&session_id)).json(&body).send().await {
            Ok(mut res) => {
                while let Ok(Some(chunk)) = res.chunk().await {
                    let text = String::from_utf8_lossy(&chunk);
                    for line in text.lines() {
                        if line.starts_with("data: ") {
                            let json_str = &line[6..];
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
                                if v["status"] == "Done" {
                                    let id = format!("3d-{}", uuid::Uuid::new_v4());
                                    let model_used = v["model_used"].as_str().unwrap_or("Unknown");
                                    let output_path = v["output_path"].as_str().unwrap_or("");
                                    let provenance_path = format!("{output_path}.provenance.json");
                                    
                                    let _ = sqlx::query(
                                        r#"INSERT INTO threed_assets (id, prompt, generator, model_used, output_path, provenance_path, sha256, generation_mode, network_used) VALUES (?, ?, 'threed_server', ?, ?, ?, '', ?, 0)"#
                                    )
                                    .bind(id)
                                    .bind(prompt)
                                    .bind(model_used)
                                    .bind(output_path)
                                    .bind(provenance_path)
                                    .bind(generation_mode)
                                    .execute(&pool).await;

                                    let _ = app.emit(&format!("threed:done:{session_id}"), v);
                                    return;
                                } else if v["status"] == "error" {
                                    let _ = app.emit(&format!("threed:error:{session_id}"), v);
                                    return;
                                } else {
                                    let _ = app.emit(&format!("threed:progress:{session_id}"), v);
                                }
                            }
                        }
                    }
                }
            }
            Err(e) => {
                let _ = app.emit(&format!("threed:error:{session_id}"), serde_json::json!({ "error": e.to_string() }));
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn generate_threed_views(
    app: tauri::AppHandle,
    prompt: String,
) -> Result<Vec<String>, String> {
    if let Err(e) = ensure_server_running(&app).await {
        return Err(e);
    }
    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "prompt": prompt,
        "num_views": 1
    });
    let url = format!("http://127.0.0.1:{}/generate_views", SERVER_PORT);
    let res = client.post(&url).json(&body).send().await
        .map_err(|e| e.to_string())?;
    
    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    let images = json["images"].as_array()
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    
    Ok(images)
}

#[tauri::command]
pub async fn get_threed_assets(state: tauri::State<'_, crate::AppState>) -> Result<Vec<serde_json::Value>, String> {
    use sqlx::Row;
    let rows = sqlx::query("SELECT * FROM threed_assets ORDER BY created_at DESC LIMIT 50")
        .fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;
    
    let mut res = Vec::new();
    for row in rows {
        res.push(serde_json::json!({
            "id": row.try_get::<String, _>("id").unwrap_or_default(),
            "prompt": row.try_get::<String, _>("prompt").unwrap_or_default(),
            "generator": row.try_get::<String, _>("generator").unwrap_or_default(),
            "model_used": row.try_get::<String, _>("model_used").unwrap_or_default(),
            "output_path": row.try_get::<String, _>("output_path").unwrap_or_default(),
            "provenance_path": row.try_get::<String, _>("provenance_path").unwrap_or_default(),
            "sha256": row.try_get::<String, _>("sha256").unwrap_or_default(),
            "generation_mode": row.try_get::<String, _>("generation_mode").unwrap_or_default(),
            "created_at": row.try_get::<String, _>("created_at").unwrap_or_default()
        }));
    }
    Ok(res)
}

#[tauri::command]
pub async fn stop_threed_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

#[tauri::command]
pub async fn restart_threed_server(app: tauri::AppHandle) -> Result<(), String> {
    kill_server();
    ensure_server_running(&app).await
}

#[tauri::command]
pub async fn export_threed_asset(
    app: tauri::AppHandle,
    source_path: String,
    format: String,
) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    let default_name = format!("export.{}", format.to_lowercase());
    
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(&default_name).save_file(move |file_path| {
        let _ = tx.send(file_path);
    });

    let chosen_path = rx.await.map_err(|_| "Dialog cancelled or failed".to_string())?;
    let Some(out_path) = chosen_path else {
        return Err("Export cancelled".to_string());
    };
    
    let out_str = out_path.into_path()
        .map_err(|e| format!("Cannot resolve export path: {e}"))?
        .to_string_lossy()
        .to_string();

    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "source_path": source_path,
        "format": format.to_lowercase(),
        "output_path": out_str
    });

    let url = format!("http://127.0.0.1:{}/export", SERVER_PORT);
    let res = client.post(&url).json(&body).send().await
        .map_err(|e| format!("Export request failed: {}", e))?;
        
    if !res.status().is_success() {
        return Err(format!("Export failed on server: {}", res.status()));
    }
    
    let _ = app.emit("threed:export_done", serde_json::json!({ "output_path": out_str }));

    Ok(())
}

#[tauri::command]
pub async fn validate_threed_asset(
    path: String,
    target: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "path": path,
        "target": target
    });

    let url = format!("http://127.0.0.1:{}/validate", SERVER_PORT);
    let res = client.post(&url).json(&body).send().await
        .map_err(|e| format!("Validate request failed: {}", e))?;
        
    if !res.status().is_success() {
        return Err(format!("Validation failed on server: {}", res.status()));
    }
    
    let report: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {e}"))?;
    Ok(report)
}

#[tauri::command]
pub async fn threed_repair_mesh(
    _app: tauri::AppHandle,
    mesh_path: String,
    job_id: String,
) -> Result<String, String> {
    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "mesh_path": mesh_path,
        "job_id": job_id
    });
    let url = format!("http://127.0.0.1:{}/repair_mesh", SERVER_PORT);
    let res = client.post(&url).json(&body).send().await
        .map_err(|e| format!("Repair request failed: {}", e))?;
        
    if !res.status().is_success() {
        return Err(format!("Repair failed on server: {}", res.status()));
    }
    
    let json: serde_json::Value = res.json().await.map_err(|e| format!("Parse error: {}", e))?;
    let repaired_path = json["repaired_path"].as_str().unwrap_or("").to_string();
    
    Ok(repaired_path)
}

#[tauri::command]
pub async fn open_in_avatar_studio(app: tauri::AppHandle, glb_path: String) -> Result<(), String> {
    use tauri::Emitter;
    let _ = app.emit("navigate:tab", "avatar");
    let _ = app.emit("avatar:receive_glb", serde_json::json!({ "glb_path": glb_path }));
    Ok(())
}

#[tauri::command]
pub async fn open_in_game_studio(app: tauri::AppHandle, glb_path: String, state: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    use tauri::Emitter;
    let _ = app.emit("navigate:tab", "game");
    
    let pool = &*state.pool;
    
    let pack_row = sqlx::query("SELECT id FROM asset_packs WHERE name = '3D Imports' LIMIT 1")
        .fetch_optional(pool).await.map_err(|e| e.to_string())?;
        
    let pack_id: String = if let Some(r) = pack_row {
        use sqlx::Row;
        r.get("id")
    } else {
        let new_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO asset_packs (id, name, description, pack_type, asset_count, created_at) VALUES (?, ?, ?, ?, 0, ?)"
        )
        .bind(&new_id)
        .bind("3D Imports")
        .bind("Assets imported from Bunker 3D")
        .bind("models")
        .bind(chrono::Utc::now().to_rfc3339())
        .execute(pool).await.map_err(|e| e.to_string())?;
        new_id
    };
    
    let asset_id = uuid::Uuid::new_v4().to_string();
    let file_name = std::path::Path::new(&glb_path).file_name().unwrap_or_default().to_string_lossy().to_string();
    let now_str = chrono::Utc::now().to_rfc3339();
    
    sqlx::query(
        "INSERT INTO game_assets (id, pack_id, asset_type, prompt, file_path, file_name, tags, width_px, height_px, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)"
    )
    .bind(&asset_id)
    .bind(&pack_id)
    .bind("3d_model")
    .bind("Imported from 3D Studio")
    .bind(&glb_path)
    .bind(&file_name)
    .bind("3d, imported")
    .bind(&now_str)
    .execute(pool).await.map_err(|e| e.to_string())?;
    
    sqlx::query("UPDATE asset_packs SET asset_count = asset_count + 1 WHERE id = ?")
        .bind(&pack_id).execute(pool).await.map_err(|e| e.to_string())?;
        
    let _ = app.emit("game:refresh_packs", ());
    
    Ok(())
}

/// Download a neural 3D model from HuggingFace into ~/.cache/huggingface/hub.
/// Emits threed:model_download_progress events while running.
/// model_id: "rmbg-1.4" | "dust3r" | "instantmesh" | "trellis" | "hunyuan3d" | "spar3d"
#[tauri::command]
pub async fn download_threed_model(
    model_id: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let (hf_repo, display_name, gated) = match model_id.as_str() {
        "rmbg-1.4"    => ("briaai/RMBG-1.4",                              "RMBG-1.4",   false),
        "dust3r"      => ("naver/DUSt3R_ViTLarge_BaseDecoder_512_dpt",    "DUSt3R",     false),
        "instantmesh" => ("TencentARC/InstantMesh",                        "InstantMesh",false),
        "trellis"     => ("microsoft/TRELLIS-image-large",                 "TRELLIS",    false),
        "hunyuan3d"   => ("tencent/Hunyuan3D-2",                          "Hunyuan3D",  false),
        "spar3d"      => ("stabilityai/stable-point-aware-3d",            "SPAR3D",     true),
        other => return Err(format!("Unknown model: {other}")),
    };

    // Retrieve stored HF token (required for gated models, optional for others)
    let hf_token = crate::key_store::retrieve_key("__hf_token__").await.unwrap_or_default();
    if gated && hf_token.is_empty() {
        return Err(format!(
            "{display_name} is a gated model. Accept the license at huggingface.co/{hf_repo} \
             then add your HuggingFace access token in Settings → Services → HuggingFace Token."
        ));
    }

    let py = get_python(&app).await?;

    let emit = |status: &str, progress: u32| {
        let _ = app.emit("threed:model_download_progress", serde_json::json!({
            "model_id": model_id,
            "display_name": display_name,
            "status": status,
            "progress": progress,
        }));
    };

    emit("Checking dependencies…", 2);
    tokio::process::Command::new(&py)
        .args(["-m", "pip", "install", "-q", "huggingface_hub"])
        .output().await
        .map_err(|e| format!("pip install failed: {e}"))?;

    emit(&format!("Downloading {display_name} weights — this may take 10–30 min…"), 5);

    let script = format!(
        "from huggingface_hub import snapshot_download; \
         snapshot_download(repo_id='{hf_repo}', local_files_only=False)"
    );

    let mut cmd = tokio::process::Command::new(&py);
    cmd.args(["-c", &script]);
    if !hf_token.is_empty() {
        cmd.env("HUGGING_FACE_HUB_TOKEN", &hf_token);
    }

    let out = cmd.output().await.map_err(|e| format!("Download failed: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        // Check for auth errors specifically
        if stderr.contains("401") || stderr.contains("Unauthorized") || stderr.contains("gated") {
            return Err(format!(
                "{display_name} requires a HuggingFace access token. \
                 Accept the license at huggingface.co/{hf_repo} then add your token \
                 in Settings → Services → HuggingFace Token."
            ));
        }
        // Return first meaningful error line, not the full traceback
        let first_error = stderr.lines()
            .find(|l| l.contains("Error") || l.contains("error"))
            .unwrap_or("Download failed — check your internet connection.");
        return Err(first_error.trim().to_string());
    }

    emit("Download complete — restarting 3D server…", 95);
    kill_server();
    tokio::time::sleep(Duration::from_millis(600)).await;
    if let Ok(()) = ensure_server_running(&app).await {
        emit("Ready — model installed successfully", 100);
    }

    Ok(())
}

/// Install a Python package for the 3D server via pip — no terminal needed.
/// `package` is the pip install spec, e.g. "spar3d" or "git+https://github.com/microsoft/TRELLIS"
#[tauri::command]
pub async fn install_threed_package(
    package: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let py = get_python(&app).await?;

    let _ = app.emit("threed:install", serde_json::json!({
        "msg": format!("Installing {} — this may take a few minutes…", package)
    }));

    let out = tokio::process::Command::new(&py)
        .args(["-m", "pip", "install", "--upgrade", &package])
        .output()
        .await
        .map_err(|e| format!("pip failed to start: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let first_error = stderr.lines()
            .find(|l| l.to_lowercase().contains("error"))
            .unwrap_or("Install failed — check your internet connection.");
        return Err(first_error.trim().to_string());
    }

    let _ = app.emit("threed:install", serde_json::json!({
        "msg": format!("Installed — restarting 3D server…")
    }));

    kill_server();
    tokio::time::sleep(Duration::from_millis(500)).await;
    ensure_server_running(&app).await?;

    Ok(())
}

#[tauri::command]
pub async fn install_neural_model(app: tauri::AppHandle) -> Result<(), String> {
    let py = get_python(&app).await?;

    let _ = app.emit("threed:neural_install", serde_json::json!({
        "msg": "Installing neural model dependencies…"
    }));

    // Install CPU-only torch + open_clip + safetensors
    let out = tokio::process::Command::new(&py)
        .args([
            "-m", "pip", "install", "--quiet",
            "--index-url", "https://download.pytorch.org/whl/cpu",
            "torch",
        ])
        .output().await.map_err(|e| e.to_string())?;

    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr)
            .lines().next().unwrap_or("torch install failed").to_string());
    }

    let _ = app.emit("threed:neural_install", serde_json::json!({
        "msg": "Installing open-clip-torch, scikit-image, safetensors…"
    }));

    let out2 = tokio::process::Command::new(&py)
        .args(["-m", "pip", "install", "--quiet",
               "open-clip-torch", "scikit-image", "safetensors"])
        .output().await.map_err(|e| e.to_string())?;

    if !out2.status.success() {
        return Err(String::from_utf8_lossy(&out2.stderr)
            .lines().next().unwrap_or("deps install failed").to_string());
    }

    let _ = app.emit("threed:neural_install", serde_json::json!({
        "msg": "Dependencies installed — restart 3D server…"
    }));

    kill_server();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let _ = ensure_server_running(&app).await;

    let _ = app.emit("threed:neural_install", serde_json::json!({
        "msg": "Dependencies installed — downloading model weights…"
    }));

    let _ = app.emit("threed:neural_install", serde_json::json!({
        "msg": "Dependencies installed — use Browse to select your weights folder."
    }));

    Ok(())
}

#[tauri::command]
pub async fn install_neural_weights_from_folder(
    source_path: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let src = std::path::Path::new(&source_path);
    let home = dirs::home_dir().ok_or("Cannot find home directory")?;
    let dest_dir = home
        .join(".cache")
        .join("more_ai")
        .join("models")
        .join("threed");
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;

    let files = [
        "decoder.safetensors",
        "clip_vit_b32.pt",
        "category_embeddings.npy",
        "category_map.json",
        "model_manifest.json",
    ];

    // Verify all required files are present before copying any
    for filename in &files {
        if !src.join(filename).exists() {
            return Err(format!("Missing file in selected folder: {filename}"));
        }
    }

    for (i, filename) in files.iter().enumerate() {
        let _ = app.emit("threed:weight_install", serde_json::json!({
            "file": filename,
            "status": "copying",
            "file_index": i + 1,
            "file_total": files.len(),
        }));

        std::fs::copy(src.join(filename), dest_dir.join(filename))
            .map_err(|e| format!("Failed to copy {filename}: {e}"))?;

        let _ = app.emit("threed:weight_install", serde_json::json!({
            "file": filename,
            "status": "complete",
            "file_index": i + 1,
            "file_total": files.len(),
        }));
    }

    // Verify SHA-256 hashes from manifest
    let manifest_path = dest_dir.join("model_manifest.json");
    let _ = app.emit("threed:weight_install", serde_json::json!({ "status": "verifying" }));
    let manifest_text = std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
    let manifest: serde_json::Value = serde_json::from_str(&manifest_text).map_err(|e| e.to_string())?;
    if let Some(file_map) = manifest["files"].as_object() {
        for (fname, info) in file_map {
            let expected_hash = info["sha256"].as_str().unwrap_or("");
            if expected_hash.is_empty() { continue; }
            let fpath = dest_dir.join(fname);
            let bytes = std::fs::read(&fpath).map_err(|e| format!("Cannot read {fname}: {e}"))?;
            use sha2::Digest;
            let actual_hash = hex::encode(sha2::Sha256::digest(&bytes));
            if actual_hash != expected_hash {
                let _ = std::fs::remove_file(&fpath);
                return Err(format!("Hash mismatch for {fname} — file may be corrupt."));
            }
        }
    }

    let _ = app.emit("threed:weight_install", serde_json::json!({ "status": "all_complete" }));

    kill_server();
    tokio::time::sleep(Duration::from_millis(600)).await;
    ensure_server_running(&app).await?;

    Ok(())
}

/// Check which 3D pipeline models are installed by looking for their HuggingFace cache dirs.
#[tauri::command]
pub async fn check_threed_models_installed() -> Result<serde_json::Value, String> {
    let home = dirs::home_dir().ok_or("Cannot determine home directory")?;
    let hf_cache = std::env::var("HF_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join(".cache").join("huggingface"));
    let hub_dir = hf_cache.join("hub");

    let models: &[(&str, &str)] = &[
        ("rmbg-1.4",    "models--briaai--RMBG-1.4"),
        ("dust3r",      "models--naver--DUSt3R_ViTLarge_BaseDecoder_512_dpt"),
        ("instantmesh", "models--TencentARC--InstantMesh"),
        ("trellis",     "models--microsoft--TRELLIS-image-large"),
        ("hunyuan3d",   "models--tencent--Hunyuan3D-2"),
        ("spar3d",      "models--stabilityai--stable-point-aware-3d"),
    ];

    let mut result = serde_json::Map::new();
    for (id, dir_name) in models {
        let installed = hub_dir.join(dir_name).exists();
        result.insert(id.to_string(), serde_json::Value::Bool(installed));
    }

    Ok(serde_json::Value::Object(result))
}
