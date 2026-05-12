// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ollama.rs — Ollama model management commands
//! =============================================
//! Streams pull progress from the local Ollama daemon back to the frontend
//! via Tauri events. Uses NDJSON parsing on the /api/pull stream.
//! Also exposes list_local_ollama_models for model-bar discovery (10A).

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::Emitter;

#[derive(Serialize, Clone)]
pub struct PullProgress {
    pub model: String,
    pub status: String,
    pub total: Option<u64>,
    pub completed: Option<u64>,
    pub percent: Option<f64>,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct OllamaChunk {
    status: Option<String>,
    total: Option<u64>,
    completed: Option<u64>,
    error: Option<String>,
}

#[tauri::command]
pub async fn pull_ollama_model(
    app: tauri::AppHandle,
    model_name: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let payload = serde_json::json!({ "name": model_name, "stream": true });

    let response = client
        .post("http://localhost:11434/api/pull")
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            format!("Cannot reach Ollama at localhost:11434 — is it running? ({})", e)
        })?;

    if !response.status().is_success() {
        return Err(format!("Ollama returned HTTP {}", response.status()));
    }

    let mut byte_stream = response.bytes_stream();
    let mut buf = String::new();

    while let Some(chunk) = byte_stream.next().await {
        let chunk = chunk.map_err(|e| format!("Stream error: {}", e))?;
        buf.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buf.find('\n') {
            let line = buf[..pos].trim().to_string();
            buf.drain(..=pos);

            if line.is_empty() {
                continue;
            }

            if let Ok(parsed) = serde_json::from_str::<OllamaChunk>(&line) {
                // Ollama returns {"error":"..."} for unknown/unavailable models
                if let Some(err_msg) = parsed.error {
                    let _ = app.emit(
                        "ollama:pull_progress",
                        PullProgress {
                            model: model_name.clone(),
                            status: "error".to_string(),
                            total: None,
                            completed: None,
                            percent: None,
                            done: false,
                            error: Some(err_msg.clone()),
                        },
                    );
                    return Err(err_msg);
                }

                let status = parsed.status.unwrap_or_default();
                let percent = match (parsed.total, parsed.completed) {
                    (Some(t), Some(c)) if t > 0 => Some((c as f64 / t as f64) * 100.0),
                    _ => None,
                };
                let done = status == "success";

                let _ = app.emit(
                    "ollama:pull_progress",
                    PullProgress {
                        model: model_name.clone(),
                        status: status.clone(),
                        total: parsed.total,
                        completed: parsed.completed,
                        percent,
                        done,
                        error: None,
                    },
                );

                if done {
                    return Ok(());
                }
            }
        }
    }

    // Stream ended without a "success" line — treat as an error, not success
    Err("Pull ended without confirmation from Ollama — model may not be available in the Ollama library.".to_string())
}

#[tauri::command]
pub async fn check_ollama_status() -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    match client.get("http://localhost:11434/api/tags").send().await {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Try to launch Ollama if it is installed but not running.
/// On Windows, looks for the ollama.exe in common install locations and spawns it.
/// Returns Ok(()) if a launch was attempted; the caller should re-check status after ~2s.
#[tauri::command]
pub async fn launch_ollama() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        // Common install paths for Ollama on Windows
        let candidates = [
            std::env::var("LOCALAPPDATA").unwrap_or_default() + r"\Programs\Ollama\ollama.exe",
            r"C:\Program Files\Ollama\ollama.exe".to_string(),
            r"C:\Program Files (x86)\Ollama\ollama.exe".to_string(),
        ];

        for path in &candidates {
            if std::path::Path::new(path).exists() {
                std::process::Command::new(path)
                    .arg("serve")
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| format!("Failed to launch Ollama: {e}"))?;
                return Ok(());
            }
        }
        Err("Ollama executable not found. Please download and install it from ollama.com/download".to_string())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-a").arg("Ollama")
            .spawn()
            .map_err(|e| format!("Failed to launch Ollama: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("ollama")
            .arg("serve")
            .spawn()
            .map_err(|e| format!("Failed to launch Ollama: {e}"))?;
        Ok(())
    }
}

/// A locally installed Ollama model entry returned by /api/tags.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OllamaLocalModel {
    pub name: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

#[derive(Deserialize)]
struct OllamaTagsModel {
    name: String,
    size: u64,
    modified_at: String,
}

#[derive(Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaTagsModel>,
}

