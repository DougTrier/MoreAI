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
use std::collections::HashSet;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

lazy_static::lazy_static! {
    static ref BITNET_GGUF_CANCEL_REQUESTS: tokio::sync::Mutex<HashSet<String>> =
        tokio::sync::Mutex::new(HashSet::new());
    static ref HF_MODEL_CANCEL_REQUESTS: tokio::sync::Mutex<HashSet<String>> =
        tokio::sync::Mutex::new(HashSet::new());
}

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
    #[serde(default)]
    lfs: Option<HfLfsInfo>,
}

#[derive(Deserialize)]
struct HfLfsInfo {
    sha256: String,
}

async fn sha256_file_hex(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};

    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("Cannot open file for SHA256 verification: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buf)
            .await
            .map_err(|e| format!("Cannot read file for SHA256 verification: {e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

async fn verify_hf_lfs_hash(path: &Path, expected_sha256: &str) -> Result<(), String> {
    let actual = sha256_file_hex(path).await?;
    if actual.eq_ignore_ascii_case(expected_sha256) {
        Ok(())
    } else {
        Err(format!(
            "SHA256 mismatch for '{}': expected {}, got {}",
            path.display(),
            expected_sha256,
            actual
        ))
    }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── BitNet GGUF downloader ────────────────────────────────────────────────────

/// Download a GGUF file from a HuggingFace repo, then import it into Ollama
/// via `ollama create <local_name>`.  Progress is emitted as `ollama:pull_progress`
/// events so the BitNet browser's existing progress bar works unchanged.
///
/// For gated models (401/403) the error message directs the user to accept the
/// license on huggingface.co and store their token in Settings → Services.
#[tauri::command]
pub async fn download_bitnet_gguf(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    hf_repo: String,    // e.g. "microsoft/bitnet_b1_58-2B_2T-GGUF"
    local_name: String, // e.g. "bitnet-2b-2t"  — becomes the Ollama model name
) -> Result<(), String> {
    clear_bitnet_gguf_cancel(&local_name).await;
    // The model tag as the UI knows it — must match for progress listener to fire
    let tag = format!("hf.co/{}", hf_repo);

    let emit = |status: &str, percent: f64, done: bool, error: Option<String>| {
        let _ = app.emit(
            "ollama:pull_progress",
            crate::commands::ollama::PullProgress {
                model: tag.clone(),
                status: status.to_string(),
                total: None,
                completed: None,
                percent: Some(percent),
                done,
                error,
            },
        );
    };

    // Retrieve stored HF token (empty string → None → unauthenticated)
    let raw = crate::key_store::retrieve_key("__hf_token__")
        .await
        .unwrap_or_default();
    let hf_token: Option<String> = if raw.is_empty() { None } else { Some(raw) };
    let has_hf_token = hf_token
        .as_ref()
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7200))
        .user_agent("MoreAI/1.0 (BitNet downloader)")
        .build()
        .map_err(|e| e.to_string())?;

    // 1. Fetch file list -------------------------------------------------------
    emit("Fetching model info…", 0.0, false, None);
    let api_url = format!("https://huggingface.co/api/models/{}?blobs=true", hf_repo);
    let mut req = client.get(&api_url);
    if let Some(ref tok) = hf_token {
        req = req.bearer_auth(tok);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Cannot reach HuggingFace: {}", e))?;

    // 401/403 = invalid/missing token; 404 = valid token but license not yet accepted
    // HF returns 404 (not 403) for gated repos to mask their existence from non-authorised callers
    if matches!(resp.status().as_u16(), 401 | 403 | 404) {
        let msg = hf_auth_error_message(&hf_repo, None, has_hf_token);
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }
    if !resp.status().is_success() {
        let msg = format!("HuggingFace API returned HTTP {}", resp.status());
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }

    let info: HfModelInfo = resp
        .json()
        .await
        .map_err(|e| format!("Cannot parse HuggingFace response: {}", e))?;

    let gguf_files: Vec<_> = info
        .siblings
        .into_iter()
        .filter(|f| f.rfilename.to_lowercase().ends_with(".gguf"))
        .collect();

    if gguf_files.is_empty() {
        let msg = format!("No GGUF files found in {}", hf_repo);
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }

    // Prefer by format quality for ternary/BitNet models.
    // TQ1_0 and TQ2_0 are native ternary formats (smallest AND highest quality for ternary
    // architecture). For standard-quant repos, prefer Q4_K_M as the best quality/size tradeoff.
    // Fall back to smallest if no preferred format matches.
    let preferred_patterns = ["tq1_0", "tq2_0", "q4_k_m", "q4_k_s", "q4_0", "q2_k"];
    let target = preferred_patterns
        .iter()
        .find_map(|pat| {
            gguf_files
                .iter()
                .find(|f| f.rfilename.to_lowercase().contains(pat))
        })
        .unwrap_or_else(|| {
            gguf_files
                .iter()
                .min_by_key(|f| f.size.unwrap_or(u64::MAX))
                .unwrap()
        });

    // 2. Download GGUF file ---------------------------------------------------
    let save_dir = dirs::home_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join(".more_ai")
        .join("models")
        .join("bitnet");
    std::fs::create_dir_all(&save_dir)
        .map_err(|e| format!("Cannot create save directory: {}", e))?;
    let gguf_path = save_dir.join(format!("{}.gguf", local_name));

    emit(
        &format!("Downloading {}…", target.rfilename),
        1.0,
        false,
        None,
    );

    let dl_url = format!(
        "https://huggingface.co/{}/resolve/main/{}",
        hf_repo, target.rfilename
    );
    let mut dl_req = client.get(&dl_url);
    if let Some(ref tok) = hf_token {
        dl_req = dl_req.bearer_auth(tok);
    }

    let dl_resp = dl_req.send().await.map_err(|e| {
        let m = format!("Download failed: {}", e);
        emit(&m, 0.0, false, Some(m.clone()));
        m
    })?;

    if matches!(dl_resp.status().as_u16(), 401 | 403 | 404) {
        let msg = hf_auth_error_message(&hf_repo, Some(&target.rfilename), has_hf_token);
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }
    if !dl_resp.status().is_success() {
        let msg = format!("HTTP {} while downloading model file", dl_resp.status());
        emit(&msg, 0.0, false, Some(msg.clone()));
        return Err(msg);
    }

    let total_bytes = dl_resp.content_length().or(target.size).unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut out = tokio::fs::File::create(&gguf_path)
        .await
        .map_err(|e| format!("Cannot create output file: {}", e))?;
    let mut stream = dl_resp.bytes_stream();
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk_res) = stream.next().await {
        if take_bitnet_gguf_cancel(&local_name).await {
            let _ = tokio::fs::remove_file(&gguf_path).await;
            emit(
                "canceled",
                if total_bytes > 0 {
                    (downloaded as f64 / total_bytes as f64) * 100.0
                } else {
                    0.0
                },
                false,
                Some("Download canceled by user.".to_string()),
            );
            return Err("Download canceled by user.".to_string());
        }
        let chunk = chunk_res.map_err(|e| format!("Stream error: {}", e))?;
        out.write_all(&chunk)
            .await
            .map_err(|e| format!("Write error: {}", e))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() >= 300 {
            let pct = if total_bytes > 0 {
                (downloaded as f64 / total_bytes as f64) * 97.0 // reserve last 3% for ollama create
            } else {
                0.0
            };
            emit(&format!("Downloading… {:.1}%", pct), pct, false, None);
            last_emit = std::time::Instant::now();
        }
    }
    out.flush().await.ok();
    drop(out);

    if let Some(lfs) = &target.lfs {
        if let Err(err) = verify_hf_lfs_hash(&gguf_path, &lfs.sha256).await {
            let _ = tokio::fs::remove_file(&gguf_path).await;
            let msg = format!(
                "Downloaded GGUF '{}' failed SHA256 verification and was removed: {}",
                target.rfilename, err
            );
            emit(&msg, 0.0, false, Some(msg.clone()));
            return Err(msg);
        }
    }

    // 3. Register in More AI models DB with the BitNet engine endpoint so
    //     chat routes to llama-server (port 11435) instead of Ollama.
    {
        let now = chrono::Utc::now().to_rfc3339();
        let endpoint = "http://127.0.0.1:11435/v1".to_string();
        let tagged = format!("{}:latest", local_name);
        let display = local_name
            .replace(['-', '_'], " ")
            .split_whitespace()
            .map(|w| {
                let mut c = w.chars();
                c.next()
                    .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join(" ");

        // Update existing entry if present; otherwise insert a new one.
        let updated = sqlx::query!(
            "UPDATE models SET endpoint_url = ?, provider_type = 'llama_cpp', updated_at = ?
             WHERE model_name = ? OR model_name = ?",
            endpoint,
            now,
            local_name,
            tagged
        )
        .execute(&*state.pool)
        .await
        .map(|r| r.rows_affected())
        .unwrap_or(0);

        if updated == 0 {
            let new_id = uuid::Uuid::new_v4().to_string();
            let _ = sqlx::query!(
                "INSERT OR IGNORE INTO models
                   (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                    model_name, enabled, supports_streaming, cert_fingerprint,
                    cost_tier, shareable, max_context_tokens, created_at, updated_at)
                 VALUES (?, ?, 'llama_cpp', ?, 'local_llm', '', ?, 1, 1, NULL, 'free', 0, NULL, ?, ?)",
                new_id, display, endpoint, local_name, now, now
            )
            .execute(&*state.pool)
            .await;
        }

        let _ = app.emit("models:updated", ());
    }

    // 4. Done -----------------------------------------------------------------
    emit("success", 100.0, true, None);
    Ok(())
}

#[tauri::command]
pub async fn cancel_bitnet_gguf_download(local_name: String) -> Result<(), String> {
    BITNET_GGUF_CANCEL_REQUESTS.lock().await.insert(local_name);
    Ok(())
}

async fn clear_bitnet_gguf_cancel(local_name: &str) {
    BITNET_GGUF_CANCEL_REQUESTS.lock().await.remove(local_name);
}

async fn take_bitnet_gguf_cancel(local_name: &str) -> bool {
    BITNET_GGUF_CANCEL_REQUESTS.lock().await.remove(local_name)
}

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
    let _ = app.emit(
        "hf:download_progress",
        HfDownloadProgress {
            model_id: model_id.to_string(),
            filename: String::new(),
            file_index: 0,
            file_count: 0,
            bytes_downloaded: 0,
            total_bytes: 0,
            percent: 0.0,
            done: false,
            error: Some(msg),
        },
    );
}

fn hf_auth_error_message(repo_id: &str, filename: Option<&str>, has_token: bool) -> String {
    if has_token {
        if let Some(file) = filename {
            format!(
                "Hugging Face rejected the saved token for '{}' while downloading '{}'. Open https://huggingface.co/{} with the same account, accept any model terms, confirm the token has read access, then retry.",
                repo_id, file, repo_id
            )
        } else {
            format!(
                "Hugging Face rejected the saved token for '{}'. Open https://huggingface.co/{} with the same account, accept any model terms, confirm the token has read access, then retry.",
                repo_id, repo_id
            )
        }
    } else {
        format!(
            "'{}' requires a Hugging Face token. Save it in Settings -> Services -> HuggingFace Access Token, then retry.",
            repo_id
        )
    }
}

// ── Command ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn download_hf_model(
    app: AppHandle,
    _state: tauri::State<'_, crate::AppState>,
    repo_id: String,  // e.g. "black-forest-labs/FLUX.1-schnell"
    model_id: String, // catalogue ID — used as the event key
) -> Result<(), String> {
    clear_hf_model_cancel(&model_id).await;
    let raw = crate::key_store::retrieve_key("__hf_token__")
        .await
        .unwrap_or_default();
    let hf_token: Option<String> = if raw.is_empty() { None } else { Some(raw) };
    let has_hf_token = hf_token
        .as_ref()
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false);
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

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Cannot reach Hugging Face: {}", e))?;

    if resp.status() == 401 || resp.status() == 403 {
        let msg = hf_auth_error_message(&repo_id, None, has_hf_token);
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }
    if !resp.status().is_success() {
        let msg = format!("HF API error {}: {}", resp.status(), repo_id);
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }

    let info: HfModelInfo = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse HF model info: {}", e))?;

    let files: Vec<HfFileMeta> = info
        .siblings
        .into_iter()
        .filter(|f| is_model_file(&f.rfilename))
        .collect();

    if files.is_empty() {
        let msg = format!("No model files found in '{}'.", repo_id);
        emit_error(&app, &model_id, msg.clone());
        return Err(msg);
    }

    // ── 2. Resolve download directory ────────────────────────────────────────
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {}", e))?;
    let safe_repo = repo_id.replace('/', "__");
    let model_dir = data_dir.join("hf_models").join(&safe_repo);

    std::fs::create_dir_all(&model_dir).map_err(|e| format!("Cannot create model dir: {}", e))?;

    let file_count = files.len();

    // ── 3. Download each file ────────────────────────────────────────────────
    for (idx, file) in files.iter().enumerate() {
        if take_hf_model_cancel(&model_id).await {
            let msg = "Download canceled by user.".to_string();
            emit_error(&app, &model_id, msg.clone());
            return Err(msg);
        }
        let dest = model_dir.join(&file.rfilename);

        // Create sub-directory if needed (e.g. scheduler/)
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).ok();
        }

        // Skip if already complete
        if let (Ok(meta), Some(expected)) = (std::fs::metadata(&dest), file.size) {
            if meta.len() == expected {
                let hash_matches = if let Some(lfs) = &file.lfs {
                    verify_hf_lfs_hash(&dest, &lfs.sha256).await.is_ok()
                } else {
                    true
                };
                if hash_matches {
                    let _ = app.emit(
                        "hf:download_progress",
                        HfDownloadProgress {
                            model_id: model_id.clone(),
                            filename: file.rfilename.clone(),
                            file_index: idx + 1,
                            file_count,
                            bytes_downloaded: expected,
                            total_bytes: expected,
                            percent: 100.0,
                            done: false,
                            error: None,
                        },
                    );
                    continue;
                }
                let _ = std::fs::remove_file(&dest);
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

        let dl_resp = dl_req.send().await.map_err(|e| {
            let msg = format!("Download failed for '{}': {}", file.rfilename, e);
            emit_error(&app, &model_id, msg.clone());
            msg
        })?;

        if dl_resp.status() == 401 || dl_resp.status() == 403 {
            let msg = hf_auth_error_message(&repo_id, Some(&file.rfilename), has_hf_token);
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
        let mut out = tokio::fs::File::create(&dest)
            .await
            .map_err(|e| format!("Cannot create '{:?}': {}", dest, e))?;

        let mut stream = dl_resp.bytes_stream();
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = stream.next().await {
            if take_hf_model_cancel(&model_id).await {
                let _ = tokio::fs::remove_file(&dest).await;
                let msg = "Download canceled by user.".to_string();
                emit_error(&app, &model_id, msg.clone());
                return Err(msg);
            }
            let chunk =
                chunk_res.map_err(|e| format!("Stream error on '{}': {}", file.rfilename, e))?;
            out.write_all(&chunk)
                .await
                .map_err(|e| format!("Write error on '{}': {}", file.rfilename, e))?;
            downloaded += chunk.len() as u64;

            if last_emit.elapsed().as_millis() >= 250 {
                let percent = if total_bytes > 0 {
                    (downloaded as f64 / total_bytes as f64) * 100.0
                } else {
                    0.0
                };
                let _ = app.emit(
                    "hf:download_progress",
                    HfDownloadProgress {
                        model_id: model_id.clone(),
                        filename: file.rfilename.clone(),
                        file_index: idx + 1,
                        file_count,
                        bytes_downloaded: downloaded,
                        total_bytes,
                        percent,
                        done: false,
                        error: None,
                    },
                );
                last_emit = std::time::Instant::now();
            }
        }

        out.flush().await.ok();
        drop(out);

        if let Some(lfs) = &file.lfs {
            if let Err(err) = verify_hf_lfs_hash(&dest, &lfs.sha256).await {
                let _ = tokio::fs::remove_file(&dest).await;
                let msg = format!(
                    "Downloaded file '{}' failed SHA256 verification and was removed: {}",
                    file.rfilename, err
                );
                emit_error(&app, &model_id, msg.clone());
                return Err(msg);
            }
        }
    }

    // ── 4. Done ───────────────────────────────────────────────────────────────
    let _ = app.emit(
        "hf:download_progress",
        HfDownloadProgress {
            model_id: model_id.clone(),
            filename: String::new(),
            file_index: file_count,
            file_count,
            bytes_downloaded: 0,
            total_bytes: 0,
            percent: 100.0,
            done: true,
            error: None,
        },
    );
    let _ = app.emit("models:updated", ());

    Ok(())
}

#[tauri::command]
pub async fn cancel_hf_model_download(model_id: String) -> Result<(), String> {
    HF_MODEL_CANCEL_REQUESTS.lock().await.insert(model_id);
    Ok(())
}

async fn clear_hf_model_cancel(model_id: &str) {
    HF_MODEL_CANCEL_REQUESTS.lock().await.remove(model_id);
}

async fn take_hf_model_cancel(model_id: &str) -> bool {
    HF_MODEL_CANCEL_REQUESTS.lock().await.remove(model_id)
}
