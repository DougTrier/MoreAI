// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! worker_dispatch.rs — Phase 11C: Worker Dispatcher
//! ===================================================
//! Routes Executor step dispatch calls to the correct execution handler.
//! This is the bridge between the generic executor DAG walk and the
//! concrete workers (LLM, local media servers, filesystem operations).
//!
//! Entry point: `dispatch(pool, step, idempotency_key, app_data_dir)`
//! Returns `WorkerResult` which the Executor uses for checkpoint writing.
//!
//! Worker routing is based on `step.worker` which maps to entries in the
//! Worker Registry. Each worker type has a dedicated handler function.
//!
//! O10 — Sub-Query Deduplication:
//!   read_file, generate_text, and local-server workers check the per-run
//!   in-memory cache (sub_query_cache) before executing. Cache is keyed by
//!   SHA-256 of the operation inputs and scoped to the run_id. write_file
//!   is never cached (it has side effects).
//!
//! Phase 11C scope — implemented workers:
//!   generate_text    → non-streaming LLM call via model API
//!   read_file        → direct filesystem read (idempotent)
//!   write_file       → direct filesystem write (never cached)
//!   generate_image   → local diffusion server (port from worker registry)
//!   generate_voice   → local TTS server (port 7864)
//!   generate_music   → local music server (port 7861)
//!   generate_video   → local video server (port 7862)
//!
//! Unknown workers return a descriptive EXC-E-004 error rather than silently
//! succeeding so compile-contract validation gaps surface immediately.

use sqlx::SqlitePool;
use std::path::PathBuf;
use std::time::Duration;

use eventsource_stream::Eventsource;
use futures::StreamExt;

use crate::commands::executor::{StepNode, WorkerResult};
use crate::commands::micro_cache;
use crate::commands::sub_query_cache::{cache_get, cache_put, make_op_key};
use crate::key_store::retrieve_key;

// ─────────────────────────────────────────────
// Public dispatch entry point
// ─────────────────────────────────────────────

/// Route a step to the correct worker and return a WorkerResult.
/// Called by the Executor's dispatch_step() after intent log is written.
/// `run_id` is the O10 cache scope — all identical I/O within the same run
/// is served from the in-memory sub-query cache.
pub async fn dispatch(
    pool: &SqlitePool,
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
    app_data_dir: PathBuf,
) -> Result<WorkerResult, String> {
    // Older compiled artifacts used a `builtin:` namespace that the dispatcher
    // never understood. Accept it during migration while newly compiled
    // artifacts use canonical action IDs.
    let worker = step.worker.strip_prefix("builtin:").unwrap_or(&step.worker);
    match worker {
        "generate_text" => dispatch_generate_text(pool, run_id, step, idempotency_key).await,
        "summarize_text" | "generate_blog_post" => {
            dispatch_generate_text(pool, run_id, step, idempotency_key).await
        }
        "read_file" => dispatch_read_file(run_id, step, &app_data_dir).await,
        "write_file" => dispatch_write_file(step, &app_data_dir).await,
        "generate_voice" => dispatch_voice_server(run_id, step, idempotency_key).await,
        "generate_music" => dispatch_music_server(run_id, step, idempotency_key).await,
        "generate_video" => dispatch_video_server(run_id, step, idempotency_key).await,
        "generate_image" => Err(capability_unavailable(
            "generate_image",
            "the installed image service supports editing only",
        )),
        "web_search" | "fetch_video_metadata" | "generate_audio" | "transcribe_audio"
        | "extract_vocals" | "sanitize_content" => Err(capability_unavailable(
            worker,
            "no executable skill worker is installed",
        )),
        // generate_3d removed — 3D Studio is permanently removed per CLAUDE.md (STUB-004)
        other => Err(format!(
            "EXC-E-004: unknown worker '{}' — not registered in worker_dispatch; check compiled skill",
            other
        )),
    }
}

fn capability_unavailable(worker: &str, reason: &str) -> String {
    format!("EXC-E-UNAVAILABLE: worker '{worker}' is unavailable: {reason}")
}

