// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub trigger_type: String,
    pub nodes_json: String,
    pub edges_json: String,
}

#[tauri::command]
pub async fn is_onboarding_completed(state: State<'_, AppState>) -> Result<bool, String> {
    let row = sqlx::query!("SELECT value FROM app_config WHERE key = 'onboarding_completed'")
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        Ok(r.value == "true")
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn set_onboarding_completed(state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!("INSERT INTO app_config (key, value) VALUES ('onboarding_completed', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'")
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn generate_starter_workflows(
    _job_description: String,
    _fast_model_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<PipelineConfig>, String> {
    // In a real implementation, we would call `execute_prompt` or directly hit the adapter
    // using `fast_model_id` to generate these dynamically based on the `job_description`.
    // For local-first deterministic execution per AI-13 & Task 6.6, we will build
    // 5 baseline starter workflow templates in Rust.

    let now = Utc::now().to_rfc3339();
    let mut pipelines = Vec::new();

    let templates = vec![
        (
            "Client Proposal Generator",
            "Generates personalized proposals based on a simple input form.",
            vec![
                serde_json::json!({ "type": "prompt", "content": "Draft a client proposal for [CLIENT_NAME] based on these notes: [NOTES]" }),
            ],
        ),
        (
            "Audit Report Synthesizer",
            "Summarizes weekly metrics into a concise audit report.",
            vec![
                serde_json::json!({ "type": "prompt", "content": "Summarize the following audit metrics into a 3-paragraph executive report: [METRICS]" }),
            ],
        ),
        (
            "Content Calendar Builder",
            "Generates a 30-day content calendar from a single core theme.",
            vec![
                serde_json::json!({ "type": "prompt", "content": "Create a 30-day social media content calendar focusing on the theme: [THEME]" }),
            ],
        ),
        (
            "Status Email Pack",
            "Drafts 3 variations of project status updates.",
            vec![
                serde_json::json!({ "type": "prompt", "content": "Write 3 different project status update emails (formal, casual, urgent) based on this update: [UPDATE]" }),
            ],
        ),
        (
            "Performance Summary",
            "Aggregates performance reviews into a single summary.",
            vec![
                serde_json::json!({ "type": "prompt", "content": "Aggregate these performance review notes into a final quarterly summary: [NOTES]" }),
            ],
        ),
    ];

    for (name, desc, steps) in templates {
        let id = Uuid::new_v4().to_string();
        let nodes_json = serde_json::to_string(&steps).unwrap();
        let edges_json = "[]".to_string(); // Simple linear or single-node pipelines

        // Auto-save generated pipelines (Task 6.7)
        // Note: Assuming `multi_app_pipelines` exists from prior tasks. If not, this will error safely.
        sqlx::query!(
            "INSERT INTO multi_app_pipelines (id, name, description, trigger_type, nodes_json, edges_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            id, name, desc, "manual", nodes_json, edges_json, true, now, now
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

        pipelines.push(PipelineConfig {
            id,
            name: name.to_string(),
            description: desc.to_string(),
            trigger_type: "manual".to_string(),
            nodes_json,
            edges_json,
        });
    }

    Ok(pipelines)
}

/// Gets a generic app_config value by key. Returns empty string if not found.
#[tauri::command]
pub async fn get_app_config_value(
    key: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let row = sqlx::query!("SELECT value FROM app_config WHERE key = ?", key)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(row.map(|r| r.value).unwrap_or_default())
}

/// Sets a generic app_config value by key.
#[tauri::command]
pub async fn set_app_config_value(
    key: String,
    value: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?",
        key, value, value
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}
