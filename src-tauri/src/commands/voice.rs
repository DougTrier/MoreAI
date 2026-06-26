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
    let mut ffprobe_cmd = std::process::Command::new("ffprobe");
    crate::commands::process_utils::hide_window(&mut ffprobe_cmd);
    let Ok(out) = ffprobe_cmd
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
const XTTS_UNAVAILABLE_MESSAGE: &str = "XTTS voice cloning is not packaged in this release. Voice profiles still work as Music tab reference voices. Enable speech generation only after a reviewed python_voice_env.zip runtime is bundled.";

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn clone_url() -> String {
    format!("http://127.0.0.1:{}/clone", SERVER_PORT)
}

fn xtts_voice_cloning_available() -> bool {
    std::env::var_os("MORE_AI_ENABLE_EXPERIMENTAL_XTTS").is_some()
}

pub(crate) fn xtts_unavailable_message() -> &'static str {
    XTTS_UNAVAILABLE_MESSAGE
}

async fn server_alive() -> bool {
    super::python_sidecar::server_alive(SERVER_PORT, "voice_server").await
}

fn emit_progress(app: &tauri::AppHandle, session_id: &str, msg: &str) {
    let _ = app.emit(
        &format!("voice:progress:{}", session_id),
        serde_json::json!({ "status": msg }),
    );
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
    let p = dir.join("voice_server.py");
    std::fs::write(&p, SERVER_SCRIPT)
        .map_err(|e| format!("Cannot write voice server script: {e}"))?;
    Ok(p)
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::commands::python_sidecar::get_preferred_python(app).await
}

async fn ensure_voice_deps(py: &Path) -> Result<(), String> {
    crate::commands::python_sidecar::require_python_imports(
        py,
        "XTTS voice cloning",
        &["TTS", "torch", "torchaudio", "fastapi", "uvicorn"],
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
        .map_err(|e| format!("Cannot start voice server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Voice Server");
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
    if !xtts_voice_cloning_available() {
        let msg = xtts_unavailable_message().to_string();
        let _ = app.emit(
            &format!("voice:error:{}", session_id),
            serde_json::json!({ "error": &msg }),
        );
        return Err(msg);
    }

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
        ensure_voice_deps(&py).await?;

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

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(3600))?;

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

pub(crate) fn chatterbox_unavailable_message() -> &'static str {
    "Chatterbox TTS is not packaged in this release. chatterbox-tts 0.1.7 pins PyTorch 2.6.0 and requires a separately reviewed runtime before it can be enabled."
}

/// Chatterbox is intentionally unavailable until its isolated runtime is reviewed.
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
    let _ = (
        &app,
        &session_id,
        &text,
        &profile_id,
        &exaggeration,
        &cfg_weight,
        &auto_fallback,
    );
    Err(chatterbox_unavailable_message().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chatterbox_is_truthfully_unavailable_for_this_release() {
        let message = chatterbox_unavailable_message();
        assert!(message.contains("not packaged"));
        assert!(message.contains("separately reviewed runtime"));
    }

    #[test]
    fn xtts_is_truthfully_unavailable_without_reviewed_runtime() {
        let message = xtts_unavailable_message();
        assert!(message.contains("not packaged"));
        assert!(message.contains("python_voice_env.zip"));
    }
}
