// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/model_probe.rs — Provider API Key Capability Probing
//! =============================================================
//! Determines which models a stored API key actually has access to.
//! Strategy A (preferred): call the provider's GET /v1/models endpoint — one
//! API call reveals all accessible models for that key.
//! Strategy B (fallback): send a 1-token chat completion per model and inspect
//! the HTTP status code.
//! OpenRouter models are excluded here — they are handled by audit_openrouter_models.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

// ── Public result type ────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct ModelProbeResult {
    pub model_db_id: String,
    pub model_name: String,
    pub display_name: String,
    pub status: String, // "ok" | "no_access" | "deprecated" | "error" | "no_key"
    pub method: String, // "list" | "probe" | "none"
    pub latency_ms: Option<u64>,
}

// ── Provider API response types ───────────────────────────────────────────────

#[derive(Deserialize)]
struct OpenAiListResp {
    data: Vec<OpenAiListItem>,
}
#[derive(Deserialize)]
struct OpenAiListItem {
    id: String,
}

#[derive(Deserialize)]
struct GoogleListResp {
    #[serde(default)]
    models: Vec<GoogleListItem>,
}
#[derive(Deserialize)]
struct GoogleListItem {
    name: String,
}

// ── Strategy A: fetch available model IDs from provider ───────────────────────

async fn fetch_available_ids(
    client: &reqwest::Client,
    provider_type: &str,
    endpoint_url: &str,
    key: &str,
) -> Option<HashSet<String>> {
    match provider_type {
        // Google: API key in query param, different JSON shape
        "google" => {
            let resp = client
                .get("https://generativelanguage.googleapis.com/v1beta/models")
                .query(&[("key", key), ("pageSize", "100")])
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let data: GoogleListResp = resp.json().await.ok()?;
            // Google API returns "models/gemini-2.5-pro"; DB also stores the prefix.
            // Keep the full name so Strategy A comparison matches the stored model_name.
            Some(data.models.into_iter().map(|m| m.name).collect())
        }

        // Anthropic: x-api-key header + anthropic-version
        "anthropic" => {
            let resp = client
                .get("https://api.anthropic.com/v1/models")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let data: OpenAiListResp = resp.json().await.ok()?;
            Some(data.data.into_iter().map(|m| m.id).collect())
        }

        // Azure: api-key header, resource-relative URL
        "azure_openai" => {
            let base = endpoint_url.trim_end_matches('/');
            let url = format!("{base}/openai/models?api-version=2024-05-01-preview");
            let resp = client
                .get(&url)
                .header("api-key", key)
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let data: OpenAiListResp = resp.json().await.ok()?;
            Some(data.data.into_iter().map(|m| m.id).collect())
        }

        // No public models-list endpoint — fall back to probe
        "perplexity" | "openrouter" => None,

        // OpenAI-compatible providers — standard Bearer + /v1/models
        pt => {
            let base = match pt {
                "openai" => "https://api.openai.com",
                "groq" => "https://api.groq.com/openai",
                "together" => "https://api.together.xyz",
                "mistral" => "https://api.mistral.ai",
                "xai" => "https://api.x.ai",
                "deepseek" => "https://api.deepseek.com",
                "custom_openai" => endpoint_url.trim_end_matches('/'),
                _ => return None,
            };
            let resp = client
                .get(&format!("{base}/v1/models"))
                .bearer_auth(key)
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let data: OpenAiListResp = resp.json().await.ok()?;
            Some(data.data.into_iter().map(|m| m.id).collect())
        }
    }
}

// ── Strategy B: 1-token completion probe ─────────────────────────────────────

