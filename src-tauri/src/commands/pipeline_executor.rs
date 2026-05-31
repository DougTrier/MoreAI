// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! pipeline_executor.rs — Multi-App Pipeline Execution Bridge
//! ===========================================================
//! Background loop that picks up approved pipeline_runs and walks their
//! DAG step-by-step, dispatching each step to the correct internal worker
//! (music/video/voice/sfx/translation/Ollama) or external app CLI.
//!
//! FLOW
//! ----
//! 1. Polls pipeline_runs for status = 'approved' every 5 s.
//! 2. Claims each run atomically (UPDATE WHERE status='approved').
//! 3. Spawns execute_run for each claimed run.
//! 4. execute_run resolves the DAG topology and dispatches ready steps
//!    concurrently within each wave.
//! 5. Each step's output_path is threaded into the next step's input_path.
//! 6. Finalizes the run as 'success' or 'failed' when all steps settle.

use std::collections::HashMap;
use std::time::Duration;

use eventsource_stream::Eventsource;
use futures::StreamExt;
use sqlx::{Row, SqlitePool};
use tauri::AppHandle;

use super::multi_app_pipeline::PipelineStep;

// ── Worker HTTP endpoints ──────────────────────────────────────────────────────

const MUSIC_URL: &str = "http://127.0.0.1:7861/generate";
const VIDEO_URL: &str = "http://127.0.0.1:7862/generate";
const VOICE_URL: &str = "http://127.0.0.1:7864/clone";
const SFX_URL_BASE: &str = "http://127.0.0.1:7866/generate";
const TRANSLATE_URL: &str = "http://127.0.0.1:7868/translate";
const OLLAMA_URL: &str = "http://127.0.0.1:11434/api/generate";

// ── Public entry point ─────────────────────────────────────────────────────────

/// Spawns the background pipeline executor loop.  Call once from startup.
pub fn spawn_pipeline_executor(pool: SqlitePool, _app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = crate::shutdown_token().cancelled() => break,
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            }
            tick(&pool).await;
        }
    });
}

// ── Polling tick ───────────────────────────────────────────────────────────────

async fn tick(pool: &SqlitePool) {
    let approved =
        sqlx::query("SELECT id, definition_id FROM pipeline_runs WHERE status = 'approved'")
            .fetch_all(pool)
            .await
            .unwrap_or_default();

    for row in approved {
        let run_id: String = row.get("id");
        let def_id: String = row.get("definition_id");

        // Claim atomically — prevents double-execution on concurrent ticks
        let claimed = sqlx::query(
            "UPDATE pipeline_runs \
             SET status = 'running', started_at = COALESCE(started_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
             WHERE id = ? AND status = 'approved'"
        )
        .bind(&run_id)
        .execute(pool)
        .await
        .map(|r| r.rows_affected() > 0)
        .unwrap_or(false);

        if !claimed {
            continue;
        }

        let pool_c = pool.clone();
        tauri::async_runtime::spawn(async move {
            execute_run(&pool_c, run_id, def_id).await;
        });
    }
}

// ── Run executor ──────────────────────────────────────────────────────────────

