// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// musicgen_server.py embedded via include_str! — touch this file to re-embed after script changes.

//! music.rs — Self-contained audio generation
//! ===========================================
//! Zero user setup required:
//!   1. Server script is embedded in the binary and extracted to app data.
//!   2. Uses the packaged Python runtime selected by python_sidecar.
//!   3. Verifies ACE-Step dependencies without runtime pip/network installs.
//!   4. Launches musicgen_server.py and waits until ready.
//! All progress is emitted as "music:progress" events for the frontend to display.

use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};

// Server script compiled into the binary — always in sync with the release.
const SERVER_SCRIPT: &str = include_str!("../../../musicgen_server.py");

// PYTHON_EMBED_URL removed — runtime Python download replaced by bundled python_env.zip (Task 7.2)

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);
const SERVER_PORT: u16 = 7861;
#[cfg(test)]
static TEST_SERVER_PORT: AtomicU16 = AtomicU16::new(0);

fn music_server_port() -> u16 {
    #[cfg(test)]
    {
        let port = TEST_SERVER_PORT.load(Ordering::SeqCst);
        if port != 0 {
            return port;
        }
    }
    SERVER_PORT
}

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", music_server_port())
}

fn emit(app: &tauri::AppHandle, msg: impl Into<String>) {
    let _ = app.emit("music:progress", serde_json::json!({ "msg": msg.into() }));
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

/// Parses SERVER_VERSION from the embedded script so the constant lives in one place.
fn expected_server_version() -> &'static str {
    for line in SERVER_SCRIPT.lines() {
        let t = line.trim();
        if t.starts_with("SERVER_VERSION") && t.contains('=') {
            if let Some(v) = t.split('"').nth(1) {
                return v;
            }
        }
    }
    "unknown"
}

/// Returns true when the running server matches both the embedded script version AND the requested model.
async fn server_config_matches(model_id: &str) -> bool {
    let Ok(c) = crate::commands::python_sidecar::auth_client(Duration::from_secs(3)) else {
        return false;
    };
    let Ok(resp) = c.get(health_url()).send().await else {
        return false;
    };
    #[derive(serde::Deserialize)]
    struct Health {
        version: Option<String>,
        model: Option<String>,
    }
    let Ok(h) = resp.json::<Health>().await else {
        return false;
    };
    h.version.as_deref() == Some(expected_server_version()) && h.model.as_deref() == Some(model_id)
}

async fn fetch_server_progress(client: &reqwest::Client) -> Option<serde_json::Value> {
    client
        .get(format!("http://127.0.0.1:{}/progress", music_server_port()))
        .send()
        .await
        .ok()?
        .json::<serde_json::Value>()
        .await
        .ok()
}

/// Kills the app-owned server process recorded for this session.
fn kill_server() {
    // Stored PID from this app session
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            let _ = kill_process(pid);
            crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        }
    }
}

