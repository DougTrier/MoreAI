// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! workflow_reflector.rs — Workflow Reflection Engine
//! ===================================================
//! Every completed workflow generates structured lessons: what worked,
//! what failed, bottlenecks, underperforming models, unnecessary context.
//! Lessons feed the Learned Execution Engine and Task Fingerprinting.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct WorkflowLesson {
    pub id: String,
    pub session_id: Option<String>,
    pub pipeline_id: Option<String>,
    pub what_worked: Vec<String>,
    pub what_failed: Vec<String>,
    pub bottlenecks: Vec<String>,
    pub underperforming_models: Vec<String>,
    pub unnecessary_context: Vec<String>,
    pub overall_quality_score: f64,
    pub user_annotation: Option<String>,
    pub created_at: String,
}

/// Generate a reflection for a completed session using execution data.
#[tauri::command]
pub async fn reflect_on_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<WorkflowLesson, String> {
    let pool = &*state.pool;

    // Pull execution metrics for this session.
    // Using query() (no macro) because COALESCE+LEFT JOIN produces NULL-typed columns
    // that sqlx SQLite cannot resolve at compile time.
    use sqlx::Row;
    let metrics = sqlx::query(
        r#"SELECT em.model_id, COALESCE(m.display_name, em.model_id) as name,
                  COALESCE(em.latency_ms, 0) as latency,
                  COALESCE(em.status, 'unknown') as status,
                  COALESCE(em.retry_count, 0) as retries
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.session_id = ?"#,
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut what_worked: Vec<String> = Vec::new();
    let mut what_failed: Vec<String> = Vec::new();
    let mut bottlenecks: Vec<String> = Vec::new();
    let mut underperforming: Vec<String> = Vec::new();
    let mut quality_scores: Vec<f64> = Vec::new();

    for m in &metrics {
        let model_id: String = m.try_get("model_id").unwrap_or_default();
        let name: String = m.try_get("name").unwrap_or_else(|_| model_id.clone());
        let latency: i64 = m.try_get("latency").unwrap_or(0);
        let status: String = m
            .try_get("status")
            .unwrap_or_else(|_| "unknown".to_string());
        let retries: i64 = m.try_get("retries").unwrap_or(0);
        match status.as_str() {
            "complete" => {
                what_worked.push(format!("{} completed successfully", name));
                quality_scores.push(0.8);
                if latency > 10_000 {
                    bottlenecks.push(format!("{} was slow ({}ms)", name, latency));
                }
            }
            "error" | "failed" => {
                what_failed.push(format!("{} failed", name));
                underperforming.push(model_id.clone());
                quality_scores.push(0.1);
            }
            _ => {
                quality_scores.push(0.5);
            }
        }
        if retries > 1 {
            underperforming.push(format!("{} (retried {} times)", name, retries));
        }
    }

    let avg_quality = if quality_scores.is_empty() {
        0.5
    } else {
        quality_scores.iter().sum::<f64>() / quality_scores.len() as f64
    };

    let id = uuid::Uuid::new_v4().to_string();
    let worked_json = serde_json::to_string(&what_worked).unwrap_or_default();
    let failed_json = serde_json::to_string(&what_failed).unwrap_or_default();
    let bottleneck_json = serde_json::to_string(&bottlenecks).unwrap_or_default();
    let underperf_json = serde_json::to_string(&underperforming).unwrap_or_default();
    let context_json = "[]".to_string();

    sqlx::query!(
        r#"INSERT INTO workflow_lessons
               (id, session_id, what_worked, what_failed, bottlenecks,
                underperforming_models, unnecessary_context, overall_quality_score)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
        id,
        session_id,
        worked_json,
        failed_json,
        bottleneck_json,
        underperf_json,
        context_json,
        avg_quality
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(WorkflowLesson {
        id,
        session_id: Some(session_id),
        pipeline_id: None,
        what_worked,
        what_failed,
        bottlenecks,
        underperforming_models: underperforming,
        unnecessary_context: Vec::new(),
        overall_quality_score: avg_quality,
        user_annotation: None,
        created_at: chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string(),
    })
}

#[tauri::command]
pub async fn get_workflow_lessons(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<WorkflowLesson>, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(50);

    let rows = sqlx::query!(
        r#"SELECT id, session_id, pipeline_id, what_worked, what_failed, bottlenecks,
                  underperforming_models, unnecessary_context, overall_quality_score,
                  user_annotation, created_at
           FROM workflow_lessons ORDER BY created_at DESC LIMIT ?"#,
        n
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| WorkflowLesson {
            id: r.id.unwrap_or_default(),
            session_id: r.session_id,
            pipeline_id: r.pipeline_id,
            what_worked: serde_json::from_str(&r.what_worked).unwrap_or_default(),
            what_failed: serde_json::from_str(&r.what_failed).unwrap_or_default(),
            bottlenecks: serde_json::from_str(&r.bottlenecks).unwrap_or_default(),
            underperforming_models: serde_json::from_str(&r.underperforming_models)
                .unwrap_or_default(),
            unnecessary_context: serde_json::from_str(&r.unnecessary_context).unwrap_or_default(),
            overall_quality_score: r.overall_quality_score,
            user_annotation: r.user_annotation,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn annotate_workflow_lesson(
    id: String,
    annotation: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "UPDATE workflow_lessons SET user_annotation = ? WHERE id = ?",
        annotation,
        id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}
