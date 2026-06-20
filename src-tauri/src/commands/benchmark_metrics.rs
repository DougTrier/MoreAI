// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

//! Benchmark metric refresh and model capability evidence.
//!
//! The catalog already knows cost and context. This module adds sourced
//! benchmark evidence so selectors can sort and gate orchestrator-capable
//! models by agentic/coding/reasoning quality rather than price alone.

use crate::AppState;
use serde::Serialize;
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, State};

const BENCHLM_MODELS_URL: &str = "https://benchlm.ai/data/models.json";
const BENCHLM_SOURCE: &str = "benchlm";
const BENCHLM_MODE: &str = "models_catalog";

#[derive(Debug, Serialize)]
pub struct BenchmarkRefreshResult {
    pub source: String,
    pub source_url: String,
    pub source_last_updated: Option<String>,
    pub retrieved_at: String,
    pub models_seen: i64,
    pub rows_upserted: i64,
    pub models_marked_can_orchestrate: i64,
}

#[derive(Debug, Clone, Default)]
pub struct BenchmarkMetricSummary {
    pub source: String,
    pub source_url: Option<String>,
    pub source_model_name: String,
    pub source_provider_name: Option<String>,
    pub benchmark_mode: Option<String>,
    pub overall_score: Option<f64>,
    pub agentic_score: Option<f64>,
    pub coding_score: Option<f64>,
    pub reasoning_score: Option<f64>,
    pub instruction_following_score: Option<f64>,
    pub math_score: Option<f64>,
    pub knowledge_score: Option<f64>,
    pub multimodal_score: Option<f64>,
    pub confidence: String,
    pub source_last_updated: Option<String>,
    pub retrieved_at: Option<String>,
}

#[derive(Debug, Clone)]
struct StoredMetric {
    source: String,
    source_url: Option<String>,
    source_model_name: String,
    source_provider_name: Option<String>,
    normalized_model_key: String,
    benchmark_mode: Option<String>,
    overall_score: Option<f64>,
    agentic_score: Option<f64>,
    coding_score: Option<f64>,
    reasoning_score: Option<f64>,
    instruction_following_score: Option<f64>,
    math_score: Option<f64>,
    knowledge_score: Option<f64>,
    multimodal_score: Option<f64>,
    confidence: String,
    source_last_updated: Option<String>,
    retrieved_at: Option<String>,
}

#[derive(Debug, Clone)]
struct ModelCapabilityRow {
    id: String,
    display_name: String,
    provider_type: String,
    source_class: String,
    model_name: String,
    max_context_tokens: Option<i64>,
    effective_context_tokens: Option<i64>,
    can_orchestrate: bool,
}

