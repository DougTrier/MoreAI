// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/models.rs — Model Registry Tauri Commands
//! ====================================================
//! Implements all CRUD operations for the Model Registry. Every model
//! connection is stored in SQLite. API keys are routed through key_store,
//! which uses the OS credential vault (SEC-18 primary) or encrypted
//! SQLite fallback — never React state, never Tauri events.
//!
//! Test connection validates URL structure and performs a lightweight
//! HTTP HEAD request to the base endpoint. It does NOT call any AI
//! provider API in Phase 1C — adapter layer is Phase 1D.
//!
//! RULES (AI-1, AI-3, AI-6, SEC-1 through SEC-5):
//! - api_key is accepted once from the form and immediately stored
//! - api_key is NEVER returned to React in any command response
//! - api_key_ref is a reference string only, safe to expose
//! - All DB access uses parameterized queries (SEC-16)
//!
//! -- COMMANDS --
//!   list_models()                    -> Vec<ModelRecord>
//!   create_model(input)              -> ModelRecord
//!   update_model(id, input)          -> ModelRecord
//!   delete_model(id)                 -> ()
//!   toggle_model_enabled(id, enabled)-> ()
//!   test_model_connection(id)        -> ConnectionTestResult

use crate::{key_store, AppState};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

// ── Public types returned to React ──────────────────────────────────────────

/// A model record safe to send to React. Never includes the raw API key.
#[derive(Debug, Serialize, Clone)]
pub struct ModelRecord {
    pub id: String,
    pub display_name: String,
    pub provider_type: String,
    pub endpoint_url: String,
    pub source_class: String,
    pub api_key_ref: String, // lookup ref only — never the key
    pub key_hint: String,    // e.g. "...4f2a" for display
    pub model_name: String,
    pub enabled: bool,
    pub supports_streaming: bool,
    pub cert_fingerprint: Option<String>,
    pub health_status: Option<String>,
    pub last_seen_at: Option<String>,
    pub last_latency_ms: Option<i64>,
    pub availability_status: String,
    pub deprecated_at: Option<String>,
    pub deprecated_reason: Option<String>,
    pub cost_tier: String,
    pub shareable: bool,
    pub max_context_tokens: Option<i64>,
    pub supports_vision: bool,
    pub pricing_url: Option<String>,
    pub input_cost_per_mtok: Option<f64>,
    pub output_cost_per_mtok: Option<f64>,
    pub pricing_source_kind: String,
    pub pricing_source_url: Option<String>,
    pub pricing_checked_at: Option<String>,
    pub pricing_observed_at: Option<String>,
    pub pricing_confidence: String,
    pub pricing_note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub selection_status: String,
    pub last_verified_at: Option<String>,
    pub effective_context_tokens: Option<i64>,
    pub context_safety_margin_pct: Option<f64>,
    pub can_orchestrate: bool,
    pub benchmark_source: Option<String>,
    pub benchmark_source_url: Option<String>,
    pub benchmark_source_model_name: Option<String>,
    pub benchmark_source_provider_name: Option<String>,
    pub benchmark_mode: Option<String>,
    pub benchmark_overall_score: Option<f64>,
    pub benchmark_agentic_score: Option<f64>,
    pub benchmark_coding_score: Option<f64>,
    pub benchmark_reasoning_score: Option<f64>,
    pub benchmark_instruction_score: Option<f64>,
    pub benchmark_math_score: Option<f64>,
    pub benchmark_knowledge_score: Option<f64>,
    pub benchmark_multimodal_score: Option<f64>,
    pub benchmark_confidence: Option<String>,
    pub benchmark_source_last_updated: Option<String>,
    pub benchmark_retrieved_at: Option<String>,
    /// Active role badges earned in the Colosseum (score ≥ current threshold).
    /// e.g. ["conductor", "planner"]. Empty until first Colosseum evaluation.
    pub role_badges: Vec<String>,
    /// Normalized catalog offering_id if this model has been ingested (None during transition).
    /// When present, execution should prefer the gateway using this ID.
    pub offering_id: Option<String>,
}

/// Result of a test connection attempt.
#[derive(Debug, Serialize)]
pub struct ConnectionTestResult {
    pub model_id: String,
    pub valid_config: bool,
    pub reachable: Option<bool>,
    pub status_code: Option<u16>,
    pub error: Option<String>,
}

// ── Input types received from React ─────────────────────────────────────────

/// Input for creating or updating a model. api_key is accepted here and
/// immediately routed to key_store — it is NEVER stored in AppState.
#[derive(Debug, Deserialize)]
pub struct ModelInput {
    pub display_name: String,
    pub provider_type: String,
    pub endpoint_url: String,
    pub source_class: String,
    pub api_key: Option<String>, // None = no change on update; "" = clear key
    pub model_name: String,
    pub enabled: bool,
    pub supports_streaming: bool,
    pub cert_fingerprint: Option<String>,
    pub cost_tier: String,
    pub shareable: bool,
    pub max_context_tokens: Option<i64>,
}

fn stable_online_key_ref(
    provider_type: &str,
    endpoint_url: &str,
    source_class: &str,
) -> Option<&'static str> {
    if source_class != "online_api" {
        return None;
    }

    let provider = provider_type.to_ascii_lowercase();
    let endpoint = endpoint_url.to_ascii_lowercase();
    match provider.as_str() {
        "openai" | "azure_openai" => Some("direct_key_openai"),
        "anthropic" => Some("direct_key_anthropic"),
        "google" => Some("direct_key_google"),
        "deepseek" => Some("direct_key_deepseek"),
        "mistral" | "mistralai" => Some("direct_key_mistral"),
        "xai" => Some("direct_key_xai"),
        "groq" => Some("direct_key_groq"),
        "openrouter" => Some("openrouter_api_key"),
        _ if endpoint.contains("openrouter.ai") => Some("openrouter_api_key"),
        _ => None,
    }
}

fn effective_api_key_ref_for_input(input: &ModelInput, model_id: &str) -> String {
    stable_online_key_ref(
        &input.provider_type,
        &input.endpoint_url,
        &input.source_class,
    )
    .map(str::to_string)
    .unwrap_or_else(|| model_id.to_string())
}

fn push_unique_key_ref(refs: &mut Vec<String>, key_ref: impl Into<String>) {
    let key_ref = key_ref.into();
    let key_ref = key_ref.trim();
    if key_ref.is_empty() || refs.iter().any(|existing| existing == key_ref) {
        return;
    }
    refs.push(key_ref.to_string());
}

fn stable_provider_key_refs(provider_type: &str) -> Vec<String> {
    let provider = provider_type.trim().to_ascii_lowercase();
    let mut refs = Vec::new();
    if provider == "openrouter" {
        push_unique_key_ref(&mut refs, "openrouter_api_key");
        push_unique_key_ref(&mut refs, "direct_key_openrouter");
    } else if !provider.is_empty() {
        push_unique_key_ref(&mut refs, format!("direct_key_{provider}"));
    }
    refs
}

fn is_stable_provider_key_ref(api_key_ref: &str) -> bool {
    let clean = api_key_ref.trim();
    clean == "openrouter_api_key" || clean.starts_with("direct_key_")
}

fn should_delete_single_model_key_ref(model_id: &str, api_key_ref: &str) -> bool {
    let clean = api_key_ref.trim();
    !clean.is_empty() && clean != model_id && !is_stable_provider_key_ref(clean)
}

fn collect_provider_key_refs_for_delete<I>(provider_type: &str, rows: I) -> Vec<String>
where
    I: IntoIterator<Item = (String, String)>,
{
    let mut key_refs_to_delete = Vec::new();
    for (id, api_key_ref) in rows {
        push_unique_key_ref(&mut key_refs_to_delete, id);
        push_unique_key_ref(&mut key_refs_to_delete, api_key_ref);
    }
    for key_ref in stable_provider_key_refs(provider_type) {
        push_unique_key_ref(&mut key_refs_to_delete, key_ref);
    }
    key_refs_to_delete
}

fn should_soft_delete_model(source_class: Option<&str>) -> bool {
    matches!(source_class, Some("online_api"))
}

#[derive(Clone, Copy, Default)]
struct ModelRuntimeHints {
    context_tokens: Option<i64>,
    latency_ms: Option<i64>,
}

fn is_local_llm_record(provider_type: &str, source_class: &str) -> bool {
    source_class == "local_llm"
        || matches!(
            provider_type,
            "ollama" | "llama_cpp" | "lm_studio" | "vllm" | "bitnet"
        )
}

fn explicit_context_tokens_from_name(model_name: &str) -> Option<i64> {
    let lower = model_name.to_ascii_lowercase();
    if lower.contains("1m") || lower.contains("1000k") {
        return Some(1_000_000);
    }

    let re = regex::Regex::new(r"(?i)(?:^|[^a-z0-9])(\d{1,4})\s*k(?:[^a-z0-9]|$)").ok()?;
    for cap in re.captures_iter(model_name) {
        let Some(k) = cap.get(1).and_then(|m| m.as_str().parse::<i64>().ok()) else {
            continue;
        };
        // Avoid treating quantization names such as q4_K_M as a 4K context.
        if (8..=2048).contains(&k) {
            return Some(k * 1_000);
        }
    }
    None
}

pub fn infer_local_context_tokens(
    provider_type: &str,
    source_class: &str,
    model_name: &str,
) -> Option<i64> {
    if !is_local_llm_record(provider_type, source_class) {
        return None;
    }

    if let Some(tokens) = explicit_context_tokens_from_name(model_name) {
        return Some(tokens);
    }

    let name = model_name.to_ascii_lowercase();
    if name.contains("llama3.1") || name.contains("llama3.2") || name.contains("llama3.3") {
        return Some(128_000);
    }
    if name.contains("llama3") {
        return Some(8_192);
    }
    if name.contains("llama2") || name.contains("llava") {
        return Some(4_096);
    }
    if name.contains("gemma3") || name.contains("deepseek-coder-v2") || name.contains("gpt-oss") {
        return Some(128_000);
    }
    if name.contains("gemma2") || name.contains("codellama") {
        return Some(8_192);
    }
    if name.contains("qwen3")
        || name.contains("qwen2.5")
        || name.contains("qwen2")
        || name.contains("mistral")
        || name.contains("mixtral")
        || name.contains("deepseek")
    {
        return Some(32_000);
    }

    Some(4_096)
}

fn positive_latency_ms(value: f64) -> Option<i64> {
    if value.is_finite() && value > 0.0 {
        Some(value.round() as i64)
    } else {
        None
    }
}

