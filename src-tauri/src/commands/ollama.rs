// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ollama.rs — Ollama model management commands
//! =============================================
//! Streams pull progress from the local Ollama daemon back to the frontend
//! via Tauri events. Uses NDJSON parsing on the /api/pull stream.
//! Also exposes list_local_ollama_models for model-bar discovery (10A).

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::Emitter;

lazy_static::lazy_static! {
    static ref OLLAMA_PULL_CANCEL_REQUESTS: tokio::sync::Mutex<HashSet<String>> =
        tokio::sync::Mutex::new(HashSet::new());
}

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
pub async fn pull_ollama_model(app: tauri::AppHandle, model_name: String) -> Result<(), String> {
    clear_ollama_pull_cancel(&model_name).await;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let payload = serde_json::json!({ "name": model_name, "stream": true });

    let response = client
        .post(format!("{}/api/pull", super::ollama_server::OLLAMA_BASE))
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            format!(
                "Cannot reach Ollama at localhost:11434 — is it running? ({})",
                e
            )
        })?;

    if !response.status().is_success() {
        return Err(format!("Ollama returned HTTP {}", response.status()));
    }

    let mut byte_stream = response.bytes_stream();
    let mut buf = String::new();

    while let Some(chunk) = byte_stream.next().await {
        if take_ollama_pull_cancel(&model_name).await {
            let _ = app.emit(
                "ollama:pull_progress",
                PullProgress {
                    model: model_name.clone(),
                    status: "canceled".to_string(),
                    total: None,
                    completed: None,
                    percent: None,
                    done: false,
                    error: Some("Download canceled by user.".to_string()),
                },
            );
            return Err("Download canceled by user.".to_string());
        }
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
pub async fn cancel_ollama_pull(model_name: String) -> Result<(), String> {
    OLLAMA_PULL_CANCEL_REQUESTS.lock().await.insert(model_name);
    Ok(())
}

async fn clear_ollama_pull_cancel(model_name: &str) {
    OLLAMA_PULL_CANCEL_REQUESTS.lock().await.remove(model_name);
}

async fn take_ollama_pull_cancel(model_name: &str) -> bool {
    OLLAMA_PULL_CANCEL_REQUESTS.lock().await.remove(model_name)
}

#[tauri::command]
pub async fn pull_ollama_model_queue(
    app: tauri::AppHandle,
    models: Vec<String>,
) -> Result<(), String> {
    use tauri::Manager;
    let pool = app.state::<crate::AppState>().pool.clone();

    tokio::spawn(async move {
        use tauri::Emitter;
        let total = models.len();
        let mut current = 0;

        for model in models {
            current += 1;
            let payload = serde_json::json!({
                "current": current,
                "total": total,
                "model": model.clone()
            });
            let _ = app.emit("ollama:pull:queue:progress", payload);

            // AI-8: Sequential pull only (one at a time)
            match pull_ollama_model(app.clone(), model.clone()).await {
                Ok(()) => {
                    // Register the freshly-pulled model in the DB so ChatWorkspace
                    // auto-select can find it when swarm:downloads_complete fires.
                    let _ = register_ollama_model_in_db(&pool, &model).await;
                    let _ = app.emit("models:updated", ());
                }
                Err(e) => {
                    let error_payload = serde_json::json!({
                        "model": model,
                        "error": e
                    });
                    let _ = app.emit("ollama:pull:error", error_payload);
                }
            }
        }
        let _ = app.emit("ollama:pull:queue:complete", ());
        let _ = app.emit("swarm:downloads_complete", ());
    });

    Ok(())
}

/// Returns `"running"`, `"installed_not_running"`, or `"not_installed"`.
#[tauri::command]
pub async fn check_ollama_status() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let alive = client
        .get(format!("{}/api/tags", super::ollama_server::OLLAMA_BASE))
        .send()
        .await
        .ok()
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    if alive {
        return Ok("running".to_string());
    }

    if is_ollama_installed() {
        Ok("installed_not_running".to_string())
    } else {
        Ok("not_installed".to_string())
    }
}

