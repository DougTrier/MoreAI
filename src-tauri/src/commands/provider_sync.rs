// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/provider_sync.rs — Live Provider Model Sync
//! =====================================================
//! Fetches the full model list from each configured provider's API,
//! upserts into the models table, and reports live / dead status.
//!
//! Supported providers and their models endpoints:
//!   openai   → GET https://api.openai.com/v1/models            (Bearer auth)
//!   deepseek → GET https://api.deepseek.com/v1/models          (Bearer auth)
//!   xai      → GET https://api.x.ai/v1/models                  (Bearer auth)
//!   groq     → GET https://api.groq.com/openai/v1/models       (Bearer auth)
//!   mistral  → GET https://api.mistral.ai/v1/models            (Bearer auth)
//!   google   → GET https://generativelanguage.googleapis.com/v1beta/openai/models (Bearer auth)
//!   anthropic → curated list (no public models endpoint)

use serde::{Deserialize, Serialize};
use tauri::State;
use crate::AppState;
use crate::key_store;

// ── Provider endpoint registry ────────────────────────────────────────────────

struct ProviderMeta {
    provider_type: &'static str,
    models_url:    &'static str,
    base_url:      &'static str,   // stored as endpoint_url in models table
}

const PROVIDERS: &[ProviderMeta] = &[
    ProviderMeta {
        provider_type: "openai",
        models_url:    "https://api.openai.com/v1/models",
        base_url:      "https://api.openai.com/v1",
    },
    ProviderMeta {
        provider_type: "deepseek",
        models_url:    "https://api.deepseek.com/v1/models",
        base_url:      "https://api.deepseek.com/v1",
    },
    ProviderMeta {
        provider_type: "xai",
        models_url:    "https://api.x.ai/v1/models",
        base_url:      "https://api.x.ai/v1",
    },
    ProviderMeta {
        provider_type: "groq",
        models_url:    "https://api.groq.com/openai/v1/models",
        base_url:      "https://api.groq.com/openai/v1",
    },
    ProviderMeta {
        provider_type: "mistral",
        models_url:    "https://api.mistral.ai/v1/models",
        base_url:      "https://api.mistral.ai/v1",
    },
    ProviderMeta {
        provider_type: "google",
        // Google's OpenAI-compatible endpoint accepts Bearer auth
        models_url:    "https://generativelanguage.googleapis.com/v1beta/openai/models",
        base_url:      "https://generativelanguage.googleapis.com/v1beta/openai",
    },
];

// ── API response types ────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct OaiModelsResponse {
    data: Vec<OaiModel>,
}

#[derive(Deserialize)]
struct OaiModel {
    id: String,
}

// ── Public return types ───────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct ProviderSyncResult {
    pub provider_type: String,
    pub display_name:  String,
    pub status:        String,     // "ok" | "no_key" | "error"
    pub error:         Option<String>,
    pub models_found:  usize,
    pub models_added:  usize,
}

#[derive(Serialize, Clone)]
pub struct ProviderKeyHint {
    pub provider_type: String,
    pub display_name:  String,
    pub hint:          Option<String>,  // last 4 chars or None if not set
}

// ── Core sync logic ───────────────────────────────────────────────────────────

