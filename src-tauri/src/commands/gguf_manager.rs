// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! gguf_manager.rs — GGUF Model Discovery, Import, and HuggingFace Browse
//! =======================================================================
//! Provides three capabilities:
//!
//! 1. **LM Studio scan** — finds GGUF files already downloaded by LM Studio
//!    (or any other tool) in known local directories.
//!
//! 2. **Ollama import** — registers a local GGUF file as an Ollama model via
//!    the Ollama REST API (no subprocess — POST /api/create with a Modelfile).
//!    The model then appears in Chat, IDE, and all Ollama-backed surfaces.
//!
//! 3. **HuggingFace GGUF catalog** — searches and browses HuggingFace for
//!    models tagged library=gguf, with per-repo file listing and one-click
//!    download + Ollama import. This is the same model pool LM Studio uses.

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalGgufFile {
    pub path: String,
    pub filename: String,
    pub display_name: String,
    pub size_bytes: u64,
    pub size_mb: f64,
    pub source: String, // "lmstudio" | "huggingface_cache" | "more_ai" | "manual"
    pub already_in_ollama: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HfGgufModel {
    pub id: String, // e.g. "bartowski/Llama-3.2-3B-Instruct-GGUF"
    pub author: String,
    pub name: String,
    pub downloads: u64,
    pub likes: u32,
    pub description: String,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub base_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HfGgufFile {
    pub filename: String,
    pub size_bytes: Option<u64>,
    pub size_mb: Option<f64>,
    pub quant_label: String, // "Q4_K_M", "Q8_0", etc.
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GgufImportProgress {
    pub stage: String,
    pub model_name: String,
    pub percent: f64,
    pub done: bool,
    pub error: Option<String>,
}

// ── HuggingFace API response types ───────────────────────────────────────────

#[derive(Deserialize)]
struct HfApiModel {
    #[serde(rename = "modelId", default)]
    model_id: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    downloads: u64,
    #[serde(default)]
    likes: u32,
    #[serde(rename = "cardData", default)]
    card_data: Option<HfCardData>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(rename = "createdAt", default)]
    created_at: String,
    #[serde(rename = "lastModified", default)]
    last_modified: String,
    #[serde(default)]
    #[allow(dead_code)]
    siblings: Vec<HfFileMeta>,
}

#[derive(Deserialize, Default)]
struct HfCardData {
    #[serde(default)]
    base_model: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct HfFileMeta {
    rfilename: String,
    size: Option<u64>,
}

// ── Directory helpers ─────────────────────────────────────────────────────────

fn lmstudio_model_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();

    // Default LM Studio model path on Windows
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".lmstudio").join("models"));
        // Current LM Studio builds keep downloaded models in this cache path.
        dirs.push(home.join(".cache").join("lm-studio").join("models"));
        // LM Studio also sometimes uses this path
        dirs.push(
            home.join("AppData")
                .join("Roaming")
                .join("LM Studio")
                .join("models"),
        );
        dirs.push(
            home.join("AppData")
                .join("Local")
                .join("LM-Studio")
                .join("models"),
        );
        dirs.push(
            home.join("AppData")
                .join("Local")
                .join("LM Studio")
                .join("models"),
        );
        // Common user-configured paths
        dirs.push(home.join("lm-studio").join("models"));
        dirs.push(home.join("LMStudio").join("models"));
    }

    dirs.into_iter().filter(|p| p.exists()).collect()
}

fn lmstudio_download_manifest_files() -> Vec<std::path::PathBuf> {
    let mut files = Vec::new();
    if let Some(home) = dirs::home_dir() {
        files.push(home.join(".cache").join("lm-studio").join("downloads.json"));
        files.push(home.join(".lmstudio").join("downloads.json"));
        files.push(
            home.join("AppData")
                .join("Roaming")
                .join("LM Studio")
                .join("downloads.json"),
        );
        files.push(
            home.join("AppData")
                .join("Local")
                .join("LM-Studio")
                .join("downloads.json"),
        );
    }
    files.into_iter().filter(|p| p.exists()).collect()
}

fn lmstudio_external_gguf_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = dirs::home_dir() {
        // LM Studio can target HuggingFace downloads into this Ollama-shaped
        // library tree when browsing GGUF repos.
        dirs.push(
            home.join(".ollama")
                .join("models")
                .join("manifests")
                .join("registry.ollama.ai")
                .join("library"),
        );
    }
    dirs.into_iter().filter(|p| p.exists()).collect()
}