#[tauri::command]
pub async fn refresh_benchmark_metrics(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<BenchmarkRefreshResult, String> {
    let pool = &*state.pool;
    ensure_benchmark_tables(pool).await?;

    let retrieved_at = chrono::Utc::now().to_rfc3339();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("MoreAI/1.0 benchmark-metrics-refresh")
        .build()
        .map_err(|e| format!("Failed to build benchmark client: {e}"))?;

    let payload: Value = client
        .get(BENCHLM_MODELS_URL)
        .send()
        .await
        .map_err(|e| format!("BenchLM refresh failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("BenchLM refresh returned HTTP error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("BenchLM response was not valid JSON: {e}"))?;

    let source_last_updated = first_string(
        &payload,
        &[
            "sourceLastUpdated",
            "lastUpdated",
            "last_updated",
            "updatedAt",
            "generatedAt",
        ],
    );
    let models = payload
        .get("items")
        .or_else(|| payload.get("models"))
        .or_else(|| payload.get("data").and_then(|data| data.get("models")))
        .and_then(Value::as_array)
        .ok_or_else(|| "BenchLM response did not include model items.".to_string())?;

    let mut rows_upserted = 0_i64;
    for item in models {
        let Some(source_model_name) =
            first_string(item, &["model", "modelName", "name", "model_id", "id"])
        else {
            continue;
        };
        let source_provider_name = first_string(item, &["creator", "provider", "organization"]);
        let canonical_key = first_string(item, &["canonicalModelKey", "slug"]);
        let normalized_model_key =
            normalize_benchmark_key(canonical_key.as_deref().unwrap_or(&source_model_name));
        if normalized_model_key.is_empty() {
            continue;
        }

        let scores = item.get("scores");
        let verified_category_scores = scores.and_then(|s| s.get("verifiedDisplayCategoryScores"));
        let display_category_scores = scores.and_then(|s| s.get("displayCategoryScores"));
        let category_score = |keys: &[&str]| -> Option<f64> {
            for key in keys {
                if let Some(value) = verified_category_scores
                    .and_then(|scores| scores.get(*key))
                    .and_then(number_value)
                {
                    return Some(value);
                }
            }
            for key in keys {
                if let Some(value) = display_category_scores
                    .and_then(|scores| scores.get(*key))
                    .and_then(number_value)
                {
                    return Some(value);
                }
            }
            None
        };
        let overall_score = scores
            .and_then(|s| s.get("verifiedDisplayScore"))
            .and_then(number_value)
            .or_else(|| {
                scores
                    .and_then(|s| s.get("overallScore"))
                    .and_then(number_value)
            })
            .or_else(|| {
                scores
                    .and_then(|s| s.get("displayScore"))
                    .and_then(number_value)
            })
            .or_else(|| item.get("displayScore").and_then(number_value));
        let agentic_score = category_score(&["agentic"]);
        let coding_score = category_score(&["coding"]);
        let reasoning_score = category_score(&["reasoning"]);
        let instruction_following_score =
            category_score(&["instructionFollowing", "instruction_following"]);
        let math_score = category_score(&["math"]);
        let knowledge_score = category_score(&["knowledge"]);
        let multimodal_score =
            category_score(&["multimodalGrounded", "multimodal_grounded", "multimodal"]);
        let input_price = None::<f64>;
        let output_price = None::<f64>;
        let has_verified_score = scores
            .and_then(|s| s.get("verifiedDisplayScore"))
            .and_then(number_value)
            .is_some()
            || verified_category_scores
                .and_then(Value::as_object)
                .map(|scores| scores.values().any(|value| number_value(value).is_some()))
                .unwrap_or(false);
        let confidence_base = if has_verified_score {
            "benchlm_verified"
        } else {
            "benchlm_provisional"
        };
        let confidence = item
            .get("coverage")
            .and_then(|coverage| coverage.get("scoreConfidence"))
            .and_then(number_value)
            .map(|value| format!("{confidence_base}_confidence_{}", value.round() as i64))
            .unwrap_or_else(|| confidence_base.to_string());
        let raw_json = serde_json::to_string(item).unwrap_or_default();
        let source_provider_key = source_provider_name
            .as_deref()
            .map(canonical_provider_name)
            .filter(|s| !s.is_empty());
        let row_id = format!(
            "{BENCHLM_SOURCE}:{BENCHLM_MODE}:{}:{}",
            source_provider_key.as_deref().unwrap_or("unknown"),
            normalized_model_key
        );

        sqlx::query(
            "INSERT INTO model_benchmark_metrics
               (id, source, source_url, source_model_name, source_provider_name,
                normalized_model_key, benchmark_mode, overall_score, agentic_score,
                coding_score, reasoning_score, instruction_following_score, math_score,
                knowledge_score, multimodal_score, input_price_per_mtok,
                output_price_per_mtok, confidence, source_last_updated, retrieved_at, raw_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(source, benchmark_mode, normalized_model_key, source_provider_name)
             DO UPDATE SET
                source_url = excluded.source_url,
                source_model_name = excluded.source_model_name,
                overall_score = excluded.overall_score,
                agentic_score = excluded.agentic_score,
                coding_score = excluded.coding_score,
                reasoning_score = excluded.reasoning_score,
                instruction_following_score = excluded.instruction_following_score,
                math_score = excluded.math_score,
                knowledge_score = excluded.knowledge_score,
                multimodal_score = excluded.multimodal_score,
                input_price_per_mtok = excluded.input_price_per_mtok,
                output_price_per_mtok = excluded.output_price_per_mtok,
                confidence = excluded.confidence,
                source_last_updated = excluded.source_last_updated,
                retrieved_at = excluded.retrieved_at,
                raw_json = excluded.raw_json",
        )
        .bind(row_id)
        .bind(BENCHLM_SOURCE)
        .bind(BENCHLM_MODELS_URL)
        .bind(source_model_name)
        .bind(source_provider_key)
        .bind(normalized_model_key)
        .bind(BENCHLM_MODE)
        .bind(overall_score)
        .bind(agentic_score)
        .bind(coding_score)
        .bind(reasoning_score)
        .bind(instruction_following_score)
        .bind(math_score)
        .bind(knowledge_score)
        .bind(multimodal_score)
        .bind(input_price)
        .bind(output_price)
        .bind(confidence)
        .bind(source_last_updated.clone())
        .bind(&retrieved_at)
        .bind(raw_json)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to store benchmark metric: {e}"))?;
        rows_upserted += 1;
    }

    let marked = refresh_conductor_capability_flags(pool).await?;
    let run_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO benchmark_metric_refresh_runs
           (id, source, source_url, source_last_updated, retrieved_at, models_seen,
            rows_upserted, models_marked_can_orchestrate, status, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ok', NULL)",
    )
    .bind(run_id)
    .bind(BENCHLM_SOURCE)
    .bind(BENCHLM_MODELS_URL)
    .bind(source_last_updated.clone())
    .bind(&retrieved_at)
    .bind(models.len() as i64)
    .bind(rows_upserted)
    .bind(marked)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to record benchmark refresh: {e}"))?;

    let _ = app.emit("models:updated", ());
    Ok(BenchmarkRefreshResult {
        source: "BenchLM".to_string(),
        source_url: BENCHLM_MODELS_URL.to_string(),
        source_last_updated,
        retrieved_at,
        models_seen: models.len() as i64,
        rows_upserted,
        models_marked_can_orchestrate: marked,
    })
}

pub async fn load_benchmark_summaries_for_models(
    pool: &SqlitePool,
) -> Result<HashMap<String, BenchmarkMetricSummary>, String> {
    ensure_benchmark_tables(pool).await?;
    let metrics = load_stored_metrics(pool).await?;
    let models = load_model_capability_rows(pool).await?;
    let mut out = HashMap::new();

    for model in models {
        let mut best: Option<(f64, BenchmarkMetricSummary)> = None;
        for metric in &metrics {
            if !metric_matches_model(metric, &model) {
                continue;
            }
            let summary = metric_summary(metric);
            let score = conductor_score_from_summary(&summary).unwrap_or(0.0);
            if best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
                best = Some((score, summary));
            }
        }
        if let Some((_, summary)) = best {
            out.insert(model.id, summary);
        }
    }

    Ok(out)
}

pub async fn model_has_conductor_capability(
    pool: &SqlitePool,
    model_id: &str,
) -> Result<bool, String> {
    ensure_benchmark_tables(pool).await?;
    let model = load_model_capability_row(pool, model_id)
        .await?
        .ok_or_else(|| format!("Model not found: {model_id}"))?;

    let summary_map = load_benchmark_summaries_for_models(pool).await?;
    let summary = summary_map.get(model_id);
    if model.can_orchestrate && summary.is_none() {
        return Ok(true);
    }

    let mut evaluable_model = model.clone();
    if summary.is_some() {
        evaluable_model.can_orchestrate = false;
    }
    let capable = is_model_conductor_capable(&evaluable_model, summary);
    if capable {
        let _ = sqlx::query("UPDATE models SET can_orchestrate = 1 WHERE id = ?")
            .bind(model_id)
            .execute(pool)
            .await;
    }
    Ok(capable)
}

pub fn inferred_conductor_capability(
    display_name: &str,
    provider_type: &str,
    source_class: &str,
    model_name: &str,
    max_context_tokens: Option<i64>,
    effective_context_tokens: Option<i64>,
    summary: Option<&BenchmarkMetricSummary>,
) -> bool {
    let row = ModelCapabilityRow {
        id: String::new(),
        display_name: display_name.to_string(),
        provider_type: provider_type.to_string(),
        source_class: source_class.to_string(),
        model_name: model_name.to_string(),
        max_context_tokens,
        effective_context_tokens,
        can_orchestrate: false,
    };
    is_model_conductor_capable(&row, summary)
}

fn is_model_conductor_capable(
    model: &ModelCapabilityRow,
    summary: Option<&BenchmarkMetricSummary>,
) -> bool {
    if model.can_orchestrate {
        return true;
    }
    let ctx = model
        .effective_context_tokens
        .or(model.max_context_tokens)
        .unwrap_or(0);

    if let Some(summary) = summary {
        let score = conductor_score_from_summary(summary).unwrap_or(0.0);
        let agentic = trusted_summary_score(summary.agentic_score, summary).unwrap_or(0.0);
        let coding = trusted_summary_score(summary.coding_score, summary).unwrap_or(0.0);
        let reasoning = trusted_summary_score(summary.reasoning_score, summary).unwrap_or(0.0);
        let overall = trusted_summary_score(summary.overall_score, summary).unwrap_or(0.0);
        if agentic >= 65.0 || score >= 68.0 || (coding >= 70.0 && reasoning >= 60.0) {
            return true;
        }
        if overall >= 80.0 && ctx >= 128_000 {
            return true;
        }
    }

    known_conductor_family(model, ctx)
}

fn known_conductor_family(model: &ModelCapabilityRow, ctx: i64) -> bool {
    let text = format!(
        "{} {} {}",
        model.display_name, model.provider_type, model.model_name
    )
    .to_lowercase();
    let non_chat = [
        "embedding",
        "embed",
        "rerank",
        "moderation",
        "image",
        "vision-only",
        "clip",
        "tts",
        "whisper",
        "audio",
        "music",
        "video",
    ];
    if non_chat.iter().any(|needle| text.contains(needle)) {
        return false;
    }

    let is_local = model.source_class.starts_with("local_")
        || matches!(
            model.provider_type.as_str(),
            "ollama" | "llama_cpp" | "lm_studio" | "vllm" | "bitnet"
        );
    let min_ctx = if is_local { 400_000 } else { 128_000 };
    if ctx < min_ctx {
        return false;
    }

    let weak_suffix = ["flash", "nano", "mini", "lite"];
    let is_named_exception = text.contains("nemotron-3-nano")
        || text.contains("trinity-large-thinking")
        || text.contains("deepseek-v4-pro");
    if !is_named_exception && weak_suffix.iter().any(|needle| text.contains(needle)) {
        return false;
    }

    [
        "claude-opus",
        "claude-sonnet",
        "gpt-5",
        "gpt-4.1",
        "o1",
        "o3",
        "o4",
        "gemini-2.5-pro",
        "gemini-3.1-pro",
        "gemini-3-pro",
        "deepseek-v4-pro",
        "mistral-large",
        "trinity-large-thinking",
        "nemotron-3-nano",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

pub fn conductor_score_from_summary(summary: &BenchmarkMetricSummary) -> Option<f64> {
    let trust = benchmark_trust_multiplier(summary);
    let mut weighted = 0.0;
    let mut weight = 0.0;
    add_weight(
        trusted_score(summary.agentic_score, trust),
        0.35,
        &mut weighted,
        &mut weight,
    );
    add_weight(
        trusted_score(summary.coding_score, trust),
        0.25,
        &mut weighted,
        &mut weight,
    );
    add_weight(
        trusted_score(summary.reasoning_score, trust),
        0.20,
        &mut weighted,
        &mut weight,
    );
    add_weight(
        trusted_score(summary.instruction_following_score, trust),
        0.10,
        &mut weighted,
        &mut weight,
    );
    add_weight(
        trusted_score(summary.overall_score, trust),
        0.10,
        &mut weighted,
        &mut weight,
    );
    if weight > 0.0 {
        Some(weighted / weight)
    } else {
        trusted_score(summary.overall_score, trust)
    }
}

fn benchmark_trust_multiplier(summary: &BenchmarkMetricSummary) -> f64 {
    let source = summary.source.to_ascii_lowercase();
    let confidence = summary.confidence.to_ascii_lowercase();
    if source.contains("colosseum")
        || confidence.contains("colosseum")
        || confidence.contains("more_ai_verified")
    {
        return 1.0;
    }
    if confidence.contains("verified")
        && !confidence.contains("unverified")
        && !confidence.contains("provisional")
    {
        return 0.85;
    }
    0.55
}

fn trusted_summary_score(value: Option<f64>, summary: &BenchmarkMetricSummary) -> Option<f64> {
    trusted_score(value, benchmark_trust_multiplier(summary))
}

fn trusted_score(value: Option<f64>, trust: f64) -> Option<f64> {
    value.map(|score| score * trust)
}

fn add_weight(value: Option<f64>, w: f64, weighted: &mut f64, weight: &mut f64) {
    if let Some(v) = value {
        *weighted += v * w;
        *weight += w;
    }
}

async fn refresh_conductor_capability_flags(pool: &SqlitePool) -> Result<i64, String> {
    let summaries = load_benchmark_summaries_for_models(pool).await?;
    let models = load_model_capability_rows(pool).await?;
    let mut marked = 0_i64;
    for model in models {
        let mut evaluable_model = model.clone();
        evaluable_model.can_orchestrate = false;
        let capable = is_model_conductor_capable(&evaluable_model, summaries.get(&model.id));
        if capable {
            marked += 1;
        }
        sqlx::query("UPDATE models SET can_orchestrate = ? WHERE id = ?")
            .bind(if capable { 1_i64 } else { 0_i64 })
            .bind(&model.id)
            .execute(pool)
            .await
            .map_err(|e| format!("Failed to update conductor capability: {e}"))?;
    }
    Ok(marked)
}

async fn load_model_capability_row(
    pool: &SqlitePool,
    model_id: &str,
) -> Result<Option<ModelCapabilityRow>, String> {
    let row = sqlx::query(
        "SELECT id, display_name, provider_type, source_class, model_name,
                max_context_tokens, effective_context_tokens, can_orchestrate
         FROM model_selection_view
         WHERE id = ?",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to read model capability row: {e}"))?;
    Ok(row.map(row_to_model_capability))
}

async fn load_model_capability_rows(pool: &SqlitePool) -> Result<Vec<ModelCapabilityRow>, String> {
    let rows = sqlx::query(
        "SELECT id, display_name, provider_type, source_class, model_name,
                max_context_tokens, effective_context_tokens, can_orchestrate
         FROM model_selection_view",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to read model capability rows: {e}"))?;
    Ok(rows.into_iter().map(row_to_model_capability).collect())
}

fn row_to_model_capability(row: sqlx::sqlite::SqliteRow) -> ModelCapabilityRow {
    ModelCapabilityRow {
        id: row.try_get("id").unwrap_or_default(),
        display_name: row.try_get("display_name").unwrap_or_default(),
        provider_type: row.try_get("provider_type").unwrap_or_default(),
        source_class: row.try_get("source_class").unwrap_or_default(),
        model_name: row.try_get("model_name").unwrap_or_default(),
        max_context_tokens: row.try_get("max_context_tokens").ok().flatten(),
        effective_context_tokens: row.try_get("effective_context_tokens").ok().flatten(),
        can_orchestrate: row.try_get::<i64, _>("can_orchestrate").unwrap_or_default() != 0,
    }
}

async fn load_stored_metrics(pool: &SqlitePool) -> Result<Vec<StoredMetric>, String> {
    let rows = sqlx::query(
        "SELECT source, source_url, source_model_name, source_provider_name,
                normalized_model_key, benchmark_mode, overall_score, agentic_score,
                coding_score, reasoning_score, instruction_following_score, math_score,
                knowledge_score, multimodal_score, confidence, source_last_updated, retrieved_at
         FROM model_benchmark_metrics
         WHERE source = ?
         ORDER BY retrieved_at DESC",
    )
    .bind(BENCHLM_SOURCE)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to read benchmark metrics: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| StoredMetric {
            source: row.try_get("source").unwrap_or_default(),
            source_url: row.try_get("source_url").ok().flatten(),
            source_model_name: row.try_get("source_model_name").unwrap_or_default(),
            source_provider_name: row.try_get("source_provider_name").ok().flatten(),
            normalized_model_key: row.try_get("normalized_model_key").unwrap_or_default(),
            benchmark_mode: row.try_get("benchmark_mode").ok().flatten(),
            overall_score: row.try_get("overall_score").ok().flatten(),
            agentic_score: row.try_get("agentic_score").ok().flatten(),
            coding_score: row.try_get("coding_score").ok().flatten(),
            reasoning_score: row.try_get("reasoning_score").ok().flatten(),
            instruction_following_score: row.try_get("instruction_following_score").ok().flatten(),
            math_score: row.try_get("math_score").ok().flatten(),
            knowledge_score: row.try_get("knowledge_score").ok().flatten(),
            multimodal_score: row.try_get("multimodal_score").ok().flatten(),
            confidence: row
                .try_get("confidence")
                .unwrap_or_else(|_| "source_reported".to_string()),
            source_last_updated: row.try_get("source_last_updated").ok().flatten(),
            retrieved_at: row.try_get("retrieved_at").ok().flatten(),
        })
        .collect())
}