async fn load_model_runtime_hints(
    pool: &sqlx::SqlitePool,
) -> std::collections::HashMap<String, ModelRuntimeHints> {
    use sqlx::Row;

    let mut hints = std::collections::HashMap::<String, ModelRuntimeHints>::new();

    if let Ok(rows) = sqlx::query(
        "SELECT model_id, context_k, latency_avg_ms
         FROM model_performance_profiles",
    )
    .fetch_all(pool)
    .await
    {
        for row in rows {
            let Ok(model_id) = row.try_get::<String, _>("model_id") else {
                continue;
            };
            let entry = hints.entry(model_id).or_default();
            if entry.context_tokens.is_none() {
                let context_k = row.try_get::<Option<i64>, _>("context_k").ok().flatten();
                entry.context_tokens = context_k.filter(|k| *k > 0).map(|k| k * 1_000);
            }
            if entry.latency_ms.is_none() {
                let latency = row
                    .try_get::<Option<f64>, _>("latency_avg_ms")
                    .ok()
                    .flatten()
                    .and_then(positive_latency_ms);
                entry.latency_ms = latency;
            }
        }
    }

    if let Ok(rows) = sqlx::query(
        "SELECT model_id, latency_ms
         FROM execution_metrics
         WHERE latency_ms IS NOT NULL AND latency_ms > 0
         ORDER BY COALESCE(end_ts, start_ts) DESC
         LIMIT 1000",
    )
    .fetch_all(pool)
    .await
    {
        for row in rows {
            let Ok(model_id) = row.try_get::<String, _>("model_id") else {
                continue;
            };
            let entry = hints.entry(model_id).or_default();
            if entry.latency_ms.is_none() {
                entry.latency_ms = row.try_get::<Option<i64>, _>("latency_ms").ok().flatten();
            }
        }
    }

    hints
}

