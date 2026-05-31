// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! style_trainer.rs — "Create Your Own Sound" training pipeline
//! ==============================================================
//! Commands that orchestrate ACE-Step 1.5 LoRA training.
//! Training runs as a subprocess; progress is polled via progress.json.

use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::Manager;

const TRAIN_SCRIPT: &str = include_str!("../../../scripts/train_sound_style.py");
const MUSIC_SERVER_PORT: u16 = 7861;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct AudioAnalysis {
    pub files: Vec<FileAnalysis>,
    pub total_duration_s: f64,
    pub avg_bpm: f64,
    pub avg_energy: f64,
    pub file_count: usize,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct FileAnalysis {
    pub path: String,
    pub name: String,
    pub duration_s: f64,
    pub bpm: f64,
    pub energy: f64,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct StyleTrainingConfig {
    pub name: String,
    pub category: String,
    pub description: String,
    pub audio_files: Vec<String>,
    pub genres: Vec<String>,
    pub mood: Vec<String>,
    pub bpm: f64,
    pub is_instrumental: bool,
    pub quality: String,
    pub acestep_dir: String,
    pub python_exe: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct TrainingProgress {
    pub phase: String,
    pub percent: u32,
    pub message: String,
    pub step: Option<u32>,
    pub loss: Option<f64>,
    pub error: Option<String>,
    pub ts: Option<f64>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct SoundStyleInfo {
    pub id: String,
    pub style_dir: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub genres: Vec<String>,
    pub mood: Vec<String>,
    pub bpm: f64,
    pub is_instrumental: bool,
    pub quality: String,
    pub status: String,
    pub lora_dir: String,
    pub ref_track_count: usize,
    pub created_at: f64,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn styles_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?
        .join("sound_styles"))
}

fn style_dir_for(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    Ok(styles_dir(app)?.join(id))
}

/// Extracts the training script to app data and returns its path.
fn extract_train_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("train_sound_style.py");
    std::fs::write(&p, TRAIN_SCRIPT).map_err(|e| format!("Cannot write training script: {e}"))?;
    Ok(p)
}

/// Finds the system Python executable. Prefers PATH, falls back to embedded.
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

fn run_py_check(py: &Path, code: &str) -> Option<String> {
    let out = std::process::Command::new(py)
        .args(["-c", code])
        .env("PYTHONIOENCODING", "utf-8")
        .output()
        .ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        None
    }
}

#[derive(serde::Serialize)]
pub struct PythonOption {
    pub path: String,
    pub label: String,
    pub py_version: String,
    pub transformers_ok: bool,
    pub transformers_version: String,
    pub has_torch: bool,
    pub has_peft: bool,
    pub compatible: bool,
    pub issue: String,
}

/// Scan for Python executables that might work for ACE-Step 1.5 training.
#[tauri::command]
pub fn detect_training_pythons(acestep_dir: String) -> Vec<PythonOption> {
    let base = PathBuf::from(&acestep_dir);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1. venv/conda envs inside the ACE-Step dir (most likely to have right deps)
    for sub in [".venv", "venv", "env", ".env"] {
        let p = base.join(sub).join("Scripts").join("python.exe");
        if p.exists() {
            candidates.push(p);
        }
        let p2 = base.join(sub).join("bin").join("python");
        if p2.exists() {
            candidates.push(p2);
        }
    }

    // 2. Common conda environment locations
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    for conda_root in [
        format!("{home}\\anaconda3"),
        format!("{home}\\miniconda3"),
        format!("{home}\\miniforge3"),
        "C:\\ProgramData\\anaconda3".to_string(),
        "C:\\ProgramData\\miniconda3".to_string(),
    ] {
        let envs_dir = PathBuf::from(&conda_root).join("envs");
        if let Ok(entries) = std::fs::read_dir(&envs_dir) {
            for entry in entries.flatten() {
                let py = entry.path().join("python.exe");
                if py.exists() {
                    candidates.push(py);
                }
            }
        }
        // base conda env
        let base_py = PathBuf::from(&conda_root).join("python.exe");
        if base_py.exists() {
            candidates.push(base_py);
        }
    }

    // 3. System PATH pythons
    for cmd in ["python", "python3"] {
        if let Ok(out) = std::process::Command::new(cmd).arg("--version").output() {
            if out.status.success() {
                if let Ok(which) = std::process::Command::new("where").arg(cmd).output() {
                    let first_line = String::from_utf8_lossy(&which.stdout)
                        .lines()
                        .next()
                        .unwrap_or(cmd)
                        .trim()
                        .to_string();
                    if !first_line.is_empty() {
                        candidates.push(PathBuf::from(first_line));
                    } else {
                        candidates.push(PathBuf::from(cmd));
                    }
                }
            }
        }
    }

    // Deduplicate
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|p| seen.insert(p.to_string_lossy().to_lowercase()));

    candidates.into_iter().map(|py| probe_python(&py)).collect()
}