fn more_ai_gguf_dir() -> std::path::PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join(".more_ai")
        .join("models")
        .join("gguf")
}

fn huggingface_cache_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".cache").join("huggingface").join("hub"));
        dirs.push(home.join(".cache").join("huggingface"));
    }
    dirs.into_iter().filter(|p| p.exists()).collect()
}

fn scan_dir_for_ggufs(dir: &std::path::Path, source: &str) -> Vec<LocalGgufFile> {
    let mut results = Vec::new();
    let Ok(walker) = std::fs::read_dir(dir) else {
        return results;
    };

    for entry in walker.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Recurse up to 4 levels deep
            let depth = path.components().count() - dir.components().count();
            if depth < 4 {
                results.extend(scan_dir_for_ggufs(&path, source));
            }
        } else if path.extension().and_then(|e| e.to_str()) == Some("gguf") {
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let filename = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let display_name = make_display_name(&filename);
            results.push(LocalGgufFile {
                path: path.to_string_lossy().to_string(),
                filename: filename.clone(),
                display_name,
                size_bytes,
                size_mb: (size_bytes as f64) / (1024.0 * 1024.0),
                source: source.to_string(),
                already_in_ollama: false, // filled in by caller
            });
        }
    }
    results
}

fn local_gguf_from_path(path: &std::path::Path, source: &str) -> Option<LocalGgufFile> {
    if path.extension().and_then(|e| e.to_str()) != Some("gguf") {
        return None;
    }
    if !path.exists() {
        return None;
    }
    let metadata = std::fs::metadata(path).ok()?;
    let filename = path.file_name()?.to_str()?.to_string();
    Some(LocalGgufFile {
        path: path.to_string_lossy().to_string(),
        filename: filename.clone(),
        display_name: make_display_name(&filename),
        size_bytes: metadata.len(),
        size_mb: (metadata.len() as f64) / (1024.0 * 1024.0),
        source: source.to_string(),
        already_in_ollama: false,
    })
}

fn scan_lmstudio_download_manifest() -> Vec<LocalGgufFile> {
    let mut results = Vec::new();
    for manifest in lmstudio_download_manifest_files() {
        let Ok(text) = std::fs::read_to_string(&manifest) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        for key in ["endedDownloadsMap", "downloadsMap"] {
            let Some(entries) = json.get(key).and_then(|v| v.as_array()) else {
                continue;
            };
            for entry in entries {
                let Some(details) = entry.as_array().and_then(|pair| pair.get(1)) else {
                    continue;
                };
                let completed = details
                    .get("status")
                    .and_then(|s| s.get("endReason"))
                    .and_then(|v| v.as_str())
                    .map(|reason| reason == "completed")
                    .unwrap_or(false);
                if key == "endedDownloadsMap" && !completed {
                    continue;
                }
                let Some(target_path) = details.get("targetPath").and_then(|v| v.as_str()) else {
                    continue;
                };
                let path = std::path::PathBuf::from(target_path);
                if let Some(file) = local_gguf_from_path(&path, "lmstudio") {
                    results.push(file);
                }
            }
        }
    }
    results
}

fn make_display_name(filename: &str) -> String {
    let base = filename.trim_end_matches(".gguf");
    // Remove common quant suffixes for display, keep the model name clean
    let parts: Vec<&str> = base.split('-').collect();
    // Find where the quant tag starts (Q4_K_M, Q8_0, etc.)
    let name_parts: Vec<&str> = parts
        .iter()
        .take_while(|p| {
            !p.starts_with('Q')
                && !p.starts_with('q')
                && !p.starts_with("IQ")
                && **p != "f16"
                && **p != "f32"
        })
        .cloned()
        .collect();

    if name_parts.is_empty() {
        base.replace(['-', '_'], " ").trim().to_string()
    } else {
        name_parts.join(" ")
    }
}

fn quant_label_from_filename(filename: &str) -> String {
    let lower = filename.to_lowercase();
    for tag in &[
        "q4_k_m", "q4_k_s", "q5_k_m", "q5_k_s", "q6_k", "q8_0", "q4_0", "q4_1", "q2_k", "q3_k_s",
        "q3_k_m", "q3_k_l", "iq4_xs", "iq3_s", "iq2_m", "tq1_0", "tq2_0", "f16", "f32", "bf16",
    ] {
        if lower.contains(tag) {
            return tag.to_uppercase();
        }
    }
    "unknown".to_string()
}