#[cfg(test)]
pub(crate) fn is_known_worker_id(worker: &str) -> bool {
    matches!(
        worker.strip_prefix("builtin:").unwrap_or(worker),
        "generate_text"
            | "summarize_text"
            | "generate_blog_post"
            | "read_file"
            | "write_file"
            | "generate_voice"
            | "generate_music"
            | "generate_video"
            | "generate_image"
            | "web_search"
            | "fetch_video_metadata"
            | "generate_audio"
            | "transcribe_audio"
            | "extract_vocals"
            | "sanitize_content"
    )
}

async fn dispatch_voice_server(
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
) -> Result<WorkerResult, String> {
    dispatch_sse_local_server(run_id, step, idempotency_key, 7864, "clone", "audio_path").await
}

async fn dispatch_music_server(
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
) -> Result<WorkerResult, String> {
    dispatch_local_server(run_id, step, idempotency_key, 7861, "generate").await
}

async fn dispatch_video_server(
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
) -> Result<WorkerResult, String> {
    dispatch_sse_local_server(
        run_id,
        step,
        idempotency_key,
        7862,
        "generate",
        "video_path",
    )
    .await
}

// ─────────────────────────────────────────────
// generate_text — non-streaming LLM call
// ─────────────────────────────────────────────

/// Inputs expected in step.inputs:
///   prompt:        String  (required)
///   model_id:      String  (required — matches models table)
///   system_prompt: String  (optional)
///   max_tokens:    u32     (optional, default 2048)
async fn dispatch_generate_text(
    pool: &SqlitePool,
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
) -> Result<WorkerResult, String> {
    let inputs = &step.inputs;

    let prompt = inputs["prompt"]
        .as_str()
        .ok_or("generate_text: missing 'prompt' in step inputs")?
        .to_string();
    let model_id = inputs["model_id"]
        .as_str()
        .ok_or("generate_text: missing 'model_id' in step inputs")?
        .to_string();
    let system_prompt = inputs["system_prompt"].as_str().map(|s| s.to_string());
    let max_tokens = inputs["max_tokens"].as_u64().unwrap_or(2048) as u32;

    // O10: cache key = SHA-256(model_id | prompt | system_prompt | max_tokens)
    let cache_inputs = format!(
        "{}|{}|{}|{}",
        model_id,
        prompt,
        system_prompt.as_deref().unwrap_or(""),
        max_tokens
    );
    let op_key = make_op_key("generate_text", &cache_inputs);
    if let Some(cached_text) = cache_get(run_id, &op_key) {
        let output_bytes = cached_text.as_bytes().to_vec();
        let output_hash = sha256_hex(&output_bytes);
        return Ok(WorkerResult {
            artifact_key: format!("{}_text", step.step_id),
            file_path: None,
            size_bytes: Some(output_bytes.len() as i64),
            output_hash,
            quality_score: None,
            artifact_data: Some(cached_text),
        });
    }

    // O15: persistent cross-session micro-cache lookup
    let input_hash = micro_cache::make_input_hash(
        &model_id,
        "generate_text",
        &prompt,
        system_prompt.as_deref().unwrap_or(""),
        max_tokens,
    );
    if let Some(cached_text) = micro_cache::lookup(pool, &input_hash).await {
        // Warm O10 in-memory cache with the persistent hit so subsequent calls
        // in this same run are served from memory rather than SQLite
        cache_put(run_id, &op_key, cached_text.clone());
        let output_bytes = cached_text.as_bytes().to_vec();
        let output_hash = sha256_hex(&output_bytes);
        return Ok(WorkerResult {
            artifact_key: format!("{}_text", step.step_id),
            file_path: None,
            size_bytes: Some(output_bytes.len() as i64),
            output_hash,
            quality_score: None,
            artifact_data: Some(cached_text),
        });
    }

    // Load model config from DB — include api_key_ref so we look up the key correctly.
    // Keys are stored under named refs like "direct_key_anthropic", NOT under model UUIDs.
    let row = sqlx::query!(
        "SELECT endpoint_url, model_name, provider_type, api_key_ref FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("generate_text: DB error loading model: {e}"))?
    .ok_or_else(|| format!("generate_text: model '{}' not found", model_id))?;

    let key_ref = if row.api_key_ref.is_empty() {
        model_id.to_string()
    } else {
        row.api_key_ref.clone()
    };
    // Resolve through credential resolver (handles legacy aliases); direct fallback for uncatalogued models.
    let api_key = {
        let cred =
            crate::phase2_credential_resolver::CredentialResolver::resolve(pool, &key_ref).await;
        match cred {
            Ok(c) if !c.secret.is_empty() => c.secret,
            _ => retrieve_key(&key_ref).await.unwrap_or_default(),
        }
    };
    let endpoint = row.endpoint_url;
    let model_name = row.model_name;
    let provider = row.provider_type;

    let text = if provider == "anthropic" {
        call_anthropic_text(
            &prompt,
            system_prompt.as_deref(),
            &model_name,
            &api_key,
            max_tokens,
            idempotency_key,
        )
        .await?
    } else {
        call_openai_text(
            &prompt,
            system_prompt.as_deref(),
            &endpoint,
            &model_name,
            &api_key,
            max_tokens,
            idempotency_key,
        )
        .await?
    };

    // O15: persist result in cross-session micro-cache (fire-and-forget)
    micro_cache::store(pool, &input_hash, &model_id, "generate_text", &text, "").await;

    // O10: store result in run-scoped in-memory cache
    cache_put(run_id, &op_key, text.clone());

    let output_bytes = text.as_bytes().to_vec();
    let output_hash = sha256_hex(&output_bytes);

    Ok(WorkerResult {
        artifact_key: format!("{}_text", step.step_id),
        file_path: None, // text artifacts are stored inline in artifact_key, not as files
        size_bytes: Some(output_bytes.len() as i64),
        output_hash,
        quality_score: None,
        artifact_data: Some(text),
    })
}

async fn call_openai_text(
    prompt: &str,
    system_prompt: Option<&str>,
    endpoint: &str,
    model_name: &str,
    api_key: &str,
    max_tokens: u32,
    idempotency_key: &str,
) -> Result<String, String> {
    #[derive(serde::Serialize)]
    struct Msg {
        role: String,
        content: String,
    }
    #[derive(serde::Serialize)]
    struct Req {
        model: String,
        messages: Vec<Msg>,
        max_tokens: u32,
        stream: bool,
    }
    #[derive(serde::Deserialize)]
    struct Resp {
        choices: Vec<RespChoice>,
    }
    #[derive(serde::Deserialize)]
    struct RespChoice {
        message: RespMsg,
    }
    #[derive(serde::Deserialize)]
    struct RespMsg {
        content: String,
    }

    let mut messages = Vec::new();
    if let Some(sys) = system_prompt {
        messages.push(Msg {
            role: "system".into(),
            content: sys.into(),
        });
    }
    messages.push(Msg {
        role: "user".into(),
        content: prompt.into(),
    });

    let body = Req {
        model: model_name.into(),
        messages,
        max_tokens,
        stream: false,
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let chat_url = if endpoint.ends_with("/chat/completions") {
        endpoint.to_string()
    } else {
        format!("{}/chat/completions", endpoint.trim_end_matches('/'))
    };

    let resp = client
        .post(&chat_url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Idempotency-Key", idempotency_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("generate_text HTTP error: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "generate_text: model API returned {}: {}",
            status, body_text
        ));
    }

    let parsed: Resp = resp
        .json()
        .await
        .map_err(|e| format!("generate_text: failed to parse model response: {e}"))?;

    parsed
        .choices
        .into_iter()
        .next()
        .map(|c| c.message.content)
        .ok_or_else(|| "generate_text: model returned empty choices".to_string())
}