async fn sync_one(
    meta: &ProviderMeta,
    key: &str,
    pool: &sqlx::SqlitePool,
) -> Result<(usize, usize), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    let resp = client
        .get(meta.models_url)
        .header("Authorization", format!("Bearer {key}"))
        .header("User-Agent", "More-AI-by-Trier-OS/1.0")
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {status}: {}", &body[..body.len().min(200)]));
    }

    let oai_models = resp.json::<OaiModelsResponse>()
        .await
        .map_err(|e| format!("Parse error: {e}"))?
        .data;

    let found = oai_models.len();
    let now   = chrono::Utc::now().to_rfc3339();
    let stable_key_ref = format!("direct_key_{}", meta.provider_type);
    let mut added = 0usize;

    // Enrich display name and cost_tier from api_catalog where available
    for m in &oai_models {
        let model_id_str = &m.id;
        let provider_str = meta.provider_type;

        // Skip internal / non-chat models
        if is_internal_model(model_id_str, meta.provider_type) {
            continue;
        }

        // Look up catalog enrichment
        let catalog_row = sqlx::query(
            "SELECT display_name, cost_tier, input_cost_per_mtok, output_cost_per_mtok,
                    max_context_tokens, supports_vision
             FROM api_catalog
             WHERE provider_type = ? AND model_name = ? AND active = 1
             LIMIT 1",
        )
        .bind(provider_str)
        .bind(model_id_str)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

        let (disp, cost_tier, input_cost, output_cost, ctx_tokens, has_vision) =
            if let Some(row) = catalog_row {
                use sqlx::Row;
                (
                    row.try_get::<String, _>("display_name").unwrap_or_else(|_| prettify_id(model_id_str)),
                    row.try_get::<String, _>("cost_tier").unwrap_or_else(|_| "mid".to_string()),
                    row.try_get::<Option<f64>, _>("input_cost_per_mtok").ok().flatten(),
                    row.try_get::<Option<f64>, _>("output_cost_per_mtok").ok().flatten(),
                    row.try_get::<Option<i64>, _>("max_context_tokens").ok().flatten(),
                    row.try_get::<i64, _>("supports_vision").unwrap_or(0),
                )
            } else {
                (prettify_id(model_id_str), guess_cost_tier(model_id_str), None, None, None, 0i64)
            };

        // Check if already exists
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models WHERE provider_type = ? AND model_name = ?",
        )
        .bind(provider_str)
        .bind(model_id_str)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists > 0 {
            // Don't touch health_status here — smoke-test results must survive provider sync.
            continue;
        }

        let new_id = uuid::Uuid::new_v4().to_string();
        let res = sqlx::query(
            "INSERT OR IGNORE INTO models
               (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                model_name, enabled, supports_streaming, cert_fingerprint,
                cost_tier, shareable, max_context_tokens, supports_vision,
                input_cost_per_mtok, output_cost_per_mtok,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, 'online_api', ?, ?, 1, 1, '', ?, 0, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&new_id)
        .bind(&disp)
        .bind(provider_str)
        .bind(meta.base_url)
        .bind(&stable_key_ref)
        .bind(model_id_str)
        .bind(&cost_tier)
        .bind(ctx_tokens)
        .bind(has_vision)
        .bind(input_cost)
        .bind(output_cost)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await;

        if res.map(|r| r.rows_affected()).unwrap_or(0) > 0 {
            added += 1;
        }
    }

    Ok((found, added))
}

/// Skip non-chat / internal model IDs that are not useful in chat.
fn is_internal_model(id: &str, provider: &str) -> bool {
    let lc = id.to_lowercase();
    if provider == "openai" {
        // Skip embeddings, TTS, Whisper, DALL-E, moderation, fine-tune bases
        return lc.contains("embed")
            || lc.contains("whisper")
            || lc.contains("dall-e")
            || lc.contains("tts")
            || lc.contains("moderat")
            || lc.starts_with("ft:")
            || lc.starts_with("babbage")
            || lc.starts_with("davinci")
            || lc.starts_with("curie")
            || lc.starts_with("ada");
    }
    if provider == "google" {
        return lc.contains("embed")
            || lc.contains("aqa")
            || lc.contains("vision"); // old vision-only deprecated models
    }
    false
}

