// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use uuid::Uuid;

const SKILL_DISTILLER_UNAVAILABLE: &str =
    "Skill distillation is unavailable: no distillation sidecar is installed.";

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
    _skill_name: String,
    _task_description: String,
    _capability: String,
    _base_model: String,
    _teacher_models: Vec<String>,
    _samples_target: u32,
    _state: State<'_, AppState>,
    _app_handle: AppHandle,
) -> Result<String, String> {
    unavailable_skill_distiller_start()
}

#[tauri::command]
pub async fn get_skill_compilation_status(
    compilation_id: String,
    state: State<'_, AppState>,
) -> Result<SkillCompilationStatus, String> {
    let pool = &*state.pool;
    mark_pending_compilations_unavailable(pool).await?;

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
    mark_compilation_cancelled(pool, &compilation_id).await
}

fn unavailable_skill_distiller_start() -> Result<String, String> {
    Err(SKILL_DISTILLER_UNAVAILABLE.to_string())
}

async fn mark_compilation_cancelled(pool: &SqlitePool, compilation_id: &str) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE skill_compilations SET status = 'failed', error_message = 'Cancelled by user', updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(compilation_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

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
    mark_pending_compilations_unavailable(pool).await?;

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

async fn mark_pending_compilations_unavailable(pool: &SqlitePool) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE skill_compilations
         SET status = 'failed', error_message = ?, updated_at = ?
         WHERE status = 'pending'",
    )
    .bind(SKILL_DISTILLER_UNAVAILABLE)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn create_status_table(pool: &SqlitePool) {
        sqlx::query(
            "CREATE TABLE skill_compilations (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                error_message TEXT,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    #[test]
    fn distillation_start_fails_immediately() {
        assert_eq!(
            unavailable_skill_distiller_start(),
            Err(SKILL_DISTILLER_UNAVAILABLE.to_string())
        );
    }

    #[tokio::test]
    async fn pending_compilations_are_marked_unavailable() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        create_status_table(&pool).await;
        sqlx::query(
            "INSERT INTO skill_compilations (id, status, updated_at)
             VALUES ('pending-job', 'pending', 'before'), ('ready-job', 'ready', 'before')",
        )
        .execute(&pool)
        .await
        .unwrap();

        mark_pending_compilations_unavailable(&pool).await.unwrap();

        let pending: (String, Option<String>, String) = sqlx::query_as(
            "SELECT status, error_message, updated_at
             FROM skill_compilations WHERE id = 'pending-job'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(pending.0, "failed");
        assert_eq!(pending.1.as_deref(), Some(SKILL_DISTILLER_UNAVAILABLE));
        assert_ne!(pending.2, "before");

        let ready: (String, Option<String>, String) = sqlx::query_as(
            "SELECT status, error_message, updated_at
             FROM skill_compilations WHERE id = 'ready-job'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ready, ("ready".to_string(), None, "before".to_string()));
    }

    #[tokio::test]
    async fn cancellation_records_a_truthful_terminal_state() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        create_status_table(&pool).await;
        sqlx::query(
            "INSERT INTO skill_compilations (id, status, updated_at)
             VALUES ('cancelled-job', 'pending', 'before')",
        )
        .execute(&pool)
        .await
        .unwrap();

        mark_compilation_cancelled(&pool, "cancelled-job")
            .await
            .unwrap();

        let cancelled: (String, Option<String>, String) = sqlx::query_as(
            "SELECT status, error_message, updated_at
             FROM skill_compilations WHERE id = 'cancelled-job'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(cancelled.0, "failed");
        assert_eq!(cancelled.1.as_deref(), Some("Cancelled by user"));
        assert_ne!(cancelled.2, "before");
    }
}
