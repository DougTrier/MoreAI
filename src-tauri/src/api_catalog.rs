// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! api_catalog.rs — Curated API Model Catalog
//! ============================================
//! Maintains a reference catalog of the best models per direct API provider.
//! The catalog is seeded once at startup via `seed()` and never modified by
//! user actions. Swarm builder reads it via `get_catalog_candidates()` to
//! rank and select models without depending on the user's manually-configured
//! models table.
//!
//! -- PUBLIC API --
//!   seed(pool)                                             -> ()
//!   ensure_catalog_models_for_provider(provider, pool)    -> ()
//!   get_catalog_candidates(providers, cost_pref, pool)    -> Vec<CatalogCandidate>
//!   list_api_catalog(state)                               -> Vec<serde_json::Value>

use crate::key_store;
use serde::{Deserialize, Serialize};

// ── Public types ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CatalogCandidate {
    pub model_id: String,   // UUID from models table (for engine routing)
    pub catalog_id: String, // id from api_catalog
    pub provider_type: String,
    pub model_name: String,
    pub display_name: String,
    pub performance_rank: i64,
    pub cost_tier: String,
    pub input_cost_per_mtok: Option<f64>,
    pub output_cost_per_mtok: Option<f64>,
    pub max_context_tokens: Option<i64>,
}

// ── Catalog entry definition (internal) ──────────────────────────────────────

struct CatalogEntry {
    provider_type: &'static str,
    model_name: &'static str,
    display_name: &'static str,
    performance_rank: i64,
    cost_tier: &'static str,
    input_cost_per_mtok: Option<f64>,
    output_cost_per_mtok: Option<f64>,
    max_context_tokens: Option<i64>,
    supports_vision: bool,
    supports_reasoning: bool,
    task_strengths: &'static str,
    endpoint_url: &'static str,
}

/// Deterministic catalog ID: "cat-{provider}-{slug}" truncated to 60 chars.
fn catalog_id(provider_type: &str, model_name: &str) -> String {
    let slug: String = model_name
        .chars()
        .map(|c| if matches!(c, '/' | '.' | ':') { '-' } else { c })
        .collect();
    let raw = format!("cat-{}-{}", provider_type, slug);
    if raw.len() > 60 {
        raw[..60].to_string()
    } else {
        raw
    }
}