/// Turn "gpt-4o-mini-2024-07-18" → "GPT-4o Mini 2024-07-18"
fn prettify_id(id: &str) -> String {
    // Remove provider prefix like "anthropic/" or "openai/"
    let base = id.split('/').last().unwrap_or(id);
    base.split(['-', '_', ':'])
        .map(|part| {
            let mut c = part.chars();
            match c.next() {
                None => String::new(),
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Best-effort cost tier guess from model ID keywords.
fn guess_cost_tier(id: &str) -> String {
    let lc = id.to_lowercase();
    if lc.contains("free") { return "free".to_string(); }
    if lc.contains("nano") || lc.contains("mini") || lc.contains("haiku") || lc.contains("flash") {
        return "cheap".to_string();
    }
    if lc.contains("opus") || lc.contains("o1") || lc.contains("o3")
        || lc.contains("large") || lc.contains("ultra")
    {
        return "premium".to_string();
    }
    "mid".to_string()
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Sync the full model list for a single provider.
/// Returns number of (models_found, models_added).
#[tauri::command]
pub async fn sync_provider_models(
    state: State<'_, AppState>,
    provider_type: String,
) -> Result<ProviderSyncResult, String> {
    let meta = PROVIDERS.iter().find(|p| p.provider_type == provider_type)
        .ok_or_else(|| format!("Unknown provider: {provider_type}"))?;

    let display_name = match provider_type.as_str() {
        "openai"   => "OpenAI",
        "deepseek" => "DeepSeek",
        "xai"      => "xAI (Grok)",
        "groq"     => "Groq",
        "mistral"  => "Mistral",
        "google"   => "Google (Gemini)",
        _          => &provider_type,
    }.to_string();

    let stable_key_ref = format!("direct_key_{}", provider_type);
    let key = key_store::retrieve_key(&stable_key_ref).await.unwrap_or_default();

    if key.is_empty() {
        return Ok(ProviderSyncResult {
            provider_type, display_name,
            status: "no_key".to_string(), error: None,
            models_found: 0, models_added: 0,
        });
    }

    match sync_one(meta, &key, &*state.pool).await {
        Ok((found, added)) => Ok(ProviderSyncResult {
            provider_type, display_name,
            status: "ok".to_string(), error: None,
            models_found: found, models_added: added,
        }),
        Err(e) => Ok(ProviderSyncResult {
            provider_type, display_name,
            status: "error".to_string(), error: Some(e),
            models_found: 0, models_added: 0,
        }),
    }
}

/// Sync all providers that have a configured API key.
/// Returns one result per provider attempted.
#[tauri::command]
pub async fn sync_all_provider_models(
    state: State<'_, AppState>,
) -> Result<Vec<ProviderSyncResult>, String> {
    let mut results = Vec::new();

    for meta in PROVIDERS {
        let stable_key_ref = format!("direct_key_{}", meta.provider_type);
        let key = key_store::retrieve_key(&stable_key_ref).await.unwrap_or_default();
        if key.is_empty() {
            continue; // Skip providers with no key — don't include in results
        }

        let display_name = match meta.provider_type {
            "openai"   => "OpenAI",
            "deepseek" => "DeepSeek",
            "xai"      => "xAI (Grok)",
            "groq"     => "Groq",
            "mistral"  => "Mistral",
            "google"   => "Google (Gemini)",
            _          => meta.provider_type,
        }.to_string();

        let result = match sync_one(meta, &key, &*state.pool).await {
            Ok((found, added)) => ProviderSyncResult {
                provider_type: meta.provider_type.to_string(),
                display_name,
                status: "ok".to_string(), error: None,
                models_found: found, models_added: added,
            },
            Err(e) => ProviderSyncResult {
                provider_type: meta.provider_type.to_string(),
                display_name,
                status: "error".to_string(), error: Some(e),
                models_found: 0, models_added: 0,
            },
        };
        results.push(result);
    }

    // Also handle Anthropic: use curated list since they have no models endpoint
    let anthropic_key = key_store::retrieve_key("direct_key_anthropic").await.unwrap_or_default();
    if !anthropic_key.is_empty() {
        let res = sync_anthropic_curated(&*state.pool).await;
        results.push(res);
    }

    Ok(results)
}

/// Anthropic has no public models list API — use the curated catalog entries.
async fn sync_anthropic_curated(pool: &sqlx::SqlitePool) -> ProviderSyncResult {
    let entries = crate::api_catalog::catalog_entries_for("anthropic");
    let now = chrono::Utc::now().to_rfc3339();
    let stable_key_ref = "direct_key_anthropic";
    let base_url = "https://api.anthropic.com/v1";
    let mut added = 0usize;

    for (model_name, display_name, cost_tier, ctx) in &entries {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models WHERE provider_type = 'anthropic' AND model_name = ?",
        )
        .bind(model_name)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists > 0 { continue; }

        let new_id = uuid::Uuid::new_v4().to_string();
        let res = sqlx::query(
            "INSERT OR IGNORE INTO models
               (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                model_name, enabled, supports_streaming, cert_fingerprint,
                cost_tier, shareable, max_context_tokens, created_at, updated_at)
             VALUES (?, ?, 'anthropic', ?, 'online_api', ?, ?, 1, 1, '', ?, 0, ?, ?, ?)",
        )
        .bind(&new_id)
        .bind(display_name)
        .bind(base_url)
        .bind(stable_key_ref)
        .bind(model_name)
        .bind(cost_tier)
        .bind(ctx)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await;

        if res.map(|r| r.rows_affected()).unwrap_or(0) > 0 {
            added += 1;
        }
    }

    ProviderSyncResult {
        provider_type: "anthropic".to_string(),
        display_name: "Anthropic (Claude)".to_string(),
        status: "ok".to_string(), error: None,
        models_found: entries.len(),
        models_added: added,
    }
}

// ── Provider key management ───────────────────────────────────────────────────

/// Display names for the known direct-API providers.
fn provider_display_name(pt: &str) -> &'static str {
    match pt {
        "anthropic" => "Anthropic (Claude)",
        "openai"    => "OpenAI",
        "google"    => "Google (Gemini)",
        "deepseek"  => "DeepSeek",
        "xai"       => "xAI (Grok)",
        "groq"      => "Groq",
        "mistral"   => "Mistral",
        _           => "Unknown",
    }
}

const CATALOG_PROVIDERS: &[&str] = &[
    "anthropic", "openai", "google", "deepseek", "xai", "groq", "mistral",
];

/// Save a direct provider API key using the stable `direct_key_{provider}` ref.
/// Immediately materializes catalog models for that provider so they appear in
/// the swarm builder on the next run — no model-by-model adding required.
#[tauri::command]
pub async fn save_direct_provider_key(
    state: State<'_, AppState>,
    provider_type: String,
    key: String,
) -> Result<(), String> {
    if !CATALOG_PROVIDERS.contains(&provider_type.as_str()) {
        return Err(format!("Unknown provider: {provider_type}"));
    }
    let stable_ref = format!("direct_key_{}", provider_type);
    key_store::store_key(&stable_ref, &key).await
        .map_err(|e| format!("Failed to store key: {e}"))?;

    // Immediately populate catalog models so swarm builder finds them
    crate::api_catalog::ensure_catalog_models_for_provider(&provider_type, &*state.pool).await;

    Ok(())
}

/// Clear a direct provider API key and disable the provider's catalog models.
#[tauri::command]
pub async fn clear_direct_provider_key(
    state: State<'_, AppState>,
    provider_type: String,
) -> Result<(), String> {
    let stable_ref = format!("direct_key_{}", provider_type);
    key_store::delete_key(&stable_ref).await
        .map_err(|e| format!("Failed to delete key: {e}"))?;

    // Disable catalog models for this provider so they don't appear as selectable
    let _ = sqlx::query(
        "UPDATE models SET enabled = 0
         WHERE provider_type = ? AND api_key_ref = ?",
    )
    .bind(&provider_type)
    .bind(&stable_ref)
    .execute(&*state.pool)
    .await;

    Ok(())
}

/// Return masked key hints for all configured direct provider keys.
#[tauri::command]
pub async fn get_provider_key_hints(
    _state: State<'_, AppState>,
) -> Result<Vec<ProviderKeyHint>, String> {
    let mut hints = Vec::new();
    for &pt in CATALOG_PROVIDERS {
        let stable_ref = format!("direct_key_{}", pt);
        let key = key_store::retrieve_key(&stable_ref).await.unwrap_or_default();
        let hint = if key.is_empty() {
            None
        } else {
            Some(key_store::key_hint(&key))
        };
        hints.push(ProviderKeyHint {
            provider_type: pt.to_string(),
            display_name: provider_display_name(pt).to_string(),
            hint,
        });
    }
    Ok(hints)
}