async fn call_anthropic_text(
    prompt: &str,
    system_prompt: Option<&str>,
    model_name: &str,
    api_key: &str,
    max_tokens: u32,
    idempotency_key: &str,
) -> Result<String, String> {
    #[derive(serde::Serialize)]
    struct Msg {
        role: String,
        content: String,
    }
    #[derive(serde::Serialize)]
    struct Req {
        model: String,
        messages: Vec<Msg>,
        max_tokens: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        system: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Resp {
        content: Vec<ContentBlock>,
    }
    #[derive(serde::Deserialize)]
    struct ContentBlock {
        #[serde(rename = "type")]
        block_type: String,
        text: Option<String>,
    }

    let body = Req {
        model: model_name.into(),
        messages: vec![Msg {
            role: "user".into(),
            content: prompt.into(),
        }],
        max_tokens,
        system: system_prompt.map(|s| s.into()),
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("idempotency-key", idempotency_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("generate_text Anthropic HTTP error: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "generate_text: Anthropic API returned {}: {}",
            status, body_text
        ));
    }

    let parsed: Resp = resp
        .json()
        .await
        .map_err(|e| format!("generate_text: failed to parse Anthropic response: {e}"))?;

    parsed
        .content
        .into_iter()
        .find(|b| b.block_type == "text")
        .and_then(|b| b.text)
        .ok_or_else(|| "generate_text: Anthropic returned no text content block".to_string())
}

// ─────────────────────────────────────────────
// read_file — idempotent filesystem read
// ─────────────────────────────────────────────

/// Inputs: { file_path: String }
async fn dispatch_read_file(
    run_id: &str,
    step: &StepNode,
    app_data_dir: &PathBuf,
) -> Result<WorkerResult, String> {
    let raw_path = step.inputs["file_path"]
        .as_str()
        .ok_or("read_file: missing 'file_path' in step inputs")?;

    // Confine to app_data_dir unless the path is absolute and within an allowed root
    let resolved = crate::path_boundary::resolve_existing_within_root(
        app_data_dir,
        std::path::Path::new(raw_path),
    )
    .map_err(|e| format!("EXC-E-006: {e}"))?;
    let resolved_str = resolved.to_string_lossy().into_owned();

    // O10: cache key = SHA-256(resolved_path). Deduplicate across steps that read the same file.
    let op_key = make_op_key("read_file", &resolved_str);
    if let Some(cached_json) = cache_get(run_id, &op_key) {
        // Cached: deserialize the minimal WorkerResult fields
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&cached_json) {
            let file_path = v["file_path"].as_str().map(|s| s.to_string());
            let size_bytes = v["size_bytes"].as_i64();
            let output_hash = v["output_hash"].as_str().unwrap_or("").to_string();
            // Only serve from cache if the file still exists at the path
            if file_path
                .as_deref()
                .map(|p| std::path::Path::new(p).exists())
                .unwrap_or(false)
            {
                return Ok(WorkerResult {
                    artifact_key: format!("{}_file_content", step.step_id),
                    file_path,
                    size_bytes,
                    output_hash,
                    quality_score: None,
                    artifact_data: None,
                });
            }
        }
    }

    let content = std::fs::read(&resolved)
        .map_err(|e| format!("read_file: could not read '{}': {e}", resolved.display()))?;

    let output_hash = sha256_hex(&content);
    let size = content.len() as i64;

    // O10: cache the result metadata for subsequent identical reads in this run
    let cache_val = serde_json::json!({
        "file_path": resolved_str,
        "size_bytes": size,
        "output_hash": output_hash,
    })
    .to_string();
    cache_put(run_id, &op_key, cache_val);

    Ok(WorkerResult {
        artifact_key: format!("{}_file_content", step.step_id),
        file_path: Some(resolved_str),
        size_bytes: Some(size),
        output_hash,
        quality_score: None,
        artifact_data: None, // content is at file_path
    })
}