/// Returns all models installed in the local Ollama daemon.
/// Returns an empty list (never errors) when Ollama is not running,
/// so callers can degrade gracefully.
#[tauri::command]
pub async fn list_local_ollama_models() -> Result<Vec<OllamaLocalModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let response = match client.get("http://localhost:11434/api/tags").send().await {
        Ok(r) => r,
        Err(_) => return Ok(vec![]), // Ollama not running — degrade gracefully
    };

    if !response.status().is_success() {
        return Ok(vec![]);
    }

    let tags: OllamaTagsResponse = match response.json().await {
        Ok(t) => t,
        Err(_) => return Ok(vec![]),
    };

    let models = tags.models.into_iter().map(|m| OllamaLocalModel {
        name: m.name,
        size_bytes: m.size,
        modified_at: m.modified_at,
    }).collect();

    Ok(models)
}

// ── /api/ps — running model GPU status ───────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OllamaRunningModel {
    pub name: String,
    pub size_bytes: u64,
    pub size_vram: u64,
    /// Fraction of the model that is in VRAM (0.0–1.0).
    pub vram_fraction: f64,
}

#[derive(Deserialize)]
struct OllamaPsResponse {
    models: Vec<OllamaPsModel>,
}

#[derive(Deserialize)]
struct OllamaPsModel {
    name: String,
    size: u64,
    size_vram: u64,
}

/// Returns the directory where Ollama stores downloaded models.
/// Respects the OLLAMA_MODELS environment variable; falls back to ~/.ollama/models.
#[tauri::command]
pub fn get_ollama_models_path() -> String {
    if let Ok(custom) = std::env::var("OLLAMA_MODELS") {
        if !custom.is_empty() {
            return custom;
        }
    }
    dirs::home_dir()
        .map(|h| h.join(".ollama").join("models").to_string_lossy().to_string())
        .unwrap_or_else(|| "~/.ollama/models".to_string())
}

/// Sets the OLLAMA_MODELS environment variable at the user level (Windows registry)
/// so Ollama picks it up on next start. Pass empty string to clear/reset to default.
/// Ollama must be restarted for the path change to take effect.
#[tauri::command]
pub fn set_ollama_models_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let env = hkcu
            .open_subkey_with_flags("Environment", KEY_SET_VALUE)
            .map_err(|e| format!("Cannot open registry: {e}"))?;
        if path.is_empty() {
            let _ = env.delete_value("OLLAMA_MODELS");
        } else {
            env.set_value("OLLAMA_MODELS", &path)
                .map_err(|e| format!("Cannot write registry: {e}"))?;
        }
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Setting environment variables is only supported on Windows via this command. Set OLLAMA_MODELS in your shell profile manually.".to_string())
    }
}

/// Opens the Ollama manifests folder in the OS file explorer.
/// The manifests subfolder contains human-readable model names organized by registry/family/tag,
/// whereas the blobs subfolder only shows SHA256 hash filenames.
/// Tries manifests first, falls back to the models root, then .ollama root.
#[tauri::command]
pub fn open_ollama_models_folder() -> Result<(), String> {
    let ollama_root = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".ollama");

    // Open the library subfolder — shows clean model family folders (codellama, llama3.3, etc.)
    // Fall back progressively if deeper paths don't exist yet.
    let path = [
        ollama_root.join("models").join("manifests").join("registry.ollama.ai").join("library"),
        ollama_root.join("models").join("manifests").join("registry.ollama.ai"),
        ollama_root.join("models").join("manifests"),
        ollama_root.join("models"),
        ollama_root.clone(),
    ]
    .into_iter()
    .find(|p| p.exists())
    .ok_or_else(|| format!(
        "Ollama folder not found. Expected at: {}",
        ollama_root.display()
    ))?;

    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open folder: {e}"))?;

    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open folder: {e}"))?;

    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open folder: {e}"))?;

    Ok(())
}

/// Returns currently-loaded Ollama models with their VRAM vs RAM split.
/// size_vram < size means the model is partially on CPU — the main cause
/// of slow inference on large models.
#[tauri::command]
pub async fn get_ollama_ps() -> Result<Vec<OllamaRunningModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = match client.get("http://localhost:11434/api/ps").send().await {
        Ok(r) => r,
        Err(_) => return Ok(vec![]),
    };

    if !resp.status().is_success() {
        return Ok(vec![]);
    }

    let ps: OllamaPsResponse = match resp.json().await {
        Ok(p) => p,
        Err(_) => return Ok(vec![]),
    };

    let models = ps.models.into_iter().map(|m| {
        let frac = if m.size > 0 {
            (m.size_vram as f64 / m.size as f64).min(1.0)
        } else {
            0.0
        };
        OllamaRunningModel {
            name: m.name,
            size_bytes: m.size,
            size_vram: m.size_vram,
            vram_fraction: frac,
        }
    }).collect();

    Ok(models)
}
