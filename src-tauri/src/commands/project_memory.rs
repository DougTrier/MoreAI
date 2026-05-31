// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub brand_voice: Option<String>,
    pub style_preferences: Option<String>,
    pub file_locations_json: String,
    pub preferred_models_json: String,
    pub budget_usd: f64,
    pub publishing_channels_json: String,
    pub client_constraints_json: String,
    pub reusable_prompts_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CreateProjectInput {
    pub name: String,
    pub brand_voice: Option<String>,
    pub style_preferences: Option<String>,
}

#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> Result<Vec<Project>, String> {
    let rows = sqlx::query!("SELECT id, name, brand_voice, style_preferences, file_locations_json, preferred_models_json, budget_usd, publishing_channels_json, client_constraints_json, reusable_prompts_json, created_at, updated_at FROM projects ORDER BY updated_at DESC")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| Project {
            id: r.id,
            name: r.name,
            brand_voice: r.brand_voice,
            style_preferences: r.style_preferences,
            file_locations_json: r.file_locations_json,
            preferred_models_json: r.preferred_models_json,
            budget_usd: r.budget_usd,
            publishing_channels_json: r.publishing_channels_json,
            client_constraints_json: r.client_constraints_json,
            reusable_prompts_json: r.reusable_prompts_json,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
        .collect())
}

#[tauri::command]
pub async fn get_project(
    id: String,
    state: State<'_, AppState>,
) -> Result<Option<Project>, String> {
    let row = sqlx::query!("SELECT id, name, brand_voice, style_preferences, file_locations_json, preferred_models_json, budget_usd, publishing_channels_json, client_constraints_json, reusable_prompts_json, created_at, updated_at FROM projects WHERE id = ?", id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(row.map(|r| Project {
        id: r.id,
        name: r.name,
        brand_voice: r.brand_voice,
        style_preferences: r.style_preferences,
        file_locations_json: r.file_locations_json,
        preferred_models_json: r.preferred_models_json,
        budget_usd: r.budget_usd,
        publishing_channels_json: r.publishing_channels_json,
        client_constraints_json: r.client_constraints_json,
        reusable_prompts_json: r.reusable_prompts_json,
        created_at: r.created_at,
        updated_at: r.updated_at,
    }))
}

#[tauri::command]
pub async fn create_project(
    input: CreateProjectInput,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        "INSERT INTO projects (id, name, brand_voice, style_preferences, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id, input.name, input.brand_voice, input.style_preferences, now, now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    get_project(id, state)
        .await?
        .ok_or_else(|| "Failed to retrieve newly created project".to_string())
}

#[tauri::command]
pub async fn update_project(project: Project, state: State<'_, AppState>) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query!(
        "UPDATE projects SET name = ?, brand_voice = ?, style_preferences = ?, file_locations_json = ?, preferred_models_json = ?, budget_usd = ?, publishing_channels_json = ?, client_constraints_json = ?, reusable_prompts_json = ?, updated_at = ? WHERE id = ?",
        project.name, project.brand_voice, project.style_preferences, project.file_locations_json, project.preferred_models_json, project.budget_usd, project.publishing_channels_json, project.client_constraints_json, project.reusable_prompts_json, now, project.id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn delete_project(id: String, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!("DELETE FROM projects WHERE id = ?", id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