// ─────────────────────────────────────────────
// write_file — filesystem write
// ─────────────────────────────────────────────

/// Inputs: { file_path: String, content: String }
async fn dispatch_write_file(
    step: &StepNode,
    app_data_dir: &PathBuf,
) -> Result<WorkerResult, String> {
    let raw_path = step.inputs["file_path"]
        .as_str()
        .ok_or("write_file: missing 'file_path' in step inputs")?;
    let content = step.inputs["content"]
        .as_str()
        .ok_or("write_file: missing 'content' in step inputs")?
        .as_bytes();

    let resolved = crate::path_boundary::resolve_write_within_root(
        app_data_dir,
        std::path::Path::new(raw_path),
    )
    .map_err(|e| format!("EXC-E-006: {e}"))?;

    if let Some(parent) = resolved.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("write_file: could not create directory: {e}"))?;
    }

    std::fs::write(&resolved, content)
        .map_err(|e| format!("write_file: could not write '{}': {e}", resolved.display()))?;

    let output_hash = sha256_hex(content);

    Ok(WorkerResult {
        artifact_key: format!("{}_written_file", step.step_id),
        file_path: Some(resolved.to_string_lossy().into_owned()),
        size_bytes: Some(content.len() as i64),
        output_hash,
        quality_score: None,
        artifact_data: None,
    })
}

