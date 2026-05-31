// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// musicgen_server.py embedded via include_str! — touch this file to re-embed after script changes.

//! music.rs — Self-contained audio generation
//! ===========================================
//! Zero user setup required:
//!   1. Server script is embedded in the binary and extracted to app data.
//!   2. If Python is not on PATH, downloads the Windows embeddable runtime (~11 MB).
//!   3. Auto-installs audiocraft/fastapi/uvicorn via pip (one-time, ~300 MB CPU build).
//!   4. Launches musicgen_server.py and waits until ready.
//! All progress is emitted as "music:progress" events for the frontend to display.

use futures::StreamExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};
use tokio::io::AsyncWriteExt;

// Server script compiled into the binary — always in sync with the release.
const SERVER_SCRIPT: &str = include_str!("../../../musicgen_server.py");

#[cfg(target_os = "windows")]
const PYTHON_EMBED_URL: &str =
    "https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip";

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);
const SERVER_PORT: u16 = 7861;

fn health_url() -> String {
    format!("http://127.0.0.1:{}/", SERVER_PORT)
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
    let Ok(c) = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    else {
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

/// Kills any server process we know about (by stored PID or by scanning port 7861).
fn kill_server() {
    // Stored PID from this app session
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            let _ = kill_process(pid);
        }
    }
    // Port scan covers servers started by a previous app instance
    if let Some(pid) = pid_on_port(SERVER_PORT) {
        let _ = kill_process(pid);
    }
}

fn pid_on_port(port: u16) -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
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
    #[cfg(not(target_os = "windows"))]
    {
        let out = std::process::Command::new("lsof")
            .args(["-ti", &format!(":{port}")])
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout)
            .trim()
            .parse::<u32>()
            .ok()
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

/// Fully automatic: finds/downloads Python, installs packages, starts server.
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

    auto_pip_install(app, &py_exe).await?;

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
         Try clicking Create again — packages may need to finish installing."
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
        let poll_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap_or_default();
        let progress_url = format!("http://127.0.0.1:{SERVER_PORT}/progress");
        loop {
            tokio::select! {
                _ = &mut stop_rx => break,
                _ = tokio::time::sleep(Duration::from_millis(500)) => {
                    if let Ok(resp) = poll_client.get(&progress_url).send().await {
                        if let Ok(p) = resp.json::<serde_json::Value>().await {
                            let _ = poll_app.emit("music:gen_progress", &p);
                        }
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
    // 1. Check PATH
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await {
            return Ok(PathBuf::from(cmd));
        }
    }

    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;

    // 2. Use previously downloaded embedded Python
    #[cfg(target_os = "windows")]
    {
        let embedded = data.join("python_embed").join("python.exe");
        if embedded.exists() {
            return Ok(embedded);
        }
        // 3. Download embedded Python (~11 MB)
        emit(
            app,
            "Python not found — downloading Python runtime (11 MB)…",
        );
        return download_embedded_python(app, &data).await;
    }

    #[cfg(not(target_os = "windows"))]
    Err("Python 3.10+ is required. Install it from https://python.org".to_string())
}

#[cfg(target_os = "windows")]
async fn download_embedded_python(app: &tauri::AppHandle, data: &Path) -> Result<PathBuf, String> {
    let py_dir = data.join("python_embed");
    let zip = data.join("python_embed.zip");

    std::fs::create_dir_all(&py_dir).map_err(|e| e.to_string())?;

    // Download
    stream_download(PYTHON_EMBED_URL, &zip, app, "Python runtime").await?;

    // Extract via PowerShell (built into Windows 10+)
    emit(app, "Extracting Python runtime…");
    let ps = format!(
        "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
        zip.display(),
        py_dir.display()
    );
    let ok = tokio::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps])
        .status()
        .await
        .map_err(|e| format!("PowerShell failed: {e}"))?
        .success();
    if !ok {
        return Err("Failed to extract Python runtime".to_string());
    }
    let _ = std::fs::remove_file(&zip);

    // Patch ._pth file to enable site-packages
    for e in std::fs::read_dir(&py_dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.extension().map_or(false, |x| x == "_pth") {
            if let Ok(c) = std::fs::read_to_string(&p) {
                let _ = std::fs::write(&p, c.replace("#import site", "import site"));
            }
        }
    }

    let py_exe = py_dir.join("python.exe");

    // Bootstrap pip
    emit(app, "Bootstrapping pip…");
    let get_pip = data.join("get-pip.py");
    stream_download("https://bootstrap.pypa.io/get-pip.py", &get_pip, app, "pip").await?;
    let _ = tokio::process::Command::new(&py_exe)
        .arg(&get_pip)
        .status()
        .await;
    let _ = std::fs::remove_file(&get_pip);

    Ok(py_exe)
}

// ── Package installation ──────────────────────────────────────────────────────

