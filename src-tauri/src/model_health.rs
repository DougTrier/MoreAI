// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, State};

// AUDIT-HIGH-032: Deduplication guard — prevents N concurrent background refreshes
// for the same model_id when UI polls at high frequency.
fn in_flight_refreshes() -> &'static Mutex<HashSet<String>> {
    static IN_FLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    IN_FLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Debug, Serialize, Clone)]
pub struct HealthResult {
    pub model_id: String,
    pub availability_status: String,
    pub auth_status: String,
    pub health_status: String,
    pub runtime_source: String,
    pub model_snapshot_hash: String,
    pub latency_ms: Option<u64>,
    pub deprecated_reason: Option<String>,
    pub checked_at: String,
}

pub fn derive_runtime_source(provider_type: &str, _endpoint_url: &str) -> &'static str {
    match provider_type {
        "ollama" => "ollama",
        "llama_cpp" => "llama_cpp",
        "vllm" => "vllm",
        "bitnet" => "embedded",
        "openrouter" => "openrouter",
        _ => "direct_api",
    }
}

pub fn model_snapshot_hash(
    provider: &str,
    model_name: &str,
    quant: Option<&str>,
    ctx: Option<i64>,
    runtime: &str,
    template: Option<&str>,
) -> String {
    let fingerprint = format!(
        "{}:{}:{}:{}:{}:{}",
        provider,
        model_name,
        quant.unwrap_or("none"),
        ctx.map(|c| c.to_string()).unwrap_or_else(|| "none".into()),
        runtime,
        template.unwrap_or("none")
    );
    hex::encode(Sha256::digest(fingerprint.as_bytes()))
}

pub enum RefreshPolicy {
    Cached,
    BackgroundRefresh,
    BlockAndPing,
}

pub fn needs_refresh(last_verified_at: Option<&str>) -> RefreshPolicy {
    if let Some(timestamp) = last_verified_at {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(timestamp) {
            let age = chrono::Utc::now().signed_duration_since(dt.with_timezone(&chrono::Utc));
            if age.num_minutes() < 5 {
                return RefreshPolicy::Cached;
            } else if age.num_minutes() < 60 {
                return RefreshPolicy::BackgroundRefresh;
            }
        }
    }
    RefreshPolicy::BlockAndPing
}

pub fn classify_response(
    status: u16,
    _elapsed_ms: u64,
) -> (String, String, String, Option<String>) {
    let mut deprecated_reason = None;
    let (avail, auth, health) = match status {
        200 => ("online", "valid", "healthy"),
        401 | 403 => ("online", "invalid", "error"),
        404 => {
            deprecated_reason = Some("api_404".to_string());
            ("deprecated", "valid", "error")
        }
        410 => {
            deprecated_reason = Some("api_410".to_string());
            ("deprecated", "valid", "error")
        }
        429 => ("online", "rate_limited", "degraded"),
        500..=599 => ("online", "valid", "degraded"),
        _ => ("unknown", "unknown", "error"),
    };
    (
        avail.to_string(),
        auth.to_string(),
        health.to_string(),
        deprecated_reason,
    )
}

pub async fn write_health_result(result: &HealthResult, pool: &sqlx::SqlitePool) {
    let _ = sqlx::query(
        "UPDATE models SET 
            availability_status = ?, 
            auth_status = ?, 
            health_status = ?, 
            last_verified_at = ?,
            deprecated_reason = ?,
            runtime_source = ?,
            model_snapshot_hash = ?
        WHERE id = ?",
    )
    .bind(&result.availability_status)
    .bind(&result.auth_status)
    .bind(&result.health_status)
    .bind(&result.checked_at)
    .bind(&result.deprecated_reason)
    .bind(&result.runtime_source)
    .bind(&result.model_snapshot_hash)
    .bind(&result.model_id)
    .execute(pool)
    .await;
}