async fn execute_run(pool: &SqlitePool, run_id: String, def_id: String) {
    // Load definition steps
    let steps_json = match sqlx::query("SELECT steps_json FROM pipeline_definitions WHERE id = ?")
        .bind(&def_id)
        .fetch_one(pool)
        .await
    {
        Ok(r) => r.get::<String, _>("steps_json"),
        Err(e) => {
            finalize_run(pool, &run_id, "failed", Some(&e.to_string())).await;
            return;
        }
    };

    let all_steps: Vec<PipelineStep> = serde_json::from_str(&steps_json).unwrap_or_default();

    if all_steps.is_empty() {
        finalize_run(pool, &run_id, "success", None).await;
        return;
    }

    // completed: step_id → output_path (None = step produced no file output)
    let mut completed: HashMap<String, Option<String>> = HashMap::new();
    let mut any_failed = false;
    let mut pending: Vec<PipelineStep> = all_steps;

    loop {
        if pending.is_empty() {
            break;
        }

        // Partition: ready (all deps satisfied) vs still waiting
        let (ready, still_pending): (Vec<_>, Vec<_>) = pending
            .into_iter()
            .partition(|s| s.depends_on.iter().all(|dep| completed.contains_key(dep)));

        if ready.is_empty() {
            // Remaining steps can never proceed — their deps failed/skipped
            for s in &still_pending {
                mark_step(
                    pool,
                    &run_id,
                    &s.id,
                    "skipped",
                    None,
                    Some("Skipped: dependency failed or unreachable"),
                )
                .await;
            }
            break;
        }

        // Dispatch the ready wave concurrently
        let wave_futures: Vec<_> = ready
            .iter()
            .map(|step| {
                // Pass the first resolved dep's output as this step's input
                let input = step
                    .depends_on
                    .first()
                    .and_then(|d| completed.get(d).and_then(|p| p.clone()));
                dispatch_step(pool, &run_id, step, input)
            })
            .collect();

        let wave_results = futures::future::join_all(wave_futures).await;

        pending = still_pending;

        for (step, result) in ready.iter().zip(wave_results.into_iter()) {
            match result {
                Ok(out) => {
                    completed.insert(step.id.clone(), out);
                }
                Err(_) => {
                    any_failed = true;
                    completed.insert(step.id.clone(), None); // mark as "settled" so deps can skip
                }
            }
        }
    }

    let final_status = if any_failed { "failed" } else { "success" };
    finalize_run(pool, &run_id, final_status, None).await;
}

// ── Step dispatcher ───────────────────────────────────────────────────────────

/// Dispatches a single pipeline step to the correct worker.
/// Returns Ok(output_path) on success or Err(message) on failure.
async fn dispatch_step(
    pool: &SqlitePool,
    run_id: &str,
    step: &PipelineStep,
    input_path: Option<String>,
) -> Result<Option<String>, String> {
    mark_step(pool, run_id, &step.id, "running", None, None).await;

    let result = match step.step_type {
        super::multi_app_pipeline::StepType::Internal => {
            let worker = step.worker.as_deref().unwrap_or("");
            dispatch_internal(worker, &step.action, &step.params, input_path).await
        }
        super::multi_app_pipeline::StepType::External => {
            dispatch_external(pool, step, input_path).await
        }
    };

    match &result {
        Ok(out) => {
            mark_step(pool, run_id, &step.id, "success", out.clone(), None).await;
        }
        Err(e) => {
            mark_step(pool, run_id, &step.id, "failed", None, Some(e)).await;
        }
    }

    result
}

// ── Internal worker dispatch ──────────────────────────────────────────────────

async fn dispatch_internal(
    worker: &str,
    action: &str,
    params: &serde_json::Value,
    input_path: Option<String>,
) -> Result<Option<String>, String> {
    let mut body = params.clone();

    // Inject upstream output as input_path when the step expects it
    if let Some(ref path) = input_path {
        if body.get("input_path").is_none() {
            body["input_path"] = serde_json::Value::String(path.clone());
        }
    }

    match worker {
        "music" => dispatch_music(action, &body).await,
        "video" => dispatch_video(action, &body).await,
        "voice" | "tts" => dispatch_voice(action, &body).await,
        "sfx" => dispatch_sfx(action, &body).await,
        "translation" => dispatch_translation(action, &body).await,
        "writing" | "knowledge" => dispatch_ollama(action, &body).await,
        "state" => {
            // Pure in-pipeline data pass-through — no external call
            let out = body
                .get("value")
                .or(body.get("output"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Ok(out)
        }
        other => Err(format!("Unknown internal worker: '{other}'")),
    }
}

// ── Per-worker HTTP calls ─────────────────────────────────────────────────────

async fn dispatch_music(_action: &str, body: &serde_json::Value) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(7200))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(MUSIC_URL)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Music worker unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("Music worker error: {msg}"));
    }

    #[derive(serde::Deserialize)]
    struct GenResp {
        mp3_path: Option<String>,
    }
    let g: GenResp = resp.json().await.map_err(|e| e.to_string())?;
    Ok(g.mp3_path)
}