fn is_ollama_installed() -> bool {
    #[cfg(target_os = "windows")]
    {
        let candidates = [
            std::env::var("LOCALAPPDATA").unwrap_or_default() + r"\Programs\Ollama\ollama.exe",
            r"C:\Program Files\Ollama\ollama.exe".to_string(),
            r"C:\Program Files (x86)\Ollama\ollama.exe".to_string(),
        ];
        return candidates.iter().any(|p| std::path::Path::new(p).exists());
    }
    #[cfg(target_os = "macos")]
    {
        return std::path::Path::new("/Applications/Ollama.app").exists()
            || std::path::Path::new("/usr/local/bin/ollama").exists();
    }
    #[cfg(target_os = "linux")]
    {
        return std::process::Command::new("which")
            .arg("ollama")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    false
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
        Err(
            "Ollama executable not found. Please download and install it from ollama.com/download"
                .to_string(),
        )
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-a")
            .arg("Ollama")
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

/// Registers a freshly-pulled Ollama model in the models DB so ChatWorkspace
/// auto-select can find it. Uses INSERT OR IGNORE so re-pulls are idempotent.
async fn register_ollama_model_in_db(
    pool: &sqlx::SqlitePool,
    model_name: &str,
) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let display = model_name
        .split(':')
        .next()
        .unwrap_or(model_name)
        .replace(['-', '_'], " ");
    let endpoint = "http://127.0.0.1:11434";
    sqlx::query!(
        "INSERT OR IGNORE INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cost_tier, shareable, created_at, updated_at)
         VALUES (?, ?, 'ollama', ?, 'local_llm', '', ?, 1, 1, 'free', 0, ?, ?)",
        id,
        display,
        endpoint,
        model_name,
        now,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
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
/// Falls back to scanning the configured models directory from disk when
/// Ollama is not running, so the "Installed Models" panel works offline.
#[tauri::command]
pub async fn list_local_ollama_models() -> Result<Vec<OllamaLocalModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let response = match client
        .get(format!("{}/api/tags", super::ollama_server::OLLAMA_BASE))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Ok(scan_ollama_models_from_disk()),
    };

    if !response.status().is_success() {
        return Ok(scan_ollama_models_from_disk());
    }

    let tags: OllamaTagsResponse = match response.json().await {
        Ok(t) => t,
        Err(_) => return Ok(scan_ollama_models_from_disk()),
    };

    let api_models: Vec<OllamaLocalModel> = tags
        .models
        .into_iter()
        .map(|m| OllamaLocalModel {
            name: m.name,
            size_bytes: m.size,
            modified_at: m.modified_at,
        })
        .collect();

    // Always merge API results with a disk scan of the configured models path.
    // This ensures models on the custom OLLAMA_MODELS path (F:\cache\ollama\models)
    // appear even when the running Ollama daemon is using a different (default) path
    // — which happens when the custom path was set after Ollama last restarted.
    let disk_models = scan_ollama_models_from_disk();
    let mut seen = std::collections::HashSet::new();
    let mut merged: Vec<OllamaLocalModel> = Vec::new();
    for m in api_models.into_iter().chain(disk_models.into_iter()) {
        if seen.insert(m.name.clone()) {
            merged.push(m);
        }
    }
    merged.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(merged)
}

/// Scan the configured Ollama models directory on disk to discover installed models
/// without requiring the Ollama daemon to be running.
///
/// Reads the manifest files under `<models_path>/manifests/registry.ollama.ai/library/`
/// and returns one entry per model tag with its total layer size.
fn scan_ollama_models_from_disk() -> Vec<OllamaLocalModel> {
    let models_path = get_ollama_models_path();
    let manifests_root = std::path::Path::new(&models_path)
        .join("manifests")
        .join("registry.ollama.ai")
        .join("library");

    if !manifests_root.exists() {
        return vec![];
    }

    let mut out = Vec::new();

    let family_dirs = match std::fs::read_dir(&manifests_root) {
        Ok(d) => d,
        Err(_) => return vec![],
    };

    for family_entry in family_dirs.flatten() {
        let family_path = family_entry.path();
        if !family_path.is_dir() {
            continue;
        }

        let family_name = family_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();

        if family_name.is_empty() {
            continue;
        }

        let tag_files = match std::fs::read_dir(&family_path) {
            Ok(d) => d,
            Err(_) => continue,
        };

        for tag_entry in tag_files.flatten() {
            let tag_path = tag_entry.path();
            if !tag_path.is_file() {
                continue;
            }

            let tag_name = tag_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();

            if tag_name.is_empty() {
                continue;
            }

            let model_name = format!("{family_name}:{tag_name}");

            // Read manifest JSON to get total layer size
            let size_bytes = read_manifest_size(&tag_path);

            // Use file modification time as modified_at (unix seconds string)
            let modified_at = tag_path
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| {
                    t.duration_since(std::time::UNIX_EPOCH)
                        .map(|d| format!("{}", d.as_secs()))
                        .unwrap_or_else(|_| "0".to_string())
                })
                .unwrap_or_else(|_| "0".to_string());

            out.push(OllamaLocalModel {
                name: model_name,
                size_bytes,
                modified_at,
            });
        }
    }

    // Sort by name for stable ordering
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Parse a manifest JSON file and return the total size of all layers in bytes.
/// Returns 0 on any error (size unknown, but model still shows in the list).
fn read_manifest_size(manifest_path: &std::path::Path) -> u64 {
    #[derive(serde::Deserialize)]
    struct Layer {
        size: Option<u64>,
    }
    #[derive(serde::Deserialize)]
    struct Manifest {
        layers: Option<Vec<Layer>>,
    }

    let raw = match std::fs::read_to_string(manifest_path) {
        Ok(r) => r,
        Err(_) => return 0,
    };

    let manifest: Manifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(_) => return 0,
    };

    manifest
        .layers
        .unwrap_or_default()
        .iter()
        .map(|l| l.size.unwrap_or(0))
        .sum()
}