// ─────────────────────────────────────────────
// Local server workers (video, voice, music, 3d, image)
// ─────────────────────────────────────────────

/// Generic local server dispatch — posts step inputs as JSON to the local server.
/// The local server is responsible for generation and returning an output file path.
/// Inputs must include any server-specific fields; the worker adds `output_dir` automatically.
/// O10: caches result by SHA-256(port | inputs_json) for within-run deduplication.
async fn dispatch_local_server(
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
    port: u16,
    endpoint: &str,
) -> Result<WorkerResult, String> {
    #[derive(serde::Deserialize)]
    struct LocalServerResponse {
        output_path: Option<String>,
        output_file: Option<String>, // some servers use this key
        mp3_path: Option<String>,
        wav_path: Option<String>,
        error: Option<String>,
    }

    // O10: cache key = SHA-256(port | inputs_json) — deduplicate identical server calls
    let inputs_for_key = serde_json::to_string(&step.inputs).unwrap_or_default();
    let op_key = make_op_key("local_server", &format!("{}|{}", port, inputs_for_key));
    if let Some(cached_json) = cache_get(run_id, &op_key) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&cached_json) {
            let output_path = v["output_path"].as_str().map(|s| s.to_string());
            let size_bytes = v["size_bytes"].as_i64();
            let output_hash = v["output_hash"].as_str().unwrap_or("").to_string();
            // Only serve from cache if the output file still exists
            if output_path
                .as_deref()
                .map(|p| std::path::Path::new(p).exists())
                .unwrap_or(false)
            {
                return Ok(WorkerResult {
                    artifact_key: format!("{}_output", step.step_id),
                    file_path: output_path,
                    size_bytes,
                    output_hash,
                    quality_score: None,
                    artifact_data: None,
                });
            }
        }
    }

    // Merge step inputs with executor metadata
    let mut payload = step.inputs.clone();
    if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "idempotency_key".into(),
            serde_json::Value::String(idempotency_key.into()),
        );
        obj.insert(
            "step_id".into(),
            serde_json::Value::String(step.step_id.clone()),
        );
    }

    let url = format!("http://127.0.0.1:{}/{}", port, endpoint);

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(600))?;

    let resp = client
        .post(&url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("local server dispatch error (port {}): {e}", port))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "local server (port {}) returned {}: {}",
            port, status, body
        ));
    }

    let result: LocalServerResponse = resp
        .json()
        .await
        .map_err(|e| format!("local server response parse error: {e}"))?;

    if let Some(err) = result.error {
        return Err(format!("local server worker error: {err}"));
    }

    let output_path = result
        .output_path
        .or(result.output_file)
        .or(result.mp3_path)
        .or(result.wav_path)
        .ok_or_else(|| "local server returned no output_path".to_string())?;

    // Hash the output file
    let file_bytes = std::fs::read(&output_path).map_err(|e| {
        format!(
            "local server: could not read output file '{}': {e}",
            output_path
        )
    })?;
    let output_hash = sha256_hex(&file_bytes);
    let size = file_bytes.len() as i64;

    // O10: cache the output metadata for subsequent identical local-server calls in this run
    let cache_val = serde_json::json!({
        "output_path": output_path,
        "size_bytes": size,
        "output_hash": output_hash,
    })
    .to_string();
    cache_put(run_id, &op_key, cache_val);

    Ok(WorkerResult {
        artifact_key: format!("{}_output", step.step_id),
        file_path: Some(output_path),
        size_bytes: Some(size),
        output_hash,
        quality_score: None,
        artifact_data: None,
    })
}

