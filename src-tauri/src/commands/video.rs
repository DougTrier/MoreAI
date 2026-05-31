// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/video.rs — CogVideoX Text-to-Video Backend
//! =====================================================
//! Manages the video_server.py subprocess (port 7862) and routes
//! text-to-video generation requests through it.
//!
//! FLOW
//! ----
//! 1. generate_video() checks if server is alive on port 7862.
//! 2. If not, it extracts video_server.py, installs deps, launches it.
//! 3. POSTs prompt to /generate → receives SSE stream.
//! 4. Each SSE progress event is re-emitted as a Tauri event.
//! 5. When done, emits video:done with the absolute video file path.
//!
//! TAURI EVENTS EMITTED
//!   video:progress:{session_id}:{model_id}  { step, total, elapsed_s }
//!   video:done:{session_id}:{model_id}       { video_path, elapsed_s }
//!   video:error:{session_id}:{model_id}      { error }

use eventsource_stream::Eventsource;
use futures::StreamExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../video_server.py");
const SERVER_PORT: u16 = 7862;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

// ── Health ────────────────────────────────────────────────────────────────────

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
}

fn generate_url() -> String {
    format!("http://127.0.0.1:{}/generate", SERVER_PORT)
}

async fn server_alive() -> bool {
    let Ok(c) = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return false;
    };
    c.get(health_url()).send().await.is_ok()
}

fn emit_progress(app: &tauri::AppHandle, session_id: &str, model_id: &str, msg: &str) {
    let _ = app.emit(
        &format!("video:progress:{}:{}", session_id, model_id),
        serde_json::json!({ "status": msg }),
    );
}

// ── Server process management ─────────────────────────────────────────────────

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
    let p = dir.join("video_server.py");
    std::fs::write(&p, SERVER_SCRIPT)
        .map_err(|e| format!("Cannot write video server script: {e}"))?;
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

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await {
            return Ok(PathBuf::from(cmd));
        }
    }
    // Fall back to embedded Python used by the music server
    let embedded = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("python_embed")
        .join("python.exe");
    if embedded.exists() {
        return Ok(embedded);
    }
    Err("Python 3.10+ is required. Install it from https://python.org or let the Music tab install it first.".to_string())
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

async fn ensure_video_deps(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let has_nvidia = runs_ok("nvidia-smi", &[]).await;

    let check = r#"import diffusers; import transformers; import accelerate; import imageio; import imageio_ffmpeg; import fastapi; import uvicorn"#;
    if runs_ok_args(py, &["-c", check]).await {
        return Ok(());
    }

    let (torch_label, torch_idx) = if has_nvidia {
        ("PyTorch CUDA", "https://download.pytorch.org/whl/cu121")
    } else {
        ("PyTorch CPU", "https://download.pytorch.org/whl/cpu")
    };

    let torch_ok = runs_ok_args(py, &["-c", "import torch"]).await;
    let cuda_ok = !has_nvidia
        || runs_ok_args(
            py,
            &["-c", "import torch; assert torch.cuda.is_available()"],
        )
        .await;

    if !torch_ok || (has_nvidia && !cuda_ok) {
        let _ = app.emit(
            "video:install",
            serde_json::json!({ "msg": format!("Downloading {torch_label}…") }),
        );
        pip_install(py, &["torch", "torchvision", "--index-url", torch_idx])
            .await
            .map_err(|e| format!("PyTorch install: {e}"))?;
    }

    let _ = app.emit(
        "video:install",
        serde_json::json!({ "msg": "Installing video generation packages…" }),
    );
    pip_install(
        py,
        &[
            "diffusers>=0.31",
            "transformers",
            "accelerate",
            "imageio[ffmpeg]",
            "imageio-ffmpeg",
            "fastapi",
            "uvicorn",
            "sentencepiece",
        ],
    )
    .await
    .map_err(|e| format!("Package install: {e}"))?;

    Ok(())
}