fn kill_process(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

/// Returned by generate_music — both formats plus a quality score.
#[derive(serde::Serialize)]
pub struct MusicResult {
    pub mp3: String,
    pub wav: Option<String>,
    pub score: f32,
}

// ── Public commands ───────────────────────────────────────────────────────────

/// Uses the bundled music Python runtime and starts the server.
/// Restarts if the script version or selected model has changed.
#[tauri::command]
pub async fn ensure_musicgen_server(
    app: tauri::AppHandle,
    model_id: Option<String>,
) -> Result<(), String> {
    let model = model_id.unwrap_or_else(|| "ACE-Step/ACE-Step-v1-3.5B".to_string());
    if server_alive().await {
        if server_config_matches(&model).await {
            return Ok(());
        }
        emit(&app, "Restarting audio engine for new model…");
        kill_server();
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    start_server(&app, &model).await
}

/// Kills any running server and starts a fresh one. Exposed as a UI action.
#[tauri::command]
pub async fn restart_music_server(
    app: tauri::AppHandle,
    model_id: Option<String>,
) -> Result<(), String> {
    let model = model_id.unwrap_or_else(|| "ACE-Step/ACE-Step-v1-3.5B".to_string());
    emit(&app, "Stopping audio engine…");
    kill_server();
    tokio::time::sleep(Duration::from_secs(2)).await;
    start_server(&app, &model).await
}

async fn start_server(app: &tauri::AppHandle, model_id: &str) -> Result<(), String> {
    emit(app, "Preparing audio engine…");
    let script = extract_server_script(app)?;
    let py_exe = get_python(app).await?;

    ensure_music_deps(app, &py_exe).await?;

    emit(app, format!("Loading {model_id}…"));
    launch_server(&script, &py_exe, model_id)?;

    for i in 0..240 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if server_alive().await {
            emit(app, "Audio model ready ✓");
            return Ok(());
        }
        match i {
            20 => emit(app, "Loading model weights into memory…"),
            60 => emit(app, "Almost ready (large model, one-time load)…"),
            120 => emit(app, "Still loading — hang tight…"),
            _ => {}
        }
    }

    Err("Audio model server did not start in 4 minutes.\n\
         Verify the packaged ACE-Step runtime and model files are available."
        .to_string())
}

fn sanitize_filename(s: &str) -> String {
    let clean: String = s
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .split('_')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    if clean.is_empty() {
        "untitled".to_string()
    } else {
        clean.to_lowercase()
    }
}

#[tauri::command]
pub async fn generate_music(
    app: tauri::AppHandle,
    endpoint: String,
    api_key: String,
    prompt: String,
    lyrics: String,
    duration: u32,
    infer_steps: Option<u32>,
    guidance: Option<f32>,
    title: Option<String>,
    candidates: Option<u32>,
    mastering_preset: Option<String>,
    lora_path: Option<String>,
    lora_scale: Option<f32>,
    reference_audio_path: Option<String>,
) -> Result<MusicResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(7200)) // 2 hr — multi-candidate commercial preset
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let (tok_name, tok_val) = crate::server_auth::auth_header();
    let mut req = client
        .post(&endpoint)
        .header("Content-Type", "application/json")
        .header(tok_name, tok_val); // CAT-5-002
    if !api_key.is_empty() {
        req = req.bearer_auth(&api_key);
    }
    let mut body = serde_json::json!({
        "inputs":            prompt,
        "lyrics":            lyrics,
        "duration":          duration,
        "infer_steps": infer_steps.unwrap_or(60),
        "guidance":    guidance.unwrap_or(5.0),
        "candidates":  candidates.unwrap_or(1),
        "mastering_preset":  mastering_preset.as_deref().unwrap_or("stream"),
    });
    if let Some(lp) = &lora_path {
        body["lora_path"] = serde_json::Value::String(lp.clone());
        body["lora_scale"] = serde_json::json!(lora_scale.unwrap_or(0.8));
    }
    if let Some(ref_path) = &reference_audio_path {
        body["reference_audio_path"] = serde_json::Value::String(ref_path.clone());
    }
    req = req.json(&body);

    // Poll /progress every 500 ms while the generation request is in flight.
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let poll_app = app.clone();
    let poll_task = tokio::spawn(async move {
        let poll_client = crate::commands::python_sidecar::auth_client(Duration::from_secs(2))
            .unwrap_or_default();
        loop {
            tokio::select! {
                _ = &mut stop_rx => break,
                _ = tokio::time::sleep(Duration::from_millis(500)) => {
                    if let Some(p) = fetch_server_progress(&poll_client).await {
                        let _ = poll_app.emit("music:gen_progress", &p);
                    }
                }
            }
        }
    });

    let response = req.send().await.map_err(|e| {
        poll_task.abort();
        format!("Cannot reach audio server: {e}")
    })?;

    if !response.status().is_success() {
        let _ = stop_tx.send(());
        poll_task.abort();
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        #[derive(serde::Deserialize)]
        struct SrvErr {
            detail: Option<String>,
            traceback: Option<String>,
        }
        if let Ok(e) = serde_json::from_str::<SrvErr>(&body) {
            let detail = e.detail.unwrap_or_else(|| format!("HTTP {status}"));
            return Err(match e.traceback {
                Some(tb) => format!("{detail}\n\n--- Python Traceback ---\n{tb}"),
                None => detail,
            });
        }
        return Err(format!("Audio server {status}: {body}"));
    }

    let _ = stop_tx.send(());
    poll_task.abort();

    #[derive(serde::Deserialize)]
    struct GenResponse {
        mp3_path: String,
        wav_path: String,
        score: f32,
    }
    let gen: GenResponse = response
        .json()
        .await
        .map_err(|e| format!("Invalid server response: {e}"))?;

    let music_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?
        .join("music");
    std::fs::create_dir_all(&music_dir).map_err(|e| format!("mkdir error: {e}"))?;

    let safe = sanitize_filename(title.as_deref().unwrap_or("untitled"));
    let ts = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();

    let mp3_dest = music_dir.join(format!("{safe}_{ts}.mp3"));
    let wav_dest = music_dir.join(format!("{safe}_{ts}.wav"));

    std::fs::copy(&gen.mp3_path, &mp3_dest).map_err(|e| format!("Copy MP3 error: {e}"))?;
    let wav_ok = std::fs::copy(&gen.wav_path, &wav_dest).is_ok();

    // Clean up staging files — they've been copied to the music dir
    let _ = std::fs::remove_file(&gen.mp3_path);
    let _ = std::fs::remove_file(&gen.wav_path);

    Ok(MusicResult {
        mp3: mp3_dest.to_string_lossy().to_string(),
        wav: if wav_ok {
            Some(wav_dest.to_string_lossy().to_string())
        } else {
            None
        },
        score: gen.score,
    })
}