/// Dispatch a token-authenticated sidecar request that returns server-sent
/// events and finish with a `done` event containing an output file path.
async fn dispatch_sse_local_server(
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
    port: u16,
    endpoint: &str,
    output_field: &str,
) -> Result<WorkerResult, String> {
    let mut payload = step.inputs.clone();
    if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "idempotency_key".into(),
            serde_json::Value::String(idempotency_key.into()),
        );
        obj.insert(
            "step_id".into(),
            serde_json::Value::String(step.step_id.clone()),
        );
    }

    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(3600))?;
    let response = client
        .post(format!("http://127.0.0.1:{port}/{endpoint}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("local server dispatch error (port {port}): {e}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "local server (port {port}) returned {status}: {body}"
        ));
    }

    let mut stream = response.bytes_stream().eventsource();
    while let Some(event) = stream.next().await {
        let event = event.map_err(|e| format!("local server SSE error (port {port}): {e}"))?;
        if event.data.trim().is_empty() {
            continue;
        }
        let data: serde_json::Value = serde_json::from_str(&event.data)
            .map_err(|e| format!("local server SSE parse error (port {port}): {e}"))?;
        match data["type"].as_str() {
            Some("done") => {
                let output_path = data[output_field]
                    .as_str()
                    .ok_or_else(|| {
                        format!("local server done event missing '{output_field}' (port {port})")
                    })?
                    .to_string();
                return finalize_local_output(run_id, step, port, output_path);
            }
            Some("error") => {
                return Err(data["message"]
                    .as_str()
                    .unwrap_or("local server returned an unspecified error")
                    .to_string());
            }
            _ => {}
        }
    }

    Err(format!(
        "local server SSE stream ended without a result (port {port})"
    ))
}