// ── /api/generate — lyrics chat streaming ────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::{read_manifest_size, scan_ollama_models_from_disk};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn temp_manifest_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "more_ai_ollama_manifest_{}_{}_{}.json",
            std::process::id(),
            name,
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ))
    }

    #[test]
    fn read_manifest_size_sums_layer_sizes() {
        let path = temp_manifest_path("valid");
        fs::write(
            &path,
            r#"{"layers":[{"size":100},{"size":0},{"size":25},{"digest":"missing"}]}"#,
        )
        .expect("write manifest");

        assert_eq!(read_manifest_size(&path), 125);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn read_manifest_size_returns_zero_for_corrupted_manifest() {
        let path = temp_manifest_path("corrupt");
        fs::write(&path, r#"{"layers":["#).expect("write corrupt manifest");

        assert_eq!(read_manifest_size(&path), 0);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn disk_scan_uses_custom_ollama_models_path_without_daemon() {
        let _guard = ENV_LOCK.lock().expect("env lock");
        let previous = std::env::var("OLLAMA_MODELS").ok();
        let root = std::env::temp_dir().join(format!(
            "more_ai_ollama_models_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let manifest_dir = root
            .join("manifests")
            .join("registry.ollama.ai")
            .join("library")
            .join("qwen2_test");
        fs::create_dir_all(&manifest_dir).expect("create manifest dir");
        fs::write(
            manifest_dir.join("my_model"),
            r#"{"layers":[{"size":64},{"size":36}]}"#,
        )
        .expect("write manifest");

        std::env::set_var("OLLAMA_MODELS", &root);
        let models = scan_ollama_models_from_disk();

        match previous {
            Some(value) => std::env::set_var("OLLAMA_MODELS", value),
            None => std::env::remove_var("OLLAMA_MODELS"),
        }
        let _ = fs::remove_dir_all(root);

        assert_eq!(models.len(), 1);
        assert_eq!(models[0].name, "qwen2_test:my_model");
        assert_eq!(models[0].size_bytes, 100);
    }
}

#[derive(Deserialize)]
struct OllamaGenerateChunk {
    response: Option<String>,
    done: Option<bool>,
}

#[derive(Deserialize)]
struct OllamaGenerateProbeResponse {
    response: Option<String>,
    done: Option<bool>,
    error: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct OllamaGenerationProbe {
    pub ok: bool,
    pub message: String,
    pub response_preview: Option<String>,
    pub latency_ms: u128,
}

#[tauri::command]
pub async fn probe_ollama_model_generation(
    model_name: String,
) -> Result<OllamaGenerationProbe, String> {
    let started = std::time::Instant::now();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let response = client
        .post(format!(
            "{}/api/generate",
            super::ollama_server::OLLAMA_BASE
        ))
        .json(&serde_json::json!({
            "model": model_name,
            "prompt": "Return exactly IDE_OK",
            "stream": false,
            "keep_alive": "5m",
            "options": {
                "num_predict": 8,
                "temperature": 0
            }
        }))
        .send()
        .await
        .map_err(|e| format!("Ollama unreachable: {e}"))?;

    let status = response.status();
    let body = response.text().await.unwrap_or_else(|_| String::new());
    let latency_ms = started.elapsed().as_millis();

    if !status.is_success() {
        return Ok(OllamaGenerationProbe {
            ok: false,
            message: format!(
                "Ollama returned HTTP {status}: {}",
                body.chars().take(220).collect::<String>()
            ),
            response_preview: None,
            latency_ms,
        });
    }

    let parsed: OllamaGenerateProbeResponse = serde_json::from_str(&body)
        .map_err(|e| format!("Could not parse Ollama probe response: {e}"))?;
    if let Some(error) = parsed.error {
        return Ok(OllamaGenerationProbe {
            ok: false,
            message: error.chars().take(220).collect(),
            response_preview: None,
            latency_ms,
        });
    }

    let preview = parsed.response.unwrap_or_default();
    Ok(OllamaGenerationProbe {
        ok: parsed.done.unwrap_or(true) && !preview.trim().is_empty(),
        message: if preview.trim().is_empty() {
            "Ollama responded but returned no text.".to_string()
        } else {
            "Generation probe passed.".to_string()
        },
        response_preview: Some(preview.chars().take(80).collect()),
        latency_ms,
    })
}

/// Stream an Ollama chat completion for the Music Studio lyrics sidebar.
/// Emits `ollama:lyrics:chunk:{session_id}` with the accumulated text on each
/// token, then `ollama:lyrics:done:{session_id}` with the final full text.
/// Returns an empty list (never errors) when Ollama is not running.
#[tauri::command]
pub async fn chat_ollama_model(
    app: tauri::AppHandle,
    model_name: String,
    prompt: String,
    session_id: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let response = client
        .post(format!(
            "{}/api/generate",
            super::ollama_server::OLLAMA_BASE
        ))
        .json(&serde_json::json!({
            "model": model_name,
            "prompt": prompt,
            "stream": true,
            "keep_alive": "30m",
        }))
        .send()
        .await
        .map_err(|e| format!("Ollama unreachable: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("Ollama returned HTTP {}", response.status()));
    }

    let mut byte_stream = response.bytes_stream();
    let mut buf = String::new();
    let mut full = String::new();

    while let Some(chunk) = byte_stream.next().await {
        // Bug 1 fix: on decode error treat as end-of-stream rather than hard failure.
        let chunk = match chunk {
            Ok(c) => c,
            Err(_) => break,
        };
        buf.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buf.find('\n') {
            let line = buf[..pos].trim().to_string();
            buf.drain(..=pos);
            if line.is_empty() {
                continue;
            }

            if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(&line) {
                if let Some(token) = parsed.response.filter(|s| !s.is_empty()) {
                    full.push_str(&token);
                    let _ = app.emit(&format!("ollama:lyrics:chunk:{session_id}"), full.clone());
                }
                if parsed.done.unwrap_or(false) {
                    let _ = app.emit(&format!("ollama:lyrics:done:{session_id}"), full.clone());
                    return Ok(());
                }
            }
        }
    }

    // EOF without done:true — emit done anyway so the frontend always resolves
    let _ = app.emit(&format!("ollama:lyrics:done:{session_id}"), full.clone());
    Ok(())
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
/// Priority: (1) OLLAMA_MODELS process env → (2) OLLAMA_MODELS Windows registry user env →
/// (3) ~/.ollama/models default. Reading from the registry means the correct path is
/// returned even when the Tauri process was launched before the user configured a custom
/// path (registry writes only take effect for new processes, not the current one).
#[tauri::command]
pub fn get_ollama_models_path() -> String {
    if let Ok(custom) = std::env::var("OLLAMA_MODELS") {
        if !custom.is_empty() {
            return custom;
        }
    }
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        if let Ok(env_key) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey("Environment") {
            if let Ok(path) = env_key.get_value::<String, _>("OLLAMA_MODELS") {
                if !path.is_empty() {
                    return path;
                }
            }
        }
    }
    dirs::home_dir()
        .map(|h| {
            h.join(".ollama")
                .join("models")
                .to_string_lossy()
                .to_string()
        })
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

/// Opens the configured Ollama models folder in the OS file explorer.
/// Uses the user-configured path (OLLAMA_MODELS env / registry), falling back to ~/.ollama/models.
/// Opens the library subfolder if it exists (clean model names), otherwise the models root.
#[tauri::command]
pub fn open_ollama_models_folder() -> Result<(), String> {
    let models_root = std::path::PathBuf::from(get_ollama_models_path());

    let path = [
        models_root
            .join("manifests")
            .join("registry.ollama.ai")
            .join("library"),
        models_root.join("manifests").join("registry.ollama.ai"),
        models_root.join("manifests"),
        models_root.clone(),
    ]
    .into_iter()
    .find(|p| p.exists())
    .ok_or_else(|| {
        format!(
            "Ollama models folder not found at: {}",
            models_root.display()
        )
    })?;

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

/// Spawns a terminal window to download a model.
///
/// For `hf.co/` tags: generates a PowerShell direct-download script that fetches
/// the GGUF file from HuggingFace directly (bypassing Ollama's realm-host check)
/// then imports it with `ollama create`.
///
/// For native Ollama tags: runs `ollama pull <tag>` directly.
#[tauri::command]
pub fn run_ollama_pull_in_terminal(model_name: String, local_name: String) -> Result<(), String> {
    // Reject obviously malicious input — model tags are alphanumeric + . / : - _
    for bad in &['"', '&', '|', ';', '`', '$', '(', ')'] {
        if model_name.contains(*bad) || local_name.contains(*bad) {
            return Err("Invalid model name".to_string());
        }
    }

    let ps_command = if model_name.starts_with("hf.co/") {
        // Strip "hf.co/" prefix to get the HuggingFace repo path
        let hf_repo = model_name.trim_start_matches("hf.co/");
        let safe_name = if local_name.is_empty() {
            // Derive a clean name: take last path segment, strip -GGUF suffix, lowercase
            let base = hf_repo.split('/').next_back().unwrap_or(hf_repo);
            base.trim_end_matches("-GGUF")
                .trim_end_matches("-gguf")
                .to_lowercase()
                .replace('_', "-")
        } else {
            local_name.clone()
        };

        // Build a self-contained PowerShell direct-download script
        format!(
            r#"
$ErrorActionPreference = 'Stop'
$repo = '{hf_repo}'
$modelName = '{safe_name}'
$saveDir = "$env:USERPROFILE\.more_ai\models\bitnet"

New-Item -ItemType Directory -Force -Path $saveDir | Out-Null
Write-Host ""
Write-Host "=== BitNet Direct Download ===" -ForegroundColor Cyan
Write-Host "Repo   : $repo" -ForegroundColor Gray
Write-Host "Name   : $modelName" -ForegroundColor Gray
Write-Host ""
Write-Host "Fetching file list from HuggingFace..." -ForegroundColor Yellow

try {{
    $apiResult = Invoke-RestMethod "https://huggingface.co/api/models/$repo"
}} catch {{
    Write-Host "ERROR: Could not reach HuggingFace API." -ForegroundColor Red
    Write-Host $_.Exception.Message
    Read-Host "Press Enter to close"
    exit 1
}}

$ggufFiles = @($apiResult.siblings | Where-Object {{ $_.rfilename -like '*.gguf' }})
if ($ggufFiles.Count -eq 0) {{
    Write-Host "ERROR: No GGUF files found in $repo" -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
}}

$target = ($ggufFiles | Sort-Object {{ $_.size }} | Select-Object -First 1)
$sizeMB = [math]::Round($target.size / 1MB, 1)
Write-Host "File   : $($target.rfilename) ($sizeMB MB)" -ForegroundColor Green
Write-Host ""
Write-Host "Downloading... (this may take several minutes)" -ForegroundColor Yellow

$dlUrl = "https://huggingface.co/$repo/resolve/main/$($target.rfilename)"
$savePath = Join-Path $saveDir "$modelName.gguf"

try {{
    Invoke-WebRequest -Uri $dlUrl -OutFile $savePath -UseBasicParsing
}} catch {{
    Write-Host "ERROR: Download failed." -ForegroundColor Red
    Write-Host $_.Exception.Message
    Read-Host "Press Enter to close"
    exit 1
}}

Write-Host "Download complete." -ForegroundColor Green
Write-Host "Registering with Ollama as '$modelName'..." -ForegroundColor Yellow

$mfPath = Join-Path $env:TEMP "$modelName.Modelfile"
"FROM $savePath" | Out-File -FilePath $mfPath -Encoding utf8
ollama create $modelName -f $mfPath
Remove-Item $mfPath -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "SUCCESS: '$modelName' is ready in Ollama." -ForegroundColor Green
Write-Host "Click Refresh in the More AI BitNet panel to see it as installed." -ForegroundColor Gray
Write-Host ""
Read-Host "Press Enter to close"
"#,
            hf_repo = hf_repo,
            safe_name = safe_name
        )
    } else {
        format!("ollama pull {}", model_name)
    };

    #[cfg(target_os = "windows")]
    {
        // Write script to a temp .ps1 file and launch it
        let tmp = std::env::temp_dir().join("more_ai_model_dl.ps1");
        std::fs::write(&tmp, &ps_command)
            .map_err(|e| format!("Could not write temp script: {e}"))?;
        let tmp_str = tmp.to_string_lossy().into_owned();

        // Try Windows Terminal first
        let wt = std::process::Command::new("wt")
            .args([
                "new-tab",
                "--",
                "powershell",
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                &tmp_str,
            ])
            .spawn();
        if wt.is_ok() {
            return Ok(());
        }

        // Fall back to plain PowerShell window
        std::process::Command::new("powershell")
            .args(["-NoExit", "-ExecutionPolicy", "Bypass", "-File", &tmp_str])
            .spawn()
            .map_err(|e| format!("Could not open terminal: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let script = format!(
            r#"tell application "Terminal" to do script "{}""#,
            ps_command.replace('"', r#"\""#)
        );
        std::process::Command::new("osascript")
            .args(["-e", &script])
            .spawn()
            .map_err(|e| format!("Could not open Terminal: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let tmp = std::env::temp_dir().join("more_ai_model_dl.sh");
        std::fs::write(&tmp, &ps_command)
            .map_err(|e| format!("Could not write temp script: {e}"))?;
        let tmp_str = tmp.to_string_lossy().into_owned();
        for term in &["x-terminal-emulator", "gnome-terminal", "xterm"] {
            if std::process::Command::new(term)
                .args(["-e", &tmp_str])
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }
        return Err("No terminal emulator found".to_string());
    }

    #[allow(unreachable_code)]
    Err("Terminal launch not supported on this platform".to_string())
}

/// Opens a URL in the system default browser.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|e| format!("Failed to open URL: {e}"))?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map_err(|e| format!("Failed to open URL: {e}"))?;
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

    let resp = match client
        .get(format!("{}/api/ps", super::ollama_server::OLLAMA_BASE))
        .send()
        .await
    {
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

    let models = ps
        .models
        .into_iter()
        .map(|m| {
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
        })
        .collect();

    Ok(models)
}