fn is_recommended_quant(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    // Q4_K_M is the community standard for best quality/size balance
    lower.contains("q4_k_m") || lower.contains("q5_k_m")
}

async fn get_ollama_model_names() -> Vec<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .unwrap_or_default();
    let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await else {
        return vec![];
    };
    #[derive(Deserialize)]
    struct TagsResp {
        models: Vec<OllamaModel>,
    }
    #[derive(Deserialize)]
    struct OllamaModel {
        name: String,
    }
    let Ok(tags) = resp.json::<TagsResp>().await else {
        return vec![];
    };
    tags.models
        .into_iter()
        .map(|m| m.name.split(':').next().unwrap_or("").to_string())
        .collect()
}

pub(crate) fn scan_known_gguf_locations() -> Vec<LocalGgufFile> {
    let mut all: Vec<LocalGgufFile> = Vec::new();

    for dir in lmstudio_model_dirs() {
        all.extend(scan_dir_for_ggufs(&dir, "lmstudio"));
    }
    for dir in lmstudio_external_gguf_dirs() {
        all.extend(scan_dir_for_ggufs(&dir, "lmstudio"));
    }
    all.extend(scan_lmstudio_download_manifest());

    for dir in huggingface_cache_dirs() {
        all.extend(scan_dir_for_ggufs(&dir, "huggingface_cache"));
    }

    let more_ai_dir = more_ai_gguf_dir();
    if more_ai_dir.exists() {
        all.extend(scan_dir_for_ggufs(&more_ai_dir, "more_ai"));
    }

    all.sort_by(|a, b| a.path.cmp(&b.path));
    all.dedup_by(|a, b| a.path == b.path);
    all.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    all
}

// ── Tauri Commands ────────────────────────────────────────────────────────────

/// Scan all known local GGUF locations: LM Studio, HuggingFace cache,
/// and the More AI managed GGUF folder. Returns every .gguf file found
/// with a flag showing if it is already registered in Ollama.
#[tauri::command]
pub async fn scan_local_gguf_files() -> Result<Vec<LocalGgufFile>, String> {
    let ollama_names = get_ollama_model_names().await;

    let mut all = scan_known_gguf_locations();
    for f in &mut all {
        let base = f
            .filename
            .trim_end_matches(".gguf")
            .to_lowercase()
            .replace(['_', '.'], "-");
        f.already_in_ollama = ollama_names.iter().any(|n| {
            let normalized = n.to_lowercase().replace(['_', '.'], "-");
            normalized.contains(&base) || base.contains(&normalized)
        });
    }
    all.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    Ok(all)
}

/// Import a local GGUF file into Ollama via the Ollama REST API.
/// Creates an Ollama model named `model_name` from the GGUF at `gguf_path`.
/// Uses POST /api/create with a Modelfile — no subprocess needed.
/// Emits `gguf:import_progress` events with stage/percent/done.
#[tauri::command]
pub async fn import_gguf_to_ollama(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    gguf_path: String,
    model_name: String,
) -> Result<(), String> {
    let emit = |stage: &str, pct: f64, done: bool, err: Option<String>| {
        let _ = app.emit(
            "gguf:import_progress",
            GgufImportProgress {
                stage: stage.to_string(),
                model_name: model_name.clone(),
                percent: pct,
                done,
                error: err,
            },
        );
    };

    // Validate path
    let path = std::path::Path::new(&gguf_path);
    if !path.exists() {
        return Err(format!("GGUF file not found: {gguf_path}"));
    }
    if path.extension().and_then(|e| e.to_str()) != Some("gguf") {
        return Err("File must have a .gguf extension".to_string());
    }

    emit("Creating Ollama model from GGUF...", 5.0, false, None);

    // Use forward slashes for the path in the Modelfile (Ollama on Windows handles both)
    let normalized_path = gguf_path.replace('\\', "/");
    let modelfile = format!("FROM {normalized_path}\n");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post("http://127.0.0.1:11434/api/create")
        .json(&serde_json::json!({
            "name": model_name,
            "modelfile": modelfile,
            "stream": true
        }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach Ollama — is it running? ({e})"))?;

    if !resp.status().is_success() {
        let err = format!("Ollama returned HTTP {}", resp.status());
        emit("Failed", 0.0, false, Some(err.clone()));
        return Err(err);
    }

    // Stream the NDJSON progress from Ollama
    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut pct = 10.0f64;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Stream error: {e}"))?;
        buf.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buf.find('\n') {
            let line = buf[..pos].trim().to_string();
            buf.drain(..=pos);
            if line.is_empty() {
                continue;
            }
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&line) {
                let status = json["status"].as_str().unwrap_or("").to_string();
                if let Some(err) = json["error"].as_str() {
                    emit("Failed", 0.0, false, Some(err.to_string()));
                    return Err(err.to_string());
                }
                pct = (pct + 5.0).min(90.0);
                emit(&status, pct, false, None);
            }
        }
    }

    emit("Registering in More AI...", 95.0, false, None);

    // Register in the More AI model DB
    let now = chrono::Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();
    let display = model_name
        .split(':')
        .next()
        .unwrap_or(&model_name)
        .replace(['-', '_'], " ");

    let _ = sqlx::query!(
        "INSERT OR IGNORE INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cost_tier, shareable, created_at, updated_at)
         VALUES (?, ?, 'ollama', 'http://127.0.0.1:11434/v1', 'local_llm', '', ?, 1, 1, 'free', 0, ?, ?)",
        id, display, model_name, now, now
    )
    .execute(&*state.pool)
    .await;

    let _ = app.emit("models:updated", ());
    emit("Done", 100.0, true, None);
    Ok(())
}

