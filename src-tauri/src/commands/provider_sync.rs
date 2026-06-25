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

use crate::key_store;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::{Emitter, State};

// ── Provider endpoint registry ────────────────────────────────────────────────

struct ProviderMeta {
    provider_type: &'static str,
    models_url: &'static str,
    base_url: &'static str, // stored as endpoint_url in models table
}

const PROVIDERS: &[ProviderMeta] = &[
    ProviderMeta {
        provider_type: "openai",
        models_url: "https://api.openai.com/v1/models",
        base_url: "https://api.openai.com/v1",
    },
    ProviderMeta {
        provider_type: "deepseek",
        models_url: "https://api.deepseek.com/v1/models",
        base_url: "https://api.deepseek.com/v1",
    },
    ProviderMeta {
        provider_type: "xai",
        models_url: "https://api.x.ai/v1/models",
        base_url: "https://api.x.ai/v1",
    },
    ProviderMeta {
        provider_type: "groq",
        models_url: "https://api.groq.com/openai/v1/models",
        base_url: "https://api.groq.com/openai/v1",
    },
    ProviderMeta {
        provider_type: "mistral",
        models_url: "https://api.mistral.ai/v1/models",
        base_url: "https://api.mistral.ai/v1",
    },
    ProviderMeta {
        provider_type: "google",
        // Google's OpenAI-compatible endpoint accepts Bearer auth
        models_url: "https://generativelanguage.googleapis.com/v1beta/openai/models",
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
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
    pub display_name: String,
    pub status: String, // "ok" | "no_key" | "error"
    pub error: Option<String>,
    pub models_found: usize,
    pub models_added: usize,
}

#[derive(Serialize, Clone)]
pub struct ProviderKeyHint {
    pub provider_type: String,
    pub display_name: String,
    pub hint: Option<String>, // last 4 chars or None if not set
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

    let oai_models = resp
        .json::<OaiModelsResponse>()
        .await
        .map_err(|e| format!("Parse error: {e}"))?
        .data;

    let found = oai_models.len();
    let now = chrono::Utc::now().to_rfc3339();
    let stable_key_ref = format!("direct_key_{}", meta.provider_type);
    let mut added = 0usize;
    let mut returned_model_ids: HashSet<String> = HashSet::new();
    for m in &oai_models {
        if is_internal_model(&m.id, meta.provider_type) {
            continue;
        }
        returned_model_ids.insert(m.id.clone());
        if let Some(stripped) = m.id.strip_prefix("models/") {
            returned_model_ids.insert(stripped.to_string());
        }
    }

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

        let has_catalog_row = catalog_row.is_some();
        let (disp, cost_tier, input_cost, output_cost, ctx_tokens, has_vision) =
            if let Some(row) = catalog_row {
                use sqlx::Row;
                (
                    row.try_get::<String, _>("display_name")
                        .unwrap_or_else(|_| prettify_id(model_id_str)),
                    row.try_get::<String, _>("cost_tier")
                        .unwrap_or_else(|_| "mid".to_string()),
                    row.try_get::<Option<f64>, _>("input_cost_per_mtok")
                        .ok()
                        .flatten(),
                    row.try_get::<Option<f64>, _>("output_cost_per_mtok")
                        .ok()
                        .flatten(),
                    row.try_get::<Option<i64>, _>("max_context_tokens")
                        .ok()
                        .flatten(),
                    row.try_get::<i64, _>("supports_vision").unwrap_or(0),
                )
            } else {
                (
                    prettify_id(model_id_str),
                    guess_cost_tier(model_id_str),
                    None,
                    None,
                    None,
                    0i64,
                )
            };
        let has_price = input_cost.is_some() || output_cost.is_some();
        let pricing_source_kind = if has_catalog_row && has_price {
            "curated_official_docs"
        } else {
            "unknown"
        };
        let provider_pricing_url = crate::commands::models::provider_pricing_url(provider_str);
        let pricing_source_url = if has_catalog_row && has_price {
            Some(provider_pricing_url)
        } else {
            None
        };
        let pricing_observed_at = if has_catalog_row && has_price {
            Some(now.as_str())
        } else {
            None
        };
        let pricing_confidence = if has_catalog_row && has_price {
            "reviewed"
        } else {
            "unknown"
        };
        let pricing_note = if has_catalog_row && has_price {
            "Curated from official provider pricing docs."
        } else {
            "Provider model-list API did not include pricing; no verified catalog price for this exact model id."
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
            // Refresh metadata/pricing on existing rows. Provider model-list APIs
            // generally do not include pricing, so rows not present in api_catalog
            // must show unknown prices instead of retaining stale guesses.
            let _ = sqlx::query(
                "UPDATE models SET
                    display_name = ?,
                    endpoint_url = ?,
                    api_key_ref = ?,
                    cost_tier = ?,
                    input_cost_per_mtok = ?,
                    output_cost_per_mtok = ?,
                    max_context_tokens = COALESCE(?, max_context_tokens),
                    supports_vision = CASE WHEN ? = 1 THEN ? ELSE supports_vision END,
                    availability_status = 'available',
                    deprecated_at = NULL,
                    deprecated_reason = NULL,
                    last_seen_at = ?,
                    pricing_source_kind = ?,
                    pricing_source_url = ?,
                    pricing_checked_at = ?,
                    pricing_observed_at = ?,
                    pricing_confidence = ?,
                    pricing_note = ?,
                    updated_at = ?
                 WHERE provider_type = ? AND model_name = ?
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(&disp)
            .bind(meta.base_url)
            .bind(&stable_key_ref)
            .bind(&cost_tier)
            .bind(input_cost)
            .bind(output_cost)
            .bind(ctx_tokens)
            .bind(if has_catalog_row { 1i64 } else { 0i64 })
            .bind(has_vision)
            .bind(&now)
            .bind(pricing_source_kind)
            .bind(pricing_source_url)
            .bind(&now)
            .bind(pricing_observed_at)
            .bind(pricing_confidence)
            .bind(pricing_note)
            .bind(&now)
            .bind(provider_str)
            .bind(model_id_str)
            .execute(pool)
            .await;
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
                availability_status, last_seen_at,
                pricing_source_kind, pricing_source_url, pricing_checked_at,
                pricing_observed_at, pricing_confidence, pricing_note,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, 'online_api', ?, ?, 1, 1, '', ?, 0, ?, ?, ?, ?,
                     'available', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        .bind(pricing_source_kind)
        .bind(pricing_source_url)
        .bind(&now)
        .bind(pricing_observed_at)
        .bind(pricing_confidence)
        .bind(pricing_note)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await;

        if res.map(|r| r.rows_affected()).unwrap_or(0) > 0 {
            added += 1;
            // Also ingest into the normalized catalog (model_offerings + model_aliases).
            // This ensures newly synced models are visible to the gateway and swarm scorer.
            let _ = ingest_into_normalized_catalog(
                pool,
                &new_id,
                model_id_str,
                &disp,
                meta.provider_type,
                meta.base_url,
                &stable_key_ref,
                ctx_tokens,
                &now,
            )
            .await;
        }
    }

    let existing_models: Vec<(String,)> = sqlx::query_as(
        "SELECT model_name FROM models
         WHERE provider_type = ? AND api_key_ref = ?
           AND source_class = 'online_api'
           AND COALESCE(user_deleted, 0) = 0",
    )
    .bind(meta.provider_type)
    .bind(&stable_key_ref)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for (model_name,) in existing_models {
        if !returned_model_ids.contains(&model_name) {
            let _ = sqlx::query(
                "UPDATE models SET
                    availability_status = 'deprecated',
                    deprecated_at = COALESCE(deprecated_at, ?),
                    deprecated_reason = COALESCE(deprecated_reason, 'not_returned_by_provider_model_list'),
                    updated_at = ?
                 WHERE provider_type = ? AND model_name = ?
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(&now)
            .bind(&now)
            .bind(meta.provider_type)
            .bind(&model_name)
            .execute(pool)
            .await;
        }
    }

    Ok((found, added))
}

/// Insert a freshly-synced model into the normalized catalog tables.
/// Gets-or-creates the provider_account + route, then upserts model_definition,
/// model_offering, and model_alias so the gateway can resolve it.
async fn ingest_into_normalized_catalog(
    pool: &sqlx::SqlitePool,
    model_uuid: &str,
    upstream_model_id: &str,
    display_name: &str,
    provider_type: &str,
    base_url: &str,
    credential_ref_id: &str,
    context_tokens: Option<i64>,
    now: &str,
) {
    // 1. Provider account (idempotent)
    let account_id = format!("acct-{provider_type}-default");
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO provider_accounts (account_id, vendor_id, account_label, account_type, enabled, created_at, updated_at)
         SELECT ?, v.vendor_id, ?, 'direct_vendor', 1, ?, ? FROM vendors WHERE vendor_slug = ?
         LIMIT 1"
    )
    .bind(&account_id).bind(format!("{} (default)", provider_type))
    .bind(now).bind(now).bind(provider_type)
    .execute(pool).await;

    // 2. Route (idempotent)
    let route_id = format!("route-{provider_type}-default");
    let transport = match provider_type {
        "anthropic" => "anthropic_messages",
        "google" => "google_generate_content",
        "ollama" => "ollama_native",
        _ => "openai_chat_completions",
    };
    let locality = if provider_type == "ollama" {
        "local"
    } else {
        "cloud"
    };
    let billing = if provider_type == "ollama" {
        "free_local"
    } else {
        "vendor_metered"
    };
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO routes
         (route_id, provider_account_id, route_kind, transport_adapter, base_url, credential_ref_id, locality, billing_class, enabled, created_at, updated_at)
         VALUES (?, ?, 'direct_vendor', ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .bind(&route_id).bind(&account_id).bind(transport).bind(base_url)
    .bind(credential_ref_id).bind(locality).bind(billing).bind(now).bind(now)
    .execute(pool).await;

    // 3. Model offering (idempotent)
    let offering_id = format!(
        "off-{provider_type}-{}",
        upstream_model_id.replace('/', "-").replace(':', "-")
    );
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO model_offerings
         (offering_id, route_id, upstream_model_id, display_name, modality_class,
          enabled, availability_status, first_seen_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'text', 1, 'available', ?, ?, ?, ?)",
    )
    .bind(&offering_id)
    .bind(&route_id)
    .bind(upstream_model_id)
    .bind(display_name)
    .bind(now)
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await;

    // 4. Alias — links the legacy model UUID to the offering
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO model_aliases (alias_id, offering_id, alias_value, alias_source, created_at)
         VALUES (?, ?, ?, 'provider_sync', ?)"
    )
    .bind(format!("alias-{model_uuid}")).bind(&offering_id).bind(model_uuid).bind(now)
    .execute(pool).await;

    // 5. Alias — links the model_name to the offering for gateway lookup
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO model_aliases (alias_id, offering_id, alias_value, alias_source, created_at)
         VALUES (?, ?, ?, 'provider_sync', ?)"
    )
    .bind(format!("alias-name-{offering_id}")).bind(&offering_id).bind(upstream_model_id).bind(now)
    .execute(pool).await;

    // 6. Context limit fact if known
    if let Some(ctx) = context_tokens {
        let fact_id = format!("fact-ctx-{offering_id}");
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO model_limit_facts
             (fact_id, offering_id, limit_key, limit_value, limit_unit, source_kind, observed_at, confidence, created_at)
             VALUES (?, ?, 'max_context_tokens', ?, 'tokens', 'provider_api', ?, 'provider_reported', ?)"
        )
        .bind(&fact_id).bind(&offering_id).bind(ctx).bind(now).bind(now)
        .execute(pool).await;
    }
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
        return lc.contains("embed") || lc.contains("aqa") || lc.contains("vision");
        // old vision-only deprecated models
    }
    false
}