async fn store_model_input_key(
    key_ref: &str,
    model_id: &str,
    input: &ModelInput,
) -> Result<String, String> {
    let Some(raw_key) = input.api_key.as_deref() else {
        return Ok(key_store::get_key_hint(key_ref).await);
    };
    let raw_key = raw_key.trim();
    if raw_key.is_empty() {
        return Ok(key_store::get_key_hint(key_ref).await);
    }

    key_store::store_key(key_ref, raw_key).await?;

    // Preserve legacy model-id lookup while all call sites migrate to stable
    // provider references. This is a fallback only; the stable ref is canonical.
    if key_ref != model_id {
        let _ = key_store::store_key(model_id, raw_key).await;
    }
    if key_ref == "openrouter_api_key" {
        key_store::store_key("direct_key_openrouter", raw_key).await?;
    }

    Ok(key_store::key_hint(raw_key))
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// List all models in the registry. Keys are never included.
/// Role badges (earned via Colosseum) are merged in from model_scores.db.
#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> Result<Vec<ModelRecord>, String> {
    let rows = sqlx::query(
        "SELECT id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                 model_name, enabled, supports_streaming, cert_fingerprint, health_status, last_seen_at, last_latency_ms,
                 availability_status, deprecated_at, deprecated_reason,
                 cost_tier, shareable, max_context_tokens, supports_vision,
                 pricing_url, input_cost_per_mtok, output_cost_per_mtok,
                 pricing_source_kind, pricing_source_url, pricing_checked_at,
                 pricing_observed_at, pricing_confidence, pricing_note,
                 created_at, updated_at, selection_status, last_verified_at,
                 effective_context_tokens, context_safety_margin_pct, can_orchestrate
         FROM model_selection_view
         ORDER BY COALESCE(input_cost_per_mtok, 999) ASC, display_name ASC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to list models: {e}"))?;

    // Fetch active role badges from model_scores.db (separate DB — single call).
    let badges_map = crate::score_store::get_all_active_badges().await;

    // Fetch normalized offering IDs for models that have been ingested.
    // Keyed by legacy model UUID → offering_id.
    let offering_map: std::collections::HashMap<String, String> = sqlx::query(
        "SELECT alias_value, offering_id FROM model_aliases WHERE alias_source IN ('provider_sync','0305_backfill')"
    )
    .fetch_all(&*state.pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|r: sqlx::sqlite::SqliteRow| {
        use sqlx::Row;
        let k: String = r.try_get("alias_value").ok()?;
        let v: String = r.try_get("offering_id").ok()?;
        Some((k, v))
    })
    .collect();

    let benchmark_map =
        crate::commands::benchmark_metrics::load_benchmark_summaries_for_models(&*state.pool)
            .await
            .unwrap_or_default();
    let runtime_hints = load_model_runtime_hints(&*state.pool).await;

    let mut records = Vec::new();
    for row in rows {
        use sqlx::Row;
        let id: String = row.get("id");
        let hint = key_store::get_key_hint(&id).await;
        let role_badges = badges_map.get(&id).cloned().unwrap_or_default();
        let offering_id = offering_map.get(&id).cloned();
        let benchmark = benchmark_map.get(&id);
        let display_name: String = row.get("display_name");
        let provider_type: String = row.get("provider_type");
        let source_class: String = row.get("source_class");
        let model_name: String = row.get("model_name");
        let runtime_hint = runtime_hints.get(&id).copied().unwrap_or_default();
        let max_context_tokens: Option<i64> = row
            .get::<Option<i64>, _>("max_context_tokens")
            .or(runtime_hint.context_tokens)
            .or_else(|| infer_local_context_tokens(&provider_type, &source_class, &model_name));
        let context_safety_margin_pct: Option<f64> = row.get("context_safety_margin_pct");
        let effective_context_tokens: Option<i64> = row
            .get::<Option<i64>, _>("effective_context_tokens")
            .or_else(|| {
                max_context_tokens.map(|tokens| {
                    ((tokens as f64) * context_safety_margin_pct.unwrap_or(0.85)).round() as i64
                })
            });
        let last_latency_ms: Option<i64> = row
            .get::<Option<i64>, _>("last_latency_ms")
            .or(runtime_hint.latency_ms);
        let can_orchestrate_db = row.try_get::<i64, _>("can_orchestrate").unwrap_or_default() != 0;
        let has_conductor_badge = role_badges.iter().any(|badge| badge == "conductor");
        let inferred_can_orchestrate =
            crate::commands::benchmark_metrics::inferred_conductor_capability(
                &display_name,
                &provider_type,
                &source_class,
                &model_name,
                max_context_tokens,
                effective_context_tokens,
                benchmark,
            );
        let can_orchestrate = has_conductor_badge
            || inferred_can_orchestrate
            || (can_orchestrate_db && benchmark.is_none());

        records.push(ModelRecord {
            id,
            display_name,
            provider_type,
            endpoint_url: row.get("endpoint_url"),
            source_class,
            api_key_ref: row.get("api_key_ref"),
            key_hint: hint,
            model_name,
            enabled: row.get::<i64, _>("enabled") != 0,
            supports_streaming: row.get::<i64, _>("supports_streaming") != 0,
            cert_fingerprint: row.get("cert_fingerprint"),
            health_status: row.get("health_status"),
            last_seen_at: row.get("last_seen_at"),
            last_latency_ms,
            availability_status: row
                .try_get("availability_status")
                .unwrap_or_else(|_| "unknown".to_string()),
            deprecated_at: row.try_get("deprecated_at").ok().flatten(),
            deprecated_reason: row.try_get("deprecated_reason").ok().flatten(),
            cost_tier: row.get("cost_tier"),
            shareable: row.get::<i64, _>("shareable") != 0,
            max_context_tokens,
            supports_vision: row.get::<i64, _>("supports_vision") != 0,
            pricing_url: row.get("pricing_url"),
            input_cost_per_mtok: row.get("input_cost_per_mtok"),
            output_cost_per_mtok: row.get("output_cost_per_mtok"),
            pricing_source_kind: row
                .try_get("pricing_source_kind")
                .unwrap_or_else(|_| "unknown".to_string()),
            pricing_source_url: row.try_get("pricing_source_url").ok().flatten(),
            pricing_checked_at: row.try_get("pricing_checked_at").ok().flatten(),
            pricing_observed_at: row.try_get("pricing_observed_at").ok().flatten(),
            pricing_confidence: row
                .try_get("pricing_confidence")
                .unwrap_or_else(|_| "unknown".to_string()),
            pricing_note: row.try_get("pricing_note").ok().flatten(),
            created_at: row.try_get("created_at").unwrap_or_default(),
            updated_at: row.try_get("updated_at").unwrap_or_default(),
            selection_status: row
                .try_get("selection_status")
                .unwrap_or_else(|_| "selectable".to_string()),
            last_verified_at: row.get("last_verified_at"),
            effective_context_tokens,
            context_safety_margin_pct,
            can_orchestrate,
            benchmark_source: benchmark.map(|m| m.source.clone()),
            benchmark_source_url: benchmark.and_then(|m| m.source_url.clone()),
            benchmark_source_model_name: benchmark.map(|m| m.source_model_name.clone()),
            benchmark_source_provider_name: benchmark.and_then(|m| m.source_provider_name.clone()),
            benchmark_mode: benchmark.and_then(|m| m.benchmark_mode.clone()),
            benchmark_overall_score: benchmark.and_then(|m| m.overall_score),
            benchmark_agentic_score: benchmark.and_then(|m| m.agentic_score),
            benchmark_coding_score: benchmark.and_then(|m| m.coding_score),
            benchmark_reasoning_score: benchmark.and_then(|m| m.reasoning_score),
            benchmark_instruction_score: benchmark.and_then(|m| m.instruction_following_score),
            benchmark_math_score: benchmark.and_then(|m| m.math_score),
            benchmark_knowledge_score: benchmark.and_then(|m| m.knowledge_score),
            benchmark_multimodal_score: benchmark.and_then(|m| m.multimodal_score),
            benchmark_confidence: benchmark.map(|m| m.confidence.clone()),
            benchmark_source_last_updated: benchmark.and_then(|m| m.source_last_updated.clone()),
            benchmark_retrieved_at: benchmark.and_then(|m| m.retrieved_at.clone()),
            role_badges,
            offering_id,
        });
    }
    Ok(records)
}

/// Create a new model. Stores the API key immediately via key_store.
/// Returns the new record — never includes the raw key.
#[tauri::command]
pub async fn create_model(
    input: ModelInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<ModelRecord, String> {
    validate_provider_type(&input.provider_type)?;
    validate_url(&input.endpoint_url)?;

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let enabled_int = if input.enabled { 1 } else { 0 };
    let streaming_int = if input.supports_streaming { 1 } else { 0 };

    let shareable_int = if input.shareable { 1 } else { 0 };
    let api_key_ref = effective_api_key_ref_for_input(&input, &id);
    let api_key_ref_db = api_key_ref.clone();

    let insert_result = sqlx::query!(
        "INSERT INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cert_fingerprint, cost_tier, shareable, max_context_tokens, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        input.display_name,
        input.provider_type,
        input.endpoint_url,
        input.source_class,
        api_key_ref_db,
        input.model_name,
        enabled_int,
        streaming_int,
        input.cert_fingerprint,
        input.cost_tier,
        shareable_int,
        input.max_context_tokens,
        now,
        now
    )
    .execute(&*state.pool)
    .await;

    // For Ollama models, a UNIQUE constraint hit means the model is already registered.
    // Return the existing record instead of failing — the UI's stale state caused the
    // duplicate attempt; silently succeeding keeps the flow intact.
    if let Err(ref e) = insert_result {
        let msg = e.to_string();
        if input.provider_type == "ollama" && msg.contains("UNIQUE constraint failed") {
            if let Ok(Some(existing)) = sqlx::query!(
                r#"SELECT id, display_name, provider_type, endpoint_url, source_class,
                          model_name, enabled, supports_streaming, cert_fingerprint,
                          cost_tier, shareable, max_context_tokens, created_at, updated_at
                   FROM models WHERE model_name = ? AND provider_type = 'ollama' LIMIT 1"#,
                input.model_name
            )
            .fetch_optional(&*state.pool)
            .await
            {
                let _ = app.emit("models:updated", ());
                return Ok(ModelRecord {
                    id: existing.id.clone(),
                    display_name: existing.display_name,
                    provider_type: existing.provider_type,
                    endpoint_url: existing.endpoint_url,
                    source_class: existing.source_class,
                    api_key_ref: existing.id,
                    key_hint: String::new(),
                    model_name: existing.model_name,
                    enabled: existing.enabled != 0,
                    supports_streaming: existing.supports_streaming != 0,
                    cert_fingerprint: existing.cert_fingerprint,
                    health_status: None,
                    last_seen_at: None,
                    last_latency_ms: None,
                    availability_status: "available".to_string(),
                    deprecated_at: None,
                    deprecated_reason: None,
                    cost_tier: existing.cost_tier,
                    shareable: existing.shareable != 0,
                    max_context_tokens: existing.max_context_tokens,
                    supports_vision: false,
                    pricing_url: None,
                    input_cost_per_mtok: None,
                    output_cost_per_mtok: None,
                    pricing_source_kind: "unknown".to_string(),
                    pricing_source_url: None,
                    pricing_checked_at: None,
                    pricing_observed_at: None,
                    pricing_confidence: "unknown".to_string(),
                    pricing_note: None,
                    created_at: existing.created_at,
                    updated_at: existing.updated_at,
                    selection_status: "selectable".to_string(),
                    last_verified_at: None,
                    effective_context_tokens: None,
                    context_safety_margin_pct: None,
                    can_orchestrate: false,
                    benchmark_source: None,
                    benchmark_source_url: None,
                    benchmark_source_model_name: None,
                    benchmark_source_provider_name: None,
                    benchmark_mode: None,
                    benchmark_overall_score: None,
                    benchmark_agentic_score: None,
                    benchmark_coding_score: None,
                    benchmark_reasoning_score: None,
                    benchmark_instruction_score: None,
                    benchmark_math_score: None,
                    benchmark_knowledge_score: None,
                    benchmark_multimodal_score: None,
                    benchmark_confidence: None,
                    benchmark_source_last_updated: None,
                    benchmark_retrieved_at: None,
                    role_badges: vec![],
                    offering_id: None,
                });
            }
        }
    }
    insert_result.map_err(|e| format!("Failed to create model: {e}"))?;
    patch_model_pricing(&*state.pool, &id, &input.provider_type, &input.model_name).await;

    let key_hint = store_model_input_key(&api_key_ref, &id, &input).await?;
    if input.source_class == "online_api" && !key_hint.is_empty() {
        crate::api_catalog::clear_stale_offline_for_keyed_providers(&*state.pool).await;
    }

    let record = ModelRecord {
        id: id.clone(),
        display_name: input.display_name,
        provider_type: input.provider_type,
        endpoint_url: input.endpoint_url,
        source_class: input.source_class,
        api_key_ref: api_key_ref.clone(),
        key_hint,
        model_name: input.model_name,
        enabled: input.enabled,
        supports_streaming: input.supports_streaming,
        cert_fingerprint: input.cert_fingerprint,
        health_status: None,
        last_seen_at: None,
        last_latency_ms: None,
        availability_status: "available".to_string(),
        deprecated_at: None,
        deprecated_reason: None,
        cost_tier: input.cost_tier,
        shareable: input.shareable,
        max_context_tokens: input.max_context_tokens,
        supports_vision: false,
        pricing_url: None,
        input_cost_per_mtok: None,
        output_cost_per_mtok: None,
        pricing_source_kind: "unknown".to_string(),
        pricing_source_url: None,
        pricing_checked_at: None,
        pricing_observed_at: None,
        pricing_confidence: "unknown".to_string(),
        pricing_note: None,
        created_at: now.clone(),
        updated_at: now,
        selection_status: "selectable".to_string(),
        last_verified_at: None,
        effective_context_tokens: None,
        context_safety_margin_pct: None,
        can_orchestrate: false,
        benchmark_source: None,
        benchmark_source_url: None,
        benchmark_source_model_name: None,
        benchmark_source_provider_name: None,
        benchmark_mode: None,
        benchmark_overall_score: None,
        benchmark_agentic_score: None,
        benchmark_coding_score: None,
        benchmark_reasoning_score: None,
        benchmark_instruction_score: None,
        benchmark_math_score: None,
        benchmark_knowledge_score: None,
        benchmark_multimodal_score: None,
        benchmark_confidence: None,
        benchmark_source_last_updated: None,
        benchmark_retrieved_at: None,
        role_badges: vec![],
        offering_id: None,
    };
    let _ = app.emit("models:updated", ());
    Ok(record)
}

/// Update an existing model. If api_key is provided and non-empty,
/// replaces the stored key. If None, key is unchanged.
#[tauri::command]
pub async fn update_model(
    id: String,
    input: ModelInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<ModelRecord, String> {
    validate_provider_type(&input.provider_type)?;
    validate_url(&input.endpoint_url)?;

    let now = chrono::Utc::now().to_rfc3339();
    let enabled_int = if input.enabled { 1 } else { 0 };
    let streaming_int = if input.supports_streaming { 1 } else { 0 };

    let shareable_int = if input.shareable { 1 } else { 0 };
    let api_key_ref = effective_api_key_ref_for_input(&input, &id);
    let api_key_ref_db = api_key_ref.clone();

    let rows_affected = sqlx::query!(
        "UPDATE models SET
           display_name = ?, provider_type = ?, endpoint_url = ?, source_class = ?, api_key_ref = ?,
           model_name = ?, enabled = ?, supports_streaming = ?, cert_fingerprint = ?,
           cost_tier = ?, shareable = ?, max_context_tokens = ?, updated_at = ?
         WHERE id = ?",
        input.display_name,
        input.provider_type,
        input.endpoint_url,
        input.source_class,
        api_key_ref_db,
        input.model_name,
        enabled_int,
        streaming_int,
        input.cert_fingerprint,
        input.cost_tier,
        shareable_int,
        input.max_context_tokens,
        now,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to update model: {e}"))?
    .rows_affected();

    if rows_affected == 0 {
        return Err(format!("Model not found: {id}"));
    }

    let key_hint = store_model_input_key(&api_key_ref, &id, &input).await?;
    if input.source_class == "online_api" && !key_hint.is_empty() {
        crate::api_catalog::clear_stale_offline_for_keyed_providers(&*state.pool).await;
    }

    let record = ModelRecord {
        id: id.clone(),
        display_name: input.display_name,
        provider_type: input.provider_type,
        endpoint_url: input.endpoint_url,
        source_class: input.source_class,
        api_key_ref: api_key_ref.clone(),
        key_hint,
        model_name: input.model_name,
        enabled: input.enabled,
        supports_streaming: input.supports_streaming,
        cert_fingerprint: input.cert_fingerprint,
        health_status: None,
        last_seen_at: None,
        last_latency_ms: None,
        availability_status: "available".to_string(),
        deprecated_at: None,
        deprecated_reason: None,
        cost_tier: input.cost_tier,
        shareable: input.shareable,
        max_context_tokens: input.max_context_tokens,
        supports_vision: false,
        pricing_url: None,
        input_cost_per_mtok: None,
        output_cost_per_mtok: None,
        pricing_source_kind: "unknown".to_string(),
        pricing_source_url: None,
        pricing_checked_at: None,
        pricing_observed_at: None,
        pricing_confidence: "unknown".to_string(),
        pricing_note: None,
        created_at: String::new(),
        updated_at: now,
        selection_status: "selectable".to_string(),
        last_verified_at: None,
        effective_context_tokens: None,
        context_safety_margin_pct: None,
        can_orchestrate: false,
        benchmark_source: None,
        benchmark_source_url: None,
        benchmark_source_model_name: None,
        benchmark_source_provider_name: None,
        benchmark_mode: None,
        benchmark_overall_score: None,
        benchmark_agentic_score: None,
        benchmark_coding_score: None,
        benchmark_reasoning_score: None,
        benchmark_instruction_score: None,
        benchmark_math_score: None,
        benchmark_knowledge_score: None,
        benchmark_multimodal_score: None,
        benchmark_confidence: None,
        benchmark_source_last_updated: None,
        benchmark_retrieved_at: None,
        role_badges: vec![],
        offering_id: None,
    };
    let _ = app.emit("models:updated", ());
    Ok(record)
}

/// Update only the IDE context window and safe working budget for one model.
/// This keeps IDE context tuning separate from provider URLs and key refs.
#[tauri::command]
pub async fn set_model_context_override(
    id: String,
    max_context_tokens: Option<i64>,
    effective_context_tokens: Option<i64>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    const MIN_CONTEXT_TOKENS: i64 = 1024;
    const MAX_CONTEXT_TOKENS: i64 = 2_000_000;

    let margin = match (max_context_tokens, effective_context_tokens) {
        (None, None) => None,
        (Some(max), Some(effective)) => {
            if !(MIN_CONTEXT_TOKENS..=MAX_CONTEXT_TOKENS).contains(&max) {
                return Err(format!(
                    "Context window must be between {MIN_CONTEXT_TOKENS} and {MAX_CONTEXT_TOKENS} tokens."
                ));
            }
            if !(MIN_CONTEXT_TOKENS..=MAX_CONTEXT_TOKENS).contains(&effective) {
                return Err(format!(
                    "Safe context budget must be between {MIN_CONTEXT_TOKENS} and {MAX_CONTEXT_TOKENS} tokens."
                ));
            }
            if effective > max {
                return Err(
                    "Safe context budget cannot be larger than the context window.".to_string(),
                );
            }
            Some((effective as f64 / max as f64).clamp(0.05, 1.0))
        }
        _ => {
            return Err(
                "Provide both context window and safe budget, or clear both values.".to_string(),
            );
        }
    };

    let now = chrono::Utc::now().to_rfc3339();
    let rows_affected = sqlx::query(
        "UPDATE models
         SET max_context_tokens = ?, effective_context_tokens = ?, context_safety_margin_pct = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(max_context_tokens)
    .bind(effective_context_tokens)
    .bind(margin)
    .bind(now)
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to update model context override: {e}"))?
    .rows_affected();

    if rows_affected == 0 {
        return Err(format!("Model not found: {id}"));
    }

    let _ = app.emit("models:updated", ());
    Ok(())
}

/// Clear all stored API keys from keys.db and OS vault.
/// Does NOT delete models — only the keys. Models will show "no key" until re-entered.
#[tauri::command]
pub async fn clear_all_api_keys(
    _state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    let deleted = key_store::clear_all_keys()
        .await
        .map_err(|e| format!("Failed to clear API keys: {e}"))?;
    let _ = app.emit("models:updated", ());
    Ok(deleted)
}

/// Delete ALL models and their associated API keys from all backends.
#[tauri::command]
pub async fn clear_all_models(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    key_store::clear_all_keys()
        .await
        .map_err(|e| format!("Failed to clear API keys: {e}"))?;

    let deleted = sqlx::query!("DELETE FROM models")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to clear models: {e}"))?
        .rows_affected();

    let _ = app.emit("models:updated", ());
    Ok(deleted)
}

/// Delete all models for a provider type and their associated API keys.
/// Handles both per-model keys (manually added) and shared stable catalog key refs.
#[tauri::command]
pub async fn delete_provider_models(
    provider_type: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    let pool = &*state.pool;

    // Collect all model IDs and key refs for this provider. Provider disconnect
    // intentionally removes both per-model refs and shared stable provider refs.
    let rows = sqlx::query(
        "SELECT id, COALESCE(api_key_ref, '') AS api_key_ref FROM models WHERE provider_type = ?",
    )
    .bind(&provider_type)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let mut provider_rows = Vec::new();
    for row in &rows {
        use sqlx::Row;
        let id: String = row.try_get("id").map_err(|e| format!("DB error: {e}"))?;
        let api_key_ref: String = row
            .try_get("api_key_ref")
            .map_err(|e| format!("DB error: {e}"))?;
        provider_rows.push((id, api_key_ref));
    }
    let key_refs_to_delete = collect_provider_key_refs_for_delete(&provider_type, provider_rows);
    for key_ref in key_refs_to_delete {
        let _ = crate::key_store::delete_key(&key_ref).await;
    }

    // Delete all model rows for this provider.
    let deleted = sqlx::query!("DELETE FROM models WHERE provider_type = ?", provider_type)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to delete models: {e}"))?
        .rows_affected();

    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());
    Ok(deleted)
}

/// Delete a model and its associated API key from all backends.
/// For catalog-seeded online_api models, uses a soft-delete (user_deleted = 1) so the
/// tombstone row blocks api_catalog::ensure_catalog_models_for_provider from re-inserting
/// the model on the next startup or catalog refresh. Non-catalog models are hard-deleted.
#[tauri::command]
pub async fn delete_model(
    id: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let row = sqlx::query(
        "SELECT source_class, COALESCE(api_key_ref, '') AS api_key_ref FROM models WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    let source_class = row.as_ref().and_then(|row| {
        use sqlx::Row;
        row.try_get::<String, _>("source_class").ok()
    });
    let api_key_ref = row
        .as_ref()
        .and_then(|row| {
            use sqlx::Row;
            row.try_get::<String, _>("api_key_ref").ok()
        })
        .unwrap_or_default();

    // Delete the per-model key ref regardless of delete strategy. Shared stable
    // provider refs are retained for catalog/provider rows unless the provider
    // disconnect or bulk-clear path explicitly removes them.
    let _ = key_store::delete_key(&id).await;
    if should_delete_single_model_key_ref(&id, &api_key_ref) {
        let _ = key_store::delete_key(&api_key_ref).await;
    }

    let now = chrono::Utc::now().to_rfc3339();
    let rows_affected = if should_soft_delete_model(source_class.as_deref()) {
        // Soft-delete: tombstone prevents catalog re-seeding this model
        sqlx::query("UPDATE models SET user_deleted = 1, enabled = 0, updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&id)
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("Failed to delete model: {e}"))?
            .rows_affected()
    } else {
        sqlx::query("DELETE FROM models WHERE id = ?")
            .bind(&id)
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("Failed to delete model: {e}"))?
            .rows_affected()
    };

    if rows_affected == 0 {
        return Err(format!("Model not found: {id}"));
    }
    let _ = app.emit("models:updated", ());
    let _ = app.emit("swarms:updated", ());
    Ok(())
}

/// Enable or disable a model without touching other fields.
#[tauri::command]
pub async fn toggle_model_enabled(
    id: String,
    enabled: bool,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let enabled_int = if enabled { 1 } else { 0 };
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query!(
        "UPDATE models SET enabled = ?, updated_at = ? WHERE id = ?",
        enabled_int,
        now,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to toggle model: {e}"))?;
    let _ = app.emit("models:updated", ());
    Ok(())
}

/// Inferred capabilities for a single model returned by the scan.
/// Serialised and sent to the frontend so the UI can display accurate badges.
#[derive(serde::Serialize, Clone)]
pub struct ScannedModel {
    pub id: String,
    /// Functional category: "chat" | "reasoning" | "embedding" | "image_gen" | "audio" | "moderation" | "unknown"
    pub kind: String,
    pub vision: bool,
    pub tools: bool,
    pub streaming: bool,
    /// Approximate context window in thousands of tokens, if known.
    pub context_k: Option<u32>,
    /// Human-readable note shown below the model name (deprecation warning, quirk, etc.)
    pub note: Option<String>,
}

impl ScannedModel {
    fn chat(
        id: &str,
        vision: bool,
        tools: bool,
        streaming: bool,
        context_k: Option<u32>,
        note: Option<&str>,
    ) -> Self {
        Self {
            id: id.to_string(),
            kind: "chat".into(),
            vision,
            tools,
            streaming,
            context_k,
            note: note.map(str::to_string),
        }
    }
    fn reasoning(
        id: &str,
        vision: bool,
        streaming: bool,
        context_k: Option<u32>,
        note: Option<&str>,
    ) -> Self {
        Self {
            id: id.to_string(),
            kind: "reasoning".into(),
            vision,
            tools: true,
            streaming,
            context_k,
            note: note.map(str::to_string),
        }
    }
    fn embedding(id: &str) -> Self {
        Self {
            id: id.to_string(),
            kind: "embedding".into(),
            vision: false,
            tools: false,
            streaming: false,
            context_k: None,
            note: Some("Vector embeddings — not a chat model".into()),
        }
    }
    fn image_gen(id: &str) -> Self {
        Self {
            id: id.to_string(),
            kind: "image_gen".into(),
            vision: false,
            tools: false,
            streaming: false,
            context_k: None,
            note: Some("Image generation — not a chat model".into()),
        }
    }
    fn audio(id: &str, note: &str) -> Self {
        Self {
            id: id.to_string(),
            kind: "audio".into(),
            vision: false,
            tools: false,
            streaming: false,
            context_k: None,
            note: Some(note.into()),
        }
    }
    fn moderation(id: &str) -> Self {
        Self {
            id: id.to_string(),
            kind: "moderation".into(),
            vision: false,
            tools: false,
            streaming: false,
            context_k: None,
            note: Some("Content moderation API — not a chat model".into()),
        }
    }
    fn unknown(id: &str) -> Self {
        Self {
            id: id.to_string(),
            kind: "unknown".into(),
            vision: false,
            tools: false,
            streaming: true,
            context_k: None,
            note: None,
        }
    }
}

/// Infer the capabilities of a model from its ID and the provider endpoint.
/// This is pattern-based — providers don't return capability metadata in /v1/models.
fn infer_capabilities(endpoint_url: &str, model_id: &str) -> ScannedModel {
    let id = model_id.to_lowercase();

    // ── OpenAI ──────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.openai.com") {
        if id.starts_with("text-embedding") || id.contains("-embedding-") {
            return ScannedModel::embedding(model_id);
        }
        if id.starts_with("dall-e") || id.starts_with("gpt-image") {
            return ScannedModel::image_gen(model_id);
        }
        if id.starts_with("whisper") {
            return ScannedModel::audio(model_id, "Speech-to-text transcription only");
        }
        if id.starts_with("tts-") {
            return ScannedModel::audio(model_id, "Text-to-speech synthesis only");
        }
        if id.starts_with("text-moderation") || id.starts_with("omni-moderation") {
            return ScannedModel::moderation(model_id);
        }
        if id.starts_with("o1") || id.starts_with("o3") || id.starts_with("o4") {
            let ctx = if id.contains("mini") {
                Some(128)
            } else {
                Some(200)
            };
            let note = if id.starts_with("o1") {
                Some("Extended reasoning — older o1 versions don't support streaming or system prompts")
            } else {
                None
            };
            return ScannedModel::reasoning(model_id, true, !id.starts_with("o1"), ctx, note);
        }
        if id.starts_with("gpt-4o") || id.starts_with("chatgpt-4o") {
            return ScannedModel::chat(model_id, true, true, true, Some(128), None);
        }
        if id.starts_with("gpt-4") {
            let vision = id.contains("vision")
                || id.contains("turbo")
                || id.contains("0125")
                || id.contains("0409");
            return ScannedModel::chat(model_id, vision, true, true, Some(128), None);
        }
        if id.starts_with("gpt-3.5") {
            return ScannedModel::chat(model_id, false, true, true, Some(16), None);
        }
        if id == "davinci-002"
            || id == "babbage-002"
            || id.starts_with("text-davinci")
            || id.starts_with("text-babbage")
            || id.starts_with("text-curie")
            || id.starts_with("text-ada")
        {
            return ScannedModel::chat(
                model_id,
                false,
                false,
                false,
                Some(4),
                Some("Legacy completion model — limited capability; consider GPT-3.5 or newer"),
            );
        }
        if id.contains("realtime") {
            return ScannedModel::chat(
                model_id,
                false,
                true,
                true,
                Some(128),
                Some("Realtime API — requires WebSocket, not standard /v1/chat/completions"),
            );
        }
        // gpt-audio-* family (audio I/O, not chat completions)
        if id.starts_with("gpt-audio") || id.contains("-audio-") {
            return ScannedModel::audio(
                model_id,
                "Audio input/output model — voice conversations via Realtime API",
            );
        }
        // Generic gpt-N / gpt-N.N catch-all — covers gpt-5.x, gpt-6, etc.
        // Pattern: "gpt-" followed by a digit
        let gpt_rest = id.strip_prefix("gpt-").unwrap_or("");
        if gpt_rest
            .chars()
            .next()
            .map_or(false, |c| c.is_ascii_digit())
        {
            // Codex variants are still chat-capable
            // Gen 5+ assumed to have vision and tools by default (OpenAI's consistent direction)
            let gen: u32 = gpt_rest
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .unwrap_or(0);
            return ScannedModel::chat(model_id, gen >= 4, true, true, None, None);
        }
        return ScannedModel::unknown(model_id);
    }

    // ── Anthropic ────────────────────────────────────────────────────────────
    if endpoint_url.contains("anthropic.com") {
        if id.starts_with("claude-3-5") {
            return ScannedModel::chat(model_id, true, true, true, Some(200), None);
        }
        if id.starts_with("claude-3") {
            let vision = !id.contains("haiku") || id.contains("claude-3-haiku");
            return ScannedModel::chat(model_id, vision, true, true, Some(200), None);
        }
        if id.starts_with("claude-2") {
            return ScannedModel::chat(
                model_id,
                false,
                true,
                true,
                Some(100),
                Some("Previous generation — consider Claude 3 or newer"),
            );
        }
        if id.starts_with("claude-instant") {
            return ScannedModel::chat(
                model_id,
                false,
                false,
                true,
                Some(100),
                Some("Legacy — deprecated by Anthropic; use Haiku instead"),
            );
        }
        return ScannedModel::chat(model_id, false, true, true, None, None);
    }

    // ── Google Gemini ────────────────────────────────────────────────────────
    if endpoint_url.contains("generativelanguage.googleapis.com") {
        if id.contains("embedding") || id.contains("embed") {
            return ScannedModel::embedding(model_id);
        }
        if id.starts_with("gemini-2") || id.starts_with("gemini-1.5") {
            return ScannedModel::chat(model_id, true, true, true, Some(1000), None);
        }
        return ScannedModel::chat(model_id, true, true, true, Some(32), None);
    }

    // ── Groq ─────────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.groq.com") {
        if id.starts_with("whisper") {
            return ScannedModel::audio(model_id, "Speech-to-text transcription via Whisper");
        }
        return ScannedModel::chat(model_id, false, true, true, None, None);
    }

    // ── Mistral ───────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.mistral.ai") {
        if id.contains("embed") {
            return ScannedModel::embedding(model_id);
        }
        let vision = id.contains("pixtral") || id.contains("vision");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── xAI (Grok) ────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.x.ai") {
        let vision = id.contains("vision") || id.contains("grok-2v") || id.contains("grok-vision");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── DeepSeek ──────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.deepseek.com") {
        if id.contains("reasoner") || id.contains("r1") {
            return ScannedModel::reasoning(
                model_id,
                false,
                true,
                Some(64),
                Some("Extended reasoning — may produce long thinking chains before final answer"),
            );
        }
        return ScannedModel::chat(model_id, false, true, true, Some(64), None);
    }

    // ── Together AI ───────────────────────────────────────────────────────────
    if endpoint_url.contains("api.together.xyz") {
        if id.contains("embed") || id.contains("embedding") {
            return ScannedModel::embedding(model_id);
        }
        let vision = id.contains("vision") || id.contains("llava") || id.contains("qwen2-vl");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── Perplexity ────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.perplexity.ai") {
        return ScannedModel::chat(
            model_id,
            false,
            false,
            true,
            None,
            Some("Perplexity search-augmented model — includes live web context"),
        );
    }

    // ── OpenRouter ────────────────────────────────────────────────────────────
    // OpenRouter hosts many providers — best-effort inference only
    if endpoint_url.contains("openrouter.ai") {
        if id.contains("embed") {
            return ScannedModel::embedding(model_id);
        }
        if id.contains("whisper") {
            return ScannedModel::audio(model_id, "Speech-to-text");
        }
        let vision = id.contains("vision")
            || id.contains("llava")
            || id.contains("claude-3")
            || id.contains("gpt-4o")
            || id.contains("gemini");
        let reasoning = id.contains("o1")
            || id.contains("o3")
            || id.contains("r1")
            || id.contains("reasoner")
            || id.contains("thinking");
        if reasoning {
            return ScannedModel::reasoning(model_id, vision, true, None, None);
        }
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── Generic fallback ─────────────────────────────────────────────────────
    if id.contains("embed") {
        return ScannedModel::embedding(model_id);
    }
    if id.contains("whisper") {
        return ScannedModel::audio(model_id, "Audio transcription");
    }
    ScannedModel::chat(model_id, false, false, true, None, None)
}

/// Query a provider's /v1/models endpoint and return available models with inferred capabilities.
/// Used by the "Scan Available Models" button in the Add Model modal.
/// The raw api_key is passed in from the form — it is never stored here.
fn reqwest_error_with_sources(error: &reqwest::Error) -> String {
    use std::error::Error;

    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(err) = source {
        let text = err.to_string();
        if !message.contains(&text) {
            message.push_str(": ");
            message.push_str(&text);
        }
        source = err.source();
    }
    message
}

#[tauri::command]
pub async fn fetch_available_models(
    endpoint_url: String,
    api_key: String,
) -> Result<Vec<ScannedModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let base = endpoint_url.trim_end_matches('/');
    let models_url = if base.contains("/v1") {
        format!("{}/models", base)
    } else {
        format!("{}/v1/models", base)
    };

    let is_anthropic = endpoint_url.contains("anthropic.com");
    let is_azure = endpoint_url.contains("openai.azure.com");
    let mut req = client.get(&models_url);
    if is_anthropic {
        req = req
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01");
    } else if is_azure {
        req = req.header("api-key", &api_key);
    } else {
        req = req.bearer_auth(&api_key);
    }
    let resp = req.send().await.map_err(|e| {
        format!(
            "Request failed for {models_url}: {}",
            reqwest_error_with_sources(&e)
        )
    })?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({}): {}", status, body));
    }

    #[derive(serde::Deserialize)]
    struct ModelsResp {
        data: Vec<ModelEntry>,
    }
    #[derive(serde::Deserialize)]
    struct ModelEntry {
        id: String,
    }

    let body: ModelsResp = resp
        .json()
        .await
        .map_err(|e| format!("Could not parse response: {e}"))?;

    let mut models: Vec<ScannedModel> = body
        .data
        .into_iter()
        .map(|m| infer_capabilities(&endpoint_url, &m.id))
        .collect();

    // Sort: chat/reasoning first (alphabetically), then others alphabetically by kind then id
    models.sort_by(|a, b| {
        let rank = |k: &str| match k {
            "chat" => 0,
            "reasoning" => 1,
            _ => 2,
        };
        rank(&a.kind).cmp(&rank(&b.kind)).then(a.id.cmp(&b.id))
    });
    let mut seen_model_ids = std::collections::HashSet::new();
    models.retain(|model| seen_model_ids.insert(model.id.clone()));

    Ok(models)
}

