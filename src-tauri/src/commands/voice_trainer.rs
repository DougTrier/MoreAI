// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! voice_trainer.rs — Voice Model Training commands (Gate 13.2)
//! ==============================================================
//! Runs train_voice_profile.py as a Python subprocess to extract HuBERT
//! speech features from reference audio clips and build a FAISS
//! nearest-neighbor index. The resulting voice model (features.npy +
//! index.faiss) is used by Gate 13.3 for zero-shot voice conversion.
//!
//! Model output layout (AppData/voice_models/{safe_name}/):
//!   features.npy   — HuBERT feature matrix (N × 768) float32
//!   index.faiss    — FAISS IndexFlatL2 for kNN lookup
//!   metadata.json  — name, clip_count, feature_count, created_at
//!   progress.json  — written by Python script, polled by get_train_progress
//!   stderr.log     — Python stderr, included in TrainProgress.log

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;

const TRAIN_SCRIPT: &str = include_str!("../../../scripts/train_voice_profile.py");

// ── Managed State ─────────────────────────────────────────────────────────────

pub struct VoiceTrainerState {
    pub process: Mutex<Option<std::process::Child>>,
    pub progress_file: Mutex<Option<PathBuf>>,
    pub cancel_file: Mutex<Option<PathBuf>>,
}

impl VoiceTrainerState {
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
pub struct TrainProgress {
    pub phase: String,
    pub percent: u32,
    pub message: String,
    pub error: Option<String>,
    pub log: Option<String>,
}

#[derive(serde::Serialize, Clone)]
pub struct VoiceModelInfo {
    pub name: String,
    pub clip_count: u32,
    pub feature_count: u64,
    pub feature_dim: u32,
    pub model_id: String,
    pub created_at: f64,
    pub dir_path: String,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn voice_models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("voice_models");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn write_train_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("train_voice_profile.py");
    std::fs::write(&p, TRAIN_SCRIPT).map_err(|e| format!("Cannot write train script: {e}"))?;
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

fn safe_name(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .to_string()
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Start building a voice model from one or more reference audio clips.
/// Kills any job already in progress.
#[tauri::command]
pub fn train_voice_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, VoiceTrainerState>,
    name: String,
    audio_files: Vec<String>,
    python_exe: Option<String>,
) -> Result<(), String> {
    if let Ok(mut guard) = state.process.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }

    let script = write_train_script(&app)?;
    let model_dir = voice_models_dir(&app)?.join(safe_name(&name));
    std::fs::create_dir_all(&model_dir).map_err(|e| e.to_string())?;

    let progress_file = model_dir.join("progress.json");
    let cancel_file = model_dir.join("cancel.json");
    let _ = std::fs::remove_file(&cancel_file);
    // Remove old artifacts so list_trained_voice_models skips incomplete results
    let _ = std::fs::remove_file(model_dir.join("features.npy"));
    let _ = std::fs::remove_file(model_dir.join("index.faiss"));

    let audio_json = serde_json::to_string(&audio_files).map_err(|e| e.to_string())?;

    let stderr_log = model_dir.join("stderr.log");
    let stderr_file =
        std::fs::File::create(&stderr_log).map_err(|e| format!("Cannot create log file: {e}"))?;

    let py = python_exe
        .map(PathBuf::from)
        .unwrap_or_else(|| find_python(&app));

    let child = std::process::Command::new(&py)
        .arg(&script)
        .arg("--name")
        .arg(&name)
        .arg("--audio_files")
        .arg(&audio_json)
        .arg("--output_dir")
        .arg(&model_dir)
        .arg("--progress_file")
        .arg(&progress_file)
        .arg("--cancel_file")
        .arg(&cancel_file)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .stdout(std::process::Stdio::null())
        .stderr(stderr_file)
        .spawn()
        .map_err(|e| format!("Failed to start training process: {e}"))?;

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

/// Poll the current training progress.
#[tauri::command]
pub fn get_train_progress(state: tauri::State<'_, VoiceTrainerState>) -> TrainProgress {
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
            return TrainProgress {
                phase: "idle".to_string(),
                percent: 0,
                message: String::new(),
                error: None,
                log: None,
            }
        }
    };

    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => {
            return TrainProgress {
                phase: "starting".to_string(),
                percent: 0,
                message: "Starting…".to_string(),
                error: None,
                log: None,
            }
        }
    };

    let log_path = path.with_file_name("stderr.log");
    let stderr_log = std::fs::read_to_string(&log_path).ok();

    let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    TrainProgress {
        phase: v["phase"].as_str().unwrap_or("unknown").to_string(),
        percent: v["percent"].as_u64().unwrap_or(0) as u32,
        message: v["message"].as_str().unwrap_or("").to_string(),
        error: v["error"].as_str().map(|s| s.to_string()),
        log: stderr_log,
    }
}

/// Write cancel sentinel and kill the process.
#[tauri::command]
pub fn cancel_train(state: tauri::State<'_, VoiceTrainerState>) -> Result<(), String> {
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

/// List all completed voice models in AppData/voice_models/.
/// Only returns models that have both features.npy and index.faiss.
#[tauri::command]
pub fn list_trained_voice_models(app: tauri::AppHandle) -> Result<Vec<VoiceModelInfo>, String> {
    let dir = voice_models_dir(&app)?;
    let mut models: Vec<VoiceModelInfo> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|e| {
            let model_dir = e.path();
            if !model_dir.is_dir() {
                return None;
            }
            if !model_dir.join("features.npy").exists() {
                return None;
            }
            if !model_dir.join("index.faiss").exists() {
                return None;
            }
            let data = std::fs::read_to_string(model_dir.join("metadata.json")).ok()?;
            let v: serde_json::Value = serde_json::from_str(&data).ok()?;
            Some(VoiceModelInfo {
                name: v["name"].as_str().unwrap_or("").to_string(),
                clip_count: v["clip_count"].as_u64().unwrap_or(0) as u32,
                feature_count: v["feature_count"].as_u64().unwrap_or(0),
                feature_dim: v["feature_dim"].as_u64().unwrap_or(768) as u32,
                model_id: v["model_id"].as_str().unwrap_or("").to_string(),
                created_at: v["created_at"].as_f64().unwrap_or(0.0),
                dir_path: model_dir.to_string_lossy().into_owned(),
            })
        })
        .collect();

    models.sort_by(|a, b| {
        b.created_at
            .partial_cmp(&a.created_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(models)
}

/// Delete a trained voice model directory.
#[tauri::command]
pub fn delete_trained_voice_model(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let dir = voice_models_dir(&app)?.join(safe_name(&name));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}
