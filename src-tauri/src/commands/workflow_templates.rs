// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use tauri::State;
use uuid::Uuid;

const MOAI_SCHEMA_VERSION: &str = "1.0.0";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WorkflowTemplate {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub schema_version: String,
    pub tags_json: String,
    pub steps_json: String, // models, prompts, params, execution order
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MoaiExport {
    pub schema_version: String,
    pub name: String,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub steps: serde_json::Value,
}

#[tauri::command]
pub async fn save_pipeline_as_template(
    name: String,
    description: Option<String>,
    tags: Vec<String>,
    steps_json: String,
    state: State<'_, AppState>,
) -> Result<WorkflowTemplate, String> {
    let id = Uuid::new_v4().to_string();
    let created_at = Utc::now().to_rfc3339();
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());

    sqlx::query!(
        "INSERT INTO workflow_templates (id, name, description, schema_version, tags_json, steps_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id, name, description, MOAI_SCHEMA_VERSION, tags_json, steps_json, created_at
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(WorkflowTemplate {
        id,
        name,
        description,
        schema_version: MOAI_SCHEMA_VERSION.to_string(),
        tags_json,
        steps_json,
        created_at,
    })
}

#[tauri::command]
pub async fn export_template_to_file(
    id: String,
    output_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let row = sqlx::query!("SELECT name, description, schema_version, tags_json, steps_json FROM workflow_templates WHERE id = ?", id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Template not found".to_string())?;

    let tags: Vec<String> = serde_json::from_str(&row.tags_json).unwrap_or_default();
    let steps: serde_json::Value =
        serde_json::from_str(&row.steps_json).unwrap_or(serde_json::json!([]));

    let export = MoaiExport {
        schema_version: row.schema_version,
        name: row.name,
        description: row.description,
        tags,
        steps,
    };

    let json_data = serde_json::to_string_pretty(&export).map_err(|e| e.to_string())?;
    fs::write(&output_path, json_data).map_err(|e| format!("Failed to write .moai file: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn import_template_from_file(
    path: String,
    state: State<'_, AppState>,
) -> Result<WorkflowTemplate, String> {
    let data =
        fs::read_to_string(&path).map_err(|e| format!("Failed to read .moai file: {}", e))?;

    // Parse it as generic value first to safely check version
    let value: serde_json::Value =
        serde_json::from_str(&data).map_err(|e| format!("Invalid .moai JSON format: {}", e))?;

    let version = value
        .get("schema_version")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");
    if !version.starts_with("1.") {
        return Err(format!("Unsupported .moai schema version: {}", version));
    }

    let export: MoaiExport =
        serde_json::from_value(value).map_err(|e| format!("Schema validation failed: {}", e))?;

    save_pipeline_as_template(
        export.name,
        export.description,
        export.tags,
        serde_json::to_string(&export.steps).unwrap_or_else(|_| "[]".to_string()),
        state,
    )
    .await
}

#[tauri::command]
pub async fn list_templates(state: State<'_, AppState>) -> Result<Vec<WorkflowTemplate>, String> {
    let rows = sqlx::query!(
        "SELECT id, name, description, schema_version, tags_json, steps_json, created_at FROM workflow_templates ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|row| WorkflowTemplate {
            id: row.id.unwrap_or_default(),
            name: row.name,
            description: row.description,
            schema_version: row.schema_version,
            tags_json: row.tags_json,
            steps_json: row.steps_json,
            created_at: row.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn delete_template(id: String, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!("DELETE FROM workflow_templates WHERE id = ?", id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
