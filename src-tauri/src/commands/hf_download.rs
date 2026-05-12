// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! hf_download.rs — Hugging Face model downloader
//! ================================================
//! Downloads model files directly from Hugging Face Hub with streaming
//! progress events. Used for image/video/music generation models that
//! are not available through Ollama.
//!
//! DOWNLOAD PATH
//! --------------
//! Files land in: {app_data_dir}/hf_models/{repo_org}__{repo_name}/{rfilename}
//! Sub-directories within the repo (e.g. scheduler/scheduler_config.json) are
//! preserved. The double-underscore separator avoids path conflicts across OS.
//!
//! GATED MODELS
//! ------------
//! Some repos (e.g. FLUX.1-dev, SD 3.5) require a HF access token and license
//! acceptance. A 401 response surfaces a clear error message instead of a
//! confusing download failure.
//!
//! RESUME / SKIP
//! -------------
//! If a file already exists at the expected size, it is skipped and counted
//! as complete so interrupted downloads can be resumed cleanly.

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

// ── Event payload ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct HfDownloadProgress {
    pub model_id: String,
    pub filename: String,
    pub file_index: usize,
    pub file_count: usize,
    pub bytes_downloaded: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub done: bool,
    pub error: Option<String>,
}

// ── HF API types ──────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct HfModelInfo {
    siblings: Vec<HfFileMeta>,
}

