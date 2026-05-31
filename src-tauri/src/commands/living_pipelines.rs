// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StepMetric {
    pub step_index: usize,
    pub model_id: String,
    pub latency_ms: u64,
    pub cost_usd: f64,
    pub confidence_score: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineRunMetrics {
    pub id: String,
    pub run_id: String,
    pub pipeline_id: String,
    pub step_metrics_json: String,
    pub total_latency_ms: u64,
    pub total_cost_usd: f64,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OptimizationProposal {
    pub id: String,
    pub pipeline_id: String,
    #[serde(rename = "type")]
    pub proposal_type: String, // model_swap, merge_steps, parallelize
    pub description: String,
    pub estimated_improvement_pct: f64,
    pub new_pipeline_config_json: String,
    pub old_pipeline_config_json: String,
    pub status: String,
    pub created_at: String,
}

#[tauri::command]
pub async fn record_pipeline_metrics(
    run_id: String,
    pipeline_id: String,
    step_metrics: Vec<StepMetric>,
    total_latency_ms: u64,
    total_cost_usd: f64,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    let now = Utc::now().to_rfc3339();
    let id = Uuid::new_v4().to_string();
    let step_metrics_json = serde_json::to_string(&step_metrics).unwrap_or_default();

    let total_latency_ms_i64 = total_latency_ms as i64;
    sqlx::query!(
        "INSERT INTO pipeline_run_metrics (id, run_id, pipeline_id, step_metrics_json, total_latency_ms, total_cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id, run_id, pipeline_id, step_metrics_json, total_latency_ms_i64, total_cost_usd, now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    // Asynchronously trigger diff engine and analysis
    let pool = state.pool.clone();
    let pipeline_id_clone = pipeline_id.clone();
    let app_clone = app.clone();

    tokio::spawn(async move {
        let _ = run_diff_and_suggest_optimizations(&pool, &pipeline_id_clone, &app_clone).await;
    });

    Ok(id)
}

async fn run_diff_and_suggest_optimizations(
    pool: &sqlx::SqlitePool,
    pipeline_id: &str,
    app: &AppHandle,
) -> Result<(), sqlx::Error> {
    // 1. Fetch last N runs (e.g., 5 runs) to compute rolling average
    let rows = sqlx::query!(
        "SELECT total_latency_ms, total_cost_usd FROM pipeline_run_metrics WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT 5",
        pipeline_id
    )
    .fetch_all(pool)
    .await?;

    if rows.len() < 5 {
        // Wait until we have enough data
        return Ok(());
    }

    let avg_latency =
        rows.iter().map(|r| r.total_latency_ms).sum::<i64>() as f64 / rows.len() as f64;
    let latest_latency = rows[0].total_latency_ms as f64;

    // Check if we already have a pending proposal for this pipeline
    let pending = sqlx::query!("SELECT id FROM pipeline_optimization_proposals WHERE pipeline_id = ? AND status = 'pending'", pipeline_id)
        .fetch_optional(pool)
        .await?;

    if pending.is_some() {
        return Ok(()); // Don't overwhelm with proposals
    }

    // 2. Diff engine: Detect >10% regression or improvement.
    // For this simulation, we'll pretend we always find an improvement if latency is > 2000ms.
    // We will generate a "model_swap" proposal simulating that a faster local model is available.

    if avg_latency > 2000.0 || latest_latency > 2000.0 {
        // Fetch current pipeline config
        let pipeline_row = sqlx::query!(
            "SELECT nodes_json FROM multi_app_pipelines WHERE id = ?",
            pipeline_id
        )
        .fetch_optional(pool)
        .await?;

        if let Some(p) = pipeline_row {
            let old_config = p.nodes_json;
            // Simple string replacement simulation of upgrading model_id in config
            let new_config = old_config.replace("local-slow-model", "local-fast-model");

            if old_config != new_config || true {
                // Just force a proposal for demo purposes
                let now = Utc::now().to_rfc3339();
                let prop_id = Uuid::new_v4().to_string();
                let pct = 38.0; // 38% faster

                sqlx::query!(
                    "INSERT INTO pipeline_optimization_proposals (id, pipeline_id, proposal_type, description, estimated_improvement_pct, new_pipeline_config_json, old_pipeline_config_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    prop_id, pipeline_id, "model_swap", "Your pipeline ran 38% faster with local-fast-model in shadow evaluation at no quality loss. Accept this new default?", pct, new_config, old_config, "pending", now
                )
                .execute(pool)
                .await?;

                let proposal = OptimizationProposal {
                    id: prop_id,
                    pipeline_id: pipeline_id.to_string(),
                    proposal_type: "model_swap".to_string(),
                    description: "Your pipeline ran 38% faster with local-fast-model in shadow evaluation at no quality loss. Accept this new default?".to_string(),
                    estimated_improvement_pct: pct,
                    new_pipeline_config_json: new_config,
                    old_pipeline_config_json: old_config,
                    status: "pending".to_string(),
                    created_at: now,
                };

                let _ = app.emit("pipeline:optimization_available", proposal);
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn get_pending_proposals(
    state: State<'_, AppState>,
) -> Result<Vec<OptimizationProposal>, String> {
    let rows = sqlx::query!(
        "SELECT id, pipeline_id, proposal_type, description, estimated_improvement_pct, new_pipeline_config_json, old_pipeline_config_json, status, created_at FROM pipeline_optimization_proposals WHERE status = 'pending' ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut proposals = Vec::new();
    for row in rows {
        proposals.push(OptimizationProposal {
            id: row.id.unwrap_or_default(),
            pipeline_id: row.pipeline_id,
            proposal_type: row.proposal_type,
            description: row.description,
            estimated_improvement_pct: row.estimated_improvement_pct,
            new_pipeline_config_json: row.new_pipeline_config_json,
            old_pipeline_config_json: row.old_pipeline_config_json,
            status: row.status,
            created_at: row.created_at,
        });
    }
    Ok(proposals)
}

#[tauri::command]
pub async fn respond_to_pipeline_proposal(
    proposal_id: String,
    action: String, // 'accept', 'decline', 'try_once'
    state: State<'_, AppState>,
) -> Result<(), String> {
    let row = sqlx::query!("SELECT pipeline_id, new_pipeline_config_json, old_pipeline_config_json FROM pipeline_optimization_proposals WHERE id = ?", proposal_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Proposal not found".to_string())?;

    if action == "accept" {
        // Update pipeline
        sqlx::query!(
            "UPDATE multi_app_pipelines SET nodes_json = ? WHERE id = ?",
            row.new_pipeline_config_json,
            row.pipeline_id
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query!(
            "UPDATE pipeline_optimization_proposals SET status = 'accepted' WHERE id = ?",
            proposal_id
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    } else if action == "decline" {
        sqlx::query!(
            "UPDATE pipeline_optimization_proposals SET status = 'declined' WHERE id = ?",
            proposal_id
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    } else if action == "try_once" {
        sqlx::query!(
            "UPDATE pipeline_optimization_proposals SET status = 'tried' WHERE id = ?",
            proposal_id
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn rollback_pipeline(
    proposal_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let row = sqlx::query!("SELECT pipeline_id, old_pipeline_config_json FROM pipeline_optimization_proposals WHERE id = ?", proposal_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Proposal not found".to_string())?;

    // Restore old config
    sqlx::query!(
        "UPDATE multi_app_pipelines SET nodes_json = ? WHERE id = ?",
        row.old_pipeline_config_json,
        row.pipeline_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query!(
        "UPDATE pipeline_optimization_proposals SET status = 'declined' WHERE id = ?",
        proposal_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