async fn probe_one(
    client: &reqwest::Client,
    provider_type: &str,
    endpoint_url: &str,
    model_name: &str,
    key: &str,
) -> (crate::phase1_probe_classification::ProbeResult, u64) {
    use reqwest::RequestBuilder;

    let req: RequestBuilder = match provider_type {
        "anthropic" => {
            let body = serde_json::json!({
                "model": model_name,
                "messages": [{"role": "user", "content": "hi"}],
                "max_tokens": 1,
            });
            client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .json(&body)
        }
        "google" => {
            // Google model_name is stored as "models/gemini-2.5-pro" (with the prefix).
            // The API path already includes /models/, so strip the prefix to avoid doubling.
            let short_name = model_name.trim_start_matches("models/");
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
                short_name, key
            );
            let body = serde_json::json!({
                "contents": [{"parts": [{"text": "hi"}]}],
                "generationConfig": {"maxOutputTokens": 1},
            });
            client
                .post(&url)
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .json(&body)
        }
        pt => {
            let base = match pt {
                "openai" => "https://api.openai.com".to_string(),
                "groq" => "https://api.groq.com/openai".to_string(),
                "together" => "https://api.together.xyz".to_string(),
                "mistral" => "https://api.mistral.ai".to_string(),
                "xai" => "https://api.x.ai".to_string(),
                "deepseek" => "https://api.deepseek.com".to_string(),
                "perplexity" => "https://api.perplexity.ai".to_string(),
                _ => endpoint_url.trim_end_matches('/').to_string(),
            };
            let body = serde_json::json!({
                "model": model_name,
                "messages": [{"role": "user", "content": "hi"}],
                "max_tokens": 1,
            });
            client
                .post(&format!("{base}/v1/chat/completions"))
                .bearer_auth(key)
                .header("User-Agent", "More-AI-by-Trier-OS/1.0")
                .json(&body)
        }
    };

    let start = std::time::Instant::now();
    let outcome = req.send().await;
    let ms = start.elapsed().as_millis() as u64;

    let (http_code, provider_err, excerpt): (Option<u16>, Option<String>, Option<String>) =
        match outcome {
            Err(_) => (None, None, None),
            Ok(r) => {
                let code = r.status().as_u16();
                let body = r.text().await.unwrap_or_default();
                let provider_err = serde_json::from_str::<serde_json::Value>(&body)
                    .ok()
                    .and_then(|v| {
                        v["error"]["code"]
                            .as_str()
                            .or(v["error"]["type"].as_str())
                            .or(v["type"].as_str())
                            .map(str::to_string)
                    });
                let excerpt = crate::text_utils::truncate_bytes(&body, 200).to_string();
                (Some(code), provider_err, Some(excerpt))
            }
        };

    // Phase 1: use structured probe classification instead of ad-hoc status mapping.
    let probe = crate::phase1_probe_classification::classify_probe_response(
        http_code,
        provider_err.as_deref(),
        excerpt.as_deref(),
        provider_type,
    );
    (probe, ms)
}

// ── Main command ──────────────────────────────────────────────────────────────