async fn dispatch_video(_action: &str, body: &serde_json::Value) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(VIDEO_URL)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Video worker unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("Video worker error: {msg}"));
    }

    consume_sse_stream(resp, "video_path").await
}

async fn dispatch_voice(_action: &str, body: &serde_json::Value) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(VOICE_URL)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Voice worker unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("Voice worker error: {msg}"));
    }

    consume_sse_stream(resp, "audio_path").await
}

async fn dispatch_sfx(_action: &str, body: &serde_json::Value) -> Result<Option<String>, String> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let url = format!("{}?session_id={}", SFX_URL_BASE, session_id);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(&url)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("SFX worker unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("SFX worker error: {msg}"));
    }

    consume_sse_stream(resp, "audio_path").await
}

async fn dispatch_translation(
    _action: &str,
    body: &serde_json::Value,
) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(TRANSLATE_URL)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Translation worker unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("Translation worker error: {msg}"));
    }

    #[derive(serde::Deserialize)]
    struct TransResp {
        translated_text: Option<String>,
    }
    let t: TransResp = resp.json().await.map_err(|e| e.to_string())?;
    // Translation produces text, not a file path — store as a sentinel
    Ok(t.translated_text
        .map(|_| String::new())
        .or(Some(String::new())))
}

async fn dispatch_ollama(action: &str, body: &serde_json::Value) -> Result<Option<String>, String> {
    // Pull prompt from params; fall back to action string
    let prompt = body
        .get("prompt")
        .or(body.get("inputs"))
        .and_then(|v| v.as_str())
        .unwrap_or(action);

    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("llama3");

    let payload = serde_json::json!({
        "model":  model,
        "prompt": prompt,
        "stream": false,
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(OLLAMA_URL)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Ollama unreachable: {e}"))?;

    if !resp.status().is_success() {
        let msg = resp.text().await.unwrap_or_default();
        return Err(format!("Ollama error: {msg}"));
    }

    // Ollama returns text — no file path; signal success with empty sentinel
    Ok(Some(String::new()))
}

// ── External app dispatch ─────────────────────────────────────────────────────

async fn dispatch_external(
    pool: &SqlitePool,
    step: &PipelineStep,
    input_path: Option<String>,
) -> Result<Option<String>, String> {
    let app_id = step.app_id.as_deref().unwrap_or("");

    let row = sqlx::query(
        "SELECT exe_path, execution_mode FROM external_apps WHERE id = ? AND authorized = 1",
    )
    .bind(app_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("External app '{app_id}' not found or not authorized"))?;

    let exe_path: Option<String> = row.get("exe_path");
    let exec_mode: String = row.get("execution_mode");

    let exe = exe_path.as_deref().unwrap_or("");
    if exe.is_empty() {
        return Err(format!("No exe_path configured for app '{app_id}'"));
    }

    match exec_mode.as_str() {
        "cli" => {
            let mut cmd = tokio::process::Command::new(exe);
            cmd.arg(&step.action);
            if let Some(ref inp) = input_path {
                if !inp.is_empty() {
                    cmd.arg("--input").arg(inp);
                }
            }
            // Pass params as a JSON argument
            let params_str = serde_json::to_string(&step.params).unwrap_or_else(|_| "{}".into());
            cmd.arg("--params").arg(&params_str);

            let output = cmd
                .output()
                .await
                .map_err(|e| format!("Failed to exec '{exe}': {e}"))?;

            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                Ok(if stdout.is_empty() {
                    None
                } else {
                    Some(stdout)
                })
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                Err(format!("App '{app_id}' exited with error: {stderr}"))
            }
        }
        "scripted" => {
            // For scripted mode, pass the action name as the script entry point
            let script = step
                .params
                .get("script")
                .and_then(|v| v.as_str())
                .unwrap_or(&step.action);

            let mut cmd = tokio::process::Command::new(exe);
            cmd.arg(script);
            if let Some(ref inp) = input_path {
                if !inp.is_empty() {
                    cmd.arg(inp);
                }
            }

            let output = cmd
                .output()
                .await
                .map_err(|e| format!("Failed to exec scripted '{exe}': {e}"))?;

            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                Ok(if stdout.is_empty() {
                    None
                } else {
                    Some(stdout)
                })
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                Err(format!("Scripted app '{app_id}' error: {stderr}"))
            }
        }
        other => Err(format!(
            "Unsupported execution_mode '{other}' for app '{app_id}'"
        )),
    }
}

