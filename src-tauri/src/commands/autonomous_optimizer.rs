// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/autonomous_optimizer.rs — Autonomous Workflow Optimizer
//! ================================================================
//! Detects suboptimal execution patterns in historical data and generates
//! concrete improvement proposals (e.g. "switch model X → Y for this task type",
//! "batch these 3 workflows to save $1.20"). User approves or declines each.
//! Accepted proposals update auto_optimization_config permanently.
//! Local-first — no cloud dependency.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OptimizationConfig {
    pub id: String,
    pub param_name: String,
    pub current_value: String,
    pub description: String,
    pub auto_tune: bool,
    pub last_tuned_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OptimizationProposal {
    pub id: String,
    pub proposal_type: String,
    pub title: String,
    pub description: String,
    pub current_value: String,
    pub proposed_value: String,
    pub expected_improvement: String,
    pub confidence: f64,
    pub status: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OptimizationCycleResult {
    pub proposals_generated: usize,
    pub patterns_analyzed: usize,
    pub timestamp: String,
}

/// Run the optimization detection cycle. Analyzes execution history and generates proposals.
#[tauri::command]
pub async fn run_optimization_cycle(
    state: State<'_, AppState>,
) -> Result<OptimizationCycleResult, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut proposals_generated = 0usize;
    let mut patterns_analyzed = 0usize;

    // Pattern 1: Detect consistently slow models (grouped by model, using source_class as proxy)
    let slow_models = sqlx::query!(
        r#"SELECT em.source_class as task_type, em.model_id,
                  CAST(AVG(em.latency_ms) AS REAL) as avg_latency,
                  COUNT(*) as n
           FROM execution_metrics em
           WHERE em.latency_ms IS NOT NULL
             AND em.start_ts > datetime('now', '-14 days')
           GROUP BY em.model_id
           HAVING COUNT(*) >= 5 AND AVG(em.latency_ms) > 8000
           ORDER BY avg_latency DESC
           LIMIT 10"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    patterns_analyzed += slow_models.len();
    for row in &slow_models {
        let task_type = row.task_type.as_str();
        let model_id = &row.model_id;
        let avg_ms = row.avg_latency.unwrap_or(0.0);
        let id = uuid::Uuid::new_v4().to_string();
        let title1 = format!("Slow model detected for {task_type}");
        let desc1 = format!("Model '{model_id}' averages {avg_ms:.0}ms for {task_type} tasks over {} runs. Consider switching to a faster local model.", row.n);
        let improve1 = format!(
            "Estimated latency reduction: ~{:.0}ms per run",
            avg_ms * 0.4
        );
        sqlx::query!(
            r#"INSERT INTO optimization_proposals
               (id, proposal_type, title, description, current_value, proposed_value,
                expected_improvement, confidence, status, created_at)
               VALUES (?, 'model_switch', ?, ?, ?, 'auto-select', ?, ?, 'pending', ?)"#,
            id,
            title1,
            desc1,
            model_id,
            improve1,
            0.75_f64,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        proposals_generated += 1;
    }

    // Pattern 2: Detect high retry rates
    let high_retries = sqlx::query!(
        r#"SELECT em.model_id,
                  CAST(AVG(COALESCE(em.retry_count, 0)) AS REAL) as avg_retries,
                  COUNT(*) as n
           FROM execution_metrics em
           WHERE em.start_ts > datetime('now', '-14 days')
           GROUP BY em.model_id
           HAVING COUNT(*) >= 5 AND AVG(COALESCE(em.retry_count, 0)) > 1.5
           LIMIT 5"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    patterns_analyzed += high_retries.len();
    for row in &high_retries {
        let model_id = &row.model_id;
        let avg_r: f64 = row.avg_retries;
        let id = uuid::Uuid::new_v4().to_string();
        let title2 = format!("High retry rate on model '{}'", model_id);
        let desc2 = format!("Model '{}' is retrying {avg_r:.1}x per request on average over {} runs. This wastes tokens and increases cost.", model_id, row.n);
        let improve2 = format!(
            "Estimated retry elimination saves ~{:.0}% extra token cost",
            (avg_r / (avg_r + 1.0)) * 100.0
        );
        sqlx::query!(
            r#"INSERT INTO optimization_proposals
               (id, proposal_type, title, description, current_value, proposed_value,
                expected_improvement, confidence, status, created_at)
               VALUES (?, 'reliability', ?, ?, ?, 'reduce_timeout_or_switch', ?, ?, 'pending', ?)"#,
            id,
            title2,
            desc2,
            model_id,
            improve2,
            0.80_f64,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        proposals_generated += 1;
    }

    // Pattern 3: Check if context_window_utilization config can be tightened
    let avg_session_tokens: Option<f64> = sqlx::query_scalar!(
        r#"SELECT CAST(AVG(token_estimate_in + token_estimate_out) AS REAL)
           FROM execution_metrics
           WHERE start_ts > datetime('now', '-7 days')
             AND (token_estimate_in + token_estimate_out) > 0"#
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .flatten();

    if let Some(avg_tokens) = avg_session_tokens {
        patterns_analyzed += 1;
        if avg_tokens < 2000.0 {
            let id = uuid::Uuid::new_v4().to_string();
            let desc3 = format!("Your average session uses only {avg_tokens:.0} tokens. Your context window may be larger than needed.");
            sqlx::query!(
                r#"INSERT INTO optimization_proposals
                   (id, proposal_type, title, description, current_value, proposed_value,
                    expected_improvement, confidence, status, created_at)
                   VALUES (?, 'context_tuning', 'Context window is oversized for your workload',
                   ?, 'standard', 'compact',
                   'Lower context overhead reduces per-request latency by ~15%', 0.65, 'pending', ?)"#,
                id,
                desc3,
                now
            )
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            proposals_generated += 1;
        }
    }

    // Update last_run_at in config
    sqlx::query!(
        "UPDATE auto_optimization_config SET last_tuned_at = ? WHERE param_name = 'optimization_last_run'",
        now
    )
    .execute(pool)
    .await
    .ok(); // non-fatal

    Ok(OptimizationCycleResult {
        proposals_generated,
        patterns_analyzed,
        timestamp: now,
    })
}

#[tauri::command]
pub async fn get_optimization_proposals(
    state: State<'_, AppState>,
    status_filter: Option<String>,
) -> Result<Vec<OptimizationProposal>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let sql = if status_filter.is_some() {
        r#"SELECT id, proposal_type, title, description, current_value, proposed_value,
                  expected_improvement, confidence, status, created_at, resolved_at
           FROM optimization_proposals WHERE status = ? ORDER BY confidence DESC, created_at DESC"#
    } else {
        r#"SELECT id, proposal_type, title, description, current_value, proposed_value,
                  expected_improvement, confidence, status, created_at, resolved_at
           FROM optimization_proposals ORDER BY confidence DESC, created_at DESC LIMIT 100"#
    };
    let mut q = sqlx::query(sql);
    if let Some(ref s) = status_filter {
        q = q.bind(s);
    }
    let rows = q.fetch_all(pool).await.map_err(|e| e.to_string())?;
    Ok(rows
        .iter()
        .map(|r| OptimizationProposal {
            id: r
                .try_get::<Option<String>, _>("id")
                .ok()
                .flatten()
                .unwrap_or_default(),
            proposal_type: r.try_get::<String, _>("proposal_type").unwrap_or_default(),
            title: r.try_get::<String, _>("title").unwrap_or_default(),
            description: r.try_get::<String, _>("description").unwrap_or_default(),
            current_value: r.try_get::<String, _>("current_value").unwrap_or_default(),
            proposed_value: r.try_get::<String, _>("proposed_value").unwrap_or_default(),
            expected_improvement: r
                .try_get::<String, _>("expected_improvement")
                .unwrap_or_default(),
            confidence: r.try_get::<f64, _>("confidence").unwrap_or(0.5),
            status: r.try_get::<String, _>("status").unwrap_or_default(),
            created_at: r.try_get::<String, _>("created_at").unwrap_or_default(),
            resolved_at: r.try_get::<Option<String>, _>("resolved_at").ok().flatten(),
        })
        .collect())
}

#[tauri::command]
pub async fn accept_optimization_proposal(
    state: State<'_, AppState>,
    proposal_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let row = sqlx::query!(
        "SELECT proposal_type, proposed_value, param_name FROM optimization_proposals
         LEFT JOIN auto_optimization_config ON auto_optimization_config.param_name = optimization_proposals.proposal_type
         WHERE optimization_proposals.id = ?",
        proposal_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Mark proposal accepted
    sqlx::query!(
        "UPDATE optimization_proposals SET status = 'accepted', resolved_at = ? WHERE id = ?",
        now,
        proposal_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // If there's a matching config param, apply the proposed_value
    if let Some(r) = row {
        let proposed = r.proposed_value;
        let ptype = r.proposal_type;
        sqlx::query!(
            "UPDATE auto_optimization_config SET current_value = ?, auto_tune = 1, last_tuned_at = ? WHERE param_name = ?",
            proposed, now, ptype
        )
        .execute(pool).await.map_err(|e| format!("Failed to apply optimization config: {e}"))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn decline_optimization_proposal(
    state: State<'_, AppState>,
    proposal_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query!(
        "UPDATE optimization_proposals SET status = 'declined', resolved_at = ? WHERE id = ?",
        now,
        proposal_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_optimization_configs(
    state: State<'_, AppState>,
) -> Result<Vec<OptimizationConfig>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, param_name, current_value, description, auto_tune, last_tuned_at FROM auto_optimization_config ORDER BY param_name"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|r| OptimizationConfig {
            id: r.id.unwrap_or_default(),
            param_name: r.param_name,
            current_value: r.current_value,
            description: r.description,
            auto_tune: r.auto_tune != 0,
            last_tuned_at: r.last_tuned_at,
        })
        .collect())
}
