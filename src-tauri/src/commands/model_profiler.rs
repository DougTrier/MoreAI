// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! model_profiler.rs — Model Capability Registry & Performance Profiler
//! ====================================================================
//! Maintains the server-side source of truth for model capabilities and
//! live performance profiles, updated from execution_metrics after every run.
//! Fixes AI-1: inferCap / inferCost logic moved from React to Rust.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelCapProfile {
    pub model_id: String,
    pub kind: String, // chat / reasoning / embedding / image_gen / audio / moderation
    pub is_local: bool,
    pub cost_tier: i64, // 0=free, 1–5 escalating cost
    pub supports_vision: bool,
    pub supports_tools: bool,
    pub supports_streaming: bool,
    pub context_k: Option<i64>,
    pub latency_avg_ms: f64,
    pub latency_p95_ms: f64,
    pub reasoning_quality_score: f64,
    pub coding_quality_score: f64,
    pub hallucination_rate: f64,
    pub token_efficiency: f64,
    pub json_reliability_score: f64,
    pub cost_efficiency_score: f64,
    pub context_handling_score: f64,
    pub failure_patterns_json: String,
    pub acceptance_rate: f64,
    pub sample_count: i64,
}

/// Infer cost tier 0–5 from model name (mirrors old inferCost in React).
fn infer_cost_tier(model_name: &str) -> i64 {
    let m = model_name.to_lowercase();
    if m.contains("ollama")
        || m.contains("local")
        || m.contains("lm-studio")
        || m.contains("llama.cpp")
    {
        return 0;
    }
    if m.contains("o1-pro")
        || m.contains("o3-pro")
        || (m.contains("claude") && m.contains("opus") && (m.contains("4") || m.contains("5")))
    {
        return 5;
    }
    if m.contains("o1") || m.contains("o3") || (m.contains("claude") && m.contains("opus")) {
        return 4;
    }
    if m.contains("gpt-4o") && !m.contains("mini")
        || m.contains("claude") && m.contains("sonnet")
        || m.contains("gemini-pro")
        || m.contains("grok-2")
        || m.contains("mistral-large")
    {
        return 3;
    }
    if m.contains("gpt-4o-mini")
        || m.contains("haiku")
        || m.contains("gemini-flash")
        || m.contains("mistral-small")
    {
        return 2;
    }
    if m.contains("groq")
        || m.contains("deepseek")
        || m.contains("together")
        || m.contains("gpt-3.5")
        || m.contains("mistral-7b")
    {
        return 1;
    }
    0
}

/// Infer model kind from name.
fn infer_kind(model_name: &str) -> &'static str {
    let m = model_name.to_lowercase();
    if m.contains("embed") {
        return "embedding";
    }
    if m.contains("dall-e")
        || m.contains("stable-diffusion")
        || m.contains("imagen")
        || m.contains("flux")
    {
        return "image_gen";
    }
    if m.contains("whisper") || m.contains("tts") || m.contains("audio") {
        return "audio";
    }
    if m.contains("moderation") {
        return "moderation";
    }
    if m.contains("o1")
        || m.contains("o3")
        || m.contains("reasoning")
        || m.contains("think")
        || m.contains("r1")
    {
        return "reasoning";
    }
    "chat"
}

/// Infer vision support from model name.
fn infer_vision(model_name: &str) -> bool {
    let m = model_name.to_lowercase();
    m.contains("vision")
        || m.contains("gpt-4o")
        || m.contains("claude-3")
        || m.contains("claude-4")
        || m.contains("gemini")
        || m.contains("llava")
}

/// Infer tool support from model name.
fn infer_tools(model_name: &str) -> bool {
    let m = model_name.to_lowercase();
    if m.contains("qwen2.5-coder") || m.contains("deepseek-coder-v2") {
        return false;
    }
    if m.contains("llama3.1")
        || m.contains("llama-3.1")
        || m.contains("mistral-nemo")
        || m.contains("firefunction")
        || m.contains("command-r")
    {
        return true;
    }
    m.contains("gpt-4")
        || m.contains("claude")
        || m.contains("gemini")
        || m.contains("mistral-large")
}

/// Infer context window size in K tokens.
fn infer_context_k(model_name: &str) -> Option<i64> {
    let m = model_name.to_lowercase();
    if m.contains("128k") {
        return Some(128);
    }
    if m.contains("200k") {
        return Some(200);
    }
    if m.contains("1m") || m.contains("1000k") {
        return Some(1000);
    }
    if m.contains("32k") {
        return Some(32);
    }
    if m.contains("8k") {
        return Some(8);
    }
    if m.contains("gpt-4o") {
        return Some(128);
    }
    if m.contains("claude") {
        return Some(200);
    }
    if m.contains("gemini") {
        return Some(1000);
    }
    None
}

