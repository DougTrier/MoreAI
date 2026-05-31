// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! model_completion.rs — Shared non-streaming single-turn model completion
//!
//! Phase 7.1: one internal request structure and one provider dispatch path
//! usable by Agent Builder routing, marketing workers, and any other feature
//! that needs a complete (non-streaming) LLM response.
//!
//! Provider routing: Anthropic messages API → /v1/messages
//!                   All others → OpenAI-compatible /v1/chat/completions

use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::time::Instant;

/// The unified completion request.
#[derive(Debug, Clone)]
pub struct CompletionRequest {
    pub model_id: String, // UUID from the models table
    pub system: String,
    pub user: String,
    pub max_tokens: Option<u32>,
}

/// The unified completion response with real token and cost evidence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompletionResult {
    pub text: String,
    pub input_tokens: u32,
    pub output_tokens: u32,
    /// Cost in USD computed from token counts and catalog pricing.
    /// 0.0 for local/free models.
    pub cost_usd: f64,
    pub latency_ms: u64,
    pub provider_type: String,
    pub model_name: String,
}

/// Run a single-turn completion through the correct provider adapter.
/// If an offering_id exists in model_offerings (Phase 6 gateway schema), routes
/// through ModelExecutionGateway. Falls back to legacy models table path otherwise.
pub async fn complete(
    pool: &sqlx::SqlitePool,
    req: CompletionRequest,
) -> Result<CompletionResult, String> {
    // ── Gateway path: check if this model_id has a corresponding offering_id ──
    let offering_id: Option<String> =
        sqlx::query_scalar("SELECT offering_id FROM model_aliases WHERE alias_value = ? LIMIT 1")
            .bind(&req.model_id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

    if let Some(oid) = offering_id {
        let messages = vec![crate::phase6_execution_gateway::Message {
            role: "user".to_string(),
            content: vec![crate::phase6_execution_gateway::ContentBlock::Text {
                text: req.user.clone(),
            }],
        }];
        let gateway_req = crate::phase6_execution_gateway::ExecutionRequest {
            offering_id: oid,
            operation_kind: crate::phase6_execution_gateway::OperationKind::ChatCompletion,
            messages,
            requested_capabilities: vec![],
            system_prompt: if req.system.is_empty() {
                None
            } else {
                Some(req.system.clone())
            },
            max_tokens: req.max_tokens,
            temperature: None,
            timeout_secs: 120,
            cancellation_token: None,
            trace_id: uuid::Uuid::new_v4().to_string(),
            tools: None,
            response_format: None,
        };
        // Gateway is attempted for this model — fail closed on error.
        // Do NOT silently fall through to legacy: if the gateway found an offering
        // but failed (bad key, disabled route, adapter error), the legacy path
        // would hit the same root cause and mislead the caller.
        return match crate::phase6_execution_gateway::ModelExecutionGateway::execute(
            pool,
            &gateway_req,
        )
        .await
        {
            Ok(resp) => {
                let text = resp
                    .content
                    .iter()
                    .filter_map(|b| {
                        if let crate::phase6_execution_gateway::ContentBlock::Text { text } = b {
                            Some(text.clone())
                        } else {
                            None
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("");
                Ok(CompletionResult {
                    text,
                    input_tokens: resp.usage.input_tokens as u32,
                    output_tokens: resp.usage.output_tokens as u32,
                    cost_usd: resp.cost_usd,
                    latency_ms: resp.latency_ms,
                    provider_type: resp.adapter_used,
                    model_name: resp.model,
                })
            }
            Err(e) => Err(format!(
                "Gateway execution failed for offering: {:?}",
                e.message
            )),
        };
    }

    // ── Legacy path: model not yet in normalized catalog ──────────────────
    // Allowed during the catalog backfill transition. Once all models are
    // imported into model_offerings via 0305_backfill_normalized_catalog.sql,
    // this path becomes unreachable and can be removed.
    eprintln!(
        "[model_completion] Model '{}' not in normalized catalog — using legacy path (transition)",
        req.model_id
    );
    let row = sqlx::query(
        "SELECT provider_type, endpoint_url, api_key_ref, model_name
         FROM models WHERE id = ? AND enabled = 1",
    )
    .bind(&req.model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{}' not found or disabled", req.model_id))?;

    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let endpoint_url: String = row.try_get("endpoint_url").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();

    // ── 2. Resolve API key ──────────────────────────────────────────────────
    let api_key = if api_key_ref.is_empty() {
        String::new()
    } else {
        crate::key_store::retrieve_key(&api_key_ref)
            .await
            .unwrap_or_default()
    };

    // Local models need no key; cloud models without a key fail closed.
    let is_local = matches!(
        provider_type.as_str(),
        "ollama" | "llama_cpp" | "lm_studio" | "vllm" | "bitnet" | "bridge"
    );
    if !is_local && api_key.is_empty() {
        return Err(format!(
            "unavailable: no API key for provider '{provider_type}'. \
             Add a key in Settings → Services."
        ));
    }

    // ── 3. Build base URL ───────────────────────────────────────────────────
    let base = if !endpoint_url.is_empty() {
        endpoint_url.trim_end_matches('/').to_string()
    } else {
        default_base_url(&provider_type)
    };

    // ── 4. Dispatch ─────────────────────────────────────────────────────────
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let max_tokens = req.max_tokens.unwrap_or(2048);
    let t0 = Instant::now();

    let (text, input_tokens, output_tokens) = if provider_type == "anthropic" {
        dispatch_anthropic(
            &client,
            &base,
            &api_key,
            &model_name,
            &req.system,
            &req.user,
            max_tokens,
        )
        .await?
    } else {
        dispatch_openai_compat(
            &client,
            &base,
            &api_key,
            &model_name,
            &req.system,
            &req.user,
            max_tokens,
        )
        .await?
    };

    let latency_ms = t0.elapsed().as_millis() as u64;

    // ── 5. Estimate cost from catalog pricing ───────────────────────────────
    let cost_usd = estimate_cost(pool, &req.model_id, input_tokens, output_tokens).await;

    Ok(CompletionResult {
        text,
        input_tokens,
        output_tokens,
        cost_usd,
        latency_ms,
        provider_type,
        model_name,
    })
}

// ── Provider dispatch ─────────────────────────────────────────────────────

async fn dispatch_anthropic(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
    model_name: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<(String, u32, u32), String> {
    let url = format!("{}/v1/messages", base.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": model_name,
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{ "role": "user", "content": user }],
    });

    let resp = client
        .post(&url)
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Anthropic HTTP {status}: {body}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = json["content"][0]["text"]
        .as_str()
        .ok_or_else(|| format!("Unexpected Anthropic response: {json}"))?
        .to_string();

    let input_tokens = json["usage"]["input_tokens"].as_u64().unwrap_or(0) as u32;
    let output_tokens = json["usage"]["output_tokens"].as_u64().unwrap_or(0) as u32;

    Ok((text, input_tokens, output_tokens))
}

async fn dispatch_openai_compat(
    client: &reqwest::Client,
    base: &str,
    api_key: &str,
    model_name: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<(String, u32, u32), String> {
    let b = base.trim_end_matches('/');
    let url = if b.ends_with("/chat/completions") {
        b.to_string()
    } else if b.ends_with("/v1") || b.contains("/v1/") {
        format!("{b}/chat/completions")
    } else {
        format!("{b}/v1/chat/completions")
    };

    let body = serde_json::json!({
        "model": model_name,
        "max_tokens": max_tokens,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user   },
        ],
    });

    let mut req_builder = client.post(&url).json(&body);
    if !api_key.is_empty() {
        req_builder = req_builder.bearer_auth(api_key);
    }

    let resp = req_builder
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {status}: {body}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = json["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| format!("Unexpected response shape: {json}"))?
        .to_string();

    let input_tokens = json["usage"]["prompt_tokens"].as_u64().unwrap_or(0) as u32;
    let output_tokens = json["usage"]["completion_tokens"].as_u64().unwrap_or(0) as u32;

    Ok((text, input_tokens, output_tokens))
}

// ── Helpers ────────────────────────────────────────────────────────────────

fn default_base_url(provider_type: &str) -> String {
    match provider_type {
        "anthropic" => "https://api.anthropic.com".to_string(),
        "openai" => "https://api.openai.com".to_string(),
        "openrouter" => "https://openrouter.ai/api".to_string(),
        "groq" => "https://api.groq.com/openai".to_string(),
        "deepseek" => "https://api.deepseek.com".to_string(),
        "together" => "https://api.together.xyz".to_string(),
        "mistral" => "https://api.mistral.ai".to_string(),
        "xai" => "https://api.x.ai".to_string(),
        "google" => "https://generativelanguage.googleapis.com".to_string(),
        _ => "http://localhost:11434".to_string(), // local fallback
    }
}

/// Estimate cost from the api_catalog or model_price_facts tables.
/// Returns 0.0 when no pricing data is found (local/free models).
async fn estimate_cost(
    pool: &sqlx::SqlitePool,
    model_id: &str,
    input_tokens: u32,
    output_tokens: u32,
) -> f64 {
    // Try api_catalog first (legacy catalog).
    let catalog: Option<(f64, f64)> = sqlx::query(
        "SELECT input_cost_per_1k_tokens, output_cost_per_1k_tokens
         FROM api_catalog WHERE id = ? LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .and_then(|row| {
        let i: f64 = row.try_get("input_cost_per_1k_tokens").ok()?;
        let o: f64 = row.try_get("output_cost_per_1k_tokens").ok()?;
        Some((i, o))
    });

    if let Some((input_rate, output_rate)) = catalog {
        let cost = (input_tokens as f64 / 1000.0) * input_rate
            + (output_tokens as f64 / 1000.0) * output_rate;
        return cost;
    }

    0.0 // free / local / unknown pricing
}
