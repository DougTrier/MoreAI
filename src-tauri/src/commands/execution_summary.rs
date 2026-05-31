// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! execution_summary.rs — Per-Session Execution Summary
//! =====================================================
//! Aggregates execution_metrics, swarm_runs, and pipeline_runs for a session
//! into a compact summary shown in the Execution Summary Panel (Task 6).

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelUsageSummary {
    pub model_id: String,
    pub display_name: String,
    pub latency_ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub status: String,
    pub cache_hit: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExecutionSummary {
    pub session_id: String,
    pub total_latency_ms: i64,
    pub tokens_in_total: i64,
    pub tokens_out_total: i64,
    pub tokens_saved_compression: i64,
    pub models_used: Vec<ModelUsageSummary>,
    pub routing_mode: String,
    pub cache_hits: i64,
    pub bottleneck_model_id: Option<String>,
    pub confidence_avg: f64,
    pub swarm_branch_count: i64,
    pub pipeline_step_count: i64,
}

#[tauri::command]
pub async fn get_session_execution_summary(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ExecutionSummary, String> {
    let pool = &*state.pool;

    // Aggregate from execution_metrics
    // Using query() (not query!()) to avoid COALESCE+LEFT JOIN NULL-type inference in sqlx SQLite.
    use sqlx::Row;
    let rows = sqlx::query(
        r#"SELECT em.model_id, COALESCE(m.display_name, em.model_id) as display_name,
                  COALESCE(em.latency_ms, 0) as latency_ms,
                  COALESCE(em.token_estimate_in, 0) as tokens_in,
                  COALESCE(em.token_estimate_out, 0) as tokens_out,
                  COALESCE(em.status, 'unknown') as status,
                  COALESCE(em.retry_count, 0) as retries
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.session_id = ?
           ORDER BY em.latency_ms DESC"#,
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total_latency: i64 = rows
        .iter()
        .filter_map(|r| r.try_get::<i64, _>("latency_ms").ok())
        .max()
        .unwrap_or(0);
    let tokens_in: i64 = rows
        .iter()
        .filter_map(|r| r.try_get::<i64, _>("tokens_in").ok())
        .sum();
    let tokens_out: i64 = rows
        .iter()
        .filter_map(|r| r.try_get::<i64, _>("tokens_out").ok())
        .sum();

    let bottleneck = rows
        .first()
        .and_then(|r| r.try_get::<String, _>("model_id").ok());

    let models_used: Vec<ModelUsageSummary> = rows
        .iter()
        .filter_map(|r| {
            let model_id: String = r.try_get("model_id").ok()?;
            Some(ModelUsageSummary {
                model_id,
                display_name: r.try_get::<String, _>("display_name").unwrap_or_default(),
                latency_ms: r.try_get::<i64, _>("latency_ms").unwrap_or(0),
                tokens_in: r.try_get::<i64, _>("tokens_in").unwrap_or(0),
                tokens_out: r.try_get::<i64, _>("tokens_out").unwrap_or(0),
                status: r.try_get::<String, _>("status").unwrap_or_default(),
                cache_hit: r.try_get::<i64, _>("retries").unwrap_or(0) == 0,
            })
        })
        .collect();

    // Swarm branch count
    let like_pattern = format!("%{}%", session_id);
    let swarm_branches: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM swarm_branches sb
           JOIN swarm_runs sr ON sr.id = sb.run_id
           WHERE sr.goal LIKE ? OR sb.task LIKE ?"#,
        like_pattern,
        like_pattern
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    // Pipeline step count
    let pipeline_steps: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM pipeline_run_steps prs
           JOIN pipeline_runs pr ON pr.id = prs.run_id
           WHERE pr.status != 'failed'"#
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    // Average confidence score — AVG() returns NULL in SQLite when there are no rows,
    // so we use query() (no compile-time check) and manually extract as Option<f64>.
    let confidence: f64 =
        sqlx::query("SELECT AVG(final_score) FROM confidence_scores WHERE run_id = ?")
            .bind(&session_id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .and_then(|r| r.try_get::<Option<f64>, _>(0).ok().flatten())
            .unwrap_or(0.0);

    // Get tokens saved from execution_traces
    let tokens_saved: i64 = sqlx::query_scalar(
        "SELECT SUM(context_tokens_saved) FROM execution_traces WHERE session_id = ?",
    )
    .bind(&session_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    // Get routing mode from agent_traces
    let routing_mode_str: Option<String> = sqlx::query_scalar(
        "SELECT tool_calls_json FROM agent_traces WHERE session_id = ? AND action_type = 'router:decision' ORDER BY created_at DESC LIMIT 1"
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .unwrap_or(None);

    let routing_mode = if let Some(json_str) = routing_mode_str {
        let parsed: serde_json::Value =
            serde_json::from_str(&json_str).unwrap_or(serde_json::json!({}));
        parsed
            .get("mode")
            .and_then(|m| m.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| "Balanced".to_string())
    } else {
        "Balanced".to_string()
    };

    // Count cache hits from execution_traces
    let cache_hits: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM execution_traces WHERE session_id = ? AND cache_hit = 1",
    )
    .bind(&session_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    Ok(ExecutionSummary {
        session_id,
        total_latency_ms: total_latency,
        tokens_in_total: tokens_in,
        tokens_out_total: tokens_out,
        tokens_saved_compression: tokens_saved,
        models_used,
        routing_mode,
        cache_hits,
        bottleneck_model_id: bottleneck,
        confidence_avg: confidence,
        swarm_branch_count: swarm_branches,
        pipeline_step_count: pipeline_steps,
    })
}
