// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// NOTE: WorkflowCoach is currently inactive — the Coach button has been hidden from the UI
// because this feature overlaps with the ⚡ Living Pipeline Insights system
// (pipeline_optimization_proposals table, living_pipelines.rs).
// The evaluate_coach_rules engine uses hardcoded simulated data and execute_coach_action
// is a stub. Preserved here for future implementation once the two systems are reconciled.

use crate::AppState;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CoachRecommendation {
    pub id: String,
    #[serde(rename = "type")]
    pub rec_type: String, // batch, model_swap, quality_drift, parallelize
    pub title: String,
    pub description: String,
    pub estimated_savings_label: String,
    pub action_command_json: String,
    pub dismissed: bool,
    pub snoozed_until: Option<String>,
    pub created_at: String,
}

#[tauri::command]
pub async fn evaluate_coach_rules(
    _state: State<'_, AppState>,
    _app: AppHandle,
) -> Result<(), String> {
    // AUD-MED-003 containment: previous implementation inserted simulated recommendations
    // into coach_recommendations using hardcoded data, not real pipeline metrics.
    // execute_coach_action marked recommendations dismissed rather than performing real actions.
    // Commands are disabled until Phase 10 reconciles WorkflowCoach with Living Pipeline Insights.
    Ok(())
}

#[allow(dead_code)]
async fn _evaluate_coach_rules_legacy(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    let pool = state.pool.clone();
    let _ = app;
    tokio::spawn(async move {
        let now_str = Utc::now().to_rfc3339();

        // Check if we already generated a batch recommendation recently to avoid spam
        let existing = sqlx::query!(
            "SELECT id FROM coach_recommendations WHERE type = 'batch' AND dismissed = 0"
        )
        .fetch_optional(&pool)
        .await;

        if let Ok(None) = existing {
            // Rule 1: Batch savings simulation (Detects ≥2 same-pipeline runs within 24h)
            let id = Uuid::new_v4().to_string();
            let action = serde_json::json!({
                "command": "schedule_batch",
                "pipeline_id": "simulated_pipeline_abc"
            });
            let action_str = action.to_string();
            let _ = sqlx::query!(
                "INSERT INTO coach_recommendations (id, type, title, description, estimated_savings_label, action_command_json, dismissed, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
                id, "batch", "Batch Pipeline Executions", "You ran 'Daily Analytics' 3 times today. Scheduling this as a single nightly batch will reduce redundant context overhead.", "Est. 12% Cost Reduction", action_str, now_str
            ).execute(&pool).await;

            let rec = CoachRecommendation {
                id,
                rec_type: "batch".to_string(),
                title: "Batch Pipeline Executions".to_string(),
                description: "You ran 'Daily Analytics' 3 times today. Scheduling this as a single nightly batch will reduce redundant context overhead.".to_string(),
                estimated_savings_label: "Est. 12% Cost Reduction".to_string(),
                action_command_json: action.to_string(),
                dismissed: false,
                snoozed_until: None,
                created_at: now_str.clone(),
            };

            let _ = app.emit("coach:recommendation_available", rec);
        }

        // Rule 4: Parallelization simulation (Detects sequential steps with no data dependency)
        let existing_par = sqlx::query!(
            "SELECT id FROM coach_recommendations WHERE type = 'parallelize' AND dismissed = 0"
        )
        .fetch_optional(&pool)
        .await;

        if let Ok(None) = existing_par {
            let id = Uuid::new_v4().to_string();
            let action = serde_json::json!({
                "command": "parallelize_steps",
                "pipeline_id": "simulated_pipeline_abc",
                "steps": ["step_2", "step_3"]
            });
            let action_str = action.to_string();
            let _ = sqlx::query!(
                "INSERT INTO coach_recommendations (id, type, title, description, estimated_savings_label, action_command_json, dismissed, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
                id, "parallelize", "Parallelize Independent Steps", "Steps 2 (Image Gen) and 3 (Voice Gen) do not share dependencies. They can be executed concurrently.", "Est. 45s Latency Savings", action_str, now_str
            ).execute(&pool).await;

            let rec = CoachRecommendation {
                id,
                rec_type: "parallelize".to_string(),
                title: "Parallelize Independent Steps".to_string(),
                description: "Steps 2 (Image Gen) and 3 (Voice Gen) do not share dependencies. They can be executed concurrently.".to_string(),
                estimated_savings_label: "Est. 45s Latency Savings".to_string(),
                action_command_json: action.to_string(),
                dismissed: false,
                snoozed_until: None,
                created_at: now_str,
            };

            let _ = app.emit("coach:recommendation_available", rec);
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn get_coach_recommendations(
    state: State<'_, AppState>,
) -> Result<Vec<CoachRecommendation>, String> {
    let now = Utc::now();
    let rows = sqlx::query!(
        "SELECT id, type, title, description, estimated_savings_label, action_command_json, dismissed, snoozed_until, created_at FROM coach_recommendations WHERE dismissed = 0 ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut active = Vec::new();
    for row in rows {
        // Filter out snoozed items
        if let Some(ref snooze_str) = row.snoozed_until {
            if let Ok(snooze_time) = DateTime::parse_from_rfc3339(snooze_str) {
                if snooze_time.with_timezone(&Utc) > now {
                    continue; // Still snoozed
                }
            }
        }

        active.push(CoachRecommendation {
            id: row.id.unwrap_or_default(),
            rec_type: row.r#type,
            title: row.title,
            description: row.description,
            estimated_savings_label: row.estimated_savings_label,
            action_command_json: row.action_command_json,
            dismissed: row.dismissed != 0,
            snoozed_until: row.snoozed_until,
            created_at: row.created_at,
        });
    }

    Ok(active)
}

#[tauri::command]
pub async fn dismiss_recommendation(id: String, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!(
        "UPDATE coach_recommendations SET dismissed = 1 WHERE id = ?",
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn snooze_recommendation(
    id: String,
    days: i64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let snooze_until = (Utc::now() + Duration::days(days)).to_rfc3339();
    sqlx::query!(
        "UPDATE coach_recommendations SET snoozed_until = ? WHERE id = ?",
        snooze_until,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn execute_coach_action(
    _id: String,
    _action_json: String,
    _state: State<'_, AppState>,
) -> Result<(), String> {
    // AUD-MED-003 containment: previous implementation only dismissed the recommendation
    // without routing action_json to any real configuration change.
    // Disabled until Phase 10 implements real action routing.
    Err("unavailable: execute_coach_action is disabled. \
         Real action dispatch will be implemented in Phase 10."
        .to_string())
}
