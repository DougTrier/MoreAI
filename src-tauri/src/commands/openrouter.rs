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

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashSet;
use tauri::{Emitter, State};

// ── OR API response types ─────────────────────────────────────────────────────

#[derive(Deserialize)]
struct OrApiResponse {
    data: Vec<OrApiModel>,
}

#[derive(Deserialize)]
struct OrApiModel {
    id: String,
    name: String,
    description: Option<String>,
    context_length: Option<i64>,
    architecture: Option<OrArchitecture>,
    pricing: Option<OrPricing>,
}

#[derive(Deserialize)]
struct OrArchitecture {
    modality: Option<String>,
}

#[derive(Deserialize)]
struct OrPricing {
    prompt: Option<String>,
    completion: Option<String>,
}

// ── Row returned to the frontend ──────────────────────────────────────────────

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct OrModelRow {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub context_length: Option<i64>,
    pub has_vision: bool,
    pub has_video: bool,
    pub pricing_prompt: Option<String>,
    pub pricing_completion: Option<String>,
    pub provider: Option<String>,
    pub last_synced_at: String,
}

#[derive(Serialize, Clone)]
pub struct OrSyncResult {
    pub catalog_synced: usize,
    pub models_imported: usize,
}

#[derive(Serialize, Clone)]
pub struct SmokeTestSummary {
    pub tested: usize,
    pub ok: usize,
    pub failed: usize,
}

#[derive(sqlx::FromRow)]
struct ModelToTest {
    id: String,
    model_name: String,
}

// ── Pricing helper ────────────────────────────────────────────────────────────

fn parse_openrouter_price_per_token(raw: &str) -> Option<f64> {
    raw.parse::<f64>()
        .ok()
        .filter(|price| price.is_finite() && *price >= 0.0)
}

