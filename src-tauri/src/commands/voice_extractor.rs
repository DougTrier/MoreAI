// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! voice_extractor.rs — Vocal isolation commands (Gate 13.1)
//! ===========================================================
//! Runs audio-separator (MDX-Net / UVR5) as a Python subprocess to extract
//! clean vocals from any music or audio file. Model weights (~200 MB) cache
//! locally in ~/.cache/audio-separator-models after first download — fully
//! offline on every subsequent run (AI-13 local-first).
//!
//! Progress is written by the Python script to a JSON file in AppData and
//! polled by get_extract_progress. Cancellation is signalled by writing a
//! cancel-sentinel file that the script checks before each major step.

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;
use uuid::Uuid;

const EXTRACT_SCRIPT: &str = include_str!("../../../scripts/extract_vocals.py");

// ── Managed State ─────────────────────────────────────────────────────────────

pub struct ExtractorState {
    pub process: Mutex<Option<std::process::Child>>,
    pub progress_file: Mutex<Option<PathBuf>>,
    pub cancel_file: Mutex<Option<PathBuf>>,
}

impl ExtractorState {
    pub fn new() -> Self {
        Self {
            process: Mutex::new(None),
            progress_file: Mutex::new(None),
            cancel_file: Mutex::new(None),
        }
    }
}

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
pub struct ExtractProgress {
    pub phase: String,
    pub percent: u32,
    pub message: String,
    pub output_path: Option<String>,
    pub error: Option<String>,
    pub log: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn write_extract_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("extract_vocals.py");
    std::fs::write(&p, EXTRACT_SCRIPT).map_err(|e| format!("Cannot write extract script: {e}"))?;
    Ok(p)
}

fn find_python(app: &tauri::AppHandle) -> PathBuf {
    for cmd in ["python", "python3", "python.exe"] {
        if std::process::Command::new(cmd)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return PathBuf::from(cmd);
        }
    }
    if let Ok(data) = app.path().app_data_dir() {
        let embedded = data.join("python_embed").join("python.exe");
        if embedded.exists() {
            return embedded;
        }
    }
    PathBuf::from("python")
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Returns which of the given model filenames are already cached locally.
#[tauri::command]
pub fn list_cached_vocal_models(filenames: Vec<String>) -> Vec<String> {
    let cache = match dirs::home_dir() {
        Some(h) => h.join(".cache").join("audio-separator-models"),
        None => return vec![],
    };
    filenames
        .into_iter()
        .filter(|f| cache.join(f).exists())
        .collect()
}

/// Start a vocal extraction job. Kills any job already in progress.
#[tauri::command]
pub fn extract_vocals(
    app: tauri::AppHandle,
    state: tauri::State<'_, ExtractorState>,
    input_path: String,
    model_file: Option<String>,
    python_exe: Option<String>,
) -> Result<(), String> {
    // Kill any running job first
    if let Ok(mut guard) = state.process.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }

    let script = write_extract_script(&app)?;
    let job_id = Uuid::new_v4().to_string();
    let job_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("voice_extractions")
        .join(&job_id);
    std::fs::create_dir_all(&job_dir).map_err(|e| e.to_string())?;

    let progress_file = job_dir.join("progress.json");
    let cancel_file = job_dir.join("cancel.json");
    let _ = std::fs::remove_file(&cancel_file); // clear any stale sentinel

    let output_name = PathBuf::from(&input_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "vocals".to_string());

    let py = python_exe
        .map(PathBuf::from)
        .unwrap_or_else(|| find_python(&app));
    let model = model_file.unwrap_or_else(|| "vocals_mel_band_roformer.ckpt".to_string());

    let stderr_log = job_dir.join("stderr.log");
    let stderr_file =
        std::fs::File::create(&stderr_log).map_err(|e| format!("Cannot create log file: {e}"))?;

    let child = std::process::Command::new(&py)
        .arg(&script)
        .arg("--input")
        .arg(&input_path)
        .arg("--output_dir")
        .arg(&job_dir)
        .arg("--progress_file")
        .arg(&progress_file)
        .arg("--cancel_file")
        .arg(&cancel_file)
        .arg("--output_name")
        .arg(&output_name)
        .arg("--model_file")
        .arg(&model)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .stdout(std::process::Stdio::null())
        .stderr(stderr_file)
        .spawn()
        .map_err(|e| format!("Failed to start extraction process: {e}"))?;

    *state.process.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(child);
    *state.progress_file.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(progress_file);
    *state.cancel_file.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(cancel_file);

    Ok(())
}

/// Poll the current extraction progress. Returns idle state if no job is running.
#[tauri::command]
pub fn get_extract_progress(state: tauri::State<'_, ExtractorState>) -> ExtractProgress {
    let path = match state
        .progress_file
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone()
    {
        Some(p) => p,
        None => {
            return ExtractProgress {
                phase: "idle".to_string(),
                percent: 0,
                message: String::new(),
                output_path: None,
                error: None,
                log: None,
            }
        }
    };

    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => {
            return ExtractProgress {
                phase: "starting".to_string(),
                percent: 0,
                message: "Starting…".to_string(),
                output_path: None,
                error: None,
                log: None,
            }
        }
    };

    // Also read the stderr log file if it exists (written by the process)
    let log_path = path.with_file_name("stderr.log");
    let stderr_log = std::fs::read_to_string(&log_path).ok();

    let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    ExtractProgress {
        phase: v["phase"].as_str().unwrap_or("unknown").to_string(),
        percent: v["percent"].as_u64().unwrap_or(0) as u32,
        message: v["message"].as_str().unwrap_or("").to_string(),
        output_path: v["output_path"].as_str().map(|s| s.to_string()),
        error: v["error"].as_str().map(|s| s.to_string()),
        log: stderr_log,
    }
}

/// Write the cancel-sentinel file so the Python script aborts cleanly.
#[tauri::command]
pub fn cancel_extract(state: tauri::State<'_, ExtractorState>) -> Result<(), String> {
    if let Ok(guard) = state.cancel_file.lock() {
        if let Some(path) = guard.as_ref() {
            std::fs::write(path, "{}").map_err(|e| e.to_string())?;
        }
    }
    // Also kill the process immediately so we don't wait for the next cancel check
    if let Ok(mut guard) = state.process.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }
    Ok(())
}