async fn auto_pip_install(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let has_nvidia = runs_ok("nvidia-smi", &[]).await;

    // Fast path: all packages present AND torch variant matches the hardware.
    // If nvidia-smi succeeds we require torch.cuda.is_available() — catches the case
    // where the CPU build was previously installed (torch imports fine but CUDA is absent).
    let fast_check = if has_nvidia {
        r#"import torch; assert torch.cuda.is_available(), 'cuda missing'; from acestep.pipeline_ace_step import ACEStepPipeline; import soundfile; import fastapi; import lameenc; import transformers; import scipy"#
    } else {
        r#"import torch; from acestep.pipeline_ace_step import ACEStepPipeline; import soundfile; import fastapi; import lameenc; import transformers; import scipy"#
    };

    if runs_ok_args(py, &["-c", fast_check]).await {
        emit(app, "Audio packages ready ✓");
        return Ok(());
    }

    let (torch_label, torch_idx) = if has_nvidia {
        (
            "PyTorch CUDA (~2 GB, one-time)",
            "https://download.pytorch.org/whl/cu121",
        )
    } else {
        (
            "PyTorch CPU (~300 MB, one-time)",
            "https://download.pytorch.org/whl/cpu",
        )
    };

    // Determine if torch needs installing or just replacing (CPU→CUDA swap).
    let torch_installed = runs_ok_args(py, &["-c", "import torch"]).await;
    let cuda_already_ok = !has_nvidia
        || runs_ok_args(
            py,
            &["-c", "import torch; assert torch.cuda.is_available()"],
        )
        .await;

    if !torch_installed || (has_nvidia && !cuda_already_ok) {
        if torch_installed && has_nvidia && !cuda_already_ok {
            emit(app, "Switching PyTorch from CPU build to CUDA build…");
            // Force-reinstall to replace the CPU wheel with the CUDA wheel
            pip(
                py,
                &[
                    "install",
                    "--quiet",
                    "--force-reinstall",
                    "torch",
                    "torchaudio",
                    "--index-url",
                    torch_idx,
                ],
            )
            .await
            .map_err(|e| format!("PyTorch CUDA install failed: {e}"))?;
        } else {
            emit(app, format!("Downloading {torch_label}…"));
            pip(
                py,
                &[
                    "install",
                    "--quiet",
                    "torch",
                    "torchaudio",
                    "--index-url",
                    torch_idx,
                ],
            )
            .await
            .map_err(|e| format!("PyTorch install failed: {e}"))?;
        }
    }

    emit(app, "Installing ACE-Step vocal model packages…");
    // ace-step PyPI sdist is broken on Windows (encoding bug in setup.py) — install from GitHub
    pip(
        py,
        &[
            "install",
            "--quiet",
            "git+https://github.com/ace-step/ACE-Step.git",
            "soundfile",
            "lameenc",
            "fastapi",
            "uvicorn",
            "transformers",
            "accelerate",
            "scipy",
            "pyloudnorm",
        ],
    )
    .await
    .map_err(|e| format!("Package install failed: {e}"))?;

    emit(app, "Audio packages installed ✓");
    Ok(())
}

async fn pip(py: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd_args = vec!["-m", "pip"];
    cmd_args.extend_from_slice(args);
    let ok = tokio::process::Command::new(py)
        .args(&cmd_args)
        .env("PYTHONUTF8", "1") // required for ace-step setup.py on Windows
        .status()
        .await
        .map_err(|e| format!("pip launch failed: {e}"))?
        .success();
    if ok {
        Ok(())
    } else {
        Err("non-zero exit".to_string())
    }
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
    let mut child = std::process::Command::new(py)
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
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ── Streaming download with progress events ───────────────────────────────────

async fn stream_download(
    url: &str,
    dest: &Path,
    app: &tauri::AppHandle,
    label: &str,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download failed ({label}): {e}"))?;
    let total = resp.content_length().unwrap_or(0);
    let mut stream = resp.bytes_stream();
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("Cannot create {}: {e}", dest.display()))?;

    let mut done = 0u64;
    let mut last_pct = 0u32;
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| format!("Stream error: {e}"))?;
        file.write_all(&data)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        done += data.len() as u64;
        if total > 0 {
            let pct = (done * 100 / total) as u32;
            if pct >= last_pct + 5 {
                last_pct = pct;
                emit(app, format!("{label}: {pct}%"));
            }
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Flush error: {e}"))?;
    Ok(())
}

// ── Misc helpers ──────────────────────────────────────────────────────────────

async fn runs_ok(cmd: &str, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .status()
        .await
        .map_or(false, |s| s.success())
}

async fn runs_ok_args(cmd: &Path, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .status()
        .await
        .map_or(false, |s| s.success())
}

#[tauri::command]
pub async fn chat_music_server(
    message: String,
    history: Vec<serde_json::Value>,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/chat"))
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
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/lyrics"))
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
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/styles"))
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