fn probe_python(py: &Path) -> PythonOption {
    let path_str = py.to_string_lossy().to_string();

    let py_version = run_py_check(py,
        "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')"
    ).unwrap_or_else(|| "unknown".to_string());

    let transformers_version =
        run_py_check(py, "import transformers; print(transformers.__version__)")
            .unwrap_or_default();

    let transformers_ok = if transformers_version.is_empty() {
        false
    } else {
        // ACE-Step 1.5 requires transformers>=4.51.0,<4.58.0
        let parts: Vec<u32> = transformers_version
            .split('.')
            .take(2)
            .filter_map(|s| s.parse().ok())
            .collect();
        match (parts.get(0), parts.get(1)) {
            (Some(&4), Some(minor)) => *minor >= 51 && *minor < 58,
            _ => false,
        }
    };

    let has_torch = run_py_check(py, "import torch; print('ok')").is_some();
    let has_peft = run_py_check(py, "import peft; print('ok')").is_some();

    let compatible = transformers_ok && has_torch;

    let issue = if py_version == "unknown" {
        "Python not accessible".to_string()
    } else if transformers_version.is_empty() {
        "transformers not installed".to_string()
    } else if !transformers_ok {
        format!("transformers {transformers_version} incompatible (need 4.51–4.57)")
    } else if !has_torch {
        "PyTorch not installed".to_string()
    } else if !has_peft {
        "peft not installed (will be installed at training time)".to_string()
    } else {
        String::new()
    };

    let label = if py.as_os_str().to_string_lossy().contains("venv")
        || py.as_os_str().to_string_lossy().contains("env")
    {
        let env_name = py
            .ancestors()
            .nth(2)
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "venv".to_string());
        format!("{env_name} ({py_version})")
    } else if py.as_os_str().to_string_lossy().contains("conda") {
        let env_name = py
            .ancestors()
            .nth(1)
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "conda".to_string());
        format!("conda:{env_name} ({py_version})")
    } else {
        format!("System Python {py_version}")
    };

    PythonOption {
        path: path_str,
        label,
        py_version,
        transformers_ok,
        transformers_version,
        has_torch,
        has_peft,
        compatible,
        issue,
    }
}

/// Test a single Python executable against ACE-Step 1.5 requirements.
#[tauri::command]
pub fn test_training_python(python_exe: String) -> PythonOption {
    probe_python(&PathBuf::from(&python_exe))
}