// ── Per-model probe ───────────────────────────────────────────────────────

/// Result of probing one model with a real minimal API call.
#[derive(serde::Serialize, Clone)]
pub struct ProbeResult {
    pub id: String,
    /// Model responded 200 to a chat completions request.
    pub reachable: bool,
    /// Confirmed chat-capable (got a 200 or a 429 rate-limit, meaning it exists and accepts chat).
    pub is_chat: bool,
    /// Short human-readable reason if unreachable.
    pub error: Option<String>,
}

fn extract_api_error(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(msg) = v.pointer("/error/message").and_then(|m| m.as_str()) {
            let s = msg.to_string();
            return if s.len() > 180 {
                s[..180].to_string()
            } else {
                s
            };
        }
    }
    let s = body.trim().to_string();
    if s.len() > 180 {
        s[..180].to_string()
    } else {
        s
    }
}

/// Build the chat-completions URL from the base endpoint.
fn chat_completions_url(endpoint_url: &str) -> String {
    let base = endpoint_url.trim_end_matches('/');
    if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else if base.contains("/v1/") {
        // strip any sub-path after /v1/ and replace with chat/completions
        let prefix = &base[..base.find("/v1/").unwrap_or(base.len()) + 3];
        format!("{prefix}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

async fn probe_one(
    client: std::sync::Arc<reqwest::Client>,
    endpoint_url: std::sync::Arc<String>,
    api_key: std::sync::Arc<String>,
    model_id: String,
) -> ProbeResult {
    let is_anthropic = endpoint_url.contains("anthropic.com");
    let is_azure = endpoint_url.contains("openai.azure.com");
    let is_google = endpoint_url.contains("googleapis.com");

    // Google: strip "models/" prefix from model_id and use native generateContent endpoint.
    // The model IDs in the DB include the "models/" prefix (e.g. "models/gemini-2.5-pro")
    // but the URL path already has /models/ so we strip it.
    let (url, req_body) = if is_google {
        let short_id = model_id.trim_start_matches("models/");
        let google_url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
            short_id,
            api_key.as_str()
        );
        let body = serde_json::json!({
            "contents": [{"parts": [{"text": "hi"}]}],
            "generationConfig": {"maxOutputTokens": 1}
        });
        (google_url, body)
    } else if is_anthropic {
        let base = endpoint_url.trim_end_matches('/');
        let u = if base.ends_with("/v1") {
            format!("{base}/messages")
        } else {
            format!("{base}/v1/messages")
        };
        let body = serde_json::json!({
            "model": model_id,
            "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 1
        });
        (u, body)
    } else {
        let u = chat_completions_url(&endpoint_url);
        let body = serde_json::json!({
            "model": model_id,
            "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 1
        });
        (u, body)
    };

    let mut req = client.post(&url).json(&req_body);
    if is_google {
        // key already in query string — no extra auth header needed
    } else if is_anthropic {
        req = req
            .header("x-api-key", api_key.as_str())
            .header("anthropic-version", "2023-06-01");
    } else if is_azure {
        req = req.header("api-key", api_key.as_str());
    } else {
        req = req
            .bearer_auth(api_key.as_str())
            .header("HTTP-Referer", "https://more-ai.trier.os")
            .header("X-Title", "More AI by Trier OS");
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            return ProbeResult {
                id: model_id,
                reachable: false,
                is_chat: false,
                error: Some(format!("Network: {e}")),
            }
        }
    };

    let status = resp.status().as_u16();
    let body_text = resp.text().await.unwrap_or_default();

    match status {
        200 => ProbeResult {
            id: model_id,
            reachable: true,
            is_chat: true,
            error: None,
        },
        // Rate-limited: exists and accepted our request type — count as reachable
        429 => ProbeResult {
            id: model_id,
            reachable: true,
            is_chat: true,
            error: Some("Rate limited — model exists".into()),
        },
        400 => {
            // 400 can mean "this model doesn't do chat" OR just a bad-request for another reason
            let lower = body_text.to_lowercase();
            let wrong_type = lower.contains("not a chat model")
                || lower.contains("does not support chat")
                || lower.contains("embedding model")
                || lower.contains("cannot be used with")
                || lower.contains("is not supported");
            if wrong_type {
                ProbeResult {
                    id: model_id,
                    reachable: true,
                    is_chat: false,
                    error: Some(extract_api_error(&body_text)),
                }
            } else {
                // Ambiguous — treat as reachable, possibly chat
                ProbeResult {
                    id: model_id,
                    reachable: true,
                    is_chat: true,
                    error: Some(extract_api_error(&body_text)),
                }
            }
        }
        401 | 403 => ProbeResult {
            id: model_id,
            reachable: false,
            is_chat: false,
            error: Some("API key not authorized for this model".into()),
        },
        404 => ProbeResult {
            id: model_id,
            reachable: false,
            is_chat: false,
            error: Some("Model not found — may have been removed or renamed".into()),
        },
        _ => ProbeResult {
            id: model_id,
            reachable: false,
            is_chat: false,
            error: Some(format!("HTTP {status}: {}", extract_api_error(&body_text))),
        },
    }
}

/// Probe each model in `model_ids` with a real minimal API call.
/// Up to 8 requests run concurrently; each has an 8-second timeout.
/// Returns one ProbeResult per model in arbitrary order.
#[tauri::command]
pub async fn probe_models(
    endpoint_url: String,
    api_key: String,
    model_ids: Vec<String>,
) -> Result<Vec<ProbeResult>, String> {
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    let client = Arc::new(
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .map_err(|e| e.to_string())?,
    );
    let sem = Arc::new(Semaphore::new(8));
    let endpoint_url = Arc::new(endpoint_url);
    let api_key = Arc::new(api_key);

    let mut handles = Vec::with_capacity(model_ids.len());
    for id in model_ids {
        let client = client.clone();
        let sem = sem.clone();
        let endpoint_url = endpoint_url.clone();
        let api_key = api_key.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Semaphore closed: {e}"));
            probe_one(client, endpoint_url, api_key, id).await
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(r) = h.await {
            results.push(r);
        }
    }
    Ok(results)
}

/// Test a model connection. Phase 1C scope:
/// - Validates URL is well-formed
/// - Validates all required fields are present
/// - Performs a backend-only HTTP HEAD to the base endpoint URL
/// Does NOT call any AI provider API endpoint (adapter layer is Phase 1D).
#[tauri::command]
pub async fn test_model_connection(
    id: String,
    state: State<'_, AppState>,
) -> Result<ConnectionTestResult, String> {
    let row = sqlx::query!(
        "SELECT endpoint_url, provider_type, cert_fingerprint, source_class, api_key_ref FROM models WHERE id = ?",
        id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Model not found: {id}"))?;

    // Config validation
    if let Err(e) = validate_url(&row.endpoint_url) {
        // Special case: test_adapter doesn't require a valid URL
        if row.provider_type != "test_adapter" {
            return Ok(ConnectionTestResult {
                model_id: id,
                valid_config: false,
                reachable: None,
                status_code: None,
                error: Some(e),
            });
        }
    }

    // Special case for test_adapter
    if row.provider_type == "test_adapter" {
        return Ok(ConnectionTestResult {
            model_id: id,
            valid_config: true,
            reachable: Some(true),
            status_code: Some(200),
            error: None,
        });
    }

    let mut client_builder = reqwest::Client::builder().timeout(std::time::Duration::from_secs(5));

    let extracted_fingerprint = std::sync::Arc::new(std::sync::Mutex::new(None));

    if row.provider_type == "bridge" && row.endpoint_url.starts_with("https://") {
        let _ = rustls::crypto::ring::default_provider().install_default();
        if let Some(pinned) = &row.cert_fingerprint {
            let config = rustls::ClientConfig::builder()
                .dangerous()
                .with_custom_certificate_verifier(std::sync::Arc::new(
                    crate::tls::PinnedCertVerifier {
                        expected_fingerprint: pinned.clone(),
                    },
                ))
                .with_no_client_auth();
            client_builder = client_builder.use_preconfigured_tls(config);
        } else {
            let config = rustls::ClientConfig::builder()
                .dangerous()
                .with_custom_certificate_verifier(std::sync::Arc::new(
                    crate::tls::ExtractCertVerifier {
                        fingerprint: extracted_fingerprint.clone(),
                    },
                ))
                .with_no_client_auth();
            client_builder = client_builder.use_preconfigured_tls(config);
        }
    }

    let client = client_builder
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))?;

    // Special case for Bridge node
    if row.provider_type == "bridge" {
        // 1. Call /health without token
        let health_url = if row.endpoint_url.ends_with("/v1/chat/completions") {
            row.endpoint_url.replace("/v1/chat/completions", "/health")
        } else {
            let mut base = row.endpoint_url.clone();
            if base.ends_with('/') {
                base.pop();
            }
            format!("{base}/health")
        };

        let health_res = client.get(&health_url).send().await;
        if health_res.is_err() {
            return Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(false),
                status_code: None,
                error: Some(format!("Bridge unreachable at {health_url}")),
            });
        }

        // 2. Call protected endpoint with token
        let api_key = crate::key_store::retrieve_key(&id)
            .await
            .unwrap_or_default();

        let chat_url = if row.endpoint_url.ends_with("/v1/chat/completions") {
            row.endpoint_url.clone()
        } else {
            let mut base = row.endpoint_url.clone();
            if base.ends_with('/') {
                base.pop();
            }
            format!("{base}/v1/chat/completions")
        };

        match client
            .post(&chat_url)
            .bearer_auth(&api_key)
            .json(&serde_json::json!({}))
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status();
                if status == reqwest::StatusCode::UNAUTHORIZED {
                    return Ok(ConnectionTestResult {
                        model_id: id,
                        valid_config: true,
                        reachable: Some(true),
                        status_code: Some(status.as_u16()),
                        error: Some("Invalid Bridge API Key".to_string()),
                    });
                }

                let fp_opt = extracted_fingerprint
                    .lock()
                    .unwrap_or_else(|e| {
                        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                        e.into_inner()
                    })
                    .clone();
                if let Some(fp) = fp_opt {
                    let _ = sqlx::query!(
                        "UPDATE models SET cert_fingerprint = ? WHERE id = ?",
                        fp,
                        id
                    )
                    .execute(&*state.pool)
                    .await;
                }

                return Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(true),
                    status_code: Some(status.as_u16()),
                    error: None,
                });
            }
            Err(e) => {
                let error_msg = if e.is_builder() || e.is_request() {
                    format!("Bridge protected endpoint unreachable: {e}")
                } else {
                    format!("Bridge TLS error (Fingerprint mismatch?): {e}")
                };
                return Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(false),
                    status_code: None,
                    error: Some(error_msg),
                });
            }
        }
    }

    // For online API models: verify the stored key by calling /models with auth.
    // For local models (ollama, lm_studio, etc.): plain HEAD check is sufficient.
    let is_online_api = matches!(row.source_class.as_str(), "online_api");

    if is_online_api {
        // AUD-CRIT-002: use the effective key reference, not the model UUID.
        // Fall back through the credential resolver for legacy aliases.
        let key_ref = row.api_key_ref.as_str();
        let effective_ref = if key_ref.is_empty() {
            // Infer canonical ref from provider type
            match row.provider_type.as_str() {
                "google" => "direct_key_google".to_string(),
                "anthropic" => "direct_key_anthropic".to_string(),
                "openai" => "direct_key_openai".to_string(),
                "deepseek" => "direct_key_deepseek".to_string(),
                "openrouter" | "custom_openai" => "direct_key_openrouter".to_string(),
                _ => id.clone(),
            }
        } else {
            key_ref.to_string()
        };
        let mut api_key_str = crate::key_store::retrieve_key(&effective_ref)
            .await
            .unwrap_or_default();
        if api_key_str.is_empty() {
            // Fallback: try model UUID directly
            api_key_str = crate::key_store::retrieve_key(&id)
                .await
                .unwrap_or_default();
        }
        let api_key: Option<String> = if api_key_str.is_empty() {
            None
        } else {
            Some(api_key_str)
        };

        // Per-provider auth and URL — each cloud API uses a different scheme.
        let url = &row.endpoint_url;
        let is_anthropic = url.contains("anthropic.com");
        let is_google = url.contains("googleapis.com") || row.provider_type == "google";
        let is_azure = url.contains("openai.azure.com") || row.provider_type == "azure_openai";

        // Google uses /v1beta/models?key=... (query param auth, not Bearer).
        // Other providers: append /v1/models or /models to their base URL.
        let base = url.trim_end_matches('/');
        let models_url = if is_google {
            format!("https://generativelanguage.googleapis.com/v1beta/models")
        } else if base.contains("/v1") {
            format!("{}/models", base)
        } else {
            format!("{}/v1/models", base)
        };

        let mut req = client.get(&models_url);
        if let Some(ref key) = api_key {
            if !key.is_empty() {
                if is_google {
                    req = req.query(&[("key", key.as_str())]);
                } else if is_anthropic {
                    req = req
                        .header("x-api-key", key.as_str())
                        .header("anthropic-version", "2023-06-01");
                } else if is_azure {
                    req = req.header("api-key", key.as_str());
                } else {
                    req = req
                        .bearer_auth(key)
                        .header("HTTP-Referer", "https://more-ai.trier.os")
                        .header("X-Title", "More AI by Trier OS");
                }
            }
        }

        return match req.send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let (reachable, error) = if status == 401 {
                    (
                        true,
                        Some(if api_key.as_deref().unwrap_or("").is_empty() {
                            "No API key stored — enter your key in Edit".to_string()
                        } else {
                            "API key rejected (401) — re-enter the key in Edit".to_string()
                        }),
                    )
                } else {
                    (true, None)
                };
                Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(reachable),
                    status_code: Some(status),
                    error,
                })
            }
            Err(e) => Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(false),
                status_code: None,
                error: Some(format!("Endpoint unreachable: {e}")),
            }),
        };
    }

    // Ollama: HEAD /v1 returns 404 — use GET /api/tags on the base host instead.
    // Extract base (strip /v1 or any sub-path) and probe the Ollama-native endpoint.
    if row.provider_type == "ollama" {
        let base = {
            let url = row.endpoint_url.trim_end_matches('/');
            if let Some(pos) = url.find("/v1") {
                &url[..pos]
            } else {
                url
            }
        };
        let tags_url = format!("{}/api/tags", base);
        return match client.get(&tags_url).send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(true),
                    status_code: Some(status),
                    error: None,
                })
            }
            Err(e) => Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(false),
                status_code: None,
                error: Some(format!("Ollama not running at {base}: {e}")),
            }),
        };
    }

    // Local model: plain HEAD to base URL
    match client.head(&row.endpoint_url).send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(true),
                status_code: Some(status),
                error: None,
            })
        }
        Err(e) => Ok(ConnectionTestResult {
            model_id: id,
            valid_config: true,
            reachable: Some(false),
            status_code: None,
            error: Some(format!("Endpoint unreachable: {e}")),
        }),
    }
}