/// The curated catalog. Pricing sourced from official provider pages, May 2026.
fn catalog_entries() -> Vec<CatalogEntry> {
    vec![
        // ── Anthropic ────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "anthropic",
            model_name: "claude-opus-4-5",
            display_name: "Claude Opus 4",
            performance_rank: 1,
            cost_tier: "premium",
            input_cost_per_mtok: Some(15.0),
            output_cost_per_mtok: Some(75.0),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.anthropic.com",
        },
        CatalogEntry {
            provider_type: "anthropic",
            model_name: "claude-sonnet-4-6",
            display_name: "Claude Sonnet 4.6",
            performance_rank: 2,
            cost_tier: "mid",
            input_cost_per_mtok: Some(3.0),
            output_cost_per_mtok: Some(15.0),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.anthropic.com",
        },
        CatalogEntry {
            provider_type: "anthropic",
            model_name: "claude-sonnet-4-5",
            display_name: "Claude Sonnet 4.5",
            performance_rank: 3,
            cost_tier: "mid",
            input_cost_per_mtok: Some(3.0),
            output_cost_per_mtok: Some(15.0),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.anthropic.com",
        },
        CatalogEntry {
            provider_type: "anthropic",
            model_name: "claude-haiku-4-5-20251001",
            display_name: "Claude Haiku 4.5",
            performance_rank: 4,
            cost_tier: "mid",
            input_cost_per_mtok: Some(1.0),
            output_cost_per_mtok: Some(5.0),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","classification"]"#,
            endpoint_url: "https://api.anthropic.com",
        },
        CatalogEntry {
            provider_type: "anthropic",
            model_name: "claude-3-5-sonnet-20241022",
            display_name: "Claude 3.5 Sonnet",
            performance_rank: 5,
            cost_tier: "mid",
            input_cost_per_mtok: Some(3.0),
            output_cost_per_mtok: Some(15.0),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.anthropic.com",
        },
        // ── OpenAI ───────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "openai",
            model_name: "o3",
            display_name: "OpenAI o3",
            performance_rank: 1,
            cost_tier: "mid",
            input_cost_per_mtok: Some(1.10),
            output_cost_per_mtok: Some(4.40),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: true,
            task_strengths: r#"["reasoning","code","math","factual"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        CatalogEntry {
            provider_type: "openai",
            model_name: "gpt-4.1",
            display_name: "GPT-4.1",
            performance_rank: 2,
            cost_tier: "mid",
            input_cost_per_mtok: Some(2.0),
            output_cost_per_mtok: Some(8.0),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        CatalogEntry {
            provider_type: "openai",
            model_name: "gpt-4o",
            display_name: "GPT-4o",
            performance_rank: 3,
            cost_tier: "mid",
            input_cost_per_mtok: Some(2.50),
            output_cost_per_mtok: Some(10.0),
            max_context_tokens: Some(128_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","creative","factual"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        CatalogEntry {
            provider_type: "openai",
            model_name: "o4-mini",
            display_name: "OpenAI o4-mini",
            performance_rank: 4,
            cost_tier: "mid",
            input_cost_per_mtok: Some(1.10),
            output_cost_per_mtok: Some(4.40),
            max_context_tokens: Some(200_000),
            supports_vision: true,
            supports_reasoning: true,
            task_strengths: r#"["reasoning","code","math"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        CatalogEntry {
            provider_type: "openai",
            model_name: "gpt-4.1-mini",
            display_name: "GPT-4.1 Mini",
            performance_rank: 5,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.40),
            output_cost_per_mtok: Some(1.60),
            max_context_tokens: Some(128_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","classification"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        CatalogEntry {
            provider_type: "openai",
            model_name: "gpt-4o-mini",
            display_name: "GPT-4o Mini",
            performance_rank: 6,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.15),
            output_cost_per_mtok: Some(0.60),
            max_context_tokens: Some(128_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","classification"]"#,
            endpoint_url: "https://api.openai.com/v1",
        },
        // ── Google ───────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "google",
            model_name: "gemini-2.5-pro",
            display_name: "Gemini 2.5 Pro",
            performance_rank: 1,
            cost_tier: "mid",
            input_cost_per_mtok: Some(1.25),
            output_cost_per_mtok: Some(10.0),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: true,
            task_strengths: r#"["reasoning","code","creative","factual","multimodal"]"#,
            endpoint_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        CatalogEntry {
            provider_type: "google",
            model_name: "gemini-2.5-flash",
            display_name: "Gemini 2.5 Flash",
            performance_rank: 2,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.30),
            output_cost_per_mtok: Some(2.50),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","code","multimodal"]"#,
            endpoint_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        CatalogEntry {
            provider_type: "google",
            model_name: "gemini-2.5-flash-lite",
            display_name: "Gemini 2.5 Flash-Lite",
            performance_rank: 3,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.10),
            output_cost_per_mtok: Some(0.40),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","classification"]"#,
            endpoint_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        CatalogEntry {
            provider_type: "google",
            model_name: "gemini-2.0-flash",
            display_name: "Gemini 2.0 Flash",
            performance_rank: 4,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.10),
            output_cost_per_mtok: Some(0.40),
            max_context_tokens: Some(1_000_000),
            supports_vision: true,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","code","multimodal"]"#,
            endpoint_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        },
        // ── DeepSeek ─────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "deepseek",
            model_name: "deepseek-v4-flash",
            display_name: "DeepSeek V4 Flash",
            performance_rank: 1,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.07),
            output_cost_per_mtok: Some(0.28),
            max_context_tokens: Some(1_000_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["code","factual","creative"]"#,
            endpoint_url: "https://api.deepseek.com/v1",
        },
        CatalogEntry {
            provider_type: "deepseek",
            model_name: "deepseek-v4-pro",
            display_name: "DeepSeek V4 Pro",
            performance_rank: 2,
            cost_tier: "mid",
            input_cost_per_mtok: Some(0.27),
            output_cost_per_mtok: Some(1.10),
            max_context_tokens: Some(1_000_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","factual"]"#,
            endpoint_url: "https://api.deepseek.com/v1",
        },
        // ── xAI ──────────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "xai",
            model_name: "grok-3",
            display_name: "Grok 3",
            performance_rank: 1,
            cost_tier: "mid",
            input_cost_per_mtok: Some(3.0),
            output_cost_per_mtok: Some(15.0),
            max_context_tokens: Some(131_072),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["reasoning","code","factual","creative"]"#,
            endpoint_url: "https://api.x.ai/v1",
        },
        CatalogEntry {
            provider_type: "xai",
            model_name: "grok-3-mini",
            display_name: "Grok 3 Mini",
            performance_rank: 2,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.30),
            output_cost_per_mtok: Some(0.50),
            max_context_tokens: Some(131_072),
            supports_vision: false,
            supports_reasoning: true,
            task_strengths: r#"["reasoning","math","code"]"#,
            endpoint_url: "https://api.x.ai/v1",
        },
        CatalogEntry {
            provider_type: "xai",
            model_name: "grok-2",
            display_name: "Grok 2",
            performance_rank: 3,
            cost_tier: "mid",
            input_cost_per_mtok: Some(2.0),
            output_cost_per_mtok: Some(10.0),
            max_context_tokens: Some(131_072),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["factual","creative","code"]"#,
            endpoint_url: "https://api.x.ai/v1",
        },
        // ── Mistral ───────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "mistral",
            model_name: "mistral-large-latest",
            display_name: "Mistral Large",
            performance_rank: 1,
            cost_tier: "mid",
            input_cost_per_mtok: Some(2.0),
            output_cost_per_mtok: Some(6.0),
            max_context_tokens: Some(128_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["code","reasoning","factual"]"#,
            endpoint_url: "https://api.mistral.ai/v1",
        },
        CatalogEntry {
            provider_type: "mistral",
            model_name: "mistral-small-latest",
            display_name: "Mistral Small",
            performance_rank: 2,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.10),
            output_cost_per_mtok: Some(0.30),
            max_context_tokens: Some(128_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["factual","summarization","classification"]"#,
            endpoint_url: "https://api.mistral.ai/v1",
        },
        // ── Groq ─────────────────────────────────────────────────────────────
        CatalogEntry {
            provider_type: "groq",
            model_name: "llama-3.3-70b-versatile",
            display_name: "Llama 3.3 70B (Groq)",
            performance_rank: 1,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.05),
            output_cost_per_mtok: Some(0.08),
            max_context_tokens: Some(128_000),
            supports_vision: false,
            supports_reasoning: false,
            task_strengths: r#"["factual","code","summarization"]"#,
            endpoint_url: "https://api.groq.com/openai/v1",
        },
        CatalogEntry {
            provider_type: "groq",
            model_name: "deepseek-r1-distill-llama-70b",
            display_name: "DeepSeek R1 70B (Groq)",
            performance_rank: 2,
            cost_tier: "cheap",
            input_cost_per_mtok: Some(0.05),
            output_cost_per_mtok: Some(0.08),
            max_context_tokens: Some(128_000),
            supports_vision: false,
            supports_reasoning: true,
            task_strengths: r#"["reasoning","math","code"]"#,
            endpoint_url: "https://api.groq.com/openai/v1",
        },
    ]
}

