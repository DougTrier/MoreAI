// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/openrouter.rs — OpenRouter Model Catalog Integration
//! ==============================================================
//! Fetches the public OpenRouter model catalog (no auth required for listing)
//! and stores it in the `openrouter_catalog` SQLite table. Provides commands
//! for the OpenRouter workspace: sync, list, add to registry, key management.
//!
//! OPENROUTER API
//!   GET https://openrouter.ai/api/v1/models  — returns all 200+ models with
//!   context length, modality (vision/text/video), pricing, and descriptions.
//!   No API key required for this endpoint.
//!
//! ADDING A MODEL TO REGISTRY
//!   OpenRouter is OpenAI-compatible, so models are added as `custom_openai`
//!   provider type pointing at `https://openrouter.ai/api/v1`.

use serde::{Deserialize, Serialize};
use crate::AppState;
use tauri::State;

// ── OR API response types ─────────────────────────────────────────────────────

#[derive(Deserialize)]
struct OrApiResponse {
    data: Vec<OrApiModel>,
}

#[derive(Deserialize)]
struct OrApiModel {
    id:             String,
    name:           String,
    description:    Option<String>,
    context_length: Option<i64>,
    architecture:   Option<OrArchitecture>,
    pricing:        Option<OrPricing>,
}

#[derive(Deserialize)]
struct OrArchitecture {
    modality: Option<String>,
}

#[derive(Deserialize)]
struct OrPricing {
    prompt:     Option<String>,
    completion: Option<String>,
}

