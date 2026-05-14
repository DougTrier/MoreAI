// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use tauri::{State, AppHandle, Emitter};
use chrono::Utc;
use uuid::Uuid;
use crate::AppState;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineStep {
    pub tool: String, // 'script', 'voice', '3d', 'music', 'ffmpeg'
    pub model_id: String,
    pub params_json: String,
    pub output_ref: Option<String>,
    pub status: String, // 'pending', 'running', 'completed', 'failed'
    pub undoable: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ContentPipelineManifest {
    pub id: String,
    pub prompt: String,
    pub steps: Vec<PipelineStep>,
    pub final_output_path: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[tauri::command]
pub async fn generate_arce_manifest(
    prompt: String,
    state: State<'_, AppState>,
) -> Result<ContentPipelineManifest, String> {
    // In reality, ARCE would pass the prompt to a smart LLM router to break it down.
    // For deterministic local execution, we use heuristic parsing.
    let now = Utc::now().to_rfc3339();
    let id = Uuid::new_v4().to_string();

    let mut steps = Vec::new();
    
    // Always start with script generation
    steps.push(PipelineStep {
        tool: "script".to_string(),
        model_id: "local-fast-model".to_string(),
        params_json: serde_json::json!({ "topic": prompt }).to_string(),
        output_ref: None,
        status: "pending".to_string(),
        undoable: true,
    });

    // Voice generation
    steps.push(PipelineStep {
        tool: "voice".to_string(),
        model_id: "local-tts".to_string(),
        params_json: serde_json::json!({ "voice_id": "default-narrator" }).to_string(),
        output_ref: None,
        status: "pending".to_string(),
        undoable: true,
    });

    // Asset generation (3D or Image)
    let lower_prompt = prompt.to_lowercase();
    if lower_prompt.contains("3d") || lower_prompt.contains("animation") {
        steps.push(PipelineStep {
            tool: "3d".to_string(),
            model_id: "local-3d-model".to_string(),
            params_json: serde_json::json!({ "style": "low-poly" }).to_string(),
            output_ref: None,
            status: "pending".to_string(),
            undoable: true,
        });
    } else {
        steps.push(PipelineStep {
            tool: "image".to_string(),
            model_id: "local-sdxl".to_string(),
            params_json: serde_json::json!({ "style": "cinematic" }).to_string(),
            output_ref: None,
            status: "pending".to_string(),
            undoable: true,
        });
    }

    // FFmpeg Assembly
    steps.push(PipelineStep {
        tool: "ffmpeg".to_string(),
        model_id: "system-ffmpeg".to_string(),
        params_json: serde_json::json!({ "format": "mp4", "resolution": "1080p" }).to_string(),
        output_ref: None,
        status: "pending".to_string(),
        undoable: false,
    });

    let manifest = ContentPipelineManifest {
        id: id.clone(),
        prompt: prompt.clone(),
        steps,
        final_output_path: None,
        status: "draft".to_string(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };

    let steps_json = serde_json::to_string(&manifest.steps).unwrap_or_default();

    sqlx::query!(
        "INSERT INTO content_pipelines (id, prompt, steps_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id, prompt, steps_json, "draft", now, now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(manifest)
}

#[tauri::command]
pub async fn run_content_pipeline(
    manifest_id: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    let row = sqlx::query!("SELECT prompt, steps_json, status FROM content_pipelines WHERE id = ?", manifest_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Manifest not found".to_string())?;

    let mut steps: Vec<PipelineStep> = serde_json::from_str(&row.steps_json).map_err(|e| e.to_string())?;
    
    // Create a background session for this pipeline
    let session_id = Uuid::new_v4().to_string();
    let pool = state.pool.clone();
    let manifest_id_clone = manifest_id.clone();

    // Spawn the background execution task
    tokio::spawn(async move {
        // Iterate over steps and "execute" them sequentially (index-based to avoid borrow conflict)
        for i in 0..steps.len() {
            if steps[i].status == "completed" { continue; } // Skip cached steps

            steps[i].status = "running".to_string();
            let snap = steps.clone();
            let _ = update_manifest_steps(&pool, &manifest_id_clone, &snap, "running").await;
            let _ = app.emit("arce:step_update", serde_json::json!({ "manifest_id": manifest_id_clone, "step_index": i, "status": "running" }));

            // Simulate execution
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;

            let output_ref = format!("mock_cache_{}_{}.bin", steps[i].tool, Uuid::new_v4().to_string().chars().take(4).collect::<String>());
            steps[i].status = "completed".to_string();
            steps[i].output_ref = Some(output_ref.clone());

            let snap = steps.clone();
            let _ = update_manifest_steps(&pool, &manifest_id_clone, &snap, "running").await;
            let _ = app.emit("arce:step_update", serde_json::json!({ "manifest_id": manifest_id_clone, "step_index": i, "status": "completed", "output_ref": output_ref }));
        }

        let output_path = dirs::download_dir().unwrap_or_default().join("trier_os_arce_export.mp4");

        // Finalize
        let now = Utc::now().to_rfc3339();
        let final_steps_json = serde_json::to_string(&steps).unwrap_or_default();
        let output_path_str = output_path.to_string_lossy().to_string();
        let _ = sqlx::query!(
            "UPDATE content_pipelines SET steps_json = ?, status = 'completed', final_output_path = ?, updated_at = ? WHERE id = ?",
            final_steps_json, output_path_str, now, manifest_id_clone
        )
        .execute(&pool)
        .await;

        let _ = app.emit("arce:pipeline_completed", serde_json::json!({ "manifest_id": manifest_id_clone, "final_output_path": output_path.to_string_lossy().to_string() }));
    });

    Ok(session_id)
}

#[tauri::command]
pub async fn rerun_pipeline_step(
    manifest_id: String,
    step_index: usize,
    new_params_json: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    let row = sqlx::query!("SELECT steps_json FROM content_pipelines WHERE id = ?", manifest_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Manifest not found".to_string())?;

    let mut steps: Vec<PipelineStep> = serde_json::from_str(&row.steps_json).map_err(|e| e.to_string())?;

    if step_index >= steps.len() {
        return Err("Invalid step index".to_string());
    }

    // Invalidate this step and all subsequent steps
    for i in step_index..steps.len() {
        steps[i].status = "pending".to_string();
        steps[i].output_ref = None;
    }
    steps[step_index].params_json = new_params_json;

    let pool = state.pool.clone();
    let _ = update_manifest_steps(&pool, &manifest_id, &steps, "running").await;

    // Call run_content_pipeline to resume from the pending step
    run_content_pipeline(manifest_id, state, app).await
}

#[tauri::command]
pub async fn get_content_pipelines(state: State<'_, AppState>) -> Result<Vec<ContentPipelineManifest>, String> {
    let rows = sqlx::query!("SELECT id, prompt, steps_json, final_output_path, status, created_at, updated_at FROM content_pipelines ORDER BY updated_at DESC")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut manifests = Vec::new();
    for row in rows {
        let steps: Vec<PipelineStep> = serde_json::from_str(&row.steps_json).unwrap_or_default();
        manifests.push(ContentPipelineManifest {
            id: row.id.unwrap_or_default(),
            prompt: row.prompt,
            steps,
            final_output_path: row.final_output_path,
            status: row.status,
            created_at: row.created_at,
            updated_at: row.updated_at,
        });
    }
    Ok(manifests)
}

async fn update_manifest_steps(pool: &sqlx::SqlitePool, id: &str, steps: &Vec<PipelineStep>, status: &str) -> Result<(), sqlx::Error> {
    let steps_json = serde_json::to_string(steps).unwrap_or_default();
    let now = Utc::now().to_rfc3339();
    sqlx::query!(
        "UPDATE content_pipelines SET steps_json = ?, status = ?, updated_at = ? WHERE id = ?",
        steps_json, status, now, id
    )
    .execute(pool)
    .await?;
    Ok(())
}