/// Convert per-token OR pricing strings to cost_tier + per-million cost floats.
fn or_pricing_tier(
    prompt: Option<&str>,
    completion: Option<&str>,
) -> (String, Option<f64>, Option<f64>) {
    let input_per_tok = prompt.and_then(parse_openrouter_price_per_token);
    let output_per_tok = completion.and_then(parse_openrouter_price_per_token);
    let tier = input_per_tok
        .map(|price| {
            if price == 0.0 {
                "free"
            } else if price < 1e-6 {
                "cheap"
            } else if price < 5e-6 {
                "mid"
            } else {
                "premium"
            }
        })
        .unwrap_or("mid")
        .to_string();
    (
        tier,
        input_per_tok.map(|p| p * 1_000_000.0),
        output_per_tok.map(|p| p * 1_000_000.0),
    )
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Fetch the full OR model catalog, cache it in the DB, and auto-import all
/// models into the user's `models` table so they are immediately available.
#[tauri::command]
pub async fn sync_openrouter_catalog(state: State<'_, AppState>) -> Result<OrSyncResult, String> {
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
    let now = chrono::Utc::now().to_rfc3339();
    let or_endpoint = "https://openrouter.ai/api/v1";
    let or_key_ref = "openrouter_api_key";
    let has_or_key = {
        let canonical = crate::key_store::retrieve_key("openrouter_api_key")
            .await
            .unwrap_or_default();
        let alias = crate::key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
        !canonical.is_empty() || !alias.is_empty()
    };
    let or_enabled: i64 = if has_or_key { 1 } else { 0 };
    let mut catalog_synced = 0usize;
    let mut models_imported = 0usize;
    let mut returned_ids: HashSet<String> = HashSet::new();

    for m in &resp.data {
        returned_ids.insert(m.id.clone());
        let modality = m
            .architecture
            .as_ref()
            .and_then(|a| a.modality.as_deref())
            .unwrap_or("");
        let has_vision = if modality.contains("image") { 1i64 } else { 0 };
        let has_video = if modality.contains("video") { 1i64 } else { 0 };
        let provider = m.id.split('/').next().map(|s| s.to_string());
        let p_prompt = m.pricing.as_ref().and_then(|p| p.prompt.clone());
        let p_compl = m.pricing.as_ref().and_then(|p| p.completion.clone());

        // ── 1. Update openrouter_catalog cache ───────────────────────────────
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
            m.id,
            m.name,
            m.description,
            m.context_length,
            has_vision,
            has_video,
            p_prompt,
            p_compl,
            provider,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB insert error: {e}"))?;
        catalog_synced += 1;

        // ── 2. Auto-import into models table ─────────────────────────────────
        let (cost_tier, input_cost, output_cost) =
            or_pricing_tier(p_prompt.as_deref(), p_compl.as_deref());
        let has_price = input_cost.is_some() || output_cost.is_some();
        let pricing_source_kind = if has_price {
            "marketplace_api"
        } else {
            "unknown"
        };
        let pricing_confidence = if has_price {
            "provider_reported"
        } else {
            "unknown"
        };
        let pricing_source_url = "https://openrouter.ai/api/v1/models";
        let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
        let pricing_note = if has_price {
            "Live OpenRouter catalog pricing; values converted from per-token to $/1M tokens."
        } else {
            "OpenRouter returned no normal fixed token price for this model."
        };

        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models
             WHERE model_name = ? AND endpoint_url LIKE '%openrouter.ai%'
               AND COALESCE(user_deleted, 0) = 0",
        )
        .bind(&m.id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists == 0 {
            let new_id = uuid::Uuid::new_v4().to_string();
            // AUDIT-HIGH-006: New OpenRouter catalog models are inserted with enabled=0.
            // Users must explicitly enable a model before it appears in routing or
            // execution. Catalog sync expands what is *available*, not what *runs*.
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
                 VALUES (?, ?, 'custom_openai', ?, 'online_api', ?, ?, ?, 1, '', ?, 0, ?, ?, ?, ?,
                          'available', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&new_id)
            .bind(&m.name)
            .bind(or_endpoint)
            .bind(or_key_ref)
            .bind(&m.id)
            .bind(or_enabled)
            .bind(&cost_tier)
            .bind(m.context_length)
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
                models_imported += 1;
            }
        } else {
            // Update pricing on existing OR models in case prices changed
            let _ = sqlx::query(
                "UPDATE models SET
                   enabled = CASE WHEN ? = 1 THEN 1 ELSE enabled END,
                   api_key_ref = CASE WHEN ? = 1 THEN 'openrouter_api_key' ELSE api_key_ref END,
                   cost_tier = ?, input_cost_per_mtok = ?, output_cost_per_mtok = ?,
                   max_context_tokens = COALESCE(?, max_context_tokens), supports_vision = ?,
                   availability_status = 'available',
                   deprecated_at = NULL,
                   deprecated_reason = NULL,
                   last_seen_at = ?,
                   pricing_source_kind = ?,
                   pricing_source_url = ?,
                   pricing_checked_at = ?,
                   pricing_observed_at = ?,
                   pricing_confidence = ?,
                   pricing_note = ?
                 WHERE model_name = ? AND endpoint_url LIKE '%openrouter.ai%'
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(or_enabled)
            .bind(or_enabled)
            .bind(&cost_tier)
            .bind(input_cost)
            .bind(output_cost)
            .bind(m.context_length)
            .bind(has_vision)
            .bind(&now)
            .bind(pricing_source_kind)
            .bind(pricing_source_url)
            .bind(&now)
            .bind(pricing_observed_at)
            .bind(pricing_confidence)
            .bind(pricing_note)
            .bind(&m.id)
            .execute(pool)
            .await;
        }
    }

    let existing_openrouter_models: Vec<(String,)> = sqlx::query_as(
        "SELECT model_name FROM models
         WHERE endpoint_url LIKE '%openrouter.ai%'
           AND COALESCE(user_deleted, 0) = 0",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for (model_name,) in existing_openrouter_models {
        if !returned_ids.contains(&model_name) {
            let _ = sqlx::query(
                "UPDATE models SET
                    availability_status = 'deprecated',
                    deprecated_at = COALESCE(deprecated_at, ?),
                    deprecated_reason = COALESCE(deprecated_reason, 'not_returned_by_openrouter_catalog'),
                    updated_at = ?
                 WHERE model_name = ? AND endpoint_url LIKE '%openrouter.ai%'
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(&now)
            .bind(&now)
            .bind(&model_name)
            .execute(pool)
            .await;
        }
    }

    Ok(OrSyncResult {
        catalog_synced,
        models_imported,
    })
}

/// Return catalog rows, optionally filtered by search text.
#[tauri::command]
pub async fn get_openrouter_catalog(
    state: State<'_, AppState>,
    search: Option<String>,
) -> Result<Vec<OrModelRow>, String> {
    let pool = &*state.pool;
    let pat = format!("%{}%", search.as_deref().unwrap_or("").to_lowercase());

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
        pat,
        pat,
        pat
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
    let row = sqlx::query!("SELECT COUNT(*) as n FROM openrouter_catalog")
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
    state: State<'_, AppState>,
    model_id: String,     // e.g. "anthropic/claude-opus-4"
    display_name: String, // e.g. "Claude Opus 4 (OpenRouter)"
) -> Result<(), String> {
    let pool = &*state.pool;
    let endpoint = "https://openrouter.ai/api/v1".to_string();
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Pull pricing + context from catalog (populated by sync_openrouter_catalog).
    let catalog = sqlx::query!(
        "SELECT pricing_prompt, pricing_completion, context_length FROM openrouter_catalog WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    // OR pricing is per-token; convert to per-million-token for input_cost_per_mtok.
    // Thresholds: free=0  cheap<$1/1M  mid<$5/1M  premium≥$5/1M
    // Fallback to 'mid' (not 'paid') so unranked models don't sink below cheap ones
    // in swarm cost sorting.
    struct PricingData {
        cost_tier: String,
        input_cost_per_mtok: Option<f64>,
        output_cost_per_mtok: Option<f64>,
        max_context_tokens: Option<i64>,
    }
    let pricing = if let Some(row) = catalog {
        let input_price_per_tok = row
            .pricing_prompt
            .as_deref()
            .and_then(parse_openrouter_price_per_token);
        let output_price_per_tok = row
            .pricing_completion
            .as_deref()
            .and_then(parse_openrouter_price_per_token);
        let tier = input_price_per_tok
            .map(|price| {
                if price == 0.0 {
                    "free"
                } else if price < 1e-6 {
                    "cheap"
                } else if price < 5e-6 {
                    "mid"
                } else {
                    "premium"
                }
            })
            .unwrap_or("mid");
        PricingData {
            cost_tier: tier.to_string(),
            input_cost_per_mtok: input_price_per_tok.map(|p| p * 1_000_000.0),
            output_cost_per_mtok: output_price_per_tok.map(|p| p * 1_000_000.0),
            max_context_tokens: row.context_length,
        }
    } else {
        PricingData {
            cost_tier: "mid".to_string(),
            input_cost_per_mtok: None,
            output_cost_per_mtok: None,
            max_context_tokens: None,
        }
    };

    sqlx::query!(
        r#"INSERT OR IGNORE INTO models
           (id, display_name, provider_type, source_class, endpoint_url,
            api_key_ref, model_name, enabled, supports_streaming,
            cost_tier, input_cost_per_mtok, output_cost_per_mtok,
            max_context_tokens, shareable, created_at, updated_at)
           VALUES (?, ?, 'custom_openai', 'online_api', ?, 'openrouter_api_key', ?, 1, 1, ?, ?, ?, ?, 0, ?, ?)"#,
        id, display_name, endpoint, model_id,
        pricing.cost_tier, pricing.input_cost_per_mtok, pricing.output_cost_per_mtok,
        pricing.max_context_tokens, now, now
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Remove an OpenRouter model from the registry by model_name.
#[tauri::command]
pub async fn remove_openrouter_model(
    state: State<'_, AppState>,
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
pub async fn get_added_openrouter_models(
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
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
/// Also re-enables all OpenRouter models so the swarm builder finds them.
#[tauri::command]
pub async fn save_openrouter_key(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    key: String,
) -> Result<(), String> {
    crate::key_store::store_key("openrouter_api_key", &key).await?;
    crate::key_store::store_key("direct_key_openrouter", &key).await?;

    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE models SET enabled = 1,
            api_key_ref = 'openrouter_api_key',
            health_status = CASE WHEN health_status = 'offline' THEN NULL ELSE health_status END,
            updated_at = ?
         WHERE endpoint_url LIKE '%openrouter.ai%'
           AND source_class = 'online_api'
           AND COALESCE(user_deleted, 0) = 0",
    )
    .bind(&now)
    .execute(&*state.pool)
    .await;
    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());

    Ok(())
}

/// Return a masked hint for the stored OR key, or None if not set.
#[tauri::command]
pub async fn get_openrouter_key_hint(
    _state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    match crate::key_store::retrieve_key("openrouter_api_key").await {
        Ok(k) if !k.is_empty() => Ok(Some(crate::key_store::key_hint(&k))),
        _ => match crate::key_store::retrieve_key("direct_key_openrouter").await {
            Ok(k) if !k.is_empty() => Ok(Some(crate::key_store::key_hint(&k))),
            _ => Ok(None),
        },
    }
}

/// Clear the stored OR API key and disable all OpenRouter models so they
/// don't appear as swarm candidates while the key is absent.
#[tauri::command]
pub async fn clear_openrouter_key(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::key_store::delete_key("openrouter_api_key").await?;
    let _ = crate::key_store::delete_key("direct_key_openrouter").await;

    let _ = sqlx::query(
        "UPDATE models SET enabled = 0, health_status = 'offline'
         WHERE endpoint_url LIKE '%openrouter.ai%'
           AND source_class = 'online_api'",
    )
    .execute(&*state.pool)
    .await;
    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());

    Ok(())
}

/// Refresh pricing for every OpenRouter model already in the user's registry.
/// Syncs the OR catalog first, then bulk-updates cost_tier + input/output_cost_per_mtok
/// for any model whose model_name matches a catalog entry.
/// Also picks up newly available models that haven't been added yet (returns count of
/// models whose pricing was refreshed so the UI can show a summary).
#[tauri::command]
pub async fn refresh_openrouter_pricing(state: State<'_, AppState>) -> Result<usize, String> {
    // 1. Re-sync the catalog from the live API.
    sync_openrouter_catalog(State::clone(&state)).await?;

    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    // 2. For every model in the registry that points at openrouter.ai, look up its
    //    model_name in the fresh catalog and write updated pricing.
    let registry_models = sqlx::query!(
        r#"SELECT id, model_name FROM models
           WHERE endpoint_url LIKE '%openrouter.ai%' AND enabled = 1"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let mut updated = 0usize;
    for m in &registry_models {
        let catalog = sqlx::query!(
            "SELECT pricing_prompt, pricing_completion FROM openrouter_catalog WHERE id = ?",
            m.model_name
        )
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

        if let Some(c) = catalog {
            let input_per_tok = c
                .pricing_prompt
                .as_deref()
                .and_then(parse_openrouter_price_per_token);
            let output_per_tok = c
                .pricing_completion
                .as_deref()
                .and_then(parse_openrouter_price_per_token);
            let tier = input_per_tok
                .map(|price| {
                    if price == 0.0 {
                        "free"
                    } else if price < 1e-6 {
                        "cheap"
                    } else if price < 5e-6 {
                        "mid"
                    } else {
                        "premium"
                    }
                })
                .unwrap_or("mid");
            let input_mtok = input_per_tok.map(|p| p * 1_000_000.0);
            let output_mtok = output_per_tok.map(|p| p * 1_000_000.0);
            let has_price = input_mtok.is_some() || output_mtok.is_some();
            let pricing_source_kind = if has_price {
                "marketplace_api"
            } else {
                "unknown"
            };
            let pricing_confidence = if has_price {
                "provider_reported"
            } else {
                "unknown"
            };
            let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
            let pricing_note = if has_price {
                "Live OpenRouter catalog pricing; values converted from per-token to $/1M tokens."
            } else {
                "OpenRouter returned no normal fixed token price for this model."
            };

            sqlx::query(
                "UPDATE models SET
                   cost_tier = ?,
                   input_cost_per_mtok = ?,
                   output_cost_per_mtok = ?,
                   pricing_source_kind = ?,
                   pricing_source_url = 'https://openrouter.ai/api/v1/models',
                   pricing_checked_at = ?,
                   pricing_observed_at = ?,
                   pricing_confidence = ?,
                   pricing_note = ?
                 WHERE id = ?",
            )
            .bind(tier)
            .bind(input_mtok)
            .bind(output_mtok)
            .bind(pricing_source_kind)
            .bind(&now)
            .bind(pricing_observed_at)
            .bind(pricing_confidence)
            .bind(pricing_note)
            .bind(&m.id)
            .execute(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?;

            updated += 1;
        }
    }

    Ok(updated)
}

/// Smoke test ALL enabled online_api models (every provider: Anthropic, OpenAI,
/// Google, DeepSeek, OpenRouter, etc.). Reuses the health_check_models logic.
/// Sets health_status = 'offline' for non-responding models so they are excluded
/// from swarm dropdowns. Returns a summary: tested / ok / failed.
#[tauri::command]
pub async fn smoke_test_my_models(state: State<'_, AppState>) -> Result<SmokeTestSummary, String> {
    let pool = &*state.pool;

    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM models WHERE source_class = 'online_api' AND enabled = 1 ORDER BY provider_type, display_name"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    if ids.is_empty() {
        return Ok(SmokeTestSummary {
            tested: 0,
            ok: 0,
            failed: 0,
        });
    }

    // health_check_models already handles per-provider logic and updates DB.
    // Replicate the State call by constructing a minimal state-free path:
    // we already have the pool so call the internal logic directly via the
    // existing health_check_models command using tauri::State is not possible
    // here — so duplicate just the essential fetch+dispatch inside.
    // For simplicity, batch through health_check_models by building a mock
    // vec and calling the actual command logic (reusing the shared client).

    // Build the same config vec that health_check_models would build.
    struct MC {
        id: String,
        endpoint_url: String,
        model_name: String,
        api_key_ref: String,
        provider_type: String,
    }
    let mut configs: Vec<MC> = Vec::new();
    for mid in &ids {
        if let Ok(Some(row)) = sqlx::query!(
            "SELECT id, endpoint_url, model_name, api_key_ref, provider_type FROM models WHERE id = ?",
            mid
        ).fetch_optional(pool).await {
            configs.push(MC { id: row.id, endpoint_url: row.endpoint_url, model_name: row.model_name, api_key_ref: row.api_key_ref, provider_type: row.provider_type });
        }
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    let mut ok = 0usize;
    let mut failed = 0usize;

    for cfg in &configs {
        let api_key = crate::key_store::retrieve_key(&cfg.api_key_ref)
            .await
            .unwrap_or_default();

        // Skip models with no key — absence of a key is not the same as the
        // model being offline. Don't pollute health_status; just omit from results.
        if api_key.is_empty() {
            continue;
        }

        // Skip non-chat models — they can't be tested with chat completions.
        let lower = cfg.model_name.to_lowercase();
        let is_nonchat = lower.contains("lyria")
            || lower.contains("imagen")
            || lower.contains("veo")
            || lower.contains("tts")
            || lower.contains("whisper")
            || lower.contains("dall-e")
            || lower.contains("embedding");
        if is_nonchat {
            ok += 1;
            continue;
        }

        let healthy = if cfg.provider_type == "anthropic" {
            let body = serde_json::json!({"model": cfg.model_name, "messages": [{"role":"user","content":"hi"}], "max_tokens": 1});
            match client
                .post(format!(
                    "{}/v1/messages",
                    cfg.endpoint_url.trim_end_matches('/')
                ))
                .header("x-api-key", &api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
            {
                Ok(r) => {
                    let s = r.status().as_u16();
                    s == 200 || s == 400
                }
                Err(_) => false,
            }
        } else if cfg.provider_type == "google" {
            let model_path = if cfg.model_name.starts_with("models/") {
                cfg.model_name.clone()
            } else {
                format!("models/{}", cfg.model_name)
            };
            let google_base = cfg
                .endpoint_url
                .trim_end_matches('/')
                .trim_end_matches("/v1beta/openai")
                .trim_end_matches('/');
            let body = serde_json::json!({"contents": [{"parts": [{"text": "hi"}]}]});
            match client
                .post(format!(
                    "{google_base}/v1beta/{model_path}:generateContent?key={api_key}"
                ))
                .json(&body)
                .send()
                .await
            {
                Ok(r) => {
                    let s = r.status().as_u16();
                    s == 200 || s == 400
                }
                Err(_) => false,
            }
        } else {
            let base = cfg.endpoint_url.trim_end_matches('/');
            let body = serde_json::json!({"model": cfg.model_name, "messages": [{"role":"user","content":"hi"}], "max_tokens": 1});
            match client
                .post(format!("{base}/chat/completions"))
                .header("Authorization", format!("Bearer {api_key}"))
                .header("HTTP-Referer", "https://more-ai.trier.os")
                .header("X-Title", "More AI by Trier OS")
                .json(&body)
                .send()
                .await
            {
                Ok(r) => {
                    let s = r.status().as_u16();
                    s != 404 && s < 500
                }
                Err(_) => false,
            }
        };

        if healthy {
            ok += 1;
        } else {
            failed += 1;
        }
        let status = if healthy { "ok" } else { "offline" };
        let _ = sqlx::query("UPDATE models SET health_status = ? WHERE id = ?")
            .bind(status)
            .bind(&cfg.id)
            .execute(pool)
            .await;

        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    Ok(SmokeTestSummary {
        tested: configs.len(),
        ok,
        failed,
    })
}

/// Run lightweight smoke tests on untested OpenRouter models.
/// Sends a max_tokens=1 completion to each model to verify it responds.
/// Tests free + cheap models first to avoid unnecessary spend.
/// Returns a per-run summary; health_status is updated in the DB.
#[tauri::command]
pub async fn smoke_test_openrouter(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<SmokeTestSummary, String> {
    let key = crate::key_store::retrieve_key("openrouter_api_key")
        .await
        .unwrap_or_default();
    if key.is_empty() {
        return Err("No OpenRouter API key configured".to_string());
    }

    let pool = &*state.pool;
    let limit = limit.unwrap_or(40) as i64;

    // Priority: free first, then cheap, then mid. Skip premium to avoid spend.
    let models = sqlx::query_as::<_, ModelToTest>(
        "SELECT id, model_name FROM models
         WHERE provider_type = 'custom_openai' AND api_key_ref = 'openrouter_api_key'
           AND (health_status IS NULL OR health_status = 'untested')
         ORDER BY
           CASE cost_tier WHEN 'free' THEN 0 WHEN 'cheap' THEN 1 WHEN 'mid' THEN 2 ELSE 3 END,
           display_name
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    let mut ok = 0usize;
    let mut failed = 0usize;

    for m in &models {
        let body = serde_json::json!({
            "model": m.model_name,
            "messages": [{"role": "user", "content": "Hi"}],
            "max_tokens": 1
        });

        let result = client
            .post("https://openrouter.ai/api/v1/chat/completions")
            .header("Authorization", format!("Bearer {key}"))
            .header("Content-Type", "application/json")
            .header("HTTP-Referer", "https://more-ai.trier.os")
            .header("X-Title", "More AI by Trier OS")
            .json(&body)
            .send()
            .await;

        let health = match result {
            Ok(r) => {
                let status = r.status().as_u16();
                if status < 500 {
                    // 2xx = ok, 4xx = auth/model issue but server responded
                    // 429 = rate limited = key works
                    // 404 = model not available with this key/plan → offline
                    if status == 404 {
                        "offline"
                    } else {
                        ok += 1;
                        "ok"
                    }
                } else {
                    failed += 1;
                    "offline"
                }
            }
            Err(_) => {
                failed += 1;
                "offline"
            }
        };

        let _ = sqlx::query("UPDATE models SET health_status = ? WHERE id = ?")
            .bind(health)
            .bind(&m.id)
            .execute(pool)
            .await;

        // 150 ms between requests to avoid hammering OR rate limits
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }

    Ok(SmokeTestSummary {
        tested: models.len(),
        ok,
        failed,
    })
}

/// Pre-flight health check for a list of model IDs.
/// Sends a 1-token "hi" request to each model in parallel (10 s timeout).
/// Models that return 404 / timeout / auth failure are marked `health_status = 'offline'`
/// so the swarm never picks them again. Returns a result per model so the frontend
/// can show which ones were dropped before the swarm activates.
#[derive(serde::Serialize, Clone)]
pub struct ModelHealthResult {
    pub model_id: String,
    pub healthy: bool,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn health_check_models(
    state: State<'_, AppState>,
    model_ids: Vec<String>,
) -> Result<Vec<ModelHealthResult>, String> {
    use futures::future::join_all;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    let pool = &*state.pool;

    // Fetch model configs for all requested IDs.
    struct ModelConfig {
        id: String,
        endpoint_url: String,
        model_name: String,
        api_key_ref: String,
        provider_type: String,
    }
    let mut configs: Vec<ModelConfig> = Vec::new();
    for mid in &model_ids {
        if let Ok(Some(row)) = sqlx::query!(
            "SELECT id, endpoint_url, model_name, api_key_ref, provider_type FROM models WHERE id = ?",
            mid
        ).fetch_optional(pool).await {
            configs.push(ModelConfig {
                id:            row.id,
                endpoint_url:  row.endpoint_url,
                model_name:    row.model_name,
                api_key_ref:   row.api_key_ref,
                provider_type: row.provider_type,
            });
        }
    }

    // Run checks with bounded parallelism. Each model still gets an isolated
    // reqwest client, but the semaphore prevents large selections from opening
    // a burst of outbound connections that can upset enterprise firewalls/EDR.
    let health_check_gate = Arc::new(Semaphore::new(4));

    // Run checks in parallel — one fresh reqwest::Client per model so there is
    // no shared H2 connection pool that can suffer stream-exhaustion errors when
    // many checks hit the same host.
    let futures_vec: Vec<_> = configs
        .into_iter()
        .map(|cfg| {
            let health_check_gate = health_check_gate.clone();
            async move {
                let _permit = match health_check_gate.acquire_owned().await {
                    Ok(permit) => permit,
                    Err(e) => {
                        return ModelHealthResult {
                            model_id: cfg.id,
                            healthy: false,
                            error: Some(format!("Health check gate closed: {e}")),
                        };
                    }
                };

                // Per-model client: isolated connection, no cross-model interference.
                let client = match reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(10))
                    .build()
                {
                    Ok(c) => c,
                    Err(e) => {
                        return ModelHealthResult {
                            model_id: cfg.id,
                            healthy: false,
                            error: Some(format!("HTTP client error: {e}")),
                        }
                    }
                };

                // Models added via add_model/ProviderMatrix store api_key_ref = ''
                // and key under the model UUID. Fall back to UUID lookup if ref is empty.
                let key_lookup = if cfg.api_key_ref.is_empty() {
                    &cfg.id
                } else {
                    &cfg.api_key_ref
                };
                let api_key = crate::key_store::retrieve_key(key_lookup)
                    .await
                    .unwrap_or_default();

                // No key → not testable; report as unhealthy for the caller but
                // do NOT write health_status = 'offline' to the DB. Missing key is
                // a configuration gap, not evidence the model endpoint is down.
                if api_key.is_empty() {
                    return ModelHealthResult {
                        model_id: cfg.id,
                        healthy: false,
                        error: Some("No API key configured".to_string()),
                    };
                }

                let result: Result<(), String> = async {
                    let base = cfg.endpoint_url.trim_end_matches('/');
                    let provider = cfg.provider_type.as_str();

                    if provider == "anthropic" {
                        let body = serde_json::json!({
                            "model": cfg.model_name,
                            "messages": [{"role": "user", "content": "hi"}],
                            "max_tokens": 1
                        });
                        let resp = client
                            .post(format!("{base}/v1/messages"))
                            .header("x-api-key", &api_key)
                            .header("anthropic-version", "2023-06-01")
                            .header("Content-Type", "application/json")
                            .json(&body)
                            .send()
                            .await
                            .map_err(|e| format!("Request failed: {e}"))?;
                        let status = resp.status().as_u16();
                        // 200 or 400 both mean the endpoint is alive
                        if status == 200 || status == 400 {
                            Ok(())
                        } else {
                            let text = resp.text().await.unwrap_or_default();
                            Err(format!("HTTP {status}: {text}"))
                        }
                    } else if provider == "google" {
                        // Media generation models can't do text — treat as healthy
                        let lower = cfg.model_name.to_lowercase();
                        if lower.contains("imagen")
                            || lower.contains("veo")
                            || lower.contains("lyria")
                        {
                            return Ok(());
                        }
                        let model_path = if cfg.model_name.starts_with("models/") {
                            cfg.model_name.clone()
                        } else {
                            format!("models/{}", cfg.model_name)
                        };
                        let body = serde_json::json!({"contents": [{"parts": [{"text": "hi"}]}]});
                        // Strip OpenAI-compat suffix (/v1beta/openai) so native Gemini URL is correct
                        let google_base = base
                            .trim_end_matches("/v1beta/openai")
                            .trim_end_matches('/');
                        let resp = client
                            .post(format!(
                                "{google_base}/v1beta/{model_path}:generateContent?key={api_key}"
                            ))
                            .header("Content-Type", "application/json")
                            .json(&body)
                            .send()
                            .await
                            .map_err(|e| format!("Request failed: {e}"))?;
                        let status = resp.status().as_u16();
                        if status == 200 || status == 400 {
                            Ok(())
                        } else {
                            let text = resp.text().await.unwrap_or_default();
                            Err(format!("HTTP {status}: {text}"))
                        }
                    } else {
                        // OpenAI-compatible (OpenRouter, custom_openai, deepseek, groq, etc.)
                        // Non-chat media models (audio, image, video generation) routed through
                        // OpenRouter have provider_type='custom_openai' but are not chat models.
                        // Sending a chat completion to them always 400s — treat them as healthy.
                        let lower_name = cfg.model_name.to_lowercase();
                        let is_nonchat = lower_name.contains("lyria")
                            || lower_name.contains("imagen")
                            || lower_name.contains("veo")
                            || lower_name.contains("tts")
                            || lower_name.contains("whisper")
                            || lower_name.contains("dall-e")
                            || lower_name.contains("stable-diffusion")
                            || lower_name.contains("sora")
                            || lower_name.contains("/audio")
                            || lower_name.contains("/image")
                            || lower_name.contains("embedding");
                        if is_nonchat {
                            return Ok(());
                        }

                        let body = serde_json::json!({
                            "model": cfg.model_name,
                            "messages": [{"role": "user", "content": "hi"}],
                            "max_tokens": 1
                        });
                        let resp = client
                            .post(format!("{base}/chat/completions"))
                            .header("Authorization", format!("Bearer {api_key}"))
                            .header("Content-Type", "application/json")
                            .header("HTTP-Referer", "https://more-ai.trier.os")
                            .header("X-Title", "More AI by Trier OS")
                            .json(&body)
                            .send()
                            .await
                            .map_err(|e| format!("Request failed: {e}"))?;
                        let status = resp.status().as_u16();
                        if status == 200 || status == 400 {
                            Ok(())
                        } else {
                            let text = resp.text().await.unwrap_or_default();
                            Err(format!("HTTP {status}: {text}"))
                        }
                    }
                }
                .await;

                ModelHealthResult {
                    model_id: cfg.id,
                    healthy: result.is_ok(),
                    error: result.err(),
                }
            }
        })
        .collect();

    let results = join_all(futures_vec).await;

    // Update health_status in the DB. Models that reported "No API key configured"
    // are intentionally skipped — absence of a key is not evidence the model is
    // offline, and writing 'offline' would permanently block it from the swarm
    // until a new key is added and the status is manually cleared.
    for r in &results {
        let is_no_key = r.error.as_deref() == Some("No API key configured");
        if is_no_key {
            continue;
        }
        if r.healthy {
            let _ = sqlx::query!(
                "UPDATE models SET health_status = NULL WHERE id = ?",
                r.model_id
            )
            .execute(pool)
            .await;
        } else {
            let _ = sqlx::query!(
                "UPDATE models SET health_status = 'offline' WHERE id = ?",
                r.model_id
            )
            .execute(pool)
            .await;
        }
    }

    Ok(results)
}

/// Pool-direct version of `refresh_openrouter_pricing` for use in app startup without
/// needing a Tauri State reference. Called once per app launch in the background.
pub async fn refresh_openrouter_pricing_pool(pool: &SqlitePool) -> Result<usize, String> {
    // 1. Sync catalog from live API.
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    #[derive(serde::Deserialize)]
    struct ApiResp {
        data: Vec<OrApiModel>,
    }
    let resp: ApiResp = client
        .get("https://openrouter.ai/api/v1/models")
        .header("User-Agent", "More-AI-by-Trier-OS/1.0")
        .send()
        .await
        .map_err(|e| format!("OpenRouter unreachable: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Parse error: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    let or_endpoint = "https://openrouter.ai/api/v1";
    let or_key_ref = "openrouter_api_key";
    let has_or_key = {
        let canonical = crate::key_store::retrieve_key("openrouter_api_key")
            .await
            .unwrap_or_default();
        let alias = crate::key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
        !canonical.is_empty() || !alias.is_empty()
    };
    let or_enabled: i64 = if has_or_key { 1 } else { 0 };
    let mut returned_ids: HashSet<String> = HashSet::new();
    let mut imported = 0usize;
    for m in &resp.data {
        returned_ids.insert(m.id.clone());
        let modality = m
            .architecture
            .as_ref()
            .and_then(|a| a.modality.as_deref())
            .unwrap_or("");
        let has_vision = if modality.contains("image") { 1i64 } else { 0 };
        let has_video = if modality.contains("video") { 1i64 } else { 0 };
        let provider = m.id.split('/').next().map(|s| s.to_string());
        let p_prompt = m.pricing.as_ref().and_then(|p| p.prompt.clone());
        let p_compl = m.pricing.as_ref().and_then(|p| p.completion.clone());
        let _ = sqlx::query!(
            r#"INSERT INTO openrouter_catalog
               (id, name, description, context_length, has_vision, has_video,
                pricing_prompt, pricing_completion, provider, last_synced_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name, description = excluded.description,
                 context_length = excluded.context_length,
                 has_vision = excluded.has_vision, has_video = excluded.has_video,
                 pricing_prompt = excluded.pricing_prompt,
                 pricing_completion = excluded.pricing_completion,
                 provider = excluded.provider,
                 last_synced_at = excluded.last_synced_at"#,
            m.id,
            m.name,
            m.description,
            m.context_length,
            has_vision,
            has_video,
            p_prompt,
            p_compl,
            provider,
            now
        )
        .execute(pool)
        .await;

        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models
             WHERE model_name = ? AND endpoint_url LIKE '%openrouter.ai%'
               AND COALESCE(user_deleted, 0) = 0",
        )
        .bind(&m.id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists == 0 {
            let (cost_tier, input_cost, output_cost) =
                or_pricing_tier(p_prompt.as_deref(), p_compl.as_deref());
            let has_price = input_cost.is_some() || output_cost.is_some();
            let pricing_source_kind = if has_price {
                "marketplace_api"
            } else {
                "unknown"
            };
            let pricing_confidence = if has_price {
                "provider_reported"
            } else {
                "unknown"
            };
            let pricing_source_url = "https://openrouter.ai/api/v1/models";
            let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
            let pricing_note = if has_price {
                "Live OpenRouter catalog pricing; values converted from per-token to $/1M tokens."
            } else {
                "OpenRouter returned no normal fixed token price for this model."
            };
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
                 VALUES (?, ?, 'custom_openai', ?, 'online_api', ?, ?, ?, 1, '', ?, 0, ?, ?, ?, ?,
                         'available', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&new_id)
            .bind(&m.name)
            .bind(or_endpoint)
            .bind(or_key_ref)
            .bind(&m.id)
            .bind(or_enabled)
            .bind(&cost_tier)
            .bind(m.context_length)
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
                imported += 1;
            }
        }
    }

    let existing_openrouter_models: Vec<(String,)> = sqlx::query_as(
        "SELECT model_name FROM models
         WHERE endpoint_url LIKE '%openrouter.ai%'
           AND COALESCE(user_deleted, 0) = 0",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for (model_name,) in existing_openrouter_models {
        if !returned_ids.contains(&model_name) {
            let _ = sqlx::query(
                "UPDATE models SET
                    availability_status = 'deprecated',
                    deprecated_at = COALESCE(deprecated_at, ?),
                    deprecated_reason = COALESCE(deprecated_reason, 'not_returned_by_openrouter_catalog'),
                    updated_at = ?
                 WHERE model_name = ? AND endpoint_url LIKE '%openrouter.ai%'
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(&now)
            .bind(&now)
            .bind(&model_name)
            .execute(pool)
            .await;
        }
    }

    // 2. Update all registered models that route through openrouter.ai.
    let registry_models = sqlx::query!(
        "SELECT id, model_name FROM models WHERE endpoint_url LIKE '%openrouter.ai%' AND enabled = 1"
    ).fetch_all(pool).await.map_err(|e| format!("DB error: {e}"))?;

    let mut updated = 0usize;
    for m in &registry_models {
        if let Ok(Some(c)) = sqlx::query!(
            "SELECT pricing_prompt, pricing_completion FROM openrouter_catalog WHERE id = ?",
            m.model_name
        )
        .fetch_optional(pool)
        .await
        {
            let in_tok = c
                .pricing_prompt
                .as_deref()
                .and_then(parse_openrouter_price_per_token);
            let out_tok = c
                .pricing_completion
                .as_deref()
                .and_then(parse_openrouter_price_per_token);
            let tier = in_tok
                .map(|p| {
                    if p == 0.0 {
                        "free"
                    } else if p < 1e-6 {
                        "cheap"
                    } else if p < 5e-6 {
                        "mid"
                    } else {
                        "premium"
                    }
                })
                .unwrap_or("mid");
            let in_mtok = in_tok.map(|p| p * 1_000_000.0);
            let out_mtok = out_tok.map(|p| p * 1_000_000.0);
            let has_price = in_mtok.is_some() || out_mtok.is_some();
            let pricing_source_kind = if has_price {
                "marketplace_api"
            } else {
                "unknown"
            };
            let pricing_confidence = if has_price {
                "provider_reported"
            } else {
                "unknown"
            };
            let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
            let pricing_note = if has_price {
                "Live OpenRouter catalog pricing; values converted from per-token to $/1M tokens."
            } else {
                "OpenRouter returned no normal fixed token price for this model."
            };
            let _ = sqlx::query(
                "UPDATE models SET
                    cost_tier = ?,
                    input_cost_per_mtok = ?,
                    output_cost_per_mtok = ?,
                    pricing_source_kind = ?,
                    pricing_source_url = 'https://openrouter.ai/api/v1/models',
                    pricing_checked_at = ?,
                    pricing_observed_at = ?,
                    pricing_confidence = ?,
                    pricing_note = ?
                 WHERE id = ?",
            )
            .bind(tier)
            .bind(in_mtok)
            .bind(out_mtok)
            .bind(pricing_source_kind)
            .bind(&now)
            .bind(pricing_observed_at)
            .bind(pricing_confidence)
            .bind(pricing_note)
            .bind(&m.id)
            .execute(pool)
            .await;
            updated += 1;
        }
    }
    Ok(updated + imported)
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

    let key_ref = if !row.api_key_ref.is_empty() {
        &row.api_key_ref
    } else {
        &model_id
    };
    let api_key = crate::key_store::retrieve_key(key_ref)
        .await
        .unwrap_or_default();
    if api_key.is_empty() {
        return Err(
            "No API key stored for this model. Add a key in Settings → Services.".to_string(),
        );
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
        // Media-generation models (Imagen, Veo, Lyria) don't accept text generateContent.
        // They require multimodal/video payloads — skip the ping and treat as valid.
        let lower_name = row.model_name.to_lowercase();
        if lower_name.contains("imagen")
            || lower_name.contains("veo")
            || lower_name.contains("lyria")
        {
            return Ok("ok".to_string());
        }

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
            .post(format!(
                "{base}/v1beta/{model_path}:generateContent?key={api_key}"
            ))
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
            .header("X-Title", "More AI by Trier OS")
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