/// Install compatible transformers into a Python env (pip install transformers<4.40).
#[tauri::command]
pub async fn install_training_deps(python_exe: String) -> Result<String, String> {
    let py = PathBuf::from(&python_exe);
    let packages = [
        "\"transformers>=4.36,<4.40\"",
        "\"peft>=0.18.0\"",
        "\"lightning>=2.0.0\"",
        "\"diffusers>=0.37.0\"",
        "accelerate",
        "lycoris-lora",
    ];
    let mut args = vec!["-m", "pip", "install", "--quiet"];
    args.extend_from_slice(&packages);

    let out = tokio::process::Command::new(&py)
        .args(&args)
        .env("PYTHONIOENCODING", "utf-8")
        .output()
        .await
        .map_err(|e| format!("pip launch failed: {e}"))?;

    if out.status.success() {
        Ok("Dependencies installed successfully".to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        Err(format!(
            "pip failed:\n{}",
            &stderr[..stderr.len().min(2000)]
        ))
    }
}

fn read_style_meta(style_dir: &Path) -> Option<SoundStyleInfo> {
    let meta_path = style_dir.join("style_meta.json");
    let raw = std::fs::read_to_string(&meta_path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;

    let id = style_dir.file_name()?.to_string_lossy().to_string();
    Some(SoundStyleInfo {
        id: id.clone(),
        style_dir: style_dir.to_string_lossy().to_string(),
        name: v["name"].as_str().unwrap_or("Untitled").to_string(),
        category: v["category"].as_str().unwrap_or("").to_string(),
        description: v["description"].as_str().unwrap_or("").to_string(),
        genres: v["genres"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        mood: v["mood"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        bpm: v["bpm"].as_f64().unwrap_or(0.0),
        is_instrumental: v["is_instrumental"].as_bool().unwrap_or(false),
        quality: v["quality"].as_str().unwrap_or("balanced").to_string(),
        status: v["status"].as_str().unwrap_or("ready").to_string(),
        lora_dir: v["lora_dir"].as_str().unwrap_or("").to_string(),
        ref_track_count: v["ref_track_count"].as_u64().unwrap_or(0) as usize,
        created_at: v["created_at"].as_f64().unwrap_or(0.0),
    })
}

fn read_style_meta_partial(style_dir: &Path) -> SoundStyleInfo {
    let id = style_dir
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    SoundStyleInfo {
        id: id.clone(),
        style_dir: style_dir.to_string_lossy().to_string(),
        name: id,
        category: String::new(),
        description: String::new(),
        genres: vec![],
        mood: vec![],
        bpm: 0.0,
        is_instrumental: false,
        quality: "balanced".to_string(),
        status: "training".to_string(),
        lora_dir: String::new(),
        ref_track_count: 0,
        created_at: 0.0,
    }
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Analyze audio files for BPM, duration, and energy.
/// Calls the musicgen server's /analyze endpoint; falls back to file-size estimates.
#[tauri::command]
pub async fn analyze_audio_files(file_paths: Vec<String>) -> Result<AudioAnalysis, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    let resp = client
        .post(format!("http://127.0.0.1:{MUSIC_SERVER_PORT}/analyze"))
        .json(&serde_json::json!({ "file_paths": file_paths }))
        .send()
        .await;

    if let Ok(r) = resp {
        if r.status().is_success() {
            if let Ok(body) = r.json::<serde_json::Value>().await {
                // Parse server response
                let files: Vec<FileAnalysis> = body["files"]
                    .as_array()
                    .unwrap_or(&vec![])
                    .iter()
                    .map(|f| FileAnalysis {
                        path: f["path"].as_str().unwrap_or("").to_string(),
                        name: std::path::Path::new(f["path"].as_str().unwrap_or(""))
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_default(),
                        duration_s: f["duration_s"].as_f64().unwrap_or(0.0),
                        bpm: f["bpm"].as_f64().unwrap_or(0.0),
                        energy: f["energy"].as_f64().unwrap_or(0.0),
                    })
                    .collect();
                return Ok(AudioAnalysis {
                    total_duration_s: body["total_duration_s"].as_f64().unwrap_or(0.0),
                    avg_bpm: body["avg_bpm"].as_f64().unwrap_or(0.0),
                    avg_energy: body["avg_energy"].as_f64().unwrap_or(0.0),
                    file_count: files.len(),
                    files,
                });
            }
        }
    }

    // Fallback: use soundfile via a quick Python one-liner for duration
    let files: Vec<FileAnalysis> = file_paths
        .iter()
        .map(|p| {
            let name = Path::new(p)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            // Rough duration from file size: ~1 MB/min for 128kbps MP3
            let size_mb = std::fs::metadata(p)
                .map(|m| m.len() as f64 / 1_048_576.0)
                .unwrap_or(0.0);
            let duration_s = size_mb * 60.0; // very rough, just for UI display
            FileAnalysis {
                path: p.clone(),
                name,
                duration_s,
                bpm: 0.0,
                energy: 0.0,
            }
        })
        .collect();
    let total = files.iter().map(|f| f.duration_s).sum::<f64>();
    Ok(AudioAnalysis {
        file_count: files.len(),
        total_duration_s: total,
        avg_bpm: 0.0,
        avg_energy: 0.0,
        files,
    })
}

/// Start training a new Sound Style. Returns the style_id (directory name).
#[tauri::command]
pub async fn start_style_training(
    app: tauri::AppHandle,
    config: StyleTrainingConfig,
) -> Result<String, String> {
    // Create style output directory
    let styles_root = styles_dir(&app)?;
    std::fs::create_dir_all(&styles_root).map_err(|e| format!("mkdir styles: {e}"))?;

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_name: String = config
        .name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>()
        .split('_')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    let style_id = format!(
        "{}_{}",
        if safe_name.is_empty() {
            "style"
        } else {
            &safe_name
        },
        ts
    );
    let style_dir = styles_root.join(&style_id);
    std::fs::create_dir_all(&style_dir).map_err(|e| format!("mkdir style: {e}"))?;

    // Write a preliminary meta.json so the style appears in the list immediately
    let preliminary_meta = serde_json::json!({
        "name":            config.name,
        "category":        config.category,
        "description":     config.description,
        "genres":          config.genres,
        "mood":            config.mood,
        "bpm":             config.bpm,
        "is_instrumental": config.is_instrumental,
        "quality":         config.quality,
        "status":          "training",
        "lora_dir":        "",
        "ref_track_count": config.audio_files.len(),
        "created_at":      ts as f64 / 1000.0,
    });
    std::fs::write(
        style_dir.join("style_meta.json"),
        serde_json::to_string_pretty(&preliminary_meta).unwrap_or_default(),
    )
    .map_err(|e| format!("write meta: {e}"))?;

    // Copy audio files into the style directory
    let audio_dir = style_dir.join("audio");
    std::fs::create_dir_all(&audio_dir).map_err(|e| format!("mkdir audio: {e}"))?;
    for src in &config.audio_files {
        let fname = Path::new(src)
            .file_name()
            .ok_or_else(|| format!("Invalid file path: {src}"))?;
        std::fs::copy(src, audio_dir.join(fname)).map_err(|e| format!("Copy audio {src}: {e}"))?;
    }

    // Extract training script
    let script_path = extract_train_script(&app)?;

    // Find Python
    let py = config
        .python_exe
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| find_python(&app));

    // Build args
    let genres_str = config.genres.join(",");
    let mood_str = config.mood.join(",");
    let output_dir = style_dir.to_string_lossy().to_string();
    let audio_dir_s = audio_dir.to_string_lossy().to_string();

    // Spawn training as detached background process
    let mut cmd = tokio::process::Command::new(&py);
    cmd.arg(script_path.to_str().unwrap_or("train_sound_style.py"))
        .arg("--audio-dir")
        .arg(&audio_dir_s)
        .arg("--output-dir")
        .arg(&output_dir)
        .arg("--quality")
        .arg(&config.quality)
        .arg("--name")
        .arg(&config.name)
        .arg("--genres")
        .arg(&genres_str)
        .arg("--mood")
        .arg(&mood_str)
        .arg("--bpm")
        .arg(config.bpm.to_string())
        .arg("--acestep-dir")
        .arg(&config.acestep_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8");
    if config.is_instrumental {
        cmd.arg("--is-instrumental");
    }

    // Redirect output to a log file in the style dir
    let log_path = style_dir.join("train.log");
    let log_file =
        std::fs::File::create(&log_path).map_err(|e| format!("Cannot create log: {e}"))?;
    let log_file2 = log_file
        .try_clone()
        .map_err(|e| format!("Clone log fd: {e}"))?;

    cmd.stdout(log_file).stderr(log_file2);

    #[cfg(windows)]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to launch training: {e}"))?;

    Ok(style_id)
}

/// Poll training progress by reading progress.json from the style directory.
#[tauri::command]
pub fn get_training_progress(
    app: tauri::AppHandle,
    style_id: String,
) -> Result<TrainingProgress, String> {
    let progress_path = style_dir_for(&app, &style_id)?.join("progress.json");
    let raw = std::fs::read_to_string(&progress_path)
        .map_err(|e| format!("Progress not available yet: {e}"))?;
    let v: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid progress JSON: {e}"))?;
    Ok(TrainingProgress {
        phase: v["phase"].as_str().unwrap_or("loading").to_string(),
        percent: v["percent"].as_u64().unwrap_or(0) as u32,
        message: v["message"].as_str().unwrap_or("").to_string(),
        step: v["step"].as_u64().map(|s| s as u32),
        loss: v["loss"].as_f64(),
        error: v["error"].as_str().map(|s| s.to_string()),
        ts: v["ts"].as_f64(),
    })
}

/// Cancel an in-progress training run by writing a cancel signal file.
#[tauri::command]
pub fn cancel_training(app: tauri::AppHandle, style_id: String) -> Result<(), String> {
    let cancel_path = style_dir_for(&app, &style_id)?.join("cancel.json");
    std::fs::write(&cancel_path, r#"{"cancelled":true}"#)
        .map_err(|e| format!("Cannot write cancel signal: {e}"))
}

/// List all Sound Styles in the app data directory.
#[tauri::command]
pub fn list_sound_styles(app: tauri::AppHandle) -> Vec<SoundStyleInfo> {
    let root = match styles_dir(&app) {
        Ok(d) => d,
        Err(_) => return vec![],
    };
    if !root.exists() {
        return vec![];
    }
    let mut styles: Vec<SoundStyleInfo> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p.is_dir() {
                Some(read_style_meta(&p).unwrap_or_else(|| read_style_meta_partial(&p)))
            } else {
                None
            }
        })
        .collect();
    // Most recently created first
    styles.sort_by(|a, b| {
        b.created_at
            .partial_cmp(&a.created_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    styles
}

/// Delete a Sound Style and all its associated files.
#[tauri::command]
pub fn delete_sound_style(app: tauri::AppHandle, style_id: String) -> Result<(), String> {
    let dir = style_dir_for(&app, &style_id)?;
    if !dir.exists() {
        return Err(format!("Style not found: {style_id}"));
    }
    std::fs::remove_dir_all(&dir).map_err(|e| format!("Delete failed: {e}"))
}

/// Get the LoRA directory path for a trained style (for use in generate_music).
#[tauri::command]
pub fn get_style_lora_path(app: tauri::AppHandle, style_id: String) -> Result<String, String> {
    let meta_path = style_dir_for(&app, &style_id)?.join("style_meta.json");
    let raw = std::fs::read_to_string(&meta_path).map_err(|e| format!("Style not found: {e}"))?;
    let v: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid style metadata: {e}"))?;
    let lora_dir = v["lora_dir"].as_str().unwrap_or("").to_string();
    if lora_dir.is_empty() {
        return Err("Style has no LoRA yet — training may still be in progress".to_string());
    }
    Ok(lora_dir)
}