/// Probe all enabled online-API models to determine which the stored key can
/// actually access. Uses the provider's GET /v1/models endpoint where available
/// (one call per provider = minimal cost), falling back to a 1-token chat
/// completion per model for providers without a model-list endpoint.
/// Updates health_probe in the models table and returns one result per model.
/// OpenRouter models are excluded — use audit_openrouter_models() for those.
#[tauri::command]
pub async fn probe_all_online_models(
    state: State<'_, AppState>,
) -> Result<Vec<ModelProbeResult>, String> {
    let pool = &*state.pool;

    // Load all enabled online models except OR-managed ones
    let rows = sqlx::query!(
        "SELECT id, model_name, display_name, provider_type, endpoint_url, api_key_ref
         FROM models
         WHERE source_class = 'online_api' AND enabled = 1
           AND api_key_ref != 'openrouter_key'
         ORDER BY provider_type, endpoint_url"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    if rows.is_empty() {
        return Ok(vec![]);
    }

    // Group by (provider_type, endpoint_url) to share one key per group
    let mut groups: Vec<(String, String, Vec<_>)> = Vec::new();
    for r in rows {
        let pt = r.provider_type.clone();
        let eu = r.endpoint_url.clone();
        if let Some(g) = groups.iter_mut().find(|(p, e, _)| p == &pt && e == &eu) {
            g.2.push(r);
        } else {
            groups.push((pt, eu, vec![r]));
        }
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    let mut results: Vec<ModelProbeResult> = Vec::new();

    for (provider_type, endpoint_url, group) in groups {
        // Keys are stored under api_key_ref (e.g. "direct_key_anthropic"), NOT under
        // the model UUID. All models in the same (provider, endpoint) group share the
        // same api_key_ref, so using group[0] is correct — but we must use the ref, not the UUID.
        let key_ref = if group[0].api_key_ref.is_empty() {
            &group[0].id
        } else {
            &group[0].api_key_ref
        };
        let key = crate::phase2_credential_resolver::CredentialResolver::resolve(pool, key_ref)
            .await?
            .secret;

        if key.is_empty() {
            for m in &group {
                results.push(ModelProbeResult {
                    model_db_id: m.id.clone(),
                    model_name: m.model_name.clone(),
                    display_name: m.display_name.clone(),
                    status: "no_key".to_string(),
                    method: "none".to_string(),
                    latency_ms: None,
                });
            }
            continue;
        }

        // Strategy A: fetch the provider's full model list
        let available = fetch_available_ids(&client, &provider_type, &endpoint_url, &key).await;

        if let Some(ids) = available {
            for m in &group {
                // Phase 1: map list-based result through structured classifier.
                // A model present in the list = 200-class access.
                // A model absent from the list but list call succeeded = not available on this key.
                let http_code: Option<u16> = if ids.contains(&m.model_name) {
                    Some(200)
                } else {
                    Some(404)
                };
                let probe = crate::phase1_probe_classification::classify_probe_response(
                    http_code,
                    None,
                    None,
                    &provider_type,
                );
                let status = crate::phase1_probe_classification::derive_selection_status(&probe);
                sqlx::query!(
                    "UPDATE models SET health_probe = ?, health_probed_at = ? WHERE id = ?",
                    status,
                    now,
                    m.id
                )
                .execute(pool)
                .await
                .map_err(|e| format!("Failed to persist model probe status for '{}': {e}", m.id))?;

                // Write structured probe result when this legacy model has a normalized offering.
                write_probe_result(pool, &m.id, &probe, "catalog_access", &provider_type, &now)
                    .await?;

                results.push(ModelProbeResult {
                    model_db_id: m.id.clone(),
                    model_name: m.model_name.clone(),
                    display_name: m.display_name.clone(),
                    status: status.to_string(),
                    method: "list".to_string(),
                    latency_ms: None,
                });
            }
        } else {
            // Strategy B: 1-token probe per model
            for m in &group {
                let (probe, latency_ms) =
                    probe_one(&client, &provider_type, &endpoint_url, &m.model_name, &key).await;
                let status = crate::phase1_probe_classification::derive_selection_status(&probe);

                sqlx::query!(
                    "UPDATE models SET health_probe = ?, health_probed_at = ? WHERE id = ?",
                    status,
                    now,
                    m.id
                )
                .execute(pool)
                .await
                .map_err(|e| format!("Failed to persist model probe status for '{}': {e}", m.id))?;

                // Write structured probe result to 0300 schema table.
                write_probe_result(pool, &m.id, &probe, "liveness", &provider_type, &now).await?;

                results.push(ModelProbeResult {
                    model_db_id: m.id.clone(),
                    model_name: m.model_name.clone(),
                    display_name: m.display_name.clone(),
                    status: status.to_string(),
                    method: "probe".to_string(),
                    latency_ms: Some(latency_ms),
                });
            }
        }
    }

    Ok(results)
}

/// Write a structured ProbeResult to the normalized probe tables when this
/// legacy model has a backfilled offering alias.
async fn write_probe_result(
    pool: &sqlx::SqlitePool,
    model_id: &str,
    probe: &crate::phase1_probe_classification::ProbeResult,
    probe_type: &str,
    adapter: &str,
    now: &str,
) -> Result<bool, String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    let result_id = uuid::Uuid::new_v4().to_string();
    let normalized_target = sqlx::query_as::<_, (String, String)>(
        "SELECT mo.offering_id, mo.route_id
         FROM model_aliases ma
         JOIN model_offerings mo ON mo.offering_id = ma.offering_id
         WHERE ma.alias_value = ?
         ORDER BY CASE WHEN ma.alias_source = 'legacy_models_table' THEN 0 ELSE 1 END
         LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to resolve normalized probe target for '{model_id}': {e}"))?;

    let Some((offering_id, route_id)) = normalized_target else {
        return Ok(false);
    };

    // Create probe_run record
    sqlx::query(
        "INSERT INTO probe_runs
         (run_id, offering_id, route_id, probe_type, probe_adapter, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&run_id)
    .bind(&offering_id)
    .bind(&route_id)
    .bind(probe_type)
    .bind(adapter)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to insert normalized probe run for '{model_id}': {e}"))?;

    let result_json = serde_json::to_string(probe)
        .map_err(|e| format!("Failed to serialize probe result for '{model_id}': {e}"))?;
    let cred_status = format!("{:?}", probe.credential_status).to_lowercase();
    let catalog_status = format!("{:?}", probe.catalog_access_status).to_lowercase();
    let liveness_status = format!("{:?}", probe.liveness_status).to_lowercase();
    let offering_status = format!("{:?}", probe.offering_access_status).to_lowercase();
    let capability_status = format!("{:?}", probe.capability_verification_status).to_lowercase();

    sqlx::query(
        "INSERT INTO probe_results
         (result_id, run_id, credential_status, catalog_access_status, offering_access_status,
          liveness_status, capability_verification_status, http_status, provider_error_code,
          response_excerpt_hash, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&result_id)
    .bind(&run_id)
    .bind(&cred_status)
    .bind(&catalog_status)
    .bind(&offering_status)
    .bind(&liveness_status)
    .bind(&capability_status)
    .bind(probe.http_status.map(|s| s as i64))
    .bind(&probe.provider_error_code)
    .bind(&probe.response_excerpt_hash)
    .bind(&result_json)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to insert normalized probe result for '{model_id}': {e}"))?;

    Ok(true)
}