/// Returns the cheap ping URL for a given provider type.
/// Uses models-list or health endpoints — zero token cost, no chat completion.
fn ping_url(provider_type: &str, endpoint_url: &str) -> String {
    match provider_type {
        "anthropic" => "https://api.anthropic.com/v1/models".into(),
        "openai" => "https://api.openai.com/v1/models".into(),
        "google" => "https://generativelanguage.googleapis.com/v1beta/models".into(),
        "deepseek" => "https://api.deepseek.com/v1/models".into(),
        "xai" => "https://api.x.ai/v1/models".into(),
        "mistral" | "mistralai" => "https://api.mistral.ai/v1/models".into(),
        "groq" => "https://api.groq.com/openai/v1/models".into(),
        "together" => "https://api.together.xyz/v1/models".into(),
        "openrouter" | "custom_openai" => "https://openrouter.ai/api/v1/models".into(),
        "ollama" => {
            let base = if endpoint_url.is_empty() {
                "http://127.0.0.1:11434"
            } else {
                endpoint_url
            };
            format!("{}/api/tags", base.trim_end_matches('/'))
        }
        "llama_cpp" | "vllm" | "bridge" => {
            let base = if endpoint_url.is_empty() {
                "http://127.0.0.1:8080"
            } else {
                endpoint_url
            };
            format!("{}/health", base.trim_end_matches('/'))
        }
        _ => format!("{}/v1/models", endpoint_url.trim_end_matches('/')),
    }
}

pub async fn ping_model(model_id: String, pool: &sqlx::SqlitePool) -> Result<HealthResult, String> {
    let now = chrono::Utc::now().to_rfc3339();

    // Load model details from DB
    let row = sqlx::query!(
        "SELECT provider_type, endpoint_url, model_name, api_key_ref FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let Some(row) = row else {
        return Err(format!("model not found: {model_id}"));
    };

    let provider_type = row.provider_type;
    let endpoint_url = row.endpoint_url;
    let model_name = row.model_name;
    let api_key_ref = row.api_key_ref;

    let runtime = derive_runtime_source(&provider_type, &endpoint_url);
    let snap = model_snapshot_hash(&provider_type, &model_name, None, None, runtime, None);
    let is_local_provider = matches!(
        provider_type.as_str(),
        "ollama" | "llama_cpp" | "vllm" | "bridge" | "bitnet"
    );

    // Retrieve API key (empty string for local providers)
    // When api_key_ref is empty, the key was stored under the model UUID (add_model flow).
    // Fall back to model_id lookup so probe uses the same path as health_check_models.
    let api_key = if is_local_provider {
        String::new()
    } else {
        let key_lookup = if api_key_ref.is_empty() {
            &model_id
        } else {
            &api_key_ref
        };
        match crate::key_store::retrieve_key(key_lookup).await {
            Ok(key) => key,
            Err(e) => {
                return Ok(HealthResult {
                    model_id: model_id.clone(),
                    availability_status: "unavailable".into(),
                    auth_status: "missing".into(),
                    health_status: "key_store_degraded".into(),
                    runtime_source: runtime.into(),
                    model_snapshot_hash: snap,
                    latency_ms: None,
                    deprecated_reason: Some(e),
                    checked_at: now,
                });
            }
        }
    };

    // No key available — probing without auth would yield a false 401 / 'invalid'.
    // Return an 'unknown' result without writing to the DB.
    if api_key.is_empty() && !is_local_provider {
        return Ok(HealthResult {
            model_id: model_id.clone(),
            availability_status: "unavailable".into(),
            auth_status: "missing".into(),
            health_status: "key_missing".into(),
            runtime_source: runtime.into(),
            model_snapshot_hash: snap,
            latency_ms: None,
            deprecated_reason: Some("No API key is stored for this model.".to_string()),
            checked_at: now,
        });
    }

    let url = ping_url(&provider_type, &endpoint_url);

    // Build request with appropriate auth header
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client.get(&url);
    match provider_type.as_str() {
        "anthropic" => {
            req = req
                .header("x-api-key", &api_key)
                .header("anthropic-version", "2023-06-01");
        }
        "google" => {
            req = req.query(&[("key", &api_key)]);
        }
        _ if !api_key.is_empty() => {
            req = req.header("Authorization", format!("Bearer {api_key}"));
        }
        _ => {}
    }

    let t0 = std::time::Instant::now();
    let resp = req.send().await;
    let elapsed_ms = t0.elapsed().as_millis() as u64;

    let (availability_status, auth_status, health_status, deprecated_reason) = match resp {
        Ok(r) => classify_response(r.status().as_u16(), elapsed_ms),
        Err(e) if e.is_timeout() => ("unknown".into(), "unknown".into(), "timeout".into(), None),
        Err(_) => ("unavailable".into(), "unknown".into(), "error".into(), None),
    };

    let res = HealthResult {
        model_id: model_id.clone(),
        availability_status,
        auth_status,
        health_status,
        runtime_source: runtime.into(),
        model_snapshot_hash: snap,
        latency_ms: Some(elapsed_ms),
        deprecated_reason,
        checked_at: now,
    };

    write_health_result(&res, pool).await;
    Ok(res)
}

