// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! dynamic_router.rs — Task 5: Dynamic Model Router
//! ==================================================
//! Routes requests to the best-fit model based on intent, routing mode,
//! and live performance profiles. Supports escalation, fallback chains,
//! and confidence rerouting (AI-13: LocalOnly mode guarantees zero internet).

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutingMode {
    Fast,
    Cheapest,
    BestQuality,
    LocalOnly,
    Balanced,
    Consensus,
    RedTeam,
}

impl RoutingMode {
    pub fn from_str(s: &str) -> Self {
        match s {
            "fast" => RoutingMode::Fast,
            "cheapest" => RoutingMode::Cheapest,
            "best_quality" => RoutingMode::BestQuality,
            "local_only" => RoutingMode::LocalOnly,
            "balanced" => RoutingMode::Balanced,
            "consensus" => RoutingMode::Consensus,
            "red_team" => RoutingMode::RedTeam,
            _ => RoutingMode::Balanced,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            RoutingMode::Fast => "fast",
            RoutingMode::Cheapest => "cheapest",
            RoutingMode::BestQuality => "best_quality",
            RoutingMode::LocalOnly => "local_only",
            RoutingMode::Balanced => "balanced",
            RoutingMode::Consensus => "consensus",
            RoutingMode::RedTeam => "red_team",
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelScoreRow {
    pub model_id: String,
    pub latency_avg_ms: f64,
    pub latency_p95_ms: f64,
    pub token_efficiency: f64,
    pub acceptance_rate: f64,
    pub cost_efficiency_score: f64,
    pub reasoning_quality_score: f64,
    pub coding_quality_score: f64,
    pub source_class: String,
    pub sample_count: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RoutingDecision {
    pub mode: String,
    pub selected_models: Vec<String>,
    pub reasoning: String,
    pub is_local_only: bool,
    pub escalation_available: bool,
}

/// Composite "fast" score: lowest latency wins.
fn score_fast(row: &ModelScoreRow) -> f64 {
    if row.latency_avg_ms <= 0.0 {
        return 1.0;
    }
    1.0 / row.latency_avg_ms
}

/// Composite "cheapest" score: highest cost_efficiency (lower cost = higher score).
fn score_cheapest(row: &ModelScoreRow) -> f64 {
    row.cost_efficiency_score
}

/// Composite "quality" score: reasoning × 0.5 + coding × 0.3 + acceptance × 0.2.
fn score_quality(row: &ModelScoreRow, task_type: &str) -> f64 {
    let quality = if task_type.contains("cod")
        || task_type.contains("debug")
        || task_type.contains("refactor")
    {
        row.coding_quality_score * 0.6 + row.reasoning_quality_score * 0.4
    } else {
        row.reasoning_quality_score * 0.6
            + row.coding_quality_score * 0.2
            + row.acceptance_rate * 0.2
    };
    quality
}

/// Composite "balanced" score: harmonic mean of latency norm + quality + cost.
fn score_balanced(row: &ModelScoreRow, task_type: &str) -> f64 {
    let latency_norm = if row.latency_avg_ms > 0.0 {
        (1.0 / row.latency_avg_ms).min(1.0)
    } else {
        1.0
    };
    let quality = score_quality(row, task_type);
    let cost = row.cost_efficiency_score;
    // Harmonic mean of three values
    let vals = [latency_norm, quality, cost];
    let sum_recip: f64 = vals
        .iter()
        .map(|v| if *v > 0.0 { 1.0 / v } else { 1e6 })
        .sum();
    3.0 / sum_recip
}

fn is_verified_local_source_class(source_class: &str) -> bool {
    source_class.starts_with("local")
}

async fn verified_local_fallback(
    available: &[String],
    pool: &sqlx::SqlitePool,
) -> Result<Option<String>, String> {
    use sqlx::Row;

    let registered =
        sqlx::query("SELECT id, source_class FROM models WHERE enabled = 1 ORDER BY id")
            .fetch_all(pool)
            .await
            .map_err(|e| format!("Failed to resolve a verified local fallback: {e}"))?;

    Ok(registered.into_iter().find_map(|row| {
        let model_id = row.try_get::<String, _>("id").ok()?;
        let source_class = row.try_get::<String, _>("source_class").ok()?;
        if (available.is_empty() || available.contains(&model_id))
            && is_verified_local_source_class(&source_class)
        {
            Some(model_id)
        } else {
            None
        }
    }))
}

/// Internal routing logic shared by the Tauri command and internal callers.
pub async fn route_internal(
    intent_json: &str,
    mode: &str,
    available_models_json: &str,
    pool: &sqlx::SqlitePool,
) -> Result<RoutingDecision, String> {
    let routing_mode = RoutingMode::from_str(mode);

    // Parse available model list (may be empty → use all registered)
    let available: Vec<String> = match serde_json::from_str(available_models_json) {
        Ok(available) => available,
        Err(error) if routing_mode == RoutingMode::LocalOnly => {
            return Err(format!(
                "Local-only routing rejected malformed available-model JSON: {error}"
            ));
        }
        Err(_) => Vec::new(),
    };

    // Parse task_type from intent (best-effort)
    let task_type = serde_json::from_str::<serde_json::Value>(&intent_json)
        .ok()
        .and_then(|v| v["task_type"].as_str().map(String::from))
        .unwrap_or_else(|| "general".to_string());

    // Fetch live profiles from model_performance_profiles
    use sqlx::Row;
    let rows_raw = sqlx::query(
        r#"SELECT model_id, latency_avg_ms, latency_p95_ms, token_efficiency,
                  acceptance_rate, cost_efficiency_score, reasoning_quality_score,
                  coding_quality_score, sample_count,
                  COALESCE((SELECT source_class FROM models WHERE models.id = model_id), 'cloud') AS source_class
           FROM model_performance_profiles
           WHERE sample_count >= 1"#,
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut rows: Vec<ModelScoreRow> = rows_raw
        .into_iter()
        .filter_map(|row| {
            let model_id: String = row.try_get("model_id").ok()?;
            if !available.is_empty() && !available.contains(&model_id) {
                return None;
            }
            Some(ModelScoreRow {
                model_id,
                latency_avg_ms: row.try_get::<f64, _>("latency_avg_ms").unwrap_or(500.0),
                latency_p95_ms: row.try_get::<f64, _>("latency_p95_ms").unwrap_or(1000.0),
                token_efficiency: row.try_get::<f64, _>("token_efficiency").unwrap_or(0.5),
                acceptance_rate: row.try_get::<f64, _>("acceptance_rate").unwrap_or(0.8),
                cost_efficiency_score: row
                    .try_get::<f64, _>("cost_efficiency_score")
                    .unwrap_or(0.5),
                reasoning_quality_score: row
                    .try_get::<f64, _>("reasoning_quality_score")
                    .unwrap_or(0.7),
                coding_quality_score: row.try_get::<f64, _>("coding_quality_score").unwrap_or(0.7),
                source_class: row
                    .try_get::<String, _>("source_class")
                    .unwrap_or_else(|_| "cloud".to_string()),
                sample_count: row.try_get::<i64, _>("sample_count").unwrap_or(0),
            })
        })
        .collect();

    // Apply user behavior preference boost (+15% to preferred models)
    let profile_row = sqlx::query("SELECT preferred_models FROM user_behavior_profile LIMIT 1")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

    let preferred: std::collections::HashMap<String, f64> = profile_row
        .and_then(|r| r.try_get::<String, _>("preferred_models").ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    // LocalOnly: filter to local models only (AI-13 guarantee)
    if routing_mode == RoutingMode::LocalOnly {
        rows.retain(|r| is_verified_local_source_class(&r.source_class));
    }

    if rows.is_empty() {
        if routing_mode == RoutingMode::LocalOnly {
            let fallback = verified_local_fallback(&available, pool).await?;
            return match fallback {
                Some(model_id) => Ok(RoutingDecision {
                    mode: routing_mode.as_str().to_string(),
                    selected_models: vec![model_id],
                    reasoning:
                        "No profiled local models available — using a verified local fallback"
                            .to_string(),
                    is_local_only: true,
                    escalation_available: false,
                }),
                None => Err(
                    "Local-only routing requires a verified local model, but none is available"
                        .to_string(),
                ),
            };
        }

        // Fallback: return the first available model or a safe local default
        let fallback = if available.is_empty() {
            vec!["llama-3.1-8b".to_string()]
        } else {
            available.into_iter().take(1).collect()
        };
        return Ok(RoutingDecision {
            mode: routing_mode.as_str().to_string(),
            selected_models: fallback,
            reasoning: "No profiled models available — using fallback local model".to_string(),
            is_local_only: routing_mode == RoutingMode::LocalOnly,
            escalation_available: false,
        });
    }

    let preference_boost =
        |model_id: &str| -> f64 { preferred.get(model_id).copied().unwrap_or(1.0).min(2.0) * 0.15 };

    // Score and sort by routing mode
    let mut scored: Vec<(f64, &ModelScoreRow)> = rows
        .iter()
        .map(|r| {
            let base = match routing_mode {
                RoutingMode::Fast => score_fast(r),
                RoutingMode::Cheapest => score_cheapest(r),
                RoutingMode::BestQuality => score_quality(r, &task_type),
                RoutingMode::LocalOnly => score_balanced(r, &task_type),
                RoutingMode::Balanced => score_balanced(r, &task_type),
                RoutingMode::Consensus => score_quality(r, &task_type),
                RoutingMode::RedTeam => {
                    // RedTeam: maximize diversity — invert quality score to pick high-variance models
                    // Use acceptance_rate variance proxy: lower acceptance_rate = more adversarial
                    1.0 - r.acceptance_rate
                }
            };
            (base + preference_boost(&r.model_id), r)
        })
        .collect();

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    let selected_models: Vec<String> = match routing_mode {
        RoutingMode::Consensus => scored
            .iter()
            .take(5)
            .map(|(_, r)| r.model_id.clone())
            .collect(),
        RoutingMode::RedTeam => scored
            .iter()
            .take(5)
            .map(|(_, r)| r.model_id.clone())
            .collect(),
        _ => scored
            .iter()
            .take(1)
            .map(|(_, r)| r.model_id.clone())
            .collect(),
    };

    let top_model = scored
        .first()
        .map(|(_, r)| r.model_id.as_str())
        .unwrap_or("unknown");
    let reasoning = format!(
        "Mode={} task_type={} → selected {} model(s), top={}",
        routing_mode.as_str(),
        task_type,
        selected_models.len(),
        top_model
    );

    let escalation_available = scored.len() > selected_models.len();

    Ok(RoutingDecision {
        mode: routing_mode.as_str().to_string(),
        selected_models,
        reasoning,
        is_local_only: routing_mode == RoutingMode::LocalOnly,
        escalation_available,
    })
}

/// Tauri command: routes a request and emits a `router:decision` trace event (Task 5.8).
#[tauri::command]
pub async fn route_request(
    app: AppHandle,
    intent_json: String,
    mode: String,
    available_models_json: String,
    state: State<'_, AppState>,
) -> Result<RoutingDecision, String> {
    let pool = &*state.pool;
    let decision = route_internal(&intent_json, &mode, &available_models_json, pool).await?;

    // Emit router:decision trace event (Task 5.8)
    #[derive(Clone, serde::Serialize)]
    struct RouterDecisionPayload {
        timestamp: String,
        mode: String,
        selected_models: Vec<String>,
        reasoning: String,
        is_local_only: bool,
    }
    let _ = app.emit(
        "router:decision",
        RouterDecisionPayload {
            timestamp: Utc::now().to_rfc3339(),
            mode: decision.mode.clone(),
            selected_models: decision.selected_models.clone(),
            reasoning: decision.reasoning.clone(),
            is_local_only: decision.is_local_only,
        },
    );

    Ok(decision)
}

/// Confidence rerouting: if a model response returns confidence_score < 0.6,
/// re-routes to next-best model (Task 5.6).
#[tauri::command]
pub async fn reroute_if_low_confidence(
    confidence_score: f64,
    current_model_id: String,
    intent_json: String,
    mode: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    if confidence_score >= 0.6 {
        return Ok(None); // No rerouting needed
    }
    let pool = &*state.pool;
    let result = route_internal(
        &intent_json,
        &mode,
        &serde_json::json!([]).to_string(),
        pool,
    )
    .await?;
    let mut escalation_models = result.selected_models;
    if RoutingMode::from_str(&mode) != RoutingMode::LocalOnly {
        escalation_models.push("llama-3.1-8b".to_string());
    }
    let escalation = escalation_models
        .into_iter()
        .find(|m| m != &current_model_id);

    if let Some(ref new_model) = escalation {
        #[derive(Clone, serde::Serialize)]
        struct ReroutePayload {
            confidence_score: f64,
            from_model: String,
            to_model: String,
        }
        let _ = app.emit(
            "router:confidence_reroute",
            ReroutePayload {
                confidence_score,
                from_model: current_model_id,
                to_model: new_model.clone(),
            },
        );
    }
    Ok(escalation)
}

/// Returns the next-best model for escalation when the primary fails.
#[tauri::command]
pub async fn get_escalation_model(
    current_model_id: String,
    intent_json: String,
    mode: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let pool = &*state.pool;
    let result = route_internal(
        &intent_json,
        &mode,
        &serde_json::json!([]).to_string(),
        pool,
    )
    .await?;

    // Return the first model that isn't the current one
    let mut escalation_models = result.selected_models;
    if RoutingMode::from_str(&mode) != RoutingMode::LocalOnly {
        escalation_models.push("llama-3.1-8b".to_string());
    }
    let escalation = escalation_models
        .into_iter()
        .find(|m| m != &current_model_id);

    Ok(escalation)
}

/// Local-first fallback: returns best local model when cloud is unavailable.
#[tauri::command]
pub async fn get_local_fallback_model(
    task_type: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let intent_json = serde_json::json!({ "task_type": task_type }).to_string();
    let result = route_internal(
        &intent_json,
        "local_only",
        &serde_json::json!([]).to_string(),
        pool,
    )
    .await?;
    result
        .selected_models
        .into_iter()
        .next()
        .ok_or_else(|| "Local-only routing returned no verified local model".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn routing_pool() -> sqlx::SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory routing database");

        sqlx::query(
            "CREATE TABLE models (
                id TEXT PRIMARY KEY,
                source_class TEXT NOT NULL,
                enabled INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .expect("models fixture");
        sqlx::query(
            "CREATE TABLE model_performance_profiles (
                model_id TEXT NOT NULL,
                latency_avg_ms REAL,
                latency_p95_ms REAL,
                token_efficiency REAL,
                acceptance_rate REAL,
                cost_efficiency_score REAL,
                reasoning_quality_score REAL,
                coding_quality_score REAL,
                sample_count INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .expect("performance fixture");
        sqlx::query("CREATE TABLE user_behavior_profile (preferred_models TEXT)")
            .execute(&pool)
            .await
            .expect("behavior fixture");
        pool
    }

    async fn insert_model(pool: &sqlx::SqlitePool, id: &str, source_class: &str) {
        sqlx::query("INSERT INTO models (id, source_class, enabled) VALUES (?, ?, 1)")
            .bind(id)
            .bind(source_class)
            .execute(pool)
            .await
            .expect("insert fixture model");
    }

    #[tokio::test]
    async fn local_only_cloud_first_list_selects_verified_local_fallback() {
        let pool = routing_pool().await;
        insert_model(&pool, "cloud-model", "online_api").await;
        insert_model(&pool, "local-model", "local_llm").await;

        let decision = route_internal(
            r#"{"task_type":"coding"}"#,
            "local_only",
            r#"["cloud-model","local-model"]"#,
            &pool,
        )
        .await
        .expect("verified local fallback");

        assert_eq!(decision.selected_models, vec!["local-model"]);
        assert!(decision.is_local_only);
        assert!(decision.reasoning.contains("verified local fallback"));
    }

    #[tokio::test]
    async fn local_only_empty_profile_without_verified_local_model_fails_closed() {
        let pool = routing_pool().await;
        insert_model(&pool, "cloud-model", "online_api").await;

        let result = route_internal("{}", "local_only", r#"["cloud-model"]"#, &pool).await;

        assert!(result.is_err());
    }

    #[tokio::test]
    async fn local_only_rejects_malformed_available_model_json() {
        let pool = routing_pool().await;
        insert_model(&pool, "local-model", "local_llm").await;

        let result = route_internal("{}", "local_only", "not-json", &pool).await;

        assert!(result.is_err());
    }

    #[tokio::test]
    async fn local_only_empty_available_list_uses_registered_verified_local_model() {
        let pool = routing_pool().await;
        insert_model(&pool, "local-model", "local_api").await;

        let decision = route_internal("{}", "local_only", "[]", &pool)
            .await
            .expect("registered local fallback");

        assert_eq!(decision.selected_models, vec!["local-model"]);
        assert!(decision.is_local_only);
    }
}
