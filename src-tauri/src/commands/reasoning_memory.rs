// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! reasoning_memory.rs — Phase 32: Reasoning Memory Layer
//! ========================================================
//! System-level operational intelligence — patterns the system learns about
//! its own behavior. NOT user data. Feeds Phase 33 simulation and Phase 29
//! Unified Agent routing.
//!
//! Architecture:
//!   - All patterns are proposed (source='auto') until user confirms them.
//!   - Confirmed patterns are treated as soft rules by the router and simulator.
//!   - Suppressed patterns are never applied, even if re-detected.
//!   - Every pattern change is idempotent: re-detecting an existing pattern
//!     increments observed_count and updates confidence rather than creating a duplicate.

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ReasoningPattern {
    pub id: String,
    pub pattern_type: String,
    pub context: String,
    pub observation: String,
    pub recommended_action: String,
    pub confidence: f64,
    pub observed_count: i64,
    pub last_observed: String,
    pub source: String,
    pub applies_to: Vec<String>,
    pub suppressed: bool,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct RoutingOutcome {
    pub model_id: String,
    pub task_type: String,
    pub latency_ms: i64,
    pub success: bool,
    pub quality_score: Option<f64>,
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn parse_applies_to(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

fn row_to_pattern(r: &sqlx::sqlite::SqliteRow) -> ReasoningPattern {
    let applies_str: String = r.get("applies_to");
    ReasoningPattern {
        id: r.get("id"),
        pattern_type: r.get("pattern_type"),
        context: r.get("context"),
        observation: r.get("observation"),
        recommended_action: r.get("recommended_action"),
        confidence: r.get("confidence"),
        observed_count: r.get("observed_count"),
        last_observed: r.get("last_observed"),
        source: r.get("source"),
        applies_to: parse_applies_to(&applies_str),
        suppressed: r.get::<i64, _>("suppressed") != 0,
        created_at: r.get("created_at"),
    }
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_reasoning_patterns(
    state: State<'_, AppState>,
    filter_type: Option<String>,
    include_suppressed: bool,
) -> Result<Vec<ReasoningPattern>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, pattern_type, context, observation, recommended_action,
                confidence, observed_count, last_observed, source,
                applies_to, suppressed, created_at
         FROM reasoning_memory
         WHERE (? IS NULL OR pattern_type = ?)
           AND (? OR suppressed = 0)
         ORDER BY confidence DESC, last_observed DESC",
    )
    .bind(&filter_type)
    .bind(&filter_type)
    .bind(include_suppressed)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.iter().map(row_to_pattern).collect())
}

#[tauri::command]
pub async fn record_pattern(
    state: State<'_, AppState>,
    pattern_type: String,
    context: String,
    observation: String,
    recommended_action: String,
    confidence: f64,
    applies_to: Vec<String>,
) -> Result<String, String> {
    let pool: &SqlitePool = &*state.pool;
    let applies_json = serde_json::to_string(&applies_to).unwrap_or_else(|_| "[]".into());

    // Check for an existing unsuppressed pattern with the same type+context+observation
    let existing = sqlx::query(
        "SELECT id FROM reasoning_memory
         WHERE pattern_type = ? AND context = ? AND observation = ? AND suppressed = 0
         LIMIT 1",
    )
    .bind(&pattern_type)
    .bind(&context)
    .bind(&observation)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(row) = existing {
        let id: String = row.get("id");
        // Increment count, blend confidence, update timestamp
        sqlx::query(
            "UPDATE reasoning_memory
             SET observed_count = observed_count + 1,
                 confidence = MIN(0.99, (confidence * observed_count + ?) / (observed_count + 1)),
                 last_observed = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?",
        )
        .bind(confidence)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        return Ok(id);
    }

    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO reasoning_memory
             (id, pattern_type, context, observation, recommended_action,
              confidence, applies_to)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&pattern_type)
    .bind(&context)
    .bind(&observation)
    .bind(&recommended_action)
    .bind(confidence)
    .bind(&applies_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn confirm_pattern(state: State<'_, AppState>, pattern_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE reasoning_memory
         SET source = 'user_confirmed',
             confidence = MIN(0.99, confidence + 0.1),
             last_observed = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?",
    )
    .bind(&pattern_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn suppress_pattern(
    state: State<'_, AppState>,
    pattern_id: String,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query("UPDATE reasoning_memory SET suppressed = 1 WHERE id = ?")
        .bind(&pattern_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn restore_pattern(state: State<'_, AppState>, pattern_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query("UPDATE reasoning_memory SET suppressed = 0 WHERE id = ?")
        .bind(&pattern_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_pattern(state: State<'_, AppState>, pattern_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM reasoning_memory WHERE id = ?")
        .bind(&pattern_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Returns all non-suppressed patterns whose applies_to tags overlap with the given context tags.
/// Used by the Phase 33 simulator and Phase 29 Unified Agent router.
#[tauri::command]
pub async fn get_patterns_for_context(
    state: State<'_, AppState>,
    context_tags: Vec<String>,
) -> Result<Vec<ReasoningPattern>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, pattern_type, context, observation, recommended_action,
                confidence, observed_count, last_observed, source,
                applies_to, suppressed, created_at
         FROM reasoning_memory
         WHERE suppressed = 0
         ORDER BY confidence DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Filter in-process: keep patterns whose applies_to overlaps context_tags
    let patterns: Vec<ReasoningPattern> = rows
        .iter()
        .map(row_to_pattern)
        .filter(|p| {
            if p.applies_to.is_empty() {
                return true;
            }
            p.applies_to.iter().any(|tag| context_tags.contains(tag))
        })
        .collect();

    Ok(patterns)
}

/// Auto-detection hook: called after a workflow step fails.
/// Records or reinforces a workflow_failure pattern between preceding_step and failed_step.
#[tauri::command]
pub async fn detect_workflow_failure(
    state: State<'_, AppState>,
    failed_step: String,
    preceding_step: String,
    context: String,
) -> Result<(), String> {
    let observation = format!(
        "Step '{}' fails when preceded by step '{}'",
        failed_step, preceding_step
    );
    let recommended = format!(
        "Reorder steps or add a cooldown/cleanup between '{}' and '{}'",
        preceding_step, failed_step
    );
    let applies_to = vec![
        format!("step:{}", failed_step),
        format!("step:{}", preceding_step),
    ];
    record_pattern(
        state,
        "workflow_failure".into(),
        context,
        observation,
        recommended,
        0.6,
        applies_to,
    )
    .await?;
    Ok(())
}

/// Auto-detection hook: called when a worker fails to start and another worker may hold the resource.
#[tauri::command]
pub async fn detect_resource_conflict(
    state: State<'_, AppState>,
    failed_worker: String,
    holding_worker: String,
    resource: String,
    context: String,
) -> Result<(), String> {
    let observation = format!(
        "'{}' fails to acquire {} when '{}' is running",
        failed_worker, resource, holding_worker
    );
    let recommended = format!(
        "Stop '{}' before starting '{}', or ensure {} is released",
        holding_worker, failed_worker, resource
    );
    let applies_to = vec![
        format!("worker:{}", failed_worker),
        format!("worker:{}", holding_worker),
        format!("resource:{}", resource),
    ];
    record_pattern(
        state,
        "resource_conflict".into(),
        context,
        observation,
        recommended,
        0.7,
        applies_to,
    )
    .await?;
    Ok(())
}

/// Auto-detection hook: called after each model execution.
/// Accumulates per-model performance data and promotes to routing_insight after 5 samples.
#[tauri::command]
pub async fn record_routing_outcome(
    state: State<'_, AppState>,
    model_id: String,
    model_name: String,
    task_type: String,
    latency_ms: i64,
    success: bool,
    quality_score: Option<f64>,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;

    // Find existing routing_insight for this model+task_type
    let existing = sqlx::query(
        "SELECT id, observed_count, confidence FROM reasoning_memory
         WHERE pattern_type = 'routing_insight' AND suppressed = 0
           AND context = ? AND applies_to LIKE ?
         LIMIT 1",
    )
    .bind(&task_type)
    .bind(format!("%model:{}%", model_id))
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Compute a blended confidence signal from latency + quality + success
    let signal = {
        let base = if success { 0.6 } else { 0.2 };
        let q = quality_score.map(|q| q / 100.0).unwrap_or(0.5);
        // Latency bonus: under 3s = +0.1, over 15s = -0.1
        let lat = if latency_ms < 3000 {
            0.1
        } else if latency_ms > 15_000 {
            -0.1
        } else {
            0.0
        };
        (base * 0.5 + q * 0.4 + lat + 0.1).clamp(0.1, 0.95)
    };

    if let Some(row) = existing {
        let id: String = row.get("id");
        let count: i64 = row.get("observed_count");
        sqlx::query(
            "UPDATE reasoning_memory
             SET observed_count = observed_count + 1,
                 confidence = MIN(0.99, (confidence * ? + ?) / (? + 1)),
                 last_observed = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 source = CASE WHEN observed_count + 1 >= 5 AND source = 'auto'
                               THEN 'auto' ELSE source END
             WHERE id = ?",
        )
        .bind(count)
        .bind(signal)
        .bind(count)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        // Only create the pattern record after 1st observation (will strengthen with repeat calls)
        let observation = format!(
            "Model '{}' used for task type '{}': {}ms latency, {} success{}",
            model_name,
            task_type,
            latency_ms,
            if success { "✓" } else { "✗" },
            quality_score
                .map(|q| format!(", {:.0}% quality", q))
                .unwrap_or_default()
        );
        let recommended = format!(
            "Consider preferring '{}' for '{}' tasks on this machine",
            model_name, task_type
        );
        let applies_to = vec![
            format!("model:{}", model_id),
            format!("task_type:{}", task_type),
        ];
        let applies_json = serde_json::to_string(&applies_to).unwrap_or_else(|_| "[]".into());
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO reasoning_memory
                 (id, pattern_type, context, observation, recommended_action, confidence, applies_to)
             VALUES (?, 'routing_insight', ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(&task_type).bind(&observation).bind(&recommended)
        .bind(signal).bind(&applies_json)
        .execute(pool).await.map_err(|e| e.to_string())?;
    }

    Ok(())
}