fn metric_summary(metric: &StoredMetric) -> BenchmarkMetricSummary {
    BenchmarkMetricSummary {
        source: metric.source.clone(),
        source_url: metric.source_url.clone(),
        source_model_name: metric.source_model_name.clone(),
        source_provider_name: metric.source_provider_name.clone(),
        benchmark_mode: metric.benchmark_mode.clone(),
        overall_score: metric.overall_score,
        agentic_score: metric.agentic_score,
        coding_score: metric.coding_score,
        reasoning_score: metric.reasoning_score,
        instruction_following_score: metric.instruction_following_score,
        math_score: metric.math_score,
        knowledge_score: metric.knowledge_score,
        multimodal_score: metric.multimodal_score,
        confidence: metric.confidence.clone(),
        source_last_updated: metric.source_last_updated.clone(),
        retrieved_at: metric.retrieved_at.clone(),
    }
}

fn metric_matches_model(metric: &StoredMetric, model: &ModelCapabilityRow) -> bool {
    if !providers_compatible(&model.provider_type, metric.source_provider_name.as_deref()) {
        return false;
    }

    let model_keys = [
        normalize_benchmark_key(&model.model_name),
        normalize_benchmark_key(&model.display_name),
    ];
    model_keys
        .iter()
        .filter(|key| !key.is_empty())
        .any(|key| keys_match(key, &metric.normalized_model_key))
}