/// Turn "gpt-4o-mini-2024-07-18" → "GPT-4o Mini 2024-07-18"
fn prettify_id(id: &str) -> String {
    // Remove provider prefix like "anthropic/" or "openai/"
    let base = id.split('/').next_back().unwrap_or(id);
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
    if lc.contains("free") {
        return "free".to_string();
    }
    if lc.contains("nano") || lc.contains("mini") || lc.contains("haiku") || lc.contains("flash") {
        return "cheap".to_string();
    }
    if lc.contains("opus")
        || lc.contains("o1")
        || lc.contains("o3")
        || lc.contains("large")
        || lc.contains("ultra")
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
    let meta = PROVIDERS
        .iter()
        .find(|p| p.provider_type == provider_type)
        .ok_or_else(|| format!("Unknown provider: {provider_type}"))?;

    let display_name = match provider_type.as_str() {
        "openai" => "OpenAI",
        "deepseek" => "DeepSeek",
        "xai" => "xAI (Grok)",
        "groq" => "Groq",
        "mistral" => "Mistral",
        "google" => "Google (Gemini)",
        _ => &provider_type,
    }
    .to_string();

    let stable_key_ref = format!("direct_key_{}", provider_type);
    let key = key_store::retrieve_key(&stable_key_ref)
        .await
        .unwrap_or_default();

    if key.is_empty() {
        return Ok(ProviderSyncResult {
            provider_type,
            display_name,
            status: "no_key".to_string(),
            error: None,
            models_found: 0,
            models_added: 0,
        });
    }

    match sync_one(meta, &key, &*state.pool).await {
        Ok((found, added)) => {
            crate::commands::models::apply_known_pricing_bulk_force(&*state.pool).await;
            Ok(ProviderSyncResult {
                provider_type,
                display_name,
                status: "ok".to_string(),
                error: None,
                models_found: found,
                models_added: added,
            })
        }
        Err(e) => Ok(ProviderSyncResult {
            provider_type,
            display_name,
            status: "error".to_string(),
            error: Some(e),
            models_found: 0,
            models_added: 0,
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
        let key = key_store::retrieve_key(&stable_key_ref)
            .await
            .unwrap_or_default();
        if key.is_empty() {
            continue; // Skip providers with no key — don't include in results
        }

        let display_name = match meta.provider_type {
            "openai" => "OpenAI",
            "deepseek" => "DeepSeek",
            "xai" => "xAI (Grok)",
            "groq" => "Groq",
            "mistral" => "Mistral",
            "google" => "Google (Gemini)",
            _ => meta.provider_type,
        }
        .to_string();

        let result = match sync_one(meta, &key, &*state.pool).await {
            Ok((found, added)) => ProviderSyncResult {
                provider_type: meta.provider_type.to_string(),
                display_name,
                status: "ok".to_string(),
                error: None,
                models_found: found,
                models_added: added,
            },
            Err(e) => ProviderSyncResult {
                provider_type: meta.provider_type.to_string(),
                display_name,
                status: "error".to_string(),
                error: Some(e),
                models_found: 0,
                models_added: 0,
            },
        };
        results.push(result);
    }

    // Also handle Anthropic: use curated list since they have no models endpoint
    let anthropic_key = key_store::retrieve_key("direct_key_anthropic")
        .await
        .unwrap_or_default();
    if !anthropic_key.is_empty() {
        let res = sync_anthropic_curated(&*state.pool).await;
        results.push(res);
    }
    crate::commands::models::apply_known_pricing_bulk_force(&*state.pool).await;

    Ok(results)
}

/// Anthropic has no public models list API — use the curated catalog entries.
async fn sync_anthropic_curated(pool: &sqlx::SqlitePool) -> ProviderSyncResult {
    let entries = crate::api_catalog::catalog_entries_for("anthropic");
    let now = chrono::Utc::now().to_rfc3339();
    let stable_key_ref = "direct_key_anthropic";
    let base_url = "https://api.anthropic.com/v1";
    let pricing_source_url = crate::commands::models::provider_pricing_url("anthropic");
    let mut added = 0usize;

    for (model_name, display_name, cost_tier, ctx, input_cost, output_cost, supports_vision) in
        &entries
    {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models WHERE provider_type = 'anthropic' AND model_name = ?",
        )
        .bind(model_name)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists > 0 {
            let vision_int = if *supports_vision { 1i64 } else { 0i64 };
            let _ = sqlx::query(
                "UPDATE models SET
                    display_name = ?,
                    endpoint_url = ?,
                    api_key_ref = ?,
                    cost_tier = ?,
                    max_context_tokens = COALESCE(?, max_context_tokens),
                    supports_vision = ?,
                    input_cost_per_mtok = ?,
                    output_cost_per_mtok = ?,
                    availability_status = 'available',
                    deprecated_at = NULL,
                    deprecated_reason = NULL,
                    last_seen_at = ?,
                    pricing_source_kind = 'curated_official_docs',
                    pricing_source_url = ?,
                    pricing_checked_at = ?,
                    pricing_observed_at = ?,
                    pricing_confidence = 'reviewed',
                    pricing_note = 'Curated from official Anthropic pricing docs.',
                    updated_at = ?
                 WHERE provider_type = 'anthropic' AND model_name = ?
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(display_name)
            .bind(base_url)
            .bind(stable_key_ref)
            .bind(cost_tier)
            .bind(ctx)
            .bind(vision_int)
            .bind(input_cost)
            .bind(output_cost)
            .bind(&now)
            .bind(pricing_source_url)
            .bind(&now)
            .bind(&now)
            .bind(&now)
            .bind(model_name)
            .execute(pool)
            .await;
            continue;
        }

        let new_id = uuid::Uuid::new_v4().to_string();
        let vision_int = if *supports_vision { 1i64 } else { 0i64 };
        let res = sqlx::query(
            "INSERT OR IGNORE INTO models
               (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                model_name, enabled, supports_streaming, cert_fingerprint,
                cost_tier, shareable, max_context_tokens, supports_vision,
                input_cost_per_mtok, output_cost_per_mtok,
                availability_status, last_seen_at,
                pricing_source_kind, pricing_source_url, pricing_checked_at,
                pricing_observed_at, pricing_confidence, pricing_note,
                created_at, updated_at)
             VALUES (?, ?, 'anthropic', ?, 'online_api', ?, ?, 1, 1, '', ?, 0, ?, ?, ?, ?,
                     'available', ?, 'curated_official_docs', ?, ?, ?, 'reviewed',
                     'Curated from official Anthropic pricing docs.', ?, ?)",
        )
        .bind(&new_id)
        .bind(display_name)
        .bind(base_url)
        .bind(stable_key_ref)
        .bind(model_name)
        .bind(cost_tier)
        .bind(ctx)
        .bind(vision_int)
        .bind(input_cost)
        .bind(output_cost)
        .bind(&now)
        .bind(pricing_source_url)
        .bind(&now)
        .bind(&now)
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
        status: "ok".to_string(),
        error: None,
        models_found: entries.len(),
        models_added: added,
    }
}

// ── Provider key management ───────────────────────────────────────────────────

/// Display names for the known direct-API providers.
fn provider_display_name(pt: &str) -> &'static str {
    match pt {
        "anthropic" => "Anthropic (Claude)",
        "openai" => "OpenAI",
        "google" => "Google (Gemini)",
        "deepseek" => "DeepSeek",
        "xai" => "xAI (Grok)",
        "groq" => "Groq",
        "mistral" => "Mistral",
        "openrouter" => "OpenRouter",
        _ => "Unknown",
    }
}

const CATALOG_PROVIDERS: &[&str] = &[
    "openrouter",
    "anthropic",
    "openai",
    "google",
    "deepseek",
    "xai",
    "groq",
    "mistral",
];

/// Save a direct provider API key using the stable `direct_key_{provider}` ref.
/// Immediately materializes catalog models for that provider so they appear in
/// the swarm builder on the next run — no model-by-model adding required.
#[tauri::command]
pub async fn save_direct_provider_key(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    provider_type: String,
    key: String,
) -> Result<(), String> {
    if !CATALOG_PROVIDERS.contains(&provider_type.as_str()) {
        return Err(format!("Unknown provider: {provider_type}"));
    }
    if provider_type == "openrouter" {
        key_store::store_key("openrouter_api_key", &key)
            .await
            .map_err(|e| format!("Failed to store OpenRouter key: {e}"))?;
        key_store::store_key("direct_key_openrouter", &key)
            .await
            .map_err(|e| format!("Failed to store OpenRouter alias: {e}"))?;
        let now = chrono::Utc::now().to_rfc3339();
        let _ = sqlx::query(
            "UPDATE models SET enabled = 1,
                api_key_ref = 'openrouter_api_key',
                health_status = CASE
                    WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                    ELSE health_status
                END,
                updated_at = ?
             WHERE endpoint_url LIKE '%openrouter.ai%'
               AND source_class = 'online_api'
               AND COALESCE(user_deleted, 0) = 0",
        )
        .bind(&now)
        .execute(&*state.pool)
        .await;
        crate::api_catalog::clear_stale_offline_for_keyed_providers(&*state.pool).await;
        let _ = app.emit("models:updated", ());
        let _ = app.emit("swarms:updated", ());
        return Ok(());
    }
    let stable_ref = format!("direct_key_{}", provider_type);
    key_store::store_key(&stable_ref, &key)
        .await
        .map_err(|e| format!("Failed to store key: {e}"))?;

    // Immediately populate catalog models so swarm builder finds them
    crate::api_catalog::ensure_catalog_models_for_provider(&provider_type, &*state.pool).await;
    crate::api_catalog::clear_stale_offline_for_keyed_providers(&*state.pool).await;
    crate::commands::models::apply_known_pricing_bulk_force(&*state.pool).await;
    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());

    Ok(())
}