// ── Row returned to the frontend ──────────────────────────────────────────────

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct OrModelRow {
    pub id:                 String,
    pub name:               String,
    pub description:        Option<String>,
    pub context_length:     Option<i64>,
    pub has_vision:         bool,
    pub has_video:          bool,
    pub pricing_prompt:     Option<String>,
    pub pricing_completion: Option<String>,
    pub provider:           Option<String>,
    pub last_synced_at:     String,
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Fetch the full OR model catalog and cache it in the DB.
/// The public endpoint requires no API key.
#[tauri::command]
pub async fn sync_openrouter_catalog(state: State<'_, AppState>) -> Result<usize, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp: OrApiResponse = client
        .get("https://openrouter.ai/api/v1/models")
        .header("User-Agent", "More-AI-by-Trier-OS/1.0")
        .send()
        .await
        .map_err(|e| format!("OpenRouter unreachable: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Parse error: {e}"))?;

    let pool = &*state.pool;
    let now  = chrono::Utc::now().to_rfc3339();
    let mut count = 0usize;

    for m in &resp.data {
        let modality   = m.architecture.as_ref().and_then(|a| a.modality.as_deref()).unwrap_or("");
        let has_vision = if modality.contains("image") { 1i64 } else { 0 };
        let has_video  = if modality.contains("video") { 1i64 } else { 0 };
        let provider   = m.id.split('/').next().map(|s| s.to_string());
        let p_prompt   = m.pricing.as_ref().and_then(|p| p.prompt.clone());
        let p_compl    = m.pricing.as_ref().and_then(|p| p.completion.clone());

        sqlx::query!(
            r#"INSERT INTO openrouter_catalog
               (id, name, description, context_length, has_vision, has_video,
                pricing_prompt, pricing_completion, provider, last_synced_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 description = excluded.description,
                 context_length = excluded.context_length,
                 has_vision = excluded.has_vision,
                 has_video = excluded.has_video,
                 pricing_prompt = excluded.pricing_prompt,
                 pricing_completion = excluded.pricing_completion,
                 provider = excluded.provider,
                 last_synced_at = excluded.last_synced_at"#,
            m.id, m.name, m.description, m.context_length,
            has_vision, has_video, p_prompt, p_compl, provider, now
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB insert error: {e}"))?;

        count += 1;
    }

    Ok(count)
}

/// Return catalog rows, optionally filtered by search text.
#[tauri::command]
pub async fn get_openrouter_catalog(
    state:  State<'_, AppState>,
    search: Option<String>,
) -> Result<Vec<OrModelRow>, String> {
    let pool   = &*state.pool;
    let pat    = format!("%{}%", search.as_deref().unwrap_or("").to_lowercase());

    let rows = sqlx::query_as!(
        OrModelRow,
        r#"SELECT
             id as "id!",
             name as "name!",
             description, context_length,
             has_vision as "has_vision!: bool",
             has_video  as "has_video!: bool",
             pricing_prompt, pricing_completion, provider,
             last_synced_at as "last_synced_at!"
           FROM openrouter_catalog
           WHERE lower(name) LIKE ? OR lower(id) LIKE ? OR lower(COALESCE(provider,'')) LIKE ?
           ORDER BY provider, name
           LIMIT 500"#,
        pat, pat, pat
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows)
}

/// Count of models currently in the catalog cache.
#[tauri::command]
pub async fn get_openrouter_catalog_count(state: State<'_, AppState>) -> Result<i64, String> {
    let pool = &*state.pool;
    let row  = sqlx::query!("SELECT COUNT(*) as n FROM openrouter_catalog")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(row.n)
}

/// Add an OpenRouter model to the user's local model registry.
/// Uses `custom_openai` provider type — OR is OpenAI-API-compatible.
/// Looks up real pricing + context from the catalog so IDE/Chat show accurate data.
#[tauri::command]
pub async fn add_openrouter_model(
    state:        State<'_, AppState>,
    model_id:     String,   // e.g. "anthropic/claude-opus-4"
    display_name: String,   // e.g. "Claude Opus 4 (OpenRouter)"
) -> Result<(), String> {
    let pool     = &*state.pool;
    let endpoint = "https://openrouter.ai/api/v1".to_string();
    let id       = uuid::Uuid::new_v4().to_string();
    let now      = chrono::Utc::now().to_rfc3339();

    // Pull pricing + context from catalog (populated by sync_openrouter_catalog).
    let catalog = sqlx::query!(
        "SELECT pricing_prompt, context_length FROM openrouter_catalog WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let (cost_tier, max_context_tokens): (String, Option<i64>) = if let Some(row) = catalog {
        let tier = row.pricing_prompt
            .as_deref()
            .and_then(|p| p.parse::<f64>().ok())
            .map(|price| {
                // Thresholds are per-token (OR pricing unit).
                // free=0  cheap<$1/1M  mid<$5/1M  premium≥$5/1M
                if price == 0.0       { "free"    }
                else if price < 1e-6  { "cheap"   }
                else if price < 5e-6  { "mid"     }
                else                  { "premium" }
            })
            .unwrap_or("paid");
        (tier.to_string(), row.context_length)
    } else {
        ("paid".to_string(), None)
    };

    sqlx::query!(
        r#"INSERT OR IGNORE INTO models
           (id, display_name, provider_type, source_class, endpoint_url,
            api_key_ref, model_name, enabled, supports_streaming,
            cost_tier, max_context_tokens, shareable, created_at, updated_at)
           VALUES (?, ?, 'custom_openai', 'online_api', ?, 'openrouter_api_key', ?, 1, 1, ?, ?, 0, ?, ?)"#,
        id, display_name, endpoint, model_id, cost_tier, max_context_tokens, now, now
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Remove an OpenRouter model from the registry by model_name.
#[tauri::command]
pub async fn remove_openrouter_model(
    state:    State<'_, AppState>,
    model_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "DELETE FROM models WHERE model_name = ? AND api_key_ref IN ('openrouter_key','openrouter_api_key')",
        model_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// IDs of OR models the user has already added to their registry.
#[tauri::command]
pub async fn get_added_openrouter_models(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT model_name FROM models WHERE api_key_ref IN ('openrouter_key','openrouter_api_key')"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(rows.into_iter().map(|r| r.model_name).collect())
}

/// Save the user's OpenRouter API key to the key store.
#[tauri::command]
pub async fn save_openrouter_key(_state: State<'_, AppState>, key: String) -> Result<(), String> {
    crate::key_store::store_key("openrouter_api_key", &key).await
}

/// Return a masked hint for the stored OR key, or None if not set.
#[tauri::command]
pub async fn get_openrouter_key_hint(_state: State<'_, AppState>) -> Result<Option<String>, String> {
    match crate::key_store::retrieve_key("openrouter_api_key").await {
        Ok(k) if !k.is_empty() => Ok(Some(crate::key_store::key_hint(&k))),
        _ => Ok(None),
    }
}

/// Clear the stored OR API key.
#[tauri::command]
pub async fn clear_openrouter_key(_state: State<'_, AppState>) -> Result<(), String> {
    crate::key_store::delete_key("openrouter_api_key").await
}

/// Test that a model's stored API key actually works by sending a minimal chat request.
/// Returns Ok("ok") on success, Err with a human-readable message on failure.
#[tauri::command]
pub async fn test_model_key(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT endpoint_url, model_name, api_key_ref, provider_type FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "Model not found".to_string())?;

    let key_ref = if !row.api_key_ref.is_empty() { &row.api_key_ref } else { &model_id };
    let api_key = crate::key_store::retrieve_key(key_ref).await.unwrap_or_default();
    if api_key.is_empty() {
        return Err("No API key stored for this model. Add a key in Settings → Services.".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    let base = row.endpoint_url.trim_end_matches('/');
    let provider = row.provider_type.as_str();

    let resp = if provider == "anthropic" {
        // Anthropic uses /v1/messages with x-api-key header
        let body = serde_json::json!({
            "model": row.model_name,
            "messages": [{ "role": "user", "content": "hi" }],
            "max_tokens": 1
        });
        client
            .post(format!("{base}/v1/messages"))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?
    } else if provider == "google" {
        // Google Gemini uses query-param key.
        // model_name may already include "models/" prefix (e.g. "models/gemini-2.0-flash"),
        // so normalise to always have it once before appending :generateContent.
        let model_path = if row.model_name.starts_with("models/") {
            row.model_name.clone()
        } else {
            format!("models/{}", row.model_name)
        };
        let body = serde_json::json!({
            "contents": [{ "parts": [{ "text": "hi" }] }]
        });
        client
            .post(format!("{base}/v1beta/{model_path}:generateContent?key={api_key}"))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?
    } else {
        // OpenAI-compatible (OpenRouter, DeepSeek, xAI, Groq, etc.)
        let body = serde_json::json!({
            "model": row.model_name,
            "messages": [{ "role": "user", "content": "hi" }],
            "max_tokens": 1
        });
        client
            .post(format!("{base}/chat/completions"))
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .header("HTTP-Referer", "https://more-ai.trier.os")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?
    };

    let status = resp.status();
    if status.is_success() || status.as_u16() == 400 {
        // 400 means endpoint received the request but rejected params — key is valid
        Ok("ok".to_string())
    } else {
        let text = resp.text().await.unwrap_or_default();
        Err(format!("HTTP {status}: {text}"))
    }
}