fn providers_compatible(model_provider: &str, source_provider: Option<&str>) -> bool {
    let model = canonical_provider_name(model_provider);
    let source = source_provider
        .map(canonical_provider_name)
        .unwrap_or_default();
    source.is_empty()
        || model == source
        || model == "openrouter"
        || model == "custom_openai"
        || (model == "google" && source == "gemini")
        || (model == "anthropic" && source == "claude")
}

fn keys_match(model_key: &str, metric_key: &str) -> bool {
    if model_key == metric_key {
        return true;
    }
    prefix_with_date_suffix(model_key, metric_key) || prefix_with_date_suffix(metric_key, model_key)
}

fn prefix_with_date_suffix(long: &str, short: &str) -> bool {
    if short.is_empty() || !long.starts_with(short) {
        return false;
    }
    let suffix = long.trim_start_matches(short).trim_start_matches('-');
    !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit() || c == '-')
}

pub fn normalize_benchmark_key(raw: &str) -> String {
    let mut text = raw.trim().to_lowercase();
    for prefix in [
        "models/",
        "openai/",
        "anthropic/",
        "google/",
        "deepseek/",
        "mistral/",
        "mistralai/",
        "xai/",
        "x-ai/",
        "nvidia/",
        "meta-llama/",
        "qwen/",
    ] {
        if text.starts_with(prefix) {
            text = text.trim_start_matches(prefix).to_string();
        }
    }
    let mut out = String::new();
    let mut last_dash = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

fn canonical_provider_name(raw: &str) -> String {
    let text = raw.trim().to_lowercase();
    if text.contains("anthropic") || text.contains("claude") {
        "anthropic".to_string()
    } else if text.contains("openai") || text == "open_ai" {
        "openai".to_string()
    } else if text.contains("google") || text.contains("gemini") {
        "google".to_string()
    } else if text.contains("deepseek") {
        "deepseek".to_string()
    } else if text.contains("mistral") {
        "mistral".to_string()
    } else if text.contains("openrouter") {
        "openrouter".to_string()
    } else if text.contains("nvidia") {
        "nvidia".to_string()
    } else if text.contains("xai") || text.contains("x-ai") {
        "xai".to_string()
    } else {
        text.replace('-', "_")
    }
}

fn number_value(value: &Value) -> Option<f64> {
    if value.is_null() {
        return None;
    }
    value.as_f64().or_else(|| {
        value
            .as_str()
            .and_then(|s| s.trim().trim_start_matches('$').parse::<f64>().ok())
    })
}

fn first_string(value: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = value.get(*key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

async fn ensure_benchmark_tables(pool: &SqlitePool) -> Result<(), String> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS model_benchmark_metrics (
            id TEXT PRIMARY KEY NOT NULL,
            source TEXT NOT NULL,
            source_url TEXT,
            source_model_name TEXT NOT NULL,
            source_provider_name TEXT,
            normalized_model_key TEXT NOT NULL,
            benchmark_mode TEXT,
            overall_score REAL,
            agentic_score REAL,
            coding_score REAL,
            reasoning_score REAL,
            instruction_following_score REAL,
            math_score REAL,
            knowledge_score REAL,
            multimodal_score REAL,
            input_price_per_mtok REAL,
            output_price_per_mtok REAL,
            confidence TEXT NOT NULL DEFAULT 'source_reported',
            source_last_updated TEXT,
            retrieved_at TEXT NOT NULL,
            raw_json TEXT,
            UNIQUE(source, benchmark_mode, normalized_model_key, source_provider_name)
        )",
    )
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to ensure benchmark metrics table: {e}"))?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS benchmark_metric_refresh_runs (
            id TEXT PRIMARY KEY NOT NULL,
            source TEXT NOT NULL,
            source_url TEXT,
            source_last_updated TEXT,
            retrieved_at TEXT NOT NULL,
            models_seen INTEGER NOT NULL DEFAULT 0,
            rows_upserted INTEGER NOT NULL DEFAULT 0,
            models_marked_can_orchestrate INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL,
            error TEXT
        )",
    )
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to ensure benchmark refresh table: {e}"))?;

    Ok(())
}