#[tauri::command]
pub fn get_generation_log() -> String {
    let log_path = std::path::Path::new("C:\\tmp\\acestep\\generation.log");
    std::fs::read_to_string(log_path).unwrap_or_default()
}

#[tauri::command]
pub fn get_music_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("music")
        .to_string_lossy()
        .to_string())
}

// ── LoRA management ───────────────────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct LoraInfo {
    pub filename: String,
    pub path: String,
}

#[tauri::command]
pub fn list_loras(app: tauri::AppHandle) -> Vec<LoraInfo> {
    let lora_dir = match app.path().app_data_dir() {
        Ok(d) => d.join("loras"),
        Err(_) => return vec![],
    };
    if !lora_dir.exists() {
        return vec![];
    }
    std::fs::read_dir(&lora_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("safetensors") {
                Some(LoraInfo {
                    filename: p.file_name()?.to_string_lossy().to_string(),
                    path: p.to_string_lossy().to_string(),
                })
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
pub fn import_lora(app: tauri::AppHandle, source_path: String) -> Result<LoraInfo, String> {
    let src = std::path::Path::new(&source_path);
    let filename = src
        .file_name()
        .ok_or("Invalid source path — no filename")?
        .to_string_lossy()
        .to_string();
    let lora_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("loras");
    std::fs::create_dir_all(&lora_dir).map_err(|e| format!("mkdir: {e}"))?;
    let dest = lora_dir.join(&filename);
    std::fs::copy(src, &dest).map_err(|e| format!("Copy error: {e}"))?;
    Ok(LoraInfo {
        filename,
        path: dest.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn delete_lora(app: tauri::AppHandle, filename: String) -> Result<(), String> {
    let dest = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("loras")
        .join(&filename);
    std::fs::remove_file(&dest).map_err(|e| format!("Delete error: {e}"))
}

// ── Python discovery ──────────────────────────────────────────────────────────

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    match crate::commands::python_sidecar::get_music_python(app).await {
        Ok(python) => Ok(python),
        Err(music_runtime_error) => {
            #[cfg(debug_assertions)]
            {
                let _ = &music_runtime_error;
                return crate::commands::python_sidecar::get_preferred_python(app).await;
            }
            #[cfg(not(debug_assertions))]
            {
                Err(music_runtime_error)
            }
        }
    }
}

// download_embedded_python removed — runtime Python download replaced by bundled python_env.zip (Task 7.2)

// ── Package installation ──────────────────────────────────────────────────────

async fn ensure_music_deps(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    crate::commands::python_sidecar::require_python_imports(
        py,
        "ACE-Step music generation",
        &[
            "acestep.pipeline_ace_step",
            "torch",
            "torchaudio",
            "transformers",
            "soundfile",
            "fastapi",
            "lameenc",
            "scipy",
            "accelerate",
            "diffusers",
            "pyloudnorm",
        ],
    )
    .await?;
    emit(app, "ACE-Step audio dependencies ready");
    Ok(())
}
// ── Server process ────────────────────────────────────────────────────────────

fn extract_server_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("musicgen_server.py");
    std::fs::write(&p, SERVER_SCRIPT).map_err(|e| format!("Cannot write server script: {e}"))?;
    Ok(p)
}

fn launch_server(script: &Path, py: &Path, model_id: &str) -> Result<(), String> {
    let mut cmd = std::process::Command::new(py);
    crate::commands::process_utils::hide_window(&mut cmd);
    let mut child = cmd
        .arg(script)
        .arg("--model")
        .arg(model_id)
        .arg("--token")
        .arg(crate::server_auth::get_session_token()) // CAT-5-002
        .spawn()
        .map_err(|e| format!("Cannot start audio server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Music Engine");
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

// stream_download removed — no longer needed after bundled python_env.zip (Task 7.2)

// ── Misc helpers ──────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn chat_music_server(
    message: String,
    history: Vec<serde_json::Value>,
) -> Result<String, String> {
    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(120))?;

    let resp = client
        .post(format!("http://127.0.0.1:{}/chat", music_server_port()))
        .json(&serde_json::json!({ "message": message, "history": history }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach audio server: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Chat error: {body}"));
    }

    #[derive(serde::Deserialize)]
    struct ChatResp {
        reply: String,
    }
    let r: ChatResp = resp
        .json()
        .await
        .map_err(|e| format!("Invalid chat response: {e}"))?;
    Ok(r.reply)
}

#[tauri::command]
pub async fn generate_lyrics_music_server(title: String, styles: String) -> Result<String, String> {
    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(120))?;

    let resp = client
        .post(format!("http://127.0.0.1:{}/lyrics", music_server_port()))
        .json(&serde_json::json!({ "title": title, "styles": styles }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach audio server: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Lyrics generation error: {body}"));
    }

    #[derive(serde::Deserialize)]
    struct LyricsResp {
        lyrics: String,
    }
    let r: LyricsResp = resp
        .json()
        .await
        .map_err(|e| format!("Invalid lyrics response: {e}"))?;
    Ok(r.lyrics)
}

#[tauri::command]
pub async fn generate_styles_music_server(title: String) -> Result<String, String> {
    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(60))?;

    let resp = client
        .post(format!("http://127.0.0.1:{}/styles", music_server_port()))
        .json(&serde_json::json!({ "title": title }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach audio server: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Styles generation error: {body}"));
    }

    #[derive(serde::Deserialize)]
    struct StylesResp {
        styles: String,
    }
    let r: StylesResp = resp
        .json()
        .await
        .map_err(|e| format!("Invalid styles response: {e}"))?;
    Ok(r.styles)
}

/// Check whether a HuggingFace model's weights are already cached locally.
/// model_id format: "ACE-Step/ACE-Step-v1-3.5B" → cache dir
/// "models--ACE-Step--ACE-Step-v1-3.5B" under ~/.cache/huggingface/hub/
/// Returns true if the snapshot directory exists and contains at least one file.
#[tauri::command]
pub async fn check_model_cached(model_id: String) -> Result<bool, String> {
    // HF cache dir: ~/.cache/huggingface/hub  (Windows: %USERPROFILE%\.cache\...)
    let hf_dir = dirs::home_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join(".cache")
        .join("huggingface")
        .join("hub");

    // Convert "org/model-name" → "models--org--model-name"
    let cache_name = format!("models--{}", model_id.replace('/', "--"));
    let model_dir = hf_dir.join(&cache_name);

    if !model_dir.exists() {
        return Ok(false);
    }

    // Check snapshots subdirectory has at least one file (not just the dir skeleton)
    let snapshots = model_dir.join("snapshots");
    if !snapshots.exists() {
        return Ok(false);
    }

    // Walk one level into snapshots to find any file
    let mut entries = tokio::fs::read_dir(&snapshots)
        .await
        .map_err(|e| format!("Cache read error: {e}"))?;

    while let Ok(Some(snapshot)) = entries.next_entry().await {
        if snapshot.path().is_dir() {
            let mut inner = tokio::fs::read_dir(snapshot.path())
                .await
                .map_err(|e| format!("Snapshot read error: {e}"))?;
            if inner
                .next_entry()
                .await
                .map(|e| e.is_some())
                .unwrap_or(false)
            {
                return Ok(true); // Found at least one file in a snapshot
            }
        }
    }

    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn serve_once(body: String) -> tokio::task::JoinHandle<String> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind mock music server");
        TEST_SERVER_PORT.store(
            listener.local_addr().expect("mock music addr").port(),
            Ordering::SeqCst,
        );
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept mock music request");
            let mut request = Vec::new();
            let mut chunk = [0_u8; 1024];
            loop {
                let read = socket
                    .read(&mut chunk)
                    .await
                    .expect("read mock music request");
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
                let Some(header_end) = request.windows(4).position(|w| w == b"\r\n\r\n") else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&request[..header_end + 4]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                if request.len() >= header_end + 4 + content_length {
                    break;
                }
            }
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket
                .write_all(response.as_bytes())
                .await
                .expect("write mock music response");
            String::from_utf8_lossy(&request).into_owned()
        })
    }

    fn assert_authenticated(request: &str, path: &str) {
        assert!(
            request.starts_with(path),
            "expected request path {path}, got {request}"
        );
        assert!(request.to_ascii_lowercase().contains("x-more-ai-token:"));
        assert!(request.contains(crate::server_auth::get_session_token()));
    }

    #[tokio::test]
    async fn authenticated_music_health_and_helper_routes_match_server_contract() {
        let health = serve_once(
            serde_json::json!({
                "status": "ok",
                "version": expected_server_version(),
                "model": "model-under-test"
            })
            .to_string(),
        )
        .await;
        assert!(server_config_matches("model-under-test").await);
        assert_authenticated(&health.await.expect("join health server"), "GET / ");

        let progress = serve_once(
            serde_json::json!({"phase": "generating", "step": 1, "total": 2}).to_string(),
        )
        .await;
        let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(2)).unwrap();
        assert_eq!(
            fetch_server_progress(&client).await.unwrap()["phase"],
            "generating"
        );
        assert_authenticated(
            &progress.await.expect("join progress server"),
            "GET /progress ",
        );

        let chat = serve_once(serde_json::json!({"reply": "hello"}).to_string()).await;
        assert_eq!(
            chat_music_server("hi".to_string(), vec![]).await.unwrap(),
            "hello"
        );
        assert_authenticated(&chat.await.expect("join chat server"), "POST /chat ");

        let lyrics = serve_once(serde_json::json!({"lyrics": "verse"}).to_string()).await;
        assert_eq!(
            generate_lyrics_music_server("title".to_string(), "style".to_string())
                .await
                .unwrap(),
            "verse"
        );
        assert_authenticated(&lyrics.await.expect("join lyrics server"), "POST /lyrics ");

        let styles = serve_once(serde_json::json!({"styles": "ambient"}).to_string()).await;
        assert_eq!(
            generate_styles_music_server("title".to_string())
                .await
                .unwrap(),
            "ambient"
        );
        assert_authenticated(&styles.await.expect("join styles server"), "POST /styles ");
    }
}