#[tauri::command]
pub async fn ping_model_health(
    model_id: String,
    state: State<'_, AppState>,
) -> Result<HealthResult, String> {
    ping_model(model_id, &state.pool).await
}

#[tauri::command]
pub async fn get_model_health_status(
    model_id: String,
    state: State<'_, AppState>,
) -> Result<HealthResult, String> {
    // Read from DB cache; only ping if stale (> 60 min) or never checked
    let cached = sqlx::query!(
        "SELECT availability_status, auth_status, health_status, runtime_source,
                model_snapshot_hash, last_verified_at
         FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(&*state.pool)
    .await
    .ok()
    .flatten();

    if let Some(row) = cached {
        let last_at = row.last_verified_at.as_deref();
        match needs_refresh(last_at) {
            RefreshPolicy::Cached | RefreshPolicy::BackgroundRefresh => {
                let res = HealthResult {
                    model_id: model_id.clone(),
                    availability_status: row.availability_status,
                    auth_status: row.auth_status,
                    health_status: row.health_status.unwrap_or_else(|| "unknown".into()),
                    runtime_source: row.runtime_source,
                    model_snapshot_hash: row.model_snapshot_hash.unwrap_or_default(),
                    latency_ms: None,
                    deprecated_reason: None,
                    checked_at: last_at.unwrap_or("").to_string(),
                };
                if matches!(needs_refresh(last_at), RefreshPolicy::BackgroundRefresh) {
                    // AUDIT-HIGH-032: Only spawn refresh if no refresh is already in-flight
                    // for this model_id. The guard is held only briefly (insert + check).
                    let already_refreshing = {
                        let mut set = in_flight_refreshes().lock().unwrap_or_else(|e| {
                            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                            e.into_inner()
                        });
                        !set.insert(model_id.clone()) // insert returns false if already present
                    };
                    if !already_refreshing {
                        let pool = state.pool.clone();
                        let mid = model_id.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = ping_model(mid.clone(), &pool).await;
                            // Remove from in-flight set when done
                            if let Ok(mut set) = in_flight_refreshes().lock() {
                                set.remove(&mid);
                            }
                        });
                    }
                }
                return Ok(res);
            }
            RefreshPolicy::BlockAndPing => {}
        }
    }

    ping_model(model_id, &state.pool).await
}

#[tauri::command]
pub async fn ping_all_models_health(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<HealthResult>, String> {
    let pool = &*state.pool;
    let _ = app.emit("health:ping_started", ());

    let mut results = Vec::new();
    let rows = sqlx::query!("SELECT id FROM models")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    for row in rows {
        if let Ok(res) = ping_model(row.id, pool).await {
            results.push(res);
        }
    }

    let _ = app.emit("health:ping_complete", ());
    Ok(results)
}

/// Pool-direct daily probe for online_api models. Checks `app_config` to gate
/// on a 23-hour interval so it only runs once per day regardless of restart count.
/// Called from lib.rs startup — not exposed as a Tauri command.
pub async fn run_daily_probe_if_due(pool: &sqlx::SqlitePool) {
    // Check last run timestamp from app_config
    let last_ran: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_config WHERE key = 'last_daily_probe_at'")
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

    if let Some(ts) = last_ran {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&ts) {
            let age = chrono::Utc::now().signed_duration_since(dt.with_timezone(&chrono::Utc));
            if age.num_hours() < 23 {
                println!(
                    "[More AI] Daily probe: skipped (last ran {} hours ago)",
                    age.num_hours()
                );
                return;
            }
        }
    }

    // Fetch all enabled online_api model IDs
    let rows = match sqlx::query!(
        "SELECT id FROM models WHERE source_class = 'online_api' AND enabled = 1"
    )
    .fetch_all(pool)
    .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[More AI] Daily probe: DB error: {e}");
            return;
        }
    };

    if rows.is_empty() {
        println!("[More AI] Daily probe: no enabled online_api models to probe");
    } else {
        println!(
            "[More AI] Daily probe: probing {} online model(s)…",
            rows.len()
        );
        let mut ok = 0usize;
        let mut fail = 0usize;
        for row in rows {
            match ping_model(row.id, pool).await {
                Ok(r) if r.health_status == "healthy" => ok += 1,
                Ok(_) => fail += 1,
                Err(e) => {
                    eprintln!("[More AI] Daily probe error: {e}");
                    fail += 1;
                }
            }
        }
        println!("[More AI] Daily probe complete: {ok} healthy, {fail} failed/offline");
    }

    // Record completion time
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO app_config (key, value) VALUES ('last_daily_probe_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&now)
    .execute(pool)
    .await;
}