#[derive(Deserialize)]
struct HfFileMeta {
    rfilename: String,
    size: Option<u64>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/// Returns true for files that are worth downloading (weights + configs).
/// Skips README, .gitattributes, images, etc.
fn is_model_file(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    lower.ends_with(".safetensors")
        || lower.ends_with(".ckpt")
        || lower.ends_with(".pt")
        || lower.ends_with(".pth")
        || lower.ends_with(".bin")
        || lower.ends_with("config.json")
        || lower.ends_with("model_index.json")
        || lower.ends_with("tokenizer.json")
        || lower.ends_with("tokenizer_config.json")
        || lower.ends_with("special_tokens_map.json")
        || lower.ends_with("vocab.json")
        || lower.ends_with("merges.txt")
}

fn emit_error(app: &AppHandle, model_id: &str, msg: String) {
    let _ = app.emit("hf:download_progress", HfDownloadProgress {
        model_id: model_id.to_string(),
        filename: String::new(),
        file_index: 0,
        file_count: 0,
        bytes_downloaded: 0,
        total_bytes: 0,
        percent: 0.0,
        done: false,
        error: Some(msg),
    });
}

// ── Command ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn download_hf_model(
    app: AppHandle,
    _state: tauri::State<'_, crate::AppState>,
    repo_id: String,   // e.g. "black-forest-labs/FLUX.1-schnell"
    model_id: String,  // catalogue ID — used as the event key
) -> Result<(), String> {
    let raw = crate::key_store::retrieve_key("__hf_token__")
        .await
        .unwrap_or_default();
    let hf_token: Option<String> = if raw.is_empty() { None } else { Some(raw) };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .user_agent("MoreAI/1.0 (HuggingFace downloader)")
        .build()
        .map_err(|e| e.to_string())?;

    // ── 1. Fetch file list ────────────────────────────────────────────────────
    let api_url = format!("https://huggingface.co/api/models/{}?blobs=true", repo_id);
    let mut req = client.get(&api_url);
    if let Some(ref tok) = hf_token {
        req = req.bearer_auth(tok);
    }

    let resp = req.send().await
        .map_err(|e| format!("Cannot reach Hugging Face: {}", e))?;

    if resp.status() == 401 || resp.status() == 403 {
        let msg = format!(
            "'{}' is a gated model. Accept the license on huggingface.co and add your HF token in Settings → Services.",
            repo_id
        );
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }
    if !resp.status().is_success() {
        let msg = format!("HF API error {}: {}", resp.status(), repo_id);
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }

    let info: HfModelInfo = resp.json().await
        .map_err(|e| format!("Failed to parse HF model info: {}", e))?;

    let files: Vec<HfFileMeta> = info.siblings
        .into_iter()
        .filter(|f| is_model_file(&f.rfilename))
        .collect();

    if files.is_empty() {
        let msg = format!("No model files found in '{}'.", repo_id);
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }

    // ── 2. Resolve download directory ────────────────────────────────────────
    let data_dir = app.path().app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {}", e))?;
    let safe_repo = repo_id.replace('/', "__");
    let model_dir = data_dir.join("hf_models").join(&safe_repo);

    std::fs::create_dir_all(&model_dir)
        .map_err(|e| format!("Cannot create model dir: {}", e))?;

    let file_count = files.len();

    // ── 3. Download each file ────────────────────────────────────────────────
    for (idx, file) in files.iter().enumerate() {
        let dest = model_dir.join(&file.rfilename);

        // Create sub-directory if needed (e.g. scheduler/)
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).ok();
        }

        // Skip if already complete
        if let (Ok(meta), Some(expected)) = (std::fs::metadata(&dest), file.size) {
            if meta.len() == expected {
                let _ = app.emit("hf:download_progress", HfDownloadProgress {
                    model_id: model_id.clone(),
                    filename: file.rfilename.clone(),
                    file_index: idx + 1,
                    file_count,
                    bytes_downloaded: expected,
                    total_bytes: expected,
                    percent: 100.0,
                    done: false,
                    error: None,
                });
                continue;
            }
        }

        // Download
        let dl_url = format!(
            "https://huggingface.co/{}/resolve/main/{}",
            repo_id, file.rfilename
        );
        let mut dl_req = client.get(&dl_url);
        if let Some(ref tok) = hf_token {
            dl_req = dl_req.bearer_auth(tok);
        }

        let dl_resp = dl_req.send().await
            .map_err(|e| {
                let msg = format!("Download failed for '{}': {}", file.rfilename, e);
                emit_error(&app, &model_id, msg.clone());
                msg
            })?;

        if dl_resp.status() == 401 || dl_resp.status() == 403 {
            let msg = format!(
                "'{}' requires a Hugging Face token. Add it in Settings → Services.",
                repo_id
            );
            emit_error(&app, &model_id, msg.clone());
            return Err(msg);
        }
        if !dl_resp.status().is_success() {
            let msg = format!("HTTP {} downloading '{}'", dl_resp.status(), file.rfilename);
            emit_error(&app, &model_id, msg.clone());
            return Err(msg);
        }

        let total_bytes = dl_resp.content_length().or(file.size).unwrap_or(0);
        let mut downloaded: u64 = 0;
        let mut out = tokio::fs::File::create(&dest).await
            .map_err(|e| format!("Cannot create '{:?}': {}", dest, e))?;

        let mut stream = dl_resp.bytes_stream();
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res
                .map_err(|e| format!("Stream error on '{}': {}", file.rfilename, e))?;
            out.write_all(&chunk).await
                .map_err(|e| format!("Write error on '{}': {}", file.rfilename, e))?;
            downloaded += chunk.len() as u64;

            if last_emit.elapsed().as_millis() >= 250 {
                let percent = if total_bytes > 0 {
                    (downloaded as f64 / total_bytes as f64) * 100.0
                } else {
                    0.0
                };
                let _ = app.emit("hf:download_progress", HfDownloadProgress {
                    model_id: model_id.clone(),
                    filename: file.rfilename.clone(),
                    file_index: idx + 1,
                    file_count,
                    bytes_downloaded: downloaded,
                    total_bytes,
                    percent,
                    done: false,
                    error: None,
                });
                last_emit = std::time::Instant::now();
            }
        }

        out.flush().await.ok();
    }

    // ── 4. Done ───────────────────────────────────────────────────────────────
    let _ = app.emit("hf:download_progress", HfDownloadProgress {
        model_id: model_id.clone(),
        filename: String::new(),
        file_index: file_count,
        file_count,
        bytes_downloaded: 0,
        total_bytes: 0,
        percent: 100.0,
        done: true,
        error: None,
    });

    Ok(())
}