/// Search HuggingFace for GGUF models. Returns the same model pool that
/// LM Studio's built-in browser shows. Sort options: "downloads" | "likes" | "trending"
#[tauri::command]
pub async fn search_hf_gguf_catalog(
    query: String,
    sort: Option<String>,
    page: Option<u32>,
) -> Result<Vec<HfGgufModel>, String> {
    let sort_by = sort.as_deref().unwrap_or("downloads");
    let offset = page.unwrap_or(0) * 30;

    let query_trimmed = query.trim().to_string();
    let mut endpoint = format!(
        "https://huggingface.co/api/models?library=gguf&sort={}&direction=-1&limit=30&offset={}&full=true",
        sort_by, offset
    );
    if !query_trimmed.is_empty() {
        endpoint.push_str(&format!("&search={}", query_trimmed.replace(' ', "+")));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("MoreAI/1.0 (GGUF Browser)")
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| format!("Cannot reach HuggingFace: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HuggingFace returned HTTP {}", resp.status()));
    }

    let models: Vec<HfApiModel> = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse HuggingFace response: {e}"))?;

    let results = models
        .into_iter()
        .map(|m| {
            let repo_id = if m.model_id.is_empty() {
                m.id.clone()
            } else {
                m.model_id.clone()
            };
            let name = repo_id
                .split('/')
                .next_back()
                .unwrap_or(&repo_id)
                .to_string();
            let base_model = m.card_data.and_then(|cd| {
                cd.base_model.and_then(|v| {
                    if let serde_json::Value::String(s) = &v {
                        Some(s.clone())
                    } else if let serde_json::Value::Array(arr) = &v {
                        arr.first().and_then(|s| s.as_str()).map(|s| s.to_string())
                    } else {
                        None
                    }
                })
            });
            HfGgufModel {
                id: repo_id,
                author: m.author,
                name,
                downloads: m.downloads,
                likes: m.likes,
                description: String::new(),
                tags: m.tags,
                created_at: m.created_at,
                updated_at: m.last_modified,
                base_model,
            }
        })
        .collect();

    Ok(results)
}