/// Get or create a capability profile for a model.
#[tauri::command]
pub async fn get_model_cap_profile(
    model_id: String,
    state: State<'_, AppState>,
) -> Result<ModelCapProfile, String> {
    let pool = &*state.pool;

    // Try DB first
    let row = sqlx::query!(
        r#"SELECT mp.model_id, mp.cost_tier, mp.is_local, mp.model_kind,
                  mp.supports_vision, mp.supports_tools, mp.supports_streaming,
                  mp.context_k, mp.latency_avg_ms, mp.latency_p95_ms,
                  mp.reasoning_quality_score, mp.coding_quality_score,
                  mp.hallucination_rate, mp.token_efficiency,
                  mp.json_reliability_score, mp.cost_efficiency_score,
                  mp.context_handling_score, mp.failure_patterns,
                  mp.acceptance_rate, mp.sample_count,
                  m.model_name
           FROM model_performance_profiles mp
           LEFT JOIN models m ON m.id = mp.model_id
           WHERE mp.model_id = ?"#,
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        return Ok(ModelCapProfile {
            model_id: r.model_id.unwrap_or_else(|| model_id.clone()),
            kind: r.model_kind.unwrap_or_else(|| "chat".to_string()),
            is_local: r.is_local.unwrap_or(0) != 0,
            cost_tier: r.cost_tier.unwrap_or(0),
            supports_vision: r.supports_vision.unwrap_or(0) != 0,
            supports_tools: r.supports_tools.unwrap_or(0) != 0,
            supports_streaming: r.supports_streaming.unwrap_or(1) != 0,
            context_k: r.context_k,
            latency_avg_ms: r.latency_avg_ms.unwrap_or(0.0),
            latency_p95_ms: r.latency_p95_ms.unwrap_or(0.0),
            reasoning_quality_score: r.reasoning_quality_score.unwrap_or(0.5),
            coding_quality_score: r.coding_quality_score.unwrap_or(0.5),
            hallucination_rate: r.hallucination_rate.unwrap_or(0.1),
            token_efficiency: r.token_efficiency.unwrap_or(0.5),
            json_reliability_score: r.json_reliability_score.unwrap_or(0.5),
            cost_efficiency_score: r.cost_efficiency_score.unwrap_or(0.5),
            context_handling_score: r.context_handling_score.unwrap_or(0.5),
            failure_patterns_json: r.failure_patterns.unwrap_or_else(|| "[]".to_string()),
            acceptance_rate: r.acceptance_rate.unwrap_or(0.5),
            sample_count: r.sample_count.unwrap_or(0),
        });
    }

    // Not in DB — build from model name
    let model_name_row =
        sqlx::query_scalar!("SELECT model_name FROM models WHERE id = ?", model_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

    let name = model_name_row.as_deref().unwrap_or(&model_id);
    let profile = build_profile_from_name(&model_id, name);

    // Upsert into DB for future use
    let is_local_i = profile.is_local as i64;
    let supports_vision_i = profile.supports_vision as i64;
    let supports_tools_i = profile.supports_tools as i64;
    let supports_streaming_i = profile.supports_streaming as i64;
    let _ = sqlx::query!(
        r#"INSERT INTO model_performance_profiles
               (model_id, cost_tier, is_local, model_kind, supports_vision, supports_tools,
                supports_streaming, context_k, latency_avg_ms, latency_p95_ms, acceptance_rate, sample_count)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(model_id) DO NOTHING"#,
        profile.model_id, profile.cost_tier, is_local_i,
        profile.kind, supports_vision_i, supports_tools_i,
        supports_streaming_i, profile.context_k,
        profile.latency_avg_ms, profile.latency_p95_ms, profile.acceptance_rate, profile.sample_count
    )
    .execute(pool)
    .await;

    Ok(profile)
}

fn build_profile_from_name(model_id: &str, model_name: &str) -> ModelCapProfile {
    let is_local_str = model_name.to_lowercase();
    let is_local = is_local_str.contains("ollama")
        || is_local_str.contains("lm-studio")
        || is_local_str.contains("llama.cpp")
        || is_local_str.contains("local");
    ModelCapProfile {
        model_id: model_id.to_string(),
        kind: infer_kind(model_name).to_string(),
        is_local,
        cost_tier: if is_local {
            0
        } else {
            infer_cost_tier(model_name)
        },
        supports_vision: infer_vision(model_name),
        supports_tools: infer_tools(model_name),
        supports_streaming: true,
        context_k: infer_context_k(model_name),
        latency_avg_ms: 0.0,
        latency_p95_ms: 0.0,
        reasoning_quality_score: 0.5,
        coding_quality_score: 0.5,
        hallucination_rate: 0.1,
        token_efficiency: 0.5,
        json_reliability_score: 0.5,
        cost_efficiency_score: 0.5,
        context_handling_score: 0.5,
        failure_patterns_json: "[]".to_string(),
        acceptance_rate: 0.5,
        sample_count: 0,
    }
}

/// List all model profiles (builds from model registry + DB).
#[tauri::command]
pub async fn list_model_cap_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<ModelCapProfile>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"SELECT mp.model_id, mp.cost_tier, mp.is_local, mp.model_kind,
                  mp.supports_vision, mp.supports_tools, mp.supports_streaming,
                  mp.context_k, mp.latency_avg_ms, mp.latency_p95_ms,
                  mp.reasoning_quality_score, mp.coding_quality_score,
                  mp.hallucination_rate, mp.token_efficiency,
                  mp.json_reliability_score, mp.cost_efficiency_score,
                  mp.context_handling_score, mp.failure_patterns,
                  mp.acceptance_rate, mp.sample_count
           FROM model_performance_profiles mp
           ORDER BY mp.latency_avg_ms ASC"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ModelCapProfile {
            model_id: r.model_id.unwrap_or_default(),
            kind: r.model_kind.unwrap_or_else(|| "chat".to_string()),
            is_local: r.is_local.unwrap_or(0) != 0,
            cost_tier: r.cost_tier.unwrap_or(0),
            supports_vision: r.supports_vision.unwrap_or(0) != 0,
            supports_tools: r.supports_tools.unwrap_or(0) != 0,
            supports_streaming: r.supports_streaming.unwrap_or(1) != 0,
            context_k: r.context_k,
            latency_avg_ms: r.latency_avg_ms.unwrap_or(0.0),
            latency_p95_ms: r.latency_p95_ms.unwrap_or(0.0),
            reasoning_quality_score: r.reasoning_quality_score.unwrap_or(0.5),
            coding_quality_score: r.coding_quality_score.unwrap_or(0.5),
            hallucination_rate: r.hallucination_rate.unwrap_or(0.1),
            token_efficiency: r.token_efficiency.unwrap_or(0.5),
            json_reliability_score: r.json_reliability_score.unwrap_or(0.5),
            cost_efficiency_score: r.cost_efficiency_score.unwrap_or(0.5),
            context_handling_score: r.context_handling_score.unwrap_or(0.5),
            failure_patterns_json: r.failure_patterns.unwrap_or_else(|| "[]".to_string()),
            acceptance_rate: r.acceptance_rate.unwrap_or(0.5),
            sample_count: r.sample_count.unwrap_or(0),
        })
        .collect())
}