/// Clear a direct provider API key and disable the provider's catalog models.
#[tauri::command]
pub async fn clear_direct_provider_key(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    provider_type: String,
) -> Result<(), String> {
    let stable_ref = format!("direct_key_{}", provider_type);
    if provider_type == "openrouter" {
        let _ = key_store::delete_key("openrouter_api_key").await;
        let _ = key_store::delete_key("direct_key_openrouter").await;
        let _ = sqlx::query(
            "UPDATE models SET enabled = 0, health_status = 'offline'
             WHERE endpoint_url LIKE '%openrouter.ai%'
               AND source_class = 'online_api'",
        )
        .execute(&*state.pool)
        .await;
        let _ = app.emit("models:updated", ());
        let _ = app.emit("swarms:updated", ());
        return Ok(());
    }
    key_store::delete_key(&stable_ref)
        .await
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
    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());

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
        let key = if pt == "openrouter" {
            let canonical = key_store::retrieve_key("openrouter_api_key")
                .await
                .unwrap_or_default();
            if canonical.is_empty() {
                key_store::retrieve_key("direct_key_openrouter")
                    .await
                    .unwrap_or_default()
            } else {
                canonical
            }
        } else {
            key_store::retrieve_key(&stable_ref)
                .await
                .unwrap_or_default()
        };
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