fn finalize_local_output(
    run_id: &str,
    step: &StepNode,
    port: u16,
    output_path: String,
) -> Result<WorkerResult, String> {
    let file_bytes = std::fs::read(&output_path).map_err(|e| {
        format!(
            "local server: could not read output file '{}': {e}",
            output_path
        )
    })?;
    let output_hash = sha256_hex(&file_bytes);
    let size = file_bytes.len() as i64;
    let inputs_for_key = serde_json::to_string(&step.inputs).unwrap_or_default();
    let op_key = make_op_key("local_server", &format!("{port}|{inputs_for_key}"));
    cache_put(
        run_id,
        &op_key,
        serde_json::json!({
            "output_path": output_path,
            "size_bytes": size,
            "output_hash": output_hash,
        })
        .to_string(),
    );

    Ok(WorkerResult {
        artifact_key: format!("{}_output", step.step_id),
        file_path: Some(output_path),
        size_bytes: Some(size),
        output_hash,
        quality_score: None,
        artifact_data: None,
    })
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::executor::{FailureHandling, ResourceRequirements};
    use sqlx::sqlite::SqlitePoolOptions;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn step(worker: &str, inputs: serde_json::Value) -> StepNode {
        StepNode {
            step_id: format!("step-{}", uuid::Uuid::new_v4()),
            action: worker.to_string(),
            depends_on: vec![],
            idempotency_class: "idempotent".to_string(),
            execution_context: "test".to_string(),
            worker: worker.to_string(),
            inputs,
            failure_handling: FailureHandling {
                retry: 0,
                fallback: None,
            },
            quality_gate: None,
            resource_requirements: ResourceRequirements { vram_gb: 0 },
        }
    }

    fn lazy_pool() -> SqlitePool {
        SqlitePoolOptions::new()
            .connect_lazy("sqlite::memory:")
            .expect("lazy sqlite pool")
    }

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("more-ai-worker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("create temp root");
        root
    }

    async fn spawn_http_response(
        body: String,
        content_type: &str,
    ) -> (u16, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let port = listener.local_addr().expect("mock local address").port();
        let content_type = content_type.to_string();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept mock request");
            let mut request = Vec::new();
            let mut chunk = [0_u8; 1024];
            loop {
                let read = socket.read(&mut chunk).await.expect("read mock request");
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
                let Some(header_end) = request.windows(4).position(|w| w == b"\r\n\r\n") else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&request[..header_end + 4]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                if request.len() >= header_end + 4 + content_length {
                    break;
                }
            }
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket
                .write_all(response.as_bytes())
                .await
                .expect("write mock response");
            String::from_utf8_lossy(&request).into_owned()
        });
        (port, handle)
    }

    #[tokio::test]
    async fn read_and_write_file_workers_execute_with_canonical_and_legacy_ids() {
        let root = temp_root();
        let pool = lazy_pool();
        let write = step(
            "write_file",
            serde_json::json!({"file_path": "nested/result.txt", "content": "verified"}),
        );
        let write_result = dispatch(&pool, "run-write", &write, "idempotency", root.clone())
            .await
            .expect("write worker");
        assert_eq!(write_result.size_bytes, Some(8));

        let read = step(
            "builtin:read_file",
            serde_json::json!({"file_path": "nested/result.txt"}),
        );
        let read_result = dispatch(&pool, "run-read", &read, "idempotency", root.clone())
            .await
            .expect("legacy read worker");
        assert_eq!(read_result.size_bytes, Some(8));
        std::fs::remove_dir_all(root).expect("remove temp root");
    }

    #[tokio::test]
    async fn text_aliases_route_to_the_text_worker() {
        let pool = lazy_pool();
        let root = temp_root();
        for worker in ["generate_text", "summarize_text", "generate_blog_post"] {
            let err = dispatch(
                &pool,
                "run-text",
                &step(worker, serde_json::json!({})),
                "idempotency",
                root.clone(),
            )
            .await
            .expect_err("missing prompt must fail");
            assert!(err.contains("generate_text: missing 'prompt'"));
        }
        std::fs::remove_dir_all(root).expect("remove temp root");
    }

    #[tokio::test]
    async fn unavailable_workers_fail_truthfully() {
        let pool = lazy_pool();
        let root = temp_root();
        for worker in ["web_search", "sanitize_content", "generate_image"] {
            let err = dispatch(
                &pool,
                "run-unavailable",
                &step(worker, serde_json::json!({})),
                "idempotency",
                root.clone(),
            )
            .await
            .expect_err("unavailable capability must fail");
            assert!(err.starts_with("EXC-E-UNAVAILABLE:"));
        }
        std::fs::remove_dir_all(root).expect("remove temp root");
    }

    #[tokio::test]
    async fn music_json_contract_uses_auth_and_real_response_shape() {
        let root = temp_root();
        let output = root.join("track.mp3");
        std::fs::write(&output, b"music").expect("write mock music");
        let response = serde_json::json!({
            "mp3_path": output.to_string_lossy(),
            "wav_path": root.join("track.wav").to_string_lossy()
        })
        .to_string();
        let (port, request) = spawn_http_response(response, "application/json").await;
        let result = dispatch_local_server(
            "run-music",
            &step("generate_music", serde_json::json!({"inputs": "test"})),
            "idempotency",
            port,
            "generate",
        )
        .await
        .expect("music JSON contract");
        assert_eq!(
            result.file_path,
            Some(output.to_string_lossy().into_owned())
        );
        let request = request.await.expect("join music server");
        assert!(request.to_ascii_lowercase().contains("x-more-ai-token:"));
        assert!(request.contains(crate::server_auth::get_session_token()));
        std::fs::remove_dir_all(root).expect("remove temp root");
    }

    #[tokio::test]
    async fn voice_and_video_sse_contracts_use_auth_and_real_response_shapes() {
        let root = temp_root();
        for (worker, output_field, filename) in [
            ("generate_voice", "audio_path", "voice.wav"),
            ("generate_video", "video_path", "video.mp4"),
        ] {
            let output = root.join(filename);
            std::fs::write(&output, worker.as_bytes()).expect("write mock media");
            let body = format!(
                "data: {}\n\n",
                serde_json::json!({"type": "done", output_field: output.to_string_lossy()})
            );
            let (port, request) = spawn_http_response(body, "text/event-stream").await;
            let result = dispatch_sse_local_server(
                "run-sse",
                &step(worker, serde_json::json!({"prompt": "test"})),
                "idempotency",
                port,
                "generate",
                output_field,
            )
            .await
            .expect("SSE contract");
            assert_eq!(
                result.file_path,
                Some(output.to_string_lossy().into_owned())
            );
            let request = request.await.expect("join SSE server");
            assert!(request.to_ascii_lowercase().contains("x-more-ai-token:"));
            assert!(request.contains(crate::server_auth::get_session_token()));
        }
        std::fs::remove_dir_all(root).expect("remove temp root");
    }
}