/// List the GGUF files available in a specific HuggingFace repo,
/// with size info and quant labels. Lets the user pick which variant to download.
#[tauri::command]
pub async fn list_gguf_files_for_repo(
    repo_id: String,
    hf_token: Option<String>,
) -> Result<Vec<HfGgufFile>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("MoreAI/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!("https://huggingface.co/api/models/{}?blobs=true", repo_id);
    let mut req = client.get(&url);
    if let Some(ref tok) = hf_token {
        if !tok.is_empty() {
            req = req.bearer_auth(tok);
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Cannot reach HuggingFace: {e}"))?;

    if matches!(resp.status().as_u16(), 401 | 403 | 404) {
        return Err(format!(
            "Model '{}' is gated or not found. Accept the license on huggingface.co and add your HF token in Settings → Services.",
            repo_id
        ));
    }
    if !resp.status().is_success() {
        return Err(format!("HuggingFace API error {}", resp.status()));
    }

    #[derive(Deserialize)]
    struct ModelInfo {
        siblings: Vec<HfFileMeta>,
    }
    let info: ModelInfo = resp
        .json()
        .await
        .map_err(|e| format!("Cannot parse HF response: {e}"))?;

    let mut files: Vec<HfGgufFile> = info
        .siblings
        .into_iter()
        .filter(|f| f.rfilename.to_lowercase().ends_with(".gguf"))
        .map(|f| {
            let size_mb = f.size.map(|s| (s as f64) / (1024.0 * 1024.0));
            let quant = quant_label_from_filename(&f.rfilename);
            let recommended = is_recommended_quant(&f.rfilename);
            HfGgufFile {
                filename: f.rfilename,
                size_bytes: f.size,
                size_mb,
                quant_label: quant,
                recommended,
            }
        })
        .collect();

    // Sort: recommended first, then by size
    files.sort_by(|a, b| {
        b.recommended.cmp(&a.recommended).then_with(|| {
            a.size_bytes
                .unwrap_or(u64::MAX)
                .cmp(&b.size_bytes.unwrap_or(u64::MAX))
        })
    });

    Ok(files)
}

/// Download a GGUF file from HuggingFace, save it to the More AI GGUF folder,
/// then automatically import it into Ollama.
/// Emits `gguf:import_progress` throughout.
#[tauri::command]
pub async fn download_and_import_gguf(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    filename: String,
    model_name: String,
) -> Result<(), String> {
    let emit = |stage: &str, pct: f64, done: bool, err: Option<String>| {
        let _ = app.emit(
            "gguf:import_progress",
            GgufImportProgress {
                stage: stage.to_string(),
                model_name: model_name.clone(),
                percent: pct,
                done,
                error: err,
            },
        );
    };

    // Retrieve optional HF token
    let hf_token = crate::key_store::retrieve_key("__hf_token__")
        .await
        .unwrap_or_default();
    let hf_token = if hf_token.is_empty() {
        None
    } else {
        Some(hf_token)
    };

    let save_dir = more_ai_gguf_dir();
    std::fs::create_dir_all(&save_dir).map_err(|e| format!("Cannot create GGUF directory: {e}"))?;

    let safe_filename = filename.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    let dest_path = save_dir.join(&safe_filename);

    emit("Downloading GGUF from HuggingFace...", 2.0, false, None);

    let dl_url = format!(
        "https://huggingface.co/{}/resolve/main/{}",
        repo_id, filename
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .user_agent("MoreAI/1.0 (GGUF downloader)")
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client.get(&dl_url);
    if let Some(ref tok) = hf_token {
        req = req.bearer_auth(tok);
    }

    let resp = req.send().await.map_err(|e| {
        let m = format!("Download failed: {e}");
        emit(&m, 0.0, false, Some(m.clone()));
        m
    })?;

    if matches!(resp.status().as_u16(), 401 | 403 | 404) {
        let msg = format!(
            "Gated model — accept the license at huggingface.co/{} then add your HF token in Settings → Services.",
            repo_id
        );
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }
    if !resp.status().is_success() {
        let msg = format!("HTTP {} downloading GGUF", resp.status());
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }

    let total = resp.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut out = tokio::fs::File::create(&dest_path)
        .await
        .map_err(|e| format!("Cannot create output file: {e}"))?;
    let mut stream = resp.bytes_stream();
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Stream error: {e}"))?;
        out.write_all(&chunk)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() >= 300 {
            let pct = if total > 0 {
                2.0 + ((downloaded as f64 / total as f64) * 65.0)
            } else {
                30.0
            };
            emit(&format!("Downloading... {:.1}%", pct), pct, false, None);
            last_emit = std::time::Instant::now();
        }
    }
    out.flush().await.ok();
    drop(out);

    emit("Importing into Ollama...", 70.0, false, None);

    // Import into Ollama using the local path
    let path_str = dest_path.to_string_lossy().to_string();
    import_gguf_to_ollama(app.clone(), state, path_str, model_name.clone()).await?;

    Ok(())
}

/// Return the default LM Studio model directory paths that More AI scans,
/// so the UI can show the user where it looks.
#[tauri::command]
pub fn get_lmstudio_scan_paths() -> Vec<String> {
    let mut paths: Vec<String> = lmstudio_model_dirs()
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    paths.extend(
        lmstudio_download_manifest_files()
            .iter()
            .map(|p| p.to_string_lossy().to_string()),
    );
    paths.extend(
        lmstudio_external_gguf_dirs()
            .iter()
            .map(|p| p.to_string_lossy().to_string()),
    );

    // Also show the More AI managed GGUF folder
    paths.push(more_ai_gguf_dir().to_string_lossy().to_string());
    paths
}