// ── Validation helpers ───────────────────────────────────────────────────────

fn validate_provider_type(pt: &str) -> Result<(), String> {
    const VALID: &[&str] = &[
        "openai",
        "azure_openai",
        "deepseek",
        "openrouter",
        "groq",
        "together",
        "mistral",
        "perplexity",
        "xai",
        "ollama",
        "lm_studio",
        "vllm",
        "llama_cpp",
        "anthropic",
        "google",
        "bridge",
        "test_adapter",
        "custom_openai",
        "local_diffusion",
    ];
    if VALID.contains(&pt) {
        Ok(())
    } else {
        Err(format!(
            "Invalid provider_type: '{pt}'. Must be one of: {}",
            VALID.join(", ")
        ))
    }
}

// ── HuggingFace token commands ────────────────────────────────────────────────

const HF_TOKEN_ID: &str = "__hf_token__";

/// Save a HuggingFace access token (needed for gated models).
/// The raw token is stored encrypted in key_store and never returned to the frontend.
#[tauri::command]
pub async fn store_hf_token(token: String, _state: State<'_, AppState>) -> Result<(), String> {
    key_store::store_key(HF_TOKEN_ID, &token).await
}

/// Return the last-4-chars hint of the stored HF token, or an empty string if none is saved.
#[tauri::command]
pub async fn get_hf_token_hint(_state: State<'_, AppState>) -> Result<String, String> {
    let key = key_store::retrieve_key(HF_TOKEN_ID).await?;
    if key.is_empty() {
        Ok(String::new())
    } else {
        Ok(key_store::key_hint(&key))
    }
}

