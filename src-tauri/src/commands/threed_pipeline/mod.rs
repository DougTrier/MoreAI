/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

pub mod threed_job;
pub mod threed_events;
pub mod threed_cache;
pub mod threed_runner;
pub mod threed_model_registry;
pub mod threed_model_manager;
pub mod threed_audit;
pub mod threed_nodes;
pub mod threed_installer;

use tauri::{AppHandle, State, command, Emitter};

const SERVER_PORT: u16 = 7867;
use serde::{Serialize, Deserialize};
use threed_job::{ThreeDJob, ThreeDMode, QualityLevel, JobStatus, ExportFormat};
use threed_runner::run_pipeline;
use uuid::Uuid;
use chrono::Utc;
use crate::AppState;

#[command]
pub async fn create_threed_job(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: ThreeDMode,
    images: Vec<String>,
    quality: QualityLevel,
    output_formats: Vec<ExportFormat>,
    prompt: Option<String>,
    calibration_file: Option<String>,
) -> Result<String, String> {
    let job_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let job = ThreeDJob {
        id: job_id.clone(),
        mode,
        status: JobStatus::Queued,
        quality,
        input_images: serde_json::to_string(&images).unwrap_or_default(),
        prompt,
        metadata: serde_json::json!({ "total_steps": 0 }),
        calibration_file: calibration_file.clone(),
        output_formats: serde_json::to_string(&output_formats).unwrap_or_default(),
        created_at: now.clone(),
        updated_at: now,
    };

    let mode_str = serde_json::to_string(&job.mode).unwrap_or_default();
    let status_str = serde_json::to_string(&job.status).unwrap_or_default();
    let quality_str = serde_json::to_string(&job.quality).unwrap_or_default();

    sqlx::query!(
        r#"
        INSERT INTO threed_jobs (id, mode, status, quality, input_images, prompt, output_formats, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
        job.id,
        mode_str,
        status_str,
        quality_str,
        job.input_images,
        job.prompt,
        job.output_formats,
        job.created_at,
        job.updated_at
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let job_clone = job.clone();
    tauri::async_runtime::spawn(async move {
        run_pipeline(app, job_clone).await;
    });

    Ok(job_id)
}

#[derive(Serialize, Deserialize, Clone)]
pub struct BatchProgress {
    pub current: usize,
    pub total: usize,
    pub current_job_id: String,
}

#[command]
pub async fn submit_threed_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: ThreeDMode,
    image_groups: Vec<Vec<String>>,
    quality: QualityLevel,
    output_formats: Vec<ExportFormat>,
    prompt: Option<String>,
) -> Result<Vec<String>, String> {
    let mut job_ids = Vec::new();
    let mut jobs = Vec::new();
    let now = Utc::now().to_rfc3339();

    for images in &image_groups {
        let job_id = Uuid::new_v4().to_string();
        let job = ThreeDJob {
            id: job_id.clone(),
            mode: mode.clone(),
            status: JobStatus::Queued,
            quality: quality.clone(),
            input_images: serde_json::to_string(images).unwrap_or_default(),
            prompt: prompt.clone(),
            metadata: serde_json::json!({ "total_steps": 0 }),
            calibration_file: None,
            output_formats: serde_json::to_string(&output_formats).unwrap_or_default(),
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        let mode_str = serde_json::to_string(&job.mode).unwrap_or_default();
        let status_str = serde_json::to_string(&job.status).unwrap_or_default();
        let quality_str = serde_json::to_string(&job.quality).unwrap_or_default();

        sqlx::query!(
            r#"
            INSERT INTO threed_jobs (id, mode, status, quality, input_images, prompt, output_formats, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
            job.id, mode_str, status_str, quality_str, job.input_images, job.prompt, job.output_formats, job.created_at, job.updated_at
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

        job_ids.push(job_id.clone());
        jobs.push(job);
    }

    let total = jobs.len();
    tauri::async_runtime::spawn(async move {
        for (i, job) in jobs.into_iter().enumerate() {
            let _ = app.emit("threed:batch_progress", BatchProgress {
                current: i,
                total,
                current_job_id: job.id.clone(),
            });
            run_pipeline(app.clone(), job).await;
        }
        let _ = app.emit("threed:batch_progress", BatchProgress {
            current: total,
            total,
            current_job_id: "".to_string(),
        });
    });

    Ok(job_ids)
}

#[command]
pub async fn get_threed_job(state: State<'_, AppState>, job_id: String) -> Result<ThreeDJob, String> {
    let row = sqlx::query!(
        r#"SELECT * FROM threed_jobs WHERE id = ?"#,
        job_id
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ThreeDJob {
        id: row.id.unwrap_or_default(),
        mode: serde_json::from_str(&row.mode).unwrap_or(ThreeDMode::Quick),
        status: serde_json::from_str(&row.status).unwrap_or(JobStatus::Queued),
        quality: serde_json::from_str(&row.quality).unwrap_or(QualityLevel::Balanced),
        input_images: row.input_images.unwrap_or_default(),
        prompt: row.prompt,
        metadata: serde_json::json!({ "total_steps": 0 }),
        calibration_file: None,
        output_formats: serde_json::from_str(&row.output_formats.unwrap_or_default()).unwrap_or_default(),
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

#[command]
pub async fn cancel_threed_job(app: AppHandle, state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    let status_str = serde_json::to_string(&JobStatus::Cancelled).unwrap_or_default();
    sqlx::query!(
        r#"UPDATE threed_jobs SET status = ? WHERE id = ?"#,
        status_str,
        job_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let event_name = format!("threed:progress:{}", job_id);
    let _ = app.emit(&event_name, serde_json::json!({
        "job_id": job_id,
        "step_id": "final",
        "step_name": "Cancelled",
        "status": "cancelled",
        "progress": 0.0,
        "message": "Job cancelled"
    }));
    Ok(())
}

#[command]
pub async fn clear_threed_jobs(state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!(r#"DELETE FROM threed_jobs"#)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[command]
pub async fn list_threed_jobs(state: State<'_, AppState>) -> Result<Vec<ThreeDJob>, String> {
    let rows = sqlx::query!(
        r#"SELECT * FROM threed_jobs ORDER BY created_at DESC"#
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut jobs = Vec::new();
    for row in rows {
        jobs.push(ThreeDJob {
            id: row.id.unwrap_or_default(),
            mode: serde_json::from_str(&row.mode).unwrap_or(ThreeDMode::Quick),
            status: serde_json::from_str(&row.status).unwrap_or(JobStatus::Queued),
            quality: serde_json::from_str(&row.quality).unwrap_or(QualityLevel::Balanced),
            input_images: row.input_images.unwrap_or_default(),
            prompt: row.prompt,
            metadata: serde_json::json!({ "total_steps": 0 }),
            calibration_file: None,
            output_formats: serde_json::from_str(&row.output_formats.unwrap_or_default()).unwrap_or_default(),
            created_at: row.created_at,
            updated_at: row.updated_at,
        });
    }
    Ok(jobs)
}

#[command]
pub async fn list_threed_models(app: AppHandle) -> Result<Vec<threed_model_registry::ThreeDModelManifest>, String> {
    let registry = threed_model_registry::load_registry(&app)?;
    Ok(registry.models)
}

#[command]
pub async fn get_threed_model_status(state: State<'_, AppState>, model_id: String) -> Result<String, String> {
    let manager = state.threed_model_manager.lock().await;
    if manager.loaded_models.contains_key(&model_id) {
        Ok("loaded".to_string())
    } else {
        Ok("available".to_string())
    }
}

#[command]
pub async fn unload_threed_model(app: AppHandle, state: State<'_, AppState>, model_id: String) -> Result<(), String> {
    let mut manager = state.threed_model_manager.lock().await;
    if let Some(handle) = manager.loaded_models.remove(&model_id) {
        manager.current_vram_mb = manager.current_vram_mb.saturating_sub(handle.loaded_vram_mb);
        manager.lru.retain(|id| id != &model_id);
        use tauri::Emitter;
        let _ = app.emit("threed:model_unloaded", serde_json::json!({ "model_id": model_id }));
    }
    Ok(())
}

#[command]
pub async fn validate_threed_image(app: AppHandle, image_path: String) -> Result<serde_json::Value, String> {
    if let Err(e) = crate::commands::threed::ensure_server_running(&app).await {
        return Err(e);
    }
    let client = reqwest::Client::new();
    let res = client.post(format!("http://127.0.0.1:{SERVER_PORT}/validate_image"))
        .json(&serde_json::json!({ "image_path": image_path }))
        .send().await.map_err(|e| e.to_string())?;
    
    let json = res.json::<serde_json::Value>().await.map_err(|e| e.to_string())?;
    Ok(json)
}

pub use threed_installer::{install_threed_model_pack, verify_model_integrity};

#[command]
pub async fn get_threed_audit_manifest(app: AppHandle, job_id: String) -> Result<String, String> {
    let manifest_path = threed_cache::job_cache_dir(&app, &job_id)
        .join("final")
        .join("manifest.json");
    std::fs::read_to_string(&manifest_path)
        .map_err(|_| format!("Audit manifest not found for job {}. The job may still be running or may have failed before completion.", job_id))
}


#[command]
pub async fn resume_threed_job(state: State<'_, AppState>, job_id: String, approved: bool) -> Result<(), String> {
    let mut map = state.threed_pause_channels.lock().await;
    if let Some(tx) = map.remove(&job_id) {
        let result = if approved {
            threed_job::ExpertApprovalResult::Approved
        } else {
            threed_job::ExpertApprovalResult::Cancelled
        };
        let _ = tx.send(result);
    }
    Ok(())
}

#[command]
pub async fn retry_sfm(state: State<'_, AppState>, job_id: String, excluded_image_ids: Vec<String>) -> Result<(), String> {
    println!("Retrying SfM for job {} excluding images {:?}", job_id, excluded_image_ids);
    let mut map = state.threed_pause_channels.lock().await;
    if let Some(tx) = map.remove(&job_id) {
        let _ = tx.send(threed_job::ExpertApprovalResult::Retry(excluded_image_ids));
    }
    Ok(())
}
