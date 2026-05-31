// Copyright Â© 2026 Doug Trier / Trier OS. MIT License.

//! learned_execution_engine.rs â€” Autonomous Orchestration Optimizer
//! ================================================================

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct LearnedExecutionParams {
    pub task_type: String,
    pub optimal_branch_count: i64,
    pub preferred_model_ids: Vec<String>,
    pub preferred_routing_mode: String,
    pub retry_threshold: i64,
    pub compression_ratio_target: f64,
    pub avg_confidence_at_these_params: f64,
    pub data_point_count: i64,
    pub last_updated_at: String,
}

#[tauri::command]
pub async fn get_learned_params(
    task_type: String,
    state: State<'_, AppState>,
) -> Result<Option<LearnedExecutionParams>, String> {
    let pool = &*state.pool;
    let row = sqlx::query!(
        "SELECT * FROM learned_execution_params WHERE task_type = ?",
        task_type
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        Ok(Some(LearnedExecutionParams {
            task_type: r.task_type.unwrap_or_default(),
            optimal_branch_count: r.optimal_branch_count,
            preferred_model_ids: serde_json::from_str(&r.preferred_model_ids_json)
                .unwrap_or_default(),
            preferred_routing_mode: r.preferred_routing_mode,
            retry_threshold: r.retry_threshold,
            compression_ratio_target: r.compression_ratio_target,
            avg_confidence_at_these_params: r.avg_confidence_at_these_params,
            data_point_count: r.data_point_count,
            last_updated_at: r.last_updated_at,
        }))
    } else {
        Ok(None)
    }
}

pub async fn run_learning_cycle_internal(pool: &SqlitePool) -> Result<(), String> {
    // Reads recent execution traces, groups by task_type, computes optimal param values
    let traces = sqlx::query!(
        "SELECT task_type, model_id, latency_ms, tokens_in, tokens_out, output_accepted, confidence_score 
         FROM execution_traces 
         WHERE created_at >= datetime('now', '-30 days')"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut task_groups: std::collections::HashMap<String, Vec<_>> =
        std::collections::HashMap::new();
    for t in traces {
        task_groups.entry(t.task_type.clone()).or_default().push(t);
    }

    for (task_type, group) in task_groups {
        let count = group.len() as i64;
        if count < 5 {
            continue; // Not enough data points
        }

        let accepted_count = group.iter().filter(|t| t.output_accepted).count() as f64;
        let avg_confidence = group.iter().filter_map(|t| t.confidence_score).sum::<f64>()
            / group
                .iter()
                .filter(|t| t.confidence_score.is_some())
                .count()
                .max(1) as f64;

        let avg_latency = group.iter().map(|t| t.latency_ms as f64).sum::<f64>() / count as f64;

        // Count model successes
        let mut model_successes: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        for t in &group {
            if t.output_accepted {
                *model_successes.entry(t.model_id.clone()).or_default() += 1;
            }
        }

        let mut best_models: Vec<_> = model_successes.into_iter().collect();
        best_models.sort_by(|a, b| b.1.cmp(&a.1));
        let preferred_models: Vec<String> =
            best_models.into_iter().take(3).map(|(m, _)| m).collect();

        // Heuristic: If task is hard (low acceptance, high latency), increase branches and retries
        let optimal_branch_count = if avg_latency > 15000.0 || accepted_count / (count as f64) < 0.8
        {
            5
        } else {
            1
        };

        let retry_threshold = if accepted_count / (count as f64) < 0.9 {
            2
        } else {
            0
        };

        let routing_mode = if preferred_models.len() > 1 {
            "multi".to_string()
        } else {
            "fastest".to_string()
        };

        let params = LearnedExecutionParams {
            task_type: task_type.clone(),
            optimal_branch_count,
            preferred_model_ids: preferred_models.clone(),
            preferred_routing_mode: routing_mode.clone(),
            retry_threshold,
            compression_ratio_target: 0.5,
            avg_confidence_at_these_params: avg_confidence,
            data_point_count: count,
            last_updated_at: Utc::now().to_rfc3339(),
        };

        let preferred_json =
            serde_json::to_string(&preferred_models).unwrap_or_else(|_| "[]".to_string());

        sqlx::query!(
            r#"INSERT INTO learned_execution_params (task_type, optimal_branch_count, preferred_model_ids_json, preferred_routing_mode, retry_threshold, compression_ratio_target, avg_confidence_at_these_params, data_point_count, last_updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(task_type) DO UPDATE SET
                   optimal_branch_count = excluded.optimal_branch_count,
                   preferred_model_ids_json = excluded.preferred_model_ids_json,
                   preferred_routing_mode = excluded.preferred_routing_mode,
                   retry_threshold = excluded.retry_threshold,
                   compression_ratio_target = excluded.compression_ratio_target,
                   avg_confidence_at_these_params = excluded.avg_confidence_at_these_params,
                   data_point_count = excluded.data_point_count,
                   last_updated_at = excluded.last_updated_at"#,
            task_type, optimal_branch_count, preferred_json, routing_mode, retry_threshold, params.compression_ratio_target, avg_confidence, count, params.last_updated_at
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn run_learning_cycle(state: State<'_, AppState>) -> Result<(), String> {
    run_learning_cycle_internal(&state.pool).await
}