// ── SSE stream consumer ───────────────────────────────────────────────────────

/// Consumes an SSE response stream until `{"type":"done"}` or `{"type":"error"}`.
/// Returns the value of `output_field` from the `done` event as the output path.
async fn consume_sse_stream(
    response: reqwest::Response,
    output_field: &str,
) -> Result<Option<String>, String> {
    let output_field = output_field.to_string();
    let mut stream = response.bytes_stream().eventsource();

    while let Some(event) = stream.next().await {
        let event = event.map_err(|e| format!("SSE error: {e}"))?;
        if event.data.trim().is_empty() {
            continue;
        }

        let data: serde_json::Value =
            serde_json::from_str(&event.data).unwrap_or(serde_json::json!({ "raw": &event.data }));

        match data["type"].as_str() {
            Some("done") => {
                let out = data[&output_field].as_str().map(|s| s.to_string());
                return Ok(out);
            }
            Some("error") => {
                let msg = data["message"]
                    .as_str()
                    .unwrap_or("Worker reported an error")
                    .to_string();
                return Err(msg);
            }
            _ => {}
        }
    }

    // Stream closed without a done/error event — treat as success with no path
    Ok(None)
}

// ── DB helpers ────────────────────────────────────────────────────────────────

async fn mark_step(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    status: &str,
    output_path: Option<String>,
    error: Option<&str>,
) {
    let now_expr = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
    let _ = sqlx::query(&format!(
        "UPDATE pipeline_run_steps
         SET status = ?, output_path = ?, error = ?,
             started_at   = CASE WHEN ? = 'running'  THEN COALESCE(started_at, {now_expr}) ELSE started_at END,
             completed_at = CASE WHEN ? IN ('success','failed','skipped') THEN {now_expr} ELSE completed_at END
         WHERE run_id = ? AND step_id = ?"
    ))
    .bind(status)
    .bind(&output_path)
    .bind(error)
    .bind(status)
    .bind(status)
    .bind(run_id)
    .bind(step_id)
    .execute(pool)
    .await;
}

async fn finalize_run(pool: &SqlitePool, run_id: &str, status: &str, error: Option<&str>) {
    // Compute lineage hash from all step hashes
    let hashes: Vec<String> = sqlx::query(
        "SELECT step_hash FROM pipeline_run_steps WHERE run_id = ? ORDER BY created_at",
    )
    .bind(run_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| r.get::<Option<String>, _>("step_hash").unwrap_or_default())
    .collect();

    let lineage = {
        use sha2::{Digest, Sha256};
        hex::encode(
            Sha256::new()
                .chain_update(hashes.join("|").as_bytes())
                .finalize(),
        )
    };

    let _ = sqlx::query(
        "UPDATE pipeline_runs \
         SET status = ?, error = ?, lineage_hash = ?, \
             completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
         WHERE id = ?",
    )
    .bind(status)
    .bind(error)
    .bind(&lineage)
    .bind(run_id)
    .execute(pool)
    .await;
}