/// Delete the stored HF token.
#[tauri::command]
pub async fn clear_hf_token(_state: State<'_, AppState>) -> Result<(), String> {
    key_store::delete_key(HF_TOKEN_ID).await
}

fn validate_url(url: &str) -> Result<(), String> {
    if url.is_empty() {
        return Err("Endpoint URL is required".to_string());
    }
    // Handle the test_adapter special internal values
    if url == "test://normal" || url == "test://delay" || url == "test://error" || url == "test" {
        return Ok(());
    }
    let parsed = url::Url::parse(url).map_err(|_| format!("Invalid URL: '{url}'"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "URL must use http or https scheme, got: '{}'",
            parsed.scheme()
        ));
    }
    Ok(())
}

#[derive(Debug, serde::Serialize)]
pub struct ProviderInfo {
    pub name: String,
    pub provider_type: String,
}

#[tauri::command]
pub async fn list_configured_providers(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<ProviderInfo>, String> {
    // Fetch candidates per provider_type so we can verify key existence through
    // the same resolver used at runtime.
    let rows = sqlx::query!(
        "SELECT id, provider_type, api_key_ref FROM models
         WHERE provider_type NOT IN ('ollama', 'llama_cpp', 'local_diffusion', 'bridge', 'test_adapter')
         AND enabled = 1
         ORDER BY provider_type, CASE WHEN api_key_ref != '' THEN 0 ELSE 1 END"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to list configured providers: {}", e))?;

    // For each provider_type, check if at least one model has a usable key.
    // Stop checking a provider once we've found one working key.
    let mut confirmed: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut checked: std::collections::HashSet<String> = std::collections::HashSet::new();
    for row in &rows {
        let pt = &row.provider_type;
        if confirmed.contains(pt) {
            continue;
        }
        // Only check one candidate per provider (the one with non-empty api_key_ref first)
        if checked.contains(pt) {
            continue;
        }
        checked.insert(pt.clone());
        if let Ok(credential) = crate::phase2_credential_resolver::resolve_model_credential(
            &*state.pool,
            pt,
            &row.api_key_ref,
            &row.id,
        )
        .await
        {
            if !credential.secret.is_empty() {
                confirmed.insert(pt.clone());
            }
        }
    }

    let mut providers = Vec::new();
    for pt in confirmed {
        let name = match pt.as_str() {
            "openai" => "OpenAI".to_string(),
            "anthropic" => "Anthropic (Claude)".to_string(),
            "xai" => "xAI (Grok)".to_string(),
            "google" => "Google Gemini".to_string(),
            "mistral" => "Mistral".to_string(),
            "deepseek" => "DeepSeek".to_string(),
            "together" => "Together AI".to_string(),
            "openrouter" => "OpenRouter".to_string(),
            "groq" => "Groq".to_string(),
            "perplexity" => "Perplexity".to_string(),
            "lm_studio" => "LM Studio".to_string(),
            "vllm" => "vLLM".to_string(),
            "custom_openai" => "OpenRouter / Custom".to_string(),
            "azure_openai" => "Azure OpenAI".to_string(),
            "cohere" => "Cohere".to_string(),
            _ => {
                let mut c = pt.chars();
                match c.next() {
                    None => String::new(),
                    Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                }
            }
        };
        providers.push(ProviderInfo {
            name,
            provider_type: pt,
        });
    }

    providers.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(providers)
}