/// Inner logic for refreshing a single model's performance profile from execution history.
async fn refresh_model_profile_inner(
    model_id: &str,
    pool: &sqlx::SqlitePool,
) -> Result<(), String> {
    let stats = sqlx::query!(
        r#"SELECT COUNT(*) as cnt,
                  CAST(AVG(latency_ms) AS REAL) as avg_lat,
                  CAST(AVG(CASE WHEN status = 'complete' THEN 1.0 ELSE 0.0 END) AS REAL) as acc_rate
           FROM execution_metrics
           WHERE model_id = ? AND latency_ms IS NOT NULL"#,
        model_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let cnt = stats.cnt;
    let avg_lat = stats.avg_lat.unwrap_or(0.0);
    let acc_rate = stats.acc_rate.unwrap_or(0.5);

    let latencies: Vec<f64> = sqlx::query_scalar!(
        "SELECT latency_ms FROM execution_metrics WHERE model_id = ? AND latency_ms IS NOT NULL ORDER BY latency_ms",
        model_id
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .flatten()
    .map(|v| v as f64)
    .collect();

    let p95 = if latencies.is_empty() {
        0.0
    } else {
        let idx = ((latencies.len() as f64) * 0.95) as usize;
        latencies[idx.min(latencies.len() - 1)]
    };

    let model_name: Option<String> =
        sqlx::query_scalar!("SELECT model_name FROM models WHERE id = ?", model_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

    let name_ref = model_name.as_deref().unwrap_or(model_id);
    let cost_tier = infer_cost_tier(name_ref);
    let kind = infer_kind(name_ref);
    let is_local = kind == "chat" && cost_tier == 0;
    let is_local_i = is_local as i64;
    let vision_i = infer_vision(name_ref) as i64;
    let tools_i = infer_tools(name_ref) as i64;
    let ctx_k = infer_context_k(name_ref);

    sqlx::query!(
        r#"INSERT INTO model_performance_profiles
               (model_id, latency_avg_ms, latency_p95_ms, acceptance_rate, sample_count,
                cost_tier, is_local, model_kind, supports_vision, supports_tools, supports_streaming, context_k)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(model_id) DO UPDATE SET
               latency_avg_ms  = excluded.latency_avg_ms,
               latency_p95_ms  = excluded.latency_p95_ms,
               acceptance_rate = excluded.acceptance_rate,
               sample_count    = excluded.sample_count,
               last_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        model_id, avg_lat, p95, acc_rate, cnt,
        cost_tier, is_local_i, kind,
        vision_i, tools_i, ctx_k
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Update performance profile for a model from its execution_metrics history.
#[tauri::command]
pub async fn refresh_model_profile(
    model_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    refresh_model_profile_inner(&model_id, pool).await
}

/// Refresh profiles for all models that have execution data.
#[tauri::command]
pub async fn refresh_all_model_profiles(state: State<'_, AppState>) -> Result<usize, String> {
    let pool = &*state.pool;

    let model_ids: Vec<String> = sqlx::query_scalar!(
        "SELECT DISTINCT model_id FROM execution_metrics WHERE model_id IS NOT NULL"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .collect();

    let count = model_ids.len();
    for mid in &model_ids {
        let _ = refresh_model_profile_inner(mid, pool).await;
    }
    Ok(count)
}

/// List model profiles filtered by a specific capability tag and minimum score.
#[tauri::command]
pub async fn list_model_profiles_by_capability(
    capability_tag: String,
    min_score: f64,
    state: State<'_, AppState>,
) -> Result<Vec<ModelCapProfile>, String> {
    let mut profiles = list_model_cap_profiles(state.clone()).await?;
    profiles.retain(|p| match capability_tag.as_str() {
        "reasoning" => p.reasoning_quality_score >= min_score,
        "coding" => p.coding_quality_score >= min_score,
        "json" => p.json_reliability_score >= min_score,
        "context" => p.context_handling_score >= min_score,
        "vision" => p.supports_vision,
        "tools" => p.supports_tools,
        _ => true,
    });
    Ok(profiles)
}

/// Recommend a single model for a given task type and constraints.
#[tauri::command]
pub async fn recommend_model_for_task(
    task_type: String,
    constraints_json: String,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let mut profiles = list_model_cap_profiles(state.clone()).await?;

    // Basic filtering from constraints_json (e.g. { "local_only": true })
    if constraints_json.contains("\"local_only\":true")
        || constraints_json.contains("\"local_only\": true")
    {
        profiles.retain(|p| p.is_local);
    }

    if profiles.is_empty() {
        return Ok(None);
    }

    // Sort by composite score based on task type. Higher is better.
    // composite = (Quality * Q_weight) + (CostEff * C_weight) - (LatencyMs * L_weight)
    profiles.sort_by(|a, b| {
        let score_a = calculate_composite_score(a, &task_type);
        let score_b = calculate_composite_score(b, &task_type);
        // sort descending
        score_b
            .partial_cmp(&score_a)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    Ok(Some(profiles[0].model_id.clone()))
}

fn calculate_composite_score(profile: &ModelCapProfile, task_type: &str) -> f64 {
    let mut q_weight = 1.0;
    let c_weight = 1.0;
    let l_weight = 0.001; // Latency penalty

    let quality = match task_type {
        "Coding" => {
            q_weight = 2.0;
            profile.coding_quality_score
        }
        "Reasoning" | "Orchestration" => {
            q_weight = 2.0;
            profile.reasoning_quality_score
        }
        "Debugging" => {
            q_weight = 1.5;
            profile.coding_quality_score
        }
        "Research" => {
            q_weight = 1.5;
            profile.context_handling_score
        }
        "PipelineBuilding" => {
            q_weight = 1.5;
            profile.json_reliability_score
        }
        _ => profile.acceptance_rate,
    };

    let base_score = (quality * q_weight) + (profile.cost_efficiency_score * c_weight);
    let penalty = profile.latency_avg_ms * l_weight;

    base_score - penalty
}
