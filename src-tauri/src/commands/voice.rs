// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! voice.rs — Voice Profile management
//! =====================================
//! Stores named reference audio clips used for voice conditioning in
//! music generation (passed as reference_audio_path to ACE-Step) and
//! future TTS/voice-clone features.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
use uuid::Uuid;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct VoiceProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub audio_filename: String,
    pub audio_path: String,
    pub duration_secs: f64,
    pub created_at: f64,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn voice_profiles_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?
        .join("voice_profiles"))
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn audio_duration(path: &Path) -> f64 {
    let Ok(out) = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            &path.to_string_lossy(),
        ])
        .output()
    else {
        return 0.0;
    };
    serde_json::from_slice::<serde_json::Value>(&out.stdout)
        .ok()
        .and_then(|j| {
            j["format"]["duration"]
                .as_str()
                .and_then(|s| s.parse().ok())
        })
        .unwrap_or(0.0)
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn list_voice_profiles(app: tauri::AppHandle) -> Result<Vec<VoiceProfile>, String> {
    let dir = voice_profiles_dir(&app)?;
    if !dir.exists() {
        return Ok(vec![]);
    }

    let mut profiles: Vec<VoiceProfile> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|e| {
            let p = e.path().join("profile.json");
            let data = std::fs::read_to_string(p).ok()?;
            serde_json::from_str::<VoiceProfile>(&data).ok()
        })
        .collect();

    profiles.sort_by(|a, b| {
        b.created_at
            .partial_cmp(&a.created_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(profiles)
}

#[tauri::command]
pub async fn save_voice_profile(
    app: tauri::AppHandle,
    name: String,
    description: String,
    tags: Vec<String>,
    source_audio_path: String,
) -> Result<VoiceProfile, String> {
    let id = Uuid::new_v4().to_string();
    let dir = voice_profiles_dir(&app)?.join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let src = Path::new(&source_audio_path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("wav");
    let audio_filename = format!("reference.{ext}");
    let dest = dir.join(&audio_filename);
    std::fs::copy(&source_audio_path, &dest)
        .map_err(|e| format!("Could not copy audio file: {e}"))?;

    let duration_secs = audio_duration(&dest);

    let profile = VoiceProfile {
        id: id.clone(),
        name,
        description,
        tags,
        audio_filename,
        audio_path: dest.to_string_lossy().into_owned(),
        duration_secs,
        created_at: now_secs(),
    };

    let json = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("profile.json"), json).map_err(|e| e.to_string())?;
    Ok(profile)
}

#[tauri::command]
pub fn delete_voice_profile(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let dir = voice_profiles_dir(&app)?.join(&id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_voice_profiles_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = voice_profiles_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

// ── Gate 13.4 — Music Integration (Voice model → ACE-Step reference) ─────────

/// Returns the audio path to use as `reference_audio_path` for ACE-Step music
/// generation from a trained voice model directory.
///
/// Resolution order:
///   1. If the model directory has a `converted.wav` from a recent Gate 13.3
///      conversion, use that (best quality — output of actual voice conversion).
///   2. Otherwise, use the first original audio file from `metadata.json`.
///      The model dir stores `audio_files` basenames; locate the original clip
///      via the voice_profiles directory if the model was trained from a profile.
///
/// The returned path is passed directly as `reference_audio_path` to the music
/// generation endpoint in musicgen_server.py.
#[tauri::command]
pub fn get_voice_model_music_ref(
    app: tauri::AppHandle,
    model_dir: String,
) -> Result<String, String> {
    let model_path = std::path::Path::new(&model_dir);
    if !model_path.exists() {
        return Err(format!("Voice model directory not found: {model_dir}"));
    }

    // Option 1: a converted.wav produced by Gate 13.3
    let converted = model_path.join("converted.wav");
    if converted.exists() {
        return Ok(converted.to_string_lossy().into_owned());
    }

    // Option 2: original audio file from training metadata
    let meta_path = model_path.join("metadata.json");
    if !meta_path.exists() {
        return Err("metadata.json not found in voice model directory".to_string());
    }
    let meta_raw = std::fs::read_to_string(&meta_path).map_err(|e| e.to_string())?;
    let meta: serde_json::Value = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;

    // audio_files stores basenames; look for them relative to the model dir first,
    // then inside the voice_profiles directory.
    if let Some(files) = meta["audio_files"].as_array() {
        for fname_val in files {
            let fname = fname_val.as_str().unwrap_or_default();
            // Check inside model dir
            let candidate = model_path.join(fname);
            if candidate.exists() {
                return Ok(candidate.to_string_lossy().into_owned());
            }
            // Check inside voice_profiles
            if let Ok(profiles_dir) = app.path().app_data_dir().map(|d| d.join("voice_profiles")) {
                // Walk all profile subdirs looking for this filename
                if let Ok(entries) = std::fs::read_dir(&profiles_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path().join(fname);
                        if p.exists() {
                            return Ok(p.to_string_lossy().into_owned());
                        }
                        // Also check for reference.* (any extension)
                        let stem = std::path::Path::new(fname)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or(fname);
                        if let Ok(sub) = std::fs::read_dir(entry.path()) {
                            for subentry in sub.flatten() {
                                let sp = subentry.path();
                                if sp.file_stem().and_then(|s| s.to_str()) == Some(stem) {
                                    return Ok(sp.to_string_lossy().into_owned());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Err("No suitable reference audio found in voice model directory".to_string())
}

// ── Server process management (Phase 4A) ──────────────────────────────────────

use eventsource_stream::Eventsource;
use futures::StreamExt;
use std::sync::Mutex;
use std::time::Duration;

const SERVER_SCRIPT: &str = include_str!("../../../voice_server.py");
const SERVER_PORT: u16 = 7864;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
}

fn clone_url() -> String {
    format!("http://127.0.0.1:{}/clone", SERVER_PORT)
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

fn emit_progress(app: &tauri::AppHandle, session_id: &str, msg: &str) {
    let _ = app.emit(
        &format!("voice:progress:{}", session_id),
        serde_json::json!({ "status": msg }),
    );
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
    let p = dir.join("voice_server.py");
    std::fs::write(&p, SERVER_SCRIPT)
        .map_err(|e| format!("Cannot write voice server script: {e}"))?;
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

async fn ensure_voice_deps(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let has_nvidia = runs_ok("nvidia-smi", &[]).await;

    let check = r#"import TTS; import fastapi; import uvicorn"#;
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
            "voice:install",
            serde_json::json!({ "msg": format!("Downloading {torch_label}…") }),
        );
        pip_install(py, &["torch", "torchaudio", "--index-url", torch_idx])
            .await
            .map_err(|e| format!("PyTorch install: {e}"))?;
    }

    let _ = app.emit(
        "voice:install",
        serde_json::json!({ "msg": "Installing TTS and FastAPI…" }),
    );
    pip_install(py, &["TTS", "fastapi", "uvicorn"])
        .await
        .map_err(|e| format!("Package install: {e}"))?;

    Ok(())
}

fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut child = std::process::Command::new(py)
        .arg(script)
        .spawn()
        .map_err(|e| format!("Cannot start voice server: {e}"))?;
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

#[tauri::command]
pub async fn stop_voice_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

#[tauri::command]
pub async fn generate_voice_clone(
    app: tauri::AppHandle,
    session_id: String,
    text: String,
    profile_id: String,
    language: Option<String>,
) -> Result<String, String> {
    let dir = voice_profiles_dir(&app)?;
    let profile_path = dir.join(&profile_id).join("profile.json");

    if !profile_path.exists() {
        return Err("Voice profile not found".to_string());
    }

    let profile_data = std::fs::read_to_string(&profile_path).map_err(|e| e.to_string())?;
    let profile: VoiceProfile = serde_json::from_str(&profile_data).map_err(|e| e.to_string())?;

    let audio_path = profile.audio_path.clone();

    if !server_alive().await {
        emit_progress(&app, &session_id, "Starting voice engine…");

        let py = get_python(&app).await?;
        emit_progress(&app, &session_id, "Checking voice packages (TTS)…");
        ensure_voice_deps(&app, &py).await?;

        let script = extract_server_script(&app)?;
        emit_progress(&app, &session_id, "Launching voice server…");
        launch_server(&script, &py)?;

        emit_progress(
            &app,
            &session_id,
            "Loading XTTSv2 weights (can take a minute)…",
        );
        for i in 0..120 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await {
                break;
            }
            match i {
                30 => emit_progress(&app, &session_id, "Still loading model…"),
                60 => emit_progress(&app, &session_id, "Almost ready…"),
                _ => {}
            }
            if i == 119 {
                return Err("Voice server did not start in 2 minutes.".to_string());
            }
        }
        emit_progress(&app, &session_id, "Voice engine ready ✓");
    }

    emit_progress(&app, &session_id, "Generating voice clone…");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let body = serde_json::json!({
        "text": text,
        "voice_profile_path": audio_path,
        "language": language.unwrap_or_else(|| "en".to_string())
    });

    let response = client
        .post(clone_url())
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Voice server unreachable: {e}"))?;

    if !response.status().is_success() {
        let msg = response.text().await.unwrap_or_default();
        return Err(format!("Voice server error: {msg}"));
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
                let _ = app.emit(&format!("voice:progress:{}", session_id), &data);
            }
            Some("done") => {
                let out_path = data["audio_path"].as_str().unwrap_or("").to_string();
                let _ = app.emit(&format!("voice:done:{}", session_id), &data);
                return Ok(out_path);
            }
            Some("error") => {
                let msg = data["message"]
                    .as_str()
                    .unwrap_or("Unknown error")
                    .to_string();
                let _ = app.emit(
                    &format!("voice:error:{}", session_id),
                    serde_json::json!({ "error": &msg }),
                );
                return Err(msg);
            }
            _ => {}
        }
    }

    Err("Voice generation stream ended without a result.".to_string())
}

// ── Gate 13.5: Chatterbox TTS ─────────────────────────────────────────────────

/// Generate speech using Chatterbox TTS (Resemble AI, MIT license).
/// Calls the /chatterbox_clone endpoint on the voice server.
/// Falls back to XTTSv2 (/clone) if Chatterbox is not available on the server.
#[tauri::command]
pub async fn generate_chatterbox_clone(
    app: tauri::AppHandle,
    session_id: String,
    text: String,
    profile_id: String,
    exaggeration: Option<f64>,
    cfg_weight: Option<f64>,
    auto_fallback: Option<bool>,
) -> Result<String, String> {
    let dir = voice_profiles_dir(&app)?;
    let profile_path = dir.join(&profile_id).join("profile.json");

    if !profile_path.exists() {
        return Err("Voice profile not found".to_string());
    }

    let profile_data = std::fs::read_to_string(&profile_path).map_err(|e| e.to_string())?;
    let profile: VoiceProfile = serde_json::from_str(&profile_data).map_err(|e| e.to_string())?;
    let audio_path = profile.audio_path.clone();

    if !server_alive().await {
        emit_progress(&app, &session_id, "Starting voice engine…");
        let py = get_python(&app).await?;
        emit_progress(&app, &session_id, "Checking voice packages…");
        ensure_voice_deps(&app, &py).await?;
        let script = extract_server_script(&app)?;
        emit_progress(&app, &session_id, "Launching voice server…");
        launch_server(&script, &py)?;

        emit_progress(&app, &session_id, "Loading voice engine weights…");
        for i in 0..120 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if server_alive().await {
                break;
            }
            if i == 119 {
                return Err("Voice server did not start in 2 minutes.".to_string());
            }
        }
        emit_progress(&app, &session_id, "Voice engine ready ✓");
    }

    // Check which backend to use: prefer Chatterbox, respect auto_fallback flag
    let use_auto = auto_fallback.unwrap_or(true);
    let endpoint = if use_auto {
        format!("http://127.0.0.1:{}/auto_clone", SERVER_PORT)
    } else {
        format!("http://127.0.0.1:{}/chatterbox_clone", SERVER_PORT)
    };

    emit_progress(&app, &session_id, "Generating speech with Chatterbox TTS…");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let body = serde_json::json!({
        "text":               text,
        "voice_profile_path": audio_path,
        "exaggeration":       exaggeration.unwrap_or(0.5),
        "cfg_weight":         cfg_weight.unwrap_or(0.5),
        "language":           "en"
    });

    let response = client
        .post(&endpoint)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Voice server unreachable: {e}"))?;

    if !response.status().is_success() {
        let msg = response.text().await.unwrap_or_default();
        return Err(format!("Voice server error: {msg}"));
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
                let _ = app.emit(&format!("voice:progress:{}", session_id), &data);
            }
            Some("done") => {
                let out_path = data["audio_path"].as_str().unwrap_or("").to_string();
                let _ = app.emit(&format!("voice:done:{}", session_id), &data);
                return Ok(out_path);
            }
            Some("error") => {
                let msg = data["message"]
                    .as_str()
                    .unwrap_or("Unknown error")
                    .to_string();
                let _ = app.emit(
                    &format!("voice:error:{}", session_id),
                    serde_json::json!({ "error": &msg }),
                );
                return Err(msg);
            }
            _ => {}
        }
    }

    Err("Chatterbox voice generation stream ended without a result.".to_string())
}