// ── Static pricing / context lookup ──────────────────────────────────────────

pub fn provider_pricing_url(provider_type: &str) -> &'static str {
    match provider_type {
        "anthropic" => "https://docs.anthropic.com/en/docs/about-claude/pricing",
        "openai" => "https://developers.openai.com/api/pricing/",
        "google" => "https://ai.google.dev/gemini-api/docs/pricing",
        "deepseek" => "https://api-docs.deepseek.com/quick_start/pricing",
        "xai" => "https://docs.x.ai/docs/models",
        "groq" => "https://console.groq.com/docs/models",
        "mistral" => "https://docs.mistral.ai/platform/pricing/",
        "openrouter" | "custom_openai" => "https://openrouter.ai/api/v1/models",
        _ => "",
    }
}

/// Returns (input_cost_per_mtok, output_cost_per_mtok, max_context_tokens, cost_tier, supports_vision)
/// for well-known provider + model_name combinations. Returns None when unknown.
/// Pricing sourced from official provider pages, May 2026.
pub fn known_pricing(
    provider_type: &str,
    model_name: &str,
) -> Option<(f64, f64, i64, &'static str, bool)> {
    let m = model_name.to_lowercase();
    match provider_type {
        "anthropic" => {
            // Claude 4 Haiku — $1.00/$5.00, 200K
            if m.starts_with("claude-haiku-4") {
                return Some((1.00, 5.00, 200_000, "mid", true));
            }
            // Claude Opus 4 family — $15/$75, 200K
            if m.starts_with("claude-opus-4") {
                return Some((15.00, 75.00, 200_000, "premium", true));
            }
            // Claude 4 Sonnet (4-6 → 1M ctx; everything else 200K)
            if m.starts_with("claude-sonnet-4-6") {
                return Some((3.00, 15.00, 1_000_000, "mid", true));
            }
            if m.starts_with("claude-sonnet-4") {
                return Some((3.00, 15.00, 200_000, "mid", true));
            }
            // Claude 3.x family (legacy)
            if m.starts_with("claude-3-haiku") || m.starts_with("claude-3.haiku") {
                return Some((0.25, 1.25, 200_000, "cheap", true));
            }
            if m.starts_with("claude-3-5")
                || m.starts_with("claude-3.5")
                || m.starts_with("claude-3-sonnet")
            {
                return Some((3.00, 15.00, 200_000, "mid", true));
            }
            if m.starts_with("claude-3-opus") {
                return Some((15.00, 75.00, 200_000, "premium", true));
            }
            None
        }
        "openai" => {
            if m.starts_with("o1-pro") {
                return Some((150.00, 600.00, 200_000, "premium", true));
            }
            if m.starts_with("gpt-4o-mini") {
                return Some((0.15, 0.60, 128_000, "cheap", true));
            }
            if m.starts_with("gpt-4.1-nano") {
                return Some((0.10, 0.40, 128_000, "cheap", false));
            }
            if m.starts_with("gpt-4.1-mini") {
                return Some((0.40, 1.60, 128_000, "cheap", false));
            }
            if m == "gpt-4.1" || m.starts_with("gpt-4.1-2") {
                return Some((2.00, 8.00, 1_000_000, "mid", true));
            }
            if m.starts_with("gpt-4o") {
                return Some((2.50, 10.00, 128_000, "mid", true));
            }
            if m.starts_with("gpt-4-turbo")
                || m.starts_with("gpt-4-0125-preview")
                || m.starts_with("gpt-4-1106")
            {
                return Some((10.00, 30.00, 128_000, "premium", true));
            }
            if m == "gpt-4" || m.starts_with("gpt-4-0613") || m.starts_with("gpt-4-0314") {
                return Some((30.00, 60.00, 8_192, "premium", false));
            }
            if m.starts_with("gpt-3.5-turbo-instruct") {
                return Some((1.50, 2.00, 4_096, "mid", false));
            }
            if m.starts_with("gpt-3.5-turbo") {
                return Some((0.50, 1.50, 16_385, "cheap", false));
            }
            if m.starts_with("o1") {
                return Some((15.00, 60.00, 200_000, "premium", true));
            }
            if m.starts_with("o3") || m.starts_with("o4-mini") {
                return Some((1.10, 4.40, 200_000, "mid", true));
            }
            if m.starts_with("gpt-5-nano") {
                return Some((0.05, 0.40, 128_000, "cheap", false));
            }
            if m.starts_with("gpt-5") {
                return Some((1.25, 10.00, 128_000, "mid", true));
            }
            None
        }
        "deepseek" => {
            if m.contains("reasoner") || m.contains("v4-pro") {
                return Some((0.55, 2.19, 1_000_000, "mid", false));
            }
            // deepseek-chat / v4-flash / default
            Some((0.14, 0.28, 1_000_000, "cheap", false))
        }
        "xai" => {
            if m.contains("grok-2-vision") {
                return Some((2.00, 10.00, 8_192, "mid", true));
            }
            if m.starts_with("grok-2") {
                return Some((2.00, 10.00, 131_072, "mid", false));
            }
            if m.starts_with("grok-3-mini") {
                return Some((0.30, 0.50, 131_072, "cheap", false));
            }
            if m.starts_with("grok-3") {
                return Some((3.00, 15.00, 131_072, "mid", false));
            }
            if m.starts_with("grok-beta") {
                return Some((5.00, 15.00, 131_072, "mid", false));
            }
            None
        }
        "google" => {
            // Strip "models/" prefix that Google adds
            let mn = m.trim_start_matches("models/");
            if mn.starts_with("gemini-2.5-flash-lite") {
                return Some((0.10, 0.40, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-2.5-flash") {
                return Some((0.30, 2.50, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-2.5-pro") {
                return Some((1.25, 10.00, 1_000_000, "mid", true));
            }
            if mn.starts_with("gemini-2.0-flash") {
                return Some((0.10, 0.40, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-3.1-flash-lite") || mn.starts_with("gemini-3-flash-lite") {
                return Some((0.25, 1.50, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-3.1-flash") || mn.starts_with("gemini-3-flash") {
                return Some((0.25, 1.50, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-3.1-pro") || mn.starts_with("gemini-3-pro") {
                return Some((2.00, 12.00, 1_000_000, "mid", true));
            }
            if mn.starts_with("gemini-1.5-flash") {
                return Some((0.075, 0.30, 1_000_000, "cheap", true));
            }
            if mn.starts_with("gemini-1.5-pro") {
                return Some((1.25, 5.00, 1_000_000, "mid", true));
            }
            None
        }
        "groq" => {
            let ctx = if m.contains("llama") {
                128_000i64
            } else {
                32_768
            };
            Some((0.05, 0.08, ctx, "cheap", false))
        }
        "mistral" => {
            if m.contains("large") || m.contains("medium") {
                return Some((2.00, 6.00, 128_000, "mid", false));
            }
            if m.contains("small") || m.starts_with("mistral-7b") || m.starts_with("open-mistral") {
                return Some((0.10, 0.30, 32_000, "cheap", false));
            }
            if m.starts_with("codestral") {
                return Some((0.30, 0.90, 32_000, "cheap", false));
            }
            None
        }
        _ => None,
    }
}

/// Apply known pricing to a single model row by ID. Runs only when pricing data is known.
pub async fn patch_model_pricing(
    pool: &sqlx::SqlitePool,
    id: &str,
    provider_type: &str,
    model_name: &str,
) {
    if let Some((input_cost, output_cost, max_ctx, cost_tier, vision)) =
        known_pricing(provider_type, model_name)
    {
        let vision_int = if vision { 1i64 } else { 0 };
        let now = chrono::Utc::now().to_rfc3339();
        let source_url = provider_pricing_url(provider_type);
        let note =
            format!("Curated from official provider pricing for {provider_type}/{model_name}");
        let _ = sqlx::query(
            "UPDATE models SET
               input_cost_per_mtok  = ?,
               output_cost_per_mtok = ?,
               max_context_tokens   = COALESCE(NULLIF(max_context_tokens, 0), ?),
               cost_tier            = ?,
               supports_vision      = ?,
               pricing_source_kind  = 'curated_official_docs',
               pricing_source_url   = ?,
               pricing_checked_at   = ?,
               pricing_observed_at  = ?,
               pricing_confidence   = 'reviewed',
               pricing_note         = ?
             WHERE id = ? AND input_cost_per_mtok IS NULL",
        )
        .bind(input_cost)
        .bind(output_cost)
        .bind(max_ctx)
        .bind(cost_tier)
        .bind(vision_int)
        .bind(source_url)
        .bind(&now)
        .bind(&now)
        .bind(note)
        .bind(id)
        .execute(pool)
        .await;
    }
}

/// Pool-accepting inner implementation — called from lib.rs startup task and from
/// the Tauri command wrapper below.
pub async fn apply_known_pricing_bulk(pool: &sqlx::SqlitePool) -> usize {
    apply_known_pricing_inner(pool, false).await.unwrap_or(0)
}

pub async fn apply_known_pricing_bulk_force(pool: &sqlx::SqlitePool) -> usize {
    apply_known_pricing_inner(pool, true).await.unwrap_or(0)
}

/// Re-apply static known pricing to ALL models in the registry.
/// Safe to call multiple times — only overwrites rows where pricing is still NULL
/// (i.e. models added after 0178 ran). Pass force=true to overwrite existing data.
#[tauri::command]
pub async fn apply_known_model_pricing(
    state: tauri::State<'_, crate::AppState>,
    force: Option<bool>,
) -> Result<usize, String> {
    apply_known_pricing_inner(&*state.pool, force.unwrap_or(false)).await
}

async fn apply_known_pricing_inner(
    pool: &sqlx::SqlitePool,
    overwrite: bool,
) -> Result<usize, String> {
    // Run a single parameterised UPDATE per pattern group — safe, no string injection.
    // The `null_guard` expression is evaluated at compile time via the `if` below, not embedded in SQL.
    macro_rules! price_update {
        ($pattern:expr, $provider:expr, $input:expr, $output:expr, $ctx:expr, $tier:expr, $vision:expr) => {{
            let vision_val: i64 = if $vision { 1 } else { 0 };
            let checked_at = chrono::Utc::now().to_rfc3339();
            let source_url = provider_pricing_url($provider);
            let note = format!("Curated from official provider pricing docs for {}", $provider);
            if overwrite {
                sqlx::query(&format!(
                    "UPDATE models SET input_cost_per_mtok=?, output_cost_per_mtok=?, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),?), cost_tier=?, supports_vision=?, pricing_source_kind='curated_official_docs', pricing_source_url=?, pricing_checked_at=?, pricing_observed_at=?, pricing_confidence='reviewed', pricing_note=? WHERE provider_type=? AND ({})",
                    $pattern
                ))
                .bind($input as f64).bind($output as f64).bind($ctx as i64)
                .bind($tier).bind(vision_val).bind(source_url).bind(&checked_at).bind(&checked_at).bind(&note).bind($provider)
                .execute(pool).await.map_err(|e| e.to_string())?
            } else {
                sqlx::query(&format!(
                    "UPDATE models SET input_cost_per_mtok=?, output_cost_per_mtok=?, max_context_tokens=COALESCE(NULLIF(max_context_tokens,0),?), cost_tier=?, supports_vision=?, pricing_source_kind='curated_official_docs', pricing_source_url=?, pricing_checked_at=?, pricing_observed_at=?, pricing_confidence='reviewed', pricing_note=? WHERE provider_type=? AND ({}) AND input_cost_per_mtok IS NULL",
                    $pattern
                ))
                .bind($input as f64).bind($output as f64).bind($ctx as i64)
                .bind($tier).bind(vision_val).bind(source_url).bind(&checked_at).bind(&checked_at).bind(&note).bind($provider)
                .execute(pool).await.map_err(|e| e.to_string())?
            }
        }};
    }

    let mut total = 0usize;

    // ── Anthropic ──────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'claude-haiku-4%'",
        "anthropic",
        1.00,
        5.00,
        200_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'claude-opus-4%'",
        "anthropic",
        15.00,
        75.00,
        200_000,
        "premium",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'claude-sonnet-4-6%' OR model_name='claude-sonnet-4-6'",
        "anthropic",
        3.00,
        15.00,
        1_000_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!("model_name LIKE 'claude-sonnet-4%' AND model_name NOT LIKE 'claude-sonnet-4-6%' AND model_name != 'claude-sonnet-4-6'",
                           "anthropic", 3.00, 15.00, 200_000, "mid", true).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'claude-3-haiku%'",
        "anthropic",
        0.25,
        1.25,
        200_000,
        "cheap",
        true
    )
    .rows_affected() as usize;
    total += price_update!("model_name LIKE 'claude-3-5%' OR model_name LIKE 'claude-3.5%' OR model_name LIKE 'claude-3-sonnet%'",
                           "anthropic", 3.00, 15.00, 200_000, "mid", true).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'claude-3-opus%'",
        "anthropic",
        15.00,
        75.00,
        200_000,
        "premium",
        true
    )
    .rows_affected() as usize;

    // ── OpenAI ─────────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'o1-pro%'",
        "openai",
        150.00,
        600.00,
        200_000,
        "premium",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-4o-mini%'",
        "openai",
        0.15,
        0.60,
        128_000,
        "cheap",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-4.1-nano%'",
        "openai",
        0.10,
        0.40,
        128_000,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-4.1-mini%'",
        "openai",
        0.40,
        1.60,
        128_000,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name='gpt-4.1' OR model_name LIKE 'gpt-4.1-2%'",
        "openai",
        2.00,
        8.00,
        1_000_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-4o%' AND model_name NOT LIKE 'gpt-4o-mini%'",
        "openai",
        2.50,
        10.00,
        128_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-4-turbo%' OR model_name LIKE 'gpt-4-0125-preview%' OR model_name LIKE 'gpt-4-1106%'",
        "openai",
        10.00,
        30.00,
        128_000,
        "premium",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name = 'gpt-4' OR model_name LIKE 'gpt-4-0613%' OR model_name LIKE 'gpt-4-0314%'",
        "openai",
        30.00,
        60.00,
        8_192,
        "premium",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-3.5-turbo-instruct%'",
        "openai",
        1.50,
        2.00,
        4_096,
        "mid",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-3.5-turbo%' AND model_name NOT LIKE 'gpt-3.5-turbo-instruct%'",
        "openai",
        0.50,
        1.50,
        16_385,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'o1%' AND model_name NOT LIKE 'o1-pro%'",
        "openai",
        15.00,
        60.00,
        200_000,
        "premium",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'o3%' OR model_name LIKE 'o4-mini%'",
        "openai",
        1.10,
        4.40,
        200_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-5-nano%'",
        "openai",
        0.05,
        0.40,
        128_000,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gpt-5%' AND model_name NOT LIKE 'gpt-5-nano%'",
        "openai",
        1.25,
        10.00,
        128_000,
        "mid",
        true
    )
    .rows_affected() as usize;

    // ── DeepSeek ───────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'deepseek-reasoner%' OR model_name LIKE 'deepseek-v4-pro%'",
        "deepseek",
        0.55,
        2.19,
        1_000_000,
        "mid",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name NOT LIKE 'deepseek-reasoner%' AND model_name NOT LIKE 'deepseek-v4-pro%'",
        "deepseek",
        0.14,
        0.28,
        1_000_000,
        "cheap",
        false
    )
    .rows_affected() as usize;

    // ── xAI Grok ───────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'grok-2-vision%'",
        "xai",
        2.00,
        10.00,
        8_192,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'grok-2%' AND model_name NOT LIKE 'grok-2-vision%'",
        "xai",
        2.00,
        10.00,
        131_072,
        "mid",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'grok-3-mini%'",
        "xai",
        0.30,
        0.50,
        131_072,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'grok-3%' AND model_name NOT LIKE 'grok-3-mini%'",
        "xai",
        3.00,
        15.00,
        131_072,
        "mid",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'grok-beta%'",
        "xai",
        5.00,
        15.00,
        131_072,
        "mid",
        false
    )
    .rows_affected() as usize;

    // ── Google Gemini ──────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'gemini-2.5-flash-lite%' OR model_name LIKE 'models/gemini-2.5-flash-lite%'",
        "google", 0.10, 0.40, 1_000_000, "cheap", true).rows_affected() as usize;
    total += price_update!(
        "(model_name LIKE 'gemini-2.5-flash%' OR model_name LIKE 'models/gemini-2.5-flash%') AND model_name NOT LIKE '%flash-lite%'",
        "google", 0.30, 2.50, 1_000_000, "cheap", true).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-2.5-pro%' OR model_name LIKE 'models/gemini-2.5-pro%'",
        "google",
        1.25,
        10.00,
        1_000_000,
        "mid",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-2.0-flash%' OR model_name LIKE 'models/gemini-2.0-flash%'",
        "google",
        0.10,
        0.40,
        1_000_000,
        "cheap",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-3.1-flash%' OR model_name LIKE 'models/gemini-3.1-flash%' OR model_name LIKE 'gemini-3-flash%' OR model_name LIKE 'models/gemini-3-flash%'",
        "google", 0.25, 1.50, 1_000_000, "cheap", true).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-3.1-pro%' OR model_name LIKE 'models/gemini-3.1-pro%' OR model_name LIKE 'gemini-3-pro%' OR model_name LIKE 'models/gemini-3-pro%'",
        "google", 2.00, 12.00, 1_000_000, "mid", true).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-1.5-flash%' OR model_name LIKE 'models/gemini-1.5-flash%'",
        "google",
        0.075,
        0.30,
        1_000_000,
        "cheap",
        true
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'gemini-1.5-pro%' OR model_name LIKE 'models/gemini-1.5-pro%'",
        "google",
        1.25,
        5.00,
        1_000_000,
        "mid",
        true
    )
    .rows_affected() as usize;

    // ── Groq ───────────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'llama%'",
        "groq",
        0.05,
        0.08,
        128_000,
        "cheap",
        false
    )
    .rows_affected() as usize;
    total += price_update!(
        "model_name NOT LIKE 'llama%'",
        "groq",
        0.05,
        0.08,
        32_768,
        "cheap",
        false
    )
    .rows_affected() as usize;

    // ── Mistral ────────────────────────────────────────────────────────────────
    total += price_update!(
        "model_name LIKE 'mistral-large%' OR model_name LIKE 'mistral-medium%'",
        "mistral",
        2.00,
        6.00,
        128_000,
        "mid",
        false
    )
    .rows_affected() as usize;
    total += price_update!("model_name LIKE 'mistral-small%' OR model_name LIKE 'mistral-7b%' OR model_name LIKE 'open-mistral%'",
                           "mistral", 0.10, 0.30, 32_000, "cheap", false).rows_affected() as usize;
    total += price_update!(
        "model_name LIKE 'codestral%'",
        "mistral",
        0.30,
        0.90,
        32_000,
        "cheap",
        false
    )
    .rows_affected() as usize;

    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_delete_includes_openrouter_canonical_and_direct_refs() {
        assert_eq!(
            stable_provider_key_refs("openrouter"),
            vec![
                "openrouter_api_key".to_string(),
                "direct_key_openrouter".to_string()
            ]
        );
        assert_eq!(
            stable_provider_key_refs("anthropic"),
            vec!["direct_key_anthropic".to_string()]
        );
    }

    #[test]
    fn single_model_delete_retains_shared_provider_refs() {
        assert!(!should_delete_single_model_key_ref(
            "model-1",
            "direct_key_anthropic"
        ));
        assert!(!should_delete_single_model_key_ref(
            "model-1",
            "openrouter_api_key"
        ));
        assert!(!should_delete_single_model_key_ref("model-1", "model-1"));
        assert!(should_delete_single_model_key_ref(
            "model-1",
            "legacy_custom_model_ref"
        ));
    }

    #[test]
    fn provider_disconnect_collects_row_custom_and_stable_refs() {
        let refs = collect_provider_key_refs_for_delete(
            "openrouter",
            vec![
                ("model-a".to_string(), "legacy-custom-a".to_string()),
                ("model-b".to_string(), "direct_key_openrouter".to_string()),
                ("model-a".to_string(), "legacy-custom-a".to_string()),
            ],
        );

        assert_eq!(
            refs,
            vec![
                "model-a".to_string(),
                "legacy-custom-a".to_string(),
                "model-b".to_string(),
                "direct_key_openrouter".to_string(),
                "openrouter_api_key".to_string(),
            ]
        );
    }

    #[test]
    fn catalog_tombstone_policy_only_soft_deletes_online_api_rows() {
        assert!(should_soft_delete_model(Some("online_api")));
        assert!(!should_soft_delete_model(Some("local_llm")));
        assert!(!should_soft_delete_model(Some("local_image")));
        assert!(!should_soft_delete_model(None));
    }

    #[test]
    fn push_unique_key_ref_ignores_empty_and_duplicates() {
        let mut refs = Vec::new();
        push_unique_key_ref(&mut refs, "");
        push_unique_key_ref(&mut refs, "direct_key_openai");
        push_unique_key_ref(&mut refs, "direct_key_openai");
        push_unique_key_ref(&mut refs, " model-uuid ");
        assert_eq!(
            refs,
            vec!["direct_key_openai".to_string(), "model-uuid".to_string()]
        );
    }
}
