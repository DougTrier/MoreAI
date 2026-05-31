// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! learned_execution.rs — Learned Execution Engine
//! ================================================
//! Builds optimal execution parameters per task type from accumulated
//! execution trace history. Complements router_learning.rs which handles
//! per-provider quality matrix; this handles per-task-type shapes.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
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

/// Get learned execution parameters for a task type.
#[tauri::command]
pub async fn get_learned_execution_params(
    task_type: String,
    state: State<'_, AppState>,
) -> Result<Option<LearnedExecutionParams>, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"SELECT task_type, optimal_branch_count, preferred_model_ids_json,
                  preferred_routing_mode, retry_threshold, compression_ratio_target,
                  avg_confidence_at_these_params, data_point_count, last_updated_at
           FROM learned_execution_params
           WHERE task_type = ? AND data_point_count >= 10"#,
        task_type
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(|r| LearnedExecutionParams {
        task_type: r.task_type.unwrap_or_default(),
        optimal_branch_count: r.optimal_branch_count,
        preferred_model_ids: serde_json::from_str(&r.preferred_model_ids_json).unwrap_or_default(),
        preferred_routing_mode: r.preferred_routing_mode,
        retry_threshold: r.retry_threshold,
        compression_ratio_target: r.compression_ratio_target,
        avg_confidence_at_these_params: r.avg_confidence_at_these_params,
        data_point_count: r.data_point_count,
        last_updated_at: r.last_updated_at,
    }))
}

/// Run a learning cycle: analyze execution_metrics history grouped by task type
/// (via intent_log), update learned_execution_params.
#[tauri::command]
pub async fn run_execution_learning_cycle(state: State<'_, AppState>) -> Result<usize, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"SELECT COALESCE(em.source_class, 'unknown') as task_type,
                  COUNT(*) as cnt,
                  CAST(AVG(em.latency_ms) AS REAL) as avg_latency,
                  CAST(AVG(CASE WHEN em.status = 'complete' THEN 1.0 ELSE 0.0 END) AS REAL) as acceptance,
                  GROUP_CONCAT(em.model_id) as model_ids
           FROM execution_metrics em
           WHERE em.latency_ms IS NOT NULL
             AND em.start_ts > datetime('now', '-30 days')
           GROUP BY em.source_class
           HAVING COUNT(*) >= 5"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut updated = 0;
    for r in rows {
        let task_type = r.task_type;
        let cnt = r.cnt;
        let acceptance: f64 = r.acceptance;

        let model_ids_str = r.model_ids;
        let mut model_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for mid in model_ids_str.split(',') {
            if !mid.is_empty() {
                *model_counts.entry(mid.to_string()).or_default() += 1;
            }
        }
        let mut sorted_models: Vec<(String, usize)> = model_counts.into_iter().collect();
        sorted_models.sort_by(|a, b| b.1.cmp(&a.1));
        let top_models: Vec<String> = sorted_models
            .into_iter()
            .take(3)
            .map(|(id, _)| id)
            .collect();
        let models_json = serde_json::to_string(&top_models).unwrap_or_default();

        let branch_count = if acceptance > 0.8 {
            1i64
        } else if acceptance > 0.6 {
            2
        } else {
            3
        };

        sqlx::query!(
            r#"UPDATE learned_execution_params SET
                   optimal_branch_count          = ?,
                   preferred_model_ids_json       = ?,
                   avg_confidence_at_these_params = ?,
                   data_point_count               = ?,
                   last_updated_at                = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE task_type = ?"#,
            branch_count,
            models_json,
            acceptance,
            cnt,
            task_type
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        updated += 1;
    }

    Ok(updated)
}

/// List all learned params for the Run Intel dashboard.
#[tauri::command]
pub async fn list_learned_execution_params(
    state: State<'_, AppState>,
) -> Result<Vec<LearnedExecutionParams>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"SELECT task_type, optimal_branch_count, preferred_model_ids_json,
                  preferred_routing_mode, retry_threshold, compression_ratio_target,
                  avg_confidence_at_these_params, data_point_count, last_updated_at
           FROM learned_execution_params ORDER BY data_point_count DESC"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| LearnedExecutionParams {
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
        })
        .collect())
}

/// I0 wiring — callable from engine.rs on each completion without Tauri State.
///
/// Runs the learning cycle against recent execution_metrics rows.
/// Fire-and-forget: errors are silently swallowed so execution is never blocked.
pub(crate) async fn run_learning_cycle_inner(pool: &sqlx::SqlitePool) {
    let rows = sqlx::query!(
        r#"SELECT COALESCE(em.source_class, 'unknown') as task_type,
                  COUNT(*) as cnt,
                  CAST(AVG(em.latency_ms) AS REAL) as avg_latency,
                  CAST(AVG(CASE WHEN em.status = 'complete' THEN 1.0 ELSE 0.0 END) AS REAL) as acceptance,
                  GROUP_CONCAT(em.model_id) as model_ids
           FROM execution_metrics em
           WHERE em.latency_ms IS NOT NULL
             AND em.start_ts > datetime('now', '-30 days')
           GROUP BY em.source_class
           HAVING COUNT(*) >= 5"#
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for r in rows {
        let task_type = r.task_type;
        let cnt = r.cnt;
        let acceptance: f64 = r.acceptance;
        let model_ids_str = r.model_ids;
        let mut counts: std::collections::HashMap<String, usize> = Default::default();
        for mid in model_ids_str.split(',') {
            if !mid.is_empty() {
                *counts.entry(mid.to_string()).or_default() += 1;
            }
        }
        let mut sorted: Vec<(String, usize)> = counts.into_iter().collect();
        sorted.sort_by(|a, b| b.1.cmp(&a.1));
        let top: Vec<String> = sorted.into_iter().take(3).map(|(id, _)| id).collect();
        let models_json = serde_json::to_string(&top).unwrap_or_default();
        let branch_count = if acceptance > 0.8 {
            1i64
        } else if acceptance > 0.6 {
            2
        } else {
            3
        };
        let _ = sqlx::query!(
            r#"UPDATE learned_execution_params SET
                   optimal_branch_count          = ?,
                   preferred_model_ids_json       = ?,
                   avg_confidence_at_these_params = ?,
                   data_point_count               = ?,
                   last_updated_at                = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE task_type = ?"#,
            branch_count,
            models_json,
            acceptance,
            cnt,
            task_type
        )
        .execute(pool)
        .await;
    }
}
