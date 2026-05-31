// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! voice_converter.rs — Voice Conversion commands (Gate 13.3)
//! ===========================================================
//! Applies a trained HuBERT/FAISS voice model to an audio file,
//! producing a converted audio file where the source sounds like
//! the target voice model.
//!
//! Two conversion paths (auto-selected from model capabilities):
//!   kNN-VC   — high quality, requires mel_frames.npy (models trained after Gate 13.3 upgrade)
//!   Spectral — fallback for legacy models; uses pitch-shift + spectral transfer
//!
//! Output layout (AppData/voice_conversions/{job_id}/):
//!   converted.wav  — output audio (always WAV, 16 kHz mono)
//!   progress.json  — polled by get_convert_progress
//!   stderr.log     — Python stderr

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;
use uuid::Uuid;

const CONVERT_SCRIPT: &str = include_str!("../../../scripts/apply_voice_model.py");

// ── Managed State ─────────────────────────────────────────────────────────────

pub struct VoiceConverterState {
    pub process: Mutex<Option<std::process::Child>>,
    pub progress_file: Mutex<Option<PathBuf>>,
    pub cancel_file: Mutex<Option<PathBuf>>,
    pub output_path: Mutex<Option<PathBuf>>,
}

impl VoiceConverterState {
    pub fn new() -> Self {
        Self {
            process: Mutex::new(None),
            progress_file: Mutex::new(None),
            cancel_file: Mutex::new(None),
            output_path: Mutex::new(None),
        }
    }
}

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
pub struct ConvertProgress {
    pub phase: String,
    pub percent: u32,
    pub message: String,
    pub output_path: Option<String>,
    pub error: Option<String>,
    pub log: Option<String>,
}

#[derive(serde::Serialize, Clone)]
pub struct VoiceConversionResult {
    pub job_id: String,
    pub output_path: String,
    pub model_name: String,
    pub duration_s: f64,
    pub created_at: f64,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn voice_conversions_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("voice_conversions");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn write_convert_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("apply_voice_model.py");
    std::fs::write(&p, CONVERT_SCRIPT).map_err(|e| format!("Cannot write convert script: {e}"))?;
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

/// Start a voice conversion job. Input audio is converted to sound like the
/// target voice model. Kills any job already in progress.
#[tauri::command]
pub fn convert_voice(
    app: tauri::AppHandle,
    state: tauri::State<'_, VoiceConverterState>,
    input_path: String,
    model_dir: String,
    k: Option<u32>,
    blend: Option<f64>,
    python_exe: Option<String>,
) -> Result<String, String> {
    // Kill any existing job
    if let Ok(mut guard) = state.process.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }

    let script = write_convert_script(&app)?;
    let job_id = Uuid::new_v4().to_string();
    let job_dir = voice_conversions_dir(&app)?.join(&job_id);
    std::fs::create_dir_all(&job_dir).map_err(|e| e.to_string())?;

    let output_path = job_dir.join("converted.wav");
    let progress_file = job_dir.join("progress.json");
    let cancel_file = job_dir.join("cancel.json");
    let _ = std::fs::remove_file(&cancel_file);

    let py = python_exe
        .map(PathBuf::from)
        .unwrap_or_else(|| find_python(&app));

    let stderr_log = job_dir.join("stderr.log");
    let stderr_file =
        std::fs::File::create(&stderr_log).map_err(|e| format!("Cannot create log file: {e}"))?;

    let mut cmd = std::process::Command::new(&py);
    cmd.arg(&script)
        .arg("--input_path")
        .arg(&input_path)
        .arg("--model_dir")
        .arg(&model_dir)
        .arg("--output_path")
        .arg(&output_path)
        .arg("--progress_file")
        .arg(&progress_file)
        .arg("--cancel_file")
        .arg(&cancel_file)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .stdout(std::process::Stdio::null())
        .stderr(stderr_file);

    if let Some(k_val) = k {
        cmd.arg("--k").arg(k_val.to_string());
    }
    if let Some(blend_val) = blend {
        cmd.arg("--blend").arg(blend_val.to_string());
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start conversion process: {e}"))?;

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
    *state.output_path.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(output_path);

    Ok(job_id)
}

/// Poll the current conversion progress.
#[tauri::command]
pub fn get_convert_progress(state: tauri::State<'_, VoiceConverterState>) -> ConvertProgress {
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
            return ConvertProgress {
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
            return ConvertProgress {
                phase: "starting".to_string(),
                percent: 0,
                message: "Starting…".to_string(),
                output_path: None,
                error: None,
                log: None,
            }
        }
    };

    let log_path = path.with_file_name("stderr.log");
    let stderr_log = std::fs::read_to_string(&log_path).ok();

    let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    ConvertProgress {
        phase: v["phase"].as_str().unwrap_or("unknown").to_string(),
        percent: v["percent"].as_u64().unwrap_or(0) as u32,
        message: v["message"].as_str().unwrap_or("").to_string(),
        output_path: v["output_path"].as_str().map(|s| s.to_string()),
        error: v["error"].as_str().map(|s| s.to_string()),
        log: stderr_log,
    }
}

/// Cancel the running conversion job.
#[tauri::command]
pub fn cancel_convert(state: tauri::State<'_, VoiceConverterState>) -> Result<(), String> {
    if let Ok(guard) = state.cancel_file.lock() {
        if let Some(path) = guard.as_ref() {
            std::fs::write(path, "{}").map_err(|e| e.to_string())?;
        }
    }
    if let Ok(mut guard) = state.process.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }
    Ok(())
}

/// List completed voice conversions stored in AppData.
#[tauri::command]
pub fn list_voice_conversions(app: tauri::AppHandle) -> Result<Vec<VoiceConversionResult>, String> {
    let dir = voice_conversions_dir(&app)?;
    let mut results: Vec<VoiceConversionResult> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|e| {
            let job_dir = e.path();
            if !job_dir.is_dir() {
                return None;
            }
            let output = job_dir.join("converted.wav");
            if !output.exists() {
                return None;
            }
            // Read progress.json to get model info and timestamp
            let prog_raw = std::fs::read_to_string(job_dir.join("progress.json")).ok()?;
            let prog: serde_json::Value = serde_json::from_str(&prog_raw).ok()?;
            if prog["phase"].as_str()? != "done" {
                return None;
            }
            let meta = std::fs::metadata(&output).ok()?;
            let created_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0);
            Some(VoiceConversionResult {
                job_id: job_dir.file_name()?.to_string_lossy().into_owned(),
                output_path: output.to_string_lossy().into_owned(),
                model_name: prog["message"].as_str().unwrap_or("").to_string(),
                duration_s: 0.0, // populated by frontend via audio element
                created_at,
            })
        })
        .collect();

    results.sort_by(|a, b| {
        b.created_at
            .partial_cmp(&a.created_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(results)
}

/// Delete a voice conversion job directory.
#[tauri::command]
pub fn delete_voice_conversion(app: tauri::AppHandle, job_id: String) -> Result<(), String> {
    let dir = voice_conversions_dir(&app)?.join(&job_id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}