async fn runs_ok_args(cmd: &Path, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn launch_server(script: &Path, py: &Path, model_dir: &str, model_id: &str) -> Result<(), String> {
    let mut child = std::process::Command::new(py)
        .arg(script)
        .arg("--model-dir")
        .arg(model_dir)
        .arg("--model-id")
        .arg(model_id)
        .spawn()
        .map_err(|e| format!("Cannot start video server: {e}"))?;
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

// ── Public commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn stop_video_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

/// Main entry point — auto-starts server, generates video, streams progress events.
#[tauri::command]
pub async fn generate_video(
    app: tauri::AppHandle,
    session_id: String,
    model_id: String,   // registry model id — used as Tauri event key
    model_name: String, // e.g. "cogvideox-5b" — used to resolve local cache path
    prompt: String,
    num_steps: Option<u32>,
    num_frames: Option<u32>,
    fps: Option<u32>,
    guidance: Option<f32>,
    seed: Option<i64>,
) -> Result<String, String> {
    // ── Resolve model dir ─────────────────────────────────────────────────────
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;

    // Try to find a matching local HF cache directory
    let hf_base = data_dir.join("hf_models");
    let model_dir = find_model_dir(&hf_base, &model_name);
    let model_dir_str = model_dir
        .as_deref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let model_id_str = if model_dir.is_some() {
        "local".to_string()
    } else {
        hf_id_for_model(&model_name)
    };

    // ── Ensure server is running ──────────────────────────────────────────────
    if !server_alive().await {
        emit_progress(&app, &session_id, &model_id, "Starting video engine…");

        let py = get_python(&app).await?;
        emit_progress(&app, &session_id, &model_id, "Checking video packages…");
        ensure_video_deps(&app, &py).await?;

        let script = extract_server_script(&app)?;
        emit_progress(&app, &session_id, &model_id, "Launching video server…");
        launch_server(&script, &py, &model_dir_str, &model_id_str)?;

        // Wait up to 3 minutes for server to come up (model load is slow)
        emit_progress(
            &app,
            &session_id,
            &model_id,
            "Loading CogVideoX model weights…",
        );
        for i in 0..180 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await {
                break;
            }
            match i {
                30 => emit_progress(
                    &app,
                    &session_id,
                    &model_id,
                    "Loading model into GPU memory…",
                ),
                90 => emit_progress(
                    &app,
                    &session_id,
                    &model_id,
                    "Almost ready — large model, first load takes 2-3 min…",
                ),
                150 => emit_progress(&app, &session_id, &model_id, "Still loading, please wait…"),
                _ => {}
            }
            if i == 179 {
                return Err("Video server did not start in 3 minutes. Check that Python and GPU drivers are installed.".to_string());
            }
        }
        emit_progress(&app, &session_id, &model_id, "Video engine ready ✓");
    }

    // ── Call /generate and stream SSE events ──────────────────────────────────
    emit_progress(
        &app,
        &session_id,
        &model_id,
        "Sending prompt to video engine…",
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let body = serde_json::json!({
        "prompt":     prompt,
        "num_steps":  num_steps.unwrap_or(0),
        "num_frames": num_frames.unwrap_or(0),
        "fps":        fps.unwrap_or(0),
        "guidance":   guidance.unwrap_or(0.0),
        "seed":       seed.unwrap_or(-1),
    });

    let response = client
        .post(generate_url())
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Video server unreachable: {e}"))?;

    if !response.status().is_success() {
        let msg = response.text().await.unwrap_or_default();
        return Err(format!("Video server error: {msg}"));
    }

    let mut stream = response.bytes_stream().eventsource();

    while let Some(event) = stream.next().await {
        let event = event.map_err(|e| format!("SSE stream error: {e}"))?;
        if event.data.trim().is_empty() {
            continue;
        }

        let data: serde_json::Value =
            serde_json::from_str(&event.data).unwrap_or(serde_json::json!({ "raw": event.data }));

        match data["type"].as_str() {
            Some("progress") => {
                let _ = app.emit(
                    &format!("video:progress:{}:{}", session_id, model_id),
                    &data,
                );
            }
            Some("done") => {
                let video_path = data["video_path"].as_str().unwrap_or("").to_string();
                let _ = app.emit(&format!("video:done:{}:{}", session_id, model_id), &data);
                return Ok(video_path);
            }
            Some("error") => {
                let msg = data["message"]
                    .as_str()
                    .unwrap_or("Unknown error")
                    .to_string();
                let _ = app.emit(
                    &format!("video:error:{}:{}", session_id, model_id),
                    serde_json::json!({ "error": &msg }),
                );
                return Err(msg);
            }
            _ => {}
        }
    }

    Err("Video generation stream ended without a result.".to_string())
}

/// Map a catalogue model name to its canonical Hugging Face repo ID.
fn hf_id_for_model(name: &str) -> String {
    let n = name.to_lowercase();
    if n.contains("wan") {
        if n.contains("14") {
            return "Wan-AI/Wan2.1-T2V-14B-Diffusers".to_string();
        }
        return "Wan-AI/Wan2.1-T2V-1.3B-Diffusers".to_string();
    }
    if n.contains("ltx") {
        return "Lightricks/LTX-Video".to_string();
    }
    if n.contains("hunyuan") {
        return "hunyuanvideo-community/HunyuanVideo".to_string();
    }
    if n.contains("2b") {
        return "THUDM/CogVideoX-2b".to_string();
    }
    "THUDM/CogVideoX-5b".to_string()
}

/// Scan hf_models directory for a folder matching the model name.
fn find_model_dir(hf_base: &Path, model_name: &str) -> Option<PathBuf> {
    let needle = model_name
        .to_lowercase()
        .replace('-', "_")
        .replace(' ', "_");
    let dir = std::fs::read_dir(hf_base).ok()?;
    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name.contains(&needle)
            || needle.contains(&name.replace("__", "/").split('/').last().unwrap_or(""))
        {
            let p = entry.path();
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    None
}
