// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use reqwest;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use uuid::Uuid;

const SERVER_PORT: u16 = 7872;

#[derive(Debug, Serialize, Deserialize)]
pub struct SkillCompilationStatus {
    pub id: String,
    pub status: String,
    pub samples_generated: u32,
    pub samples_kept: u32,
    pub eval_score: Option<f64>,
}

#[tauri::command]
pub async fn start_skill_compilation(
    skill_name: String,
    task_description: String,
    capability: String,
    base_model: String,
    teacher_models: Vec<String>,
    samples_target: u32,
    state: State<'_, AppState>,
    _app_handle: AppHandle,
) -> Result<String, String> {
    let pool = &*state.pool;
    let compilation_id = Uuid::new_v4().to_string();
    let teachers_json = serde_json::to_string(&teacher_models).unwrap_or_default();
    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        "INSERT INTO skill_compilations 
        (id, skill_name, task_description, capability, base_model, teacher_models, samples_target, status, cost_usd, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0.0, ?, ?)",
        compilation_id, skill_name, task_description, capability, base_model, teachers_json, samples_target, now, now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Fire off to Python sidecar in background
    let comp_id_clone = compilation_id.clone();
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::new();
        let payload = serde_json::json!({
            "compilation_id": comp_id_clone,
            "capability": capability,
            "task_description": task_description,
            "teacher_models": teacher_models,
            "samples_target": samples_target
        });

        // Inform python server
        let res = client
            .post(format!("http://127.0.0.1:{SERVER_PORT}/generate_pairs"))
            .json(&payload)
            .send()
            .await;

        if let Err(e) = res {
            eprintln!("Failed to contact skill_distiller_server: {}", e);
        }
    });

    Ok(compilation_id)
}

#[tauri::command]
pub async fn get_skill_compilation_status(
    compilation_id: String,
    state: State<'_, AppState>,
) -> Result<SkillCompilationStatus, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT id, status, samples_generated, samples_kept, eval_score FROM skill_compilations WHERE id = ?",
        compilation_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(SkillCompilationStatus {
        id: row.id,
        status: row.status,
        samples_generated: row.samples_generated as u32,
        samples_kept: row.samples_kept as u32,
        eval_score: row.eval_score,
    })
}

#[tauri::command]
pub async fn cancel_skill_compilation(
    compilation_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        "UPDATE skill_compilations SET status = 'failed', error_message = 'Cancelled by user', updated_at = ? WHERE id = ?",
        now, compilation_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let client = reqwest::Client::new();
    let _ = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/cancel"))
        .json(&serde_json::json!({ "compilation_id": compilation_id }))
        .send()
        .await;

    Ok(())
}

#[tauri::command]
pub async fn finalize_skill_compilation(
    compilation_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT skill_name, output_path, capability FROM skill_compilations WHERE id = ? AND status = 'ready'",
        compilation_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(comp) = row {
        let model_id = format!("skill_{}", Uuid::new_v4());
        let display_name = format!("{} (Skill)", comp.skill_name);
        let endpoint = comp.output_path.unwrap_or_default();
        let now = Utc::now().to_rfc3339();

        // Register as available model
        sqlx::query!(
            "INSERT INTO models (id, display_name, provider_type, endpoint_url, api_key_ref, model_name, enabled, supports_streaming, created_at, updated_at)
             VALUES (?, ?, 'local_lora', ?, 'none', ?, 1, 1, ?, ?)",
            model_id, display_name, endpoint, comp.skill_name, now, now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        // Also add to model_catalogue logic here as needed
    } else {
        return Err("Compilation not found or not ready".to_string());
    }

    Ok(())
}

#[tauri::command]
pub async fn list_skill_compilations(
    state: State<'_, AppState>,
) -> Result<Vec<SkillCompilationStatus>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, status, samples_generated, samples_kept, eval_score FROM skill_compilations"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|row| SkillCompilationStatus {
            id: row.id,
            status: row.status,
            samples_generated: row.samples_generated as u32,
            samples_kept: row.samples_kept as u32,
            eval_score: row.eval_score,
        })
        .collect())
}

#[tauri::command]
pub async fn delete_skill_compilation(
    compilation_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Attempt to get output_path before deleting
    let row = sqlx::query!(
        "SELECT output_path FROM skill_compilations WHERE id = ?",
        compilation_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        if let Some(path) = r.output_path {
            let _ = std::fs::remove_file(&path);
        }
    }

    sqlx::query!(
        "DELETE FROM skill_compilations WHERE id = ?",
        compilation_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