// ── seed() ────────────────────────────────────────────────────────────────────

/// Upsert all known catalog entries into the api_catalog table.
/// Called once at app startup. Uses ON CONFLICT to keep data fresh on upgrades.
pub async fn seed(pool: &sqlx::SqlitePool) {
    // Remove stale catalog entries whose model_name has been corrected.
    // These would never be updated by the ON CONFLICT upsert since the PK changed.
    let stale: &[(&str, &str)] = &[
        ("anthropic", "claude-opus-4"),
        ("anthropic", "claude-sonnet-4"),
        ("anthropic", "claude-haiku-4"),
        // Replaced by deepseek-v4-flash / deepseek-v4-pro
        ("deepseek", "deepseek-reasoner"),
        ("deepseek", "deepseek-chat"),
    ];
    for (pt, mn) in stale {
        let _ = sqlx::query("DELETE FROM api_catalog WHERE provider_type = ? AND model_name = ?")
            .bind(pt)
            .bind(mn)
            .execute(pool)
            .await;
        // Also remove stale rows from models table so they stop appearing in the UI.
        let _ = sqlx::query(
            "DELETE FROM models WHERE provider_type = ? AND model_name = ? AND source_class = 'online_api'"
        ).bind(pt).bind(mn).execute(pool).await;
    }

    let now = chrono::Utc::now().to_rfc3339();
    let entries = catalog_entries();
    let mut seeded = 0usize;
    let mut failed = 0usize;

    for e in &entries {
        let id = catalog_id(e.provider_type, e.model_name);
        let vision_int: i64 = if e.supports_vision { 1 } else { 0 };
        let reasoning_int: i64 = if e.supports_reasoning { 1 } else { 0 };

        let result = sqlx::query(
            "INSERT INTO api_catalog
               (id, provider_type, model_name, display_name, performance_rank, cost_tier,
                input_cost_per_mtok, output_cost_per_mtok, max_context_tokens,
                supports_vision, supports_reasoning, task_strengths, endpoint_url,
                active, seeded_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
             ON CONFLICT(provider_type, model_name) DO UPDATE SET
               display_name         = excluded.display_name,
               performance_rank     = excluded.performance_rank,
               cost_tier            = excluded.cost_tier,
               input_cost_per_mtok  = excluded.input_cost_per_mtok,
               output_cost_per_mtok = excluded.output_cost_per_mtok,
               max_context_tokens   = excluded.max_context_tokens,
               supports_vision      = excluded.supports_vision,
               supports_reasoning   = excluded.supports_reasoning,
               task_strengths       = excluded.task_strengths,
               endpoint_url         = excluded.endpoint_url,
               active               = 1,
               updated_at           = excluded.updated_at",
        )
        .bind(&id)
        .bind(e.provider_type)
        .bind(e.model_name)
        .bind(e.display_name)
        .bind(e.performance_rank)
        .bind(e.cost_tier)
        .bind(e.input_cost_per_mtok)
        .bind(e.output_cost_per_mtok)
        .bind(e.max_context_tokens)
        .bind(vision_int)
        .bind(reasoning_int)
        .bind(e.task_strengths)
        .bind(e.endpoint_url)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await;

        match result {
            Ok(_) => seeded += 1,
            Err(e_err) => {
                eprintln!(
                    "[api_catalog] Failed to seed {}/{}: {e_err}",
                    e.provider_type, e.model_name
                );
                failed += 1;
            }
        }
    }

    println!("[api_catalog] Seed complete: {seeded} entries upserted, {failed} failed");
}

/// Return curated catalog entries for a specific provider as
/// (model_name, display_name, cost_tier, max_context_tokens,
///  input_cost_per_mtok, output_cost_per_mtok, supports_vision) tuples.
/// Used by provider_sync.rs for providers with no live models API (e.g. Anthropic).
pub fn catalog_entries_for(
    provider_type: &str,
) -> Vec<(
    &'static str,
    &'static str,
    &'static str,
    Option<i64>,
    Option<f64>,
    Option<f64>,
    bool,
)> {
    catalog_entries()
        .into_iter()
        .filter(|e| e.provider_type == provider_type)
        .map(|e| {
            (
                e.model_name,
                e.display_name,
                e.cost_tier,
                e.max_context_tokens,
                e.input_cost_per_mtok,
                e.output_cost_per_mtok,
                e.supports_vision,
            )
        })
        .collect()
}

/// Return all unique provider types in the catalog, excluding "custom_openai".
/// Used by the swarm builder to reset health status across all catalog providers.
pub fn catalog_provider_types() -> Vec<&'static str> {
    let mut seen = std::collections::HashSet::new();
    catalog_entries()
        .into_iter()
        .filter(|e| e.provider_type != "custom_openai")
        .map(|e| e.provider_type)
        .filter(|pt| seen.insert(*pt))
        .collect()
}

// ── ensure_catalog_models_for_provider() ────────────────────────────────────

/// For each catalog entry for this provider_type, ensure a corresponding row
/// exists in the models table. If a key is discoverable via the stable key ref,
/// the model is inserted as enabled; otherwise it is skipped (no key = unusable).
pub async fn ensure_catalog_models_for_provider(provider_type: &str, pool: &sqlx::SqlitePool) {
    if !key_store::key_store_available() {
        return;
    }

    let entries = catalog_entries();
    let provider_entries: Vec<&CatalogEntry> = entries
        .iter()
        .filter(|e| e.provider_type == provider_type)
        .collect();

    if provider_entries.is_empty() {
        return;
    }

    // The stable key ref for this provider. Catalog models share it.
    // Only populated explicitly by save_direct_provider_key — never inferred from manually-added models.
    let stable_key_ref = format!("direct_key_{}", provider_type);
    let key_available = !key_store::retrieve_key(&stable_key_ref)
        .await
        .unwrap_or_default()
        .is_empty();

    // If no key found, skip inserting new catalog entries — don't touch existing rows.
    if !key_available {
        return;
    }

    for entry in provider_entries {
        // Check if a models row already exists for this (provider_type, model_name).
        // Google's live API returns names with a "models/" prefix, so check both forms.
        let prefixed = format!("models/{}", entry.model_name);
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM models WHERE provider_type = ? AND (model_name = ? OR model_name = ?)",
        )
        .bind(entry.provider_type)
        .bind(entry.model_name)
        .bind(&prefixed)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if exists > 0 {
            // Row exists — re-enable it, correct api_key_ref to the stable catalog ref
            // (in case the row was previously inserted by OR sync or a different key flow),
            // refresh catalog pricing, and clear any stale 'offline' health status.
            // Never touch user_deleted rows.
            let now = chrono::Utc::now().to_rfc3339();
            let vision_int: i64 = if entry.supports_vision { 1 } else { 0 };
            let has_price =
                entry.input_cost_per_mtok.is_some() || entry.output_cost_per_mtok.is_some();
            let pricing_source_kind = if has_price {
                "curated_official_docs"
            } else {
                "unknown"
            };
            let pricing_source_url = if has_price {
                Some(crate::commands::models::provider_pricing_url(
                    entry.provider_type,
                ))
            } else {
                None
            };
            let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
            let pricing_confidence = if has_price { "reviewed" } else { "unknown" };
            let pricing_note = if has_price {
                "Curated from official provider pricing docs."
            } else {
                "No verified catalog price is available for this exact model id."
            };
            let _ = sqlx::query(
                "UPDATE models SET enabled = 1,
                    display_name = ?,
                    api_key_ref = ?,
                    endpoint_url = ?,
                    cost_tier = ?,
                    input_cost_per_mtok = ?,
                    output_cost_per_mtok = ?,
                    max_context_tokens = COALESCE(?, max_context_tokens),
                    supports_vision = ?,
                    availability_status = 'available',
                    auth_status = 'unknown',
                    deprecated_at = NULL,
                    deprecated_reason = NULL,
                    last_seen_at = ?,
                    pricing_source_kind = ?,
                    pricing_source_url = ?,
                    pricing_checked_at = ?,
                    pricing_observed_at = ?,
                    pricing_confidence = ?,
                    pricing_note = ?,
                    health_status = CASE
                        WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                        ELSE health_status
                    END,
                    updated_at = ?
                 WHERE provider_type = ? AND (model_name = ? OR model_name = ?)
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(entry.display_name)
            .bind(&stable_key_ref)
            .bind(entry.endpoint_url)
            .bind(entry.cost_tier)
            .bind(entry.input_cost_per_mtok)
            .bind(entry.output_cost_per_mtok)
            .bind(entry.max_context_tokens)
            .bind(vision_int)
            .bind(&now)
            .bind(pricing_source_kind)
            .bind(pricing_source_url)
            .bind(&now)
            .bind(pricing_observed_at)
            .bind(pricing_confidence)
            .bind(pricing_note)
            .bind(&now)
            .bind(entry.provider_type)
            .bind(entry.model_name)
            .bind(&prefixed)
            .execute(pool)
            .await;
            continue;
        }

        // Insert the model using catalog data
        let model_id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let vision_int: i64 = if entry.supports_vision { 1 } else { 0 };
        let has_price = entry.input_cost_per_mtok.is_some() || entry.output_cost_per_mtok.is_some();
        let pricing_source_kind = if has_price {
            "curated_official_docs"
        } else {
            "unknown"
        };
        let pricing_source_url = if has_price {
            Some(crate::commands::models::provider_pricing_url(
                entry.provider_type,
            ))
        } else {
            None
        };
        let pricing_observed_at = if has_price { Some(now.as_str()) } else { None };
        let pricing_confidence = if has_price { "reviewed" } else { "unknown" };
        let pricing_note = if has_price {
            "Curated from official provider pricing docs."
        } else {
            "No verified catalog price is available for this exact model id."
        };

        let result = sqlx::query(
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
        .bind(&model_id)
        .bind(entry.display_name)
        .bind(entry.provider_type)
        .bind(entry.endpoint_url)
        .bind(&stable_key_ref)
        .bind(entry.model_name)
        .bind(entry.cost_tier)
        .bind(entry.max_context_tokens)
        .bind(vision_int)
        .bind(entry.input_cost_per_mtok)
        .bind(entry.output_cost_per_mtok)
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

        match result {
            Ok(r) if r.rows_affected() > 0 => {
                println!(
                    "[api_catalog] Registered model from catalog: {} / {}",
                    entry.provider_type, entry.model_name
                );
            }
            Ok(_) => {} // INSERT OR IGNORE — already existed, no-op
            Err(e) => {
                eprintln!(
                    "[api_catalog] Failed to insert catalog model {}/{}: {e}",
                    entry.provider_type, entry.model_name
                );
            }
        }
    }
}

// ── clear_stale_offline_for_keyed_providers() ────────────────────────────────

/// For every direct provider that has a valid key, clear 'offline' health_status
/// on all its enabled models. This ensures that transient failures from "Test All
/// Online" never permanently block a provider from the swarm builder.
pub async fn clear_stale_offline_for_keyed_providers(pool: &sqlx::SqlitePool) {
    if !key_store::key_store_available() {
        return;
    }

    const DIRECT_PROVIDERS: &[&str] = &[
        "anthropic",
        "openai",
        "google",
        "deepseek",
        "xai",
        "groq",
        "mistral",
    ];
    let now = chrono::Utc::now().to_rfc3339();
    for &provider in DIRECT_PROVIDERS {
        let key_ref = format!("direct_key_{provider}");
        let key = key_store::retrieve_key(&key_ref).await.unwrap_or_default();
        if key.is_empty() {
            continue;
        }
        let _ = sqlx::query(
            "UPDATE models SET
                enabled = 1,
                availability_status = 'available',
                auth_status = 'unknown',
                api_key_ref = CASE
                    WHEN source_class = 'online_api' AND COALESCE(api_key_ref, '') = '' THEN ?
                    ELSE api_key_ref
                END,
                health_status = CASE
                    WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                    ELSE health_status
                END,
                updated_at = ?
             WHERE provider_type = ?
               AND source_class = 'online_api'
               AND COALESCE(user_deleted, 0) = 0",
        )
        .bind(&key_ref)
        .bind(&now)
        .bind(provider)
        .execute(pool)
        .await;
    }
    // Same for OpenRouter
    let mut or_key = key_store::retrieve_key("openrouter_api_key")
        .await
        .unwrap_or_default();
    if or_key.is_empty() {
        or_key = key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
    }
    if !or_key.is_empty() {
        let _ = sqlx::query(
            "UPDATE models SET
                enabled = 1,
                availability_status = 'available',
                auth_status = 'unknown',
                api_key_ref = CASE
                    WHEN source_class = 'online_api' AND COALESCE(api_key_ref, '') = '' THEN 'openrouter_api_key'
                    ELSE api_key_ref
                END,
                health_status = CASE
                    WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                    ELSE health_status
                END,
                updated_at = ?
             WHERE (api_key_ref = 'openrouter_api_key' OR provider_type IN ('openrouter', 'custom_openai') OR endpoint_url LIKE '%openrouter.ai%')
               AND source_class = 'online_api'
               AND COALESCE(user_deleted, 0) = 0",
        )
        .bind(&now)
        .execute(pool)
        .await;
    }
}

// ── get_catalog_candidates() ─────────────────────────────────────────────────

/// Return ranked candidates for the swarm builder. Auto-discovers all catalog
/// providers that have a discoverable API key — no provider list required.
///
/// cost_preference:
///   "budget"      — only cheap / free tiers
///   "performance" — exclude cheap / free, rank by performance_rank
///   "balanced"    — all tiers, blended score
pub async fn get_catalog_candidates(
    cost_preference: &str,
    pool: &sqlx::SqlitePool,
) -> Vec<CatalogCandidate> {
    let mut candidates: Vec<CatalogCandidate> = Vec::new();

    if !key_store::key_store_available() {
        return candidates;
    }

    // Collect unique provider types from the catalog (excluding custom_openai,
    // which goes through the models table directly in the swarm builder).
    let all_providers: Vec<&'static str> = {
        let mut seen = std::collections::HashSet::new();
        catalog_entries()
            .iter()
            .filter(|e| e.provider_type != "custom_openai")
            .map(|e| e.provider_type)
            .filter(|pt| seen.insert(*pt))
            .collect()
    };

    for provider_type in all_providers {
        // Skip providers with no usable key. Two paths:
        //   1. Catalog sync flow: stable `direct_key_{provider_type}` ref
        //   2. Provider sync / Connect AI flow: whatever api_key_ref the model row stores
        // Without this check, models inserted in a prior session (when a key was set)
        // remain enabled and flood the candidate pool after the key is removed.
        let stable_key_ref = format!("direct_key_{provider_type}");
        let stable_key_val = key_store::retrieve_key(&stable_key_ref)
            .await
            .unwrap_or_default();
        let has_stable_key = !stable_key_val.is_empty();
        // Fallback: check every enabled model for this provider for a working key.
        // Three cases for how a key can be stored:
        //   (a) stable ref:   api_key_ref = 'direct_key_openai' → key stored under that name
        //   (b) explicit ref: api_key_ref = some-uuid           → key stored under that uuid
        //   (c) add_model:    api_key_ref = ''                  → key stored under model id (UUID)
        let key_available = if has_stable_key {
            true
        } else {
            let model_rows: Vec<(String, String)> = sqlx::query_as(
                "SELECT id, api_key_ref FROM models
                 WHERE provider_type = ? AND enabled = 1",
            )
            .bind(provider_type)
            .fetch_all(pool)
            .await
            .unwrap_or_default();
            let mut found = false;
            let mut checked: std::collections::HashSet<String> = std::collections::HashSet::new();
            for (model_id, key_ref) in &model_rows {
                // For empty api_key_ref, the key is stored under the model's own UUID.
                let lookup = if key_ref.is_empty() {
                    model_id
                } else {
                    key_ref
                };
                if checked.insert(lookup.clone()) {
                    if !key_store::retrieve_key(lookup)
                        .await
                        .unwrap_or_default()
                        .is_empty()
                    {
                        found = true;
                        break;
                    }
                }
            }
            found
        };
        if !key_available {
            continue;
        }

        // Ensure catalog-sourced models exist for this provider
        ensure_catalog_models_for_provider(provider_type, pool).await;

        // LEFT JOIN so all user-configured models for this provider appear as candidates.
        // Catalog metadata (performance_rank, cost_tier) enriches matched entries.
        // Unmatched user models get rank 99 and fall back to their own cost_tier.
        let pt_str: &str = provider_type;
        // Google's live API returns model names with a "models/" prefix (e.g.
        // "models/gemini-2.5-flash"). The catalog stores the bare name ("gemini-2.5-flash").
        // Strip the prefix in the JOIN condition so synced Google models still resolve
        // to their catalog rank and cost tier.
        let rows = sqlx::query(
            "SELECT m.id AS model_id,
                    COALESCE(ac.id, '') AS catalog_id,
                    m.provider_type,
                    m.model_name,
                    m.enabled,
                    m.auth_status,
                    m.health_status,
                    COALESCE(ac.display_name, m.display_name) AS display_name,
                    COALESCE(ac.performance_rank, 99) AS performance_rank,
                    COALESCE(ac.cost_tier, m.cost_tier, 'mid') AS cost_tier,
                    COALESCE(ac.input_cost_per_mtok, m.input_cost_per_mtok) AS input_cost_per_mtok,
                    COALESCE(ac.output_cost_per_mtok, m.output_cost_per_mtok) AS output_cost_per_mtok,
                    COALESCE(ac.max_context_tokens, m.effective_context_tokens, m.max_context_tokens) AS max_context_tokens
             FROM models m
             LEFT JOIN api_catalog ac
                ON ac.provider_type = m.provider_type
               AND ac.model_name = CASE
                     WHEN m.model_name LIKE 'models/%' THEN SUBSTR(m.model_name, 8)
                     ELSE m.model_name
                   END
               AND ac.active = 1
             WHERE m.provider_type = ?
               AND m.enabled = 1
               AND (m.health_status IS NULL OR m.health_status != 'offline')
             ORDER BY COALESCE(ac.performance_rank, 99) ASC",
        )
        .bind(pt_str)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        for row in rows {
            use sqlx::Row;
            let cost_tier: String = row.try_get("cost_tier").unwrap_or_default();

            // Apply cost_preference filter.
            // "budget" is a hard filter: only cheap/free. "performance" uses soft ranking
            // (all tiers included, premium models ranked first) so fill-remaining slots can
            // draw from cheaper models of the same provider when fewer than target providers
            // are configured. Hard-excluding cheap in performance mode left users with only
            // 1 model when they only had 1 provider configured.
            let include = match cost_preference {
                "budget" => matches!(cost_tier.as_str(), "cheap" | "free"),
                _ => true,
            };

            if !include {
                continue;
            }

            candidates.push(CatalogCandidate {
                model_id: row.try_get("model_id").unwrap_or_default(),
                catalog_id: row.try_get("catalog_id").unwrap_or_default(),
                provider_type: row.try_get("provider_type").unwrap_or_default(),
                model_name: row.try_get("model_name").unwrap_or_default(),
                display_name: row.try_get("display_name").unwrap_or_default(),
                performance_rank: row.try_get("performance_rank").unwrap_or(99),
                cost_tier,
                input_cost_per_mtok: row.try_get("input_cost_per_mtok").ok().flatten(),
                output_cost_per_mtok: row.try_get("output_cost_per_mtok").ok().flatten(),
                max_context_tokens: row.try_get("max_context_tokens").ok().flatten(),
            });
        }
    }

    // Sort by performance_rank globally across all providers, then by cost for balanced.
    // Performance mode: rank by performance_rank first, then cost tier as tiebreaker so
    // premium models are selected first by the diversity pass and cheaper fill-in models
    // appear later (picked only when slots remain after the best models are taken).
    match cost_preference {
        "performance" => {
            let tier_rank = |t: &str| match t {
                "premium" => 0i32,
                "mid" | "paid" => 1,
                "cheap" => 2,
                "free" => 3,
                _ => 4,
            };
            candidates.sort_by(|a, b| {
                a.performance_rank
                    .cmp(&b.performance_rank)
                    .then_with(|| tier_rank(&a.cost_tier).cmp(&tier_rank(&b.cost_tier)))
            });
        }
        "budget" => {
            // Sort cheapest first (lowest input_cost), then by performance
            candidates.sort_by(|a, b| {
                let a_cost = a.input_cost_per_mtok.unwrap_or(f64::MAX);
                let b_cost = b.input_cost_per_mtok.unwrap_or(f64::MAX);
                a_cost
                    .partial_cmp(&b_cost)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.performance_rank.cmp(&b.performance_rank))
            });
        }
        _ => {
            // balanced: sort by performance_rank first, cost as tiebreaker
            candidates.sort_by(|a, b| {
                a.performance_rank.cmp(&b.performance_rank).then_with(|| {
                    let a_cost = a.input_cost_per_mtok.unwrap_or(f64::MAX);
                    let b_cost = b.input_cost_per_mtok.unwrap_or(f64::MAX);
                    a_cost
                        .partial_cmp(&b_cost)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            });
        }
    }

    candidates
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Re-seed the API catalog and ensure all providers with stored keys have their
/// catalog models registered in the models table. Returns the count of models
/// currently registered as online_api.
#[tauri::command]
pub async fn refresh_api_catalog_models(
    state: tauri::State<'_, crate::AppState>,
) -> Result<usize, String> {
    let pool = &*state.pool;
    seed(pool).await;
    for provider_type in catalog_provider_types() {
        ensure_catalog_models_for_provider(provider_type, pool).await;
    }
    crate::commands::models::apply_known_pricing_bulk_force(pool).await;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM models WHERE source_class = 'online_api' AND enabled = 1",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    Ok(count as usize)
}

/// Return the full api_catalog table as JSON for the Settings UI.
#[tauri::command]
pub async fn list_api_catalog(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query(
        "SELECT id, provider_type, model_name, display_name, performance_rank,
                cost_tier, input_cost_per_mtok, output_cost_per_mtok,
                max_context_tokens, supports_vision, supports_reasoning,
                task_strengths, endpoint_url, active, seeded_at, updated_at
         FROM api_catalog
         ORDER BY provider_type ASC, performance_rank ASC",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to list api_catalog: {e}"))?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        use sqlx::Row;
        out.push(serde_json::json!({
            "id":                   row.try_get::<String, _>("id").unwrap_or_default(),
            "provider_type":        row.try_get::<String, _>("provider_type").unwrap_or_default(),
            "model_name":           row.try_get::<String, _>("model_name").unwrap_or_default(),
            "display_name":         row.try_get::<String, _>("display_name").unwrap_or_default(),
            "performance_rank":     row.try_get::<i64, _>("performance_rank").unwrap_or(99),
            "cost_tier":            row.try_get::<String, _>("cost_tier").unwrap_or_default(),
            "input_cost_per_mtok":  row.try_get::<Option<f64>, _>("input_cost_per_mtok").ok().flatten(),
            "output_cost_per_mtok": row.try_get::<Option<f64>, _>("output_cost_per_mtok").ok().flatten(),
            "max_context_tokens":   row.try_get::<Option<i64>, _>("max_context_tokens").ok().flatten(),
            "supports_vision":      row.try_get::<i64, _>("supports_vision").unwrap_or(0) != 0,
            "supports_reasoning":   row.try_get::<i64, _>("supports_reasoning").unwrap_or(0) != 0,
            "task_strengths":       row.try_get::<Option<String>, _>("task_strengths").ok().flatten(),
            "endpoint_url":         row.try_get::<Option<String>, _>("endpoint_url").ok().flatten(),
            "active":               row.try_get::<i64, _>("active").unwrap_or(1) != 0,
            "seeded_at":            row.try_get::<String, _>("seeded_at").unwrap_or_default(),
            "updated_at":           row.try_get::<String, _>("updated_at").unwrap_or_default(),
        }));
    }

    Ok(out)
}
