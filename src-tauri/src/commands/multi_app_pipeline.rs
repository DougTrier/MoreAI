// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! multi_app_pipeline.rs — Phase 31: Multi-App Workflow Engine
//! =============================================================
//! Pipelines that chain internal workers (video, music, voice, image, etc.)
//! with external application workers (Blender, FFmpeg, DaVinci Resolve…)
//! into a single governed, replayable, SHA-256-hashed workflow.
//!
//! Architecture: pipelines are data (JSON step definitions); execution is
//! tracked step-by-step with a lineage hash chain. The pre-flight approval
//! gate shows every step before any worker or app is invoked.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "snake_case")]
pub enum StepType {
    Internal, // built-in More AI worker
    External, // registered external app (Phase 30)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineStep {
    pub id: String,
    pub label: String,
    pub step_type: StepType,
    /// For internal steps: worker name (video, music, voice, image, knowledge, writing, tts, threed)
    pub worker: Option<String>,
    /// For external steps: app_id from external_apps table
    pub app_id: Option<String>,
    /// Capability ID (external steps) or action name (internal steps)
    pub action: String,
    /// JSON object of action parameters
    pub params: serde_json::Value,
    /// Step IDs that must complete before this step runs
    pub depends_on: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PipelineDefinition {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub steps: Vec<PipelineStep>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct PipelineSummary {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub step_count: i64,
    pub run_count: i64,
    pub status: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PipelineRunStep {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub status: String,
    pub input_path: Option<String>,
    pub output_path: Option<String>,
    pub step_hash: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PipelineRun {
    pub id: String,
    pub definition_id: String,
    pub status: String,
    pub input_assets: serde_json::Value,
    pub output_assets: serde_json::Value,
    pub lineage_hash: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub steps: Vec<PipelineRunStep>,
}

#[derive(Serialize, Deserialize)]
pub struct PipelineRunSummary {
    pub id: String,
    pub definition_id: String,
    pub status: String,
    pub step_count: i64,
    pub completed_steps: i64,
    pub error: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct PreflightPlan {
    pub run_id: String,
    pub pipeline_name: String,
    pub steps: Vec<PreflightStep>,
    pub est_seconds: i64,
    pub all_local: bool,
    pub has_external_apps: bool,
    pub governance_ok: bool,
    pub blocked_reasons: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub struct PreflightStep {
    pub step_id: String,
    pub label: String,
    pub step_type: String,
    pub worker_or_app: String,
    pub action: String,
    pub depends_on: Vec<String>,
    pub est_seconds: i64,
    pub blocked: bool,
    pub block_reason: Option<String>,
}

// ── Internal worker catalogue (for pre-flight display) ─────────────────────────

fn internal_worker_label(worker: &str) -> &'static str {
    match worker {
        "video" => "Video Worker",
        "music" => "Music Worker",
        "voice" => "Voice Worker",
        "image" => "Image Worker",
        "tts" => "TTS Worker",
        "threed" => "3D Worker",
        "knowledge" => "Knowledge Worker",
        "writing" => "Writing Worker",
        "state" => "State Store",
        _ => "Internal Worker",
    }
}

fn est_secs_for_step(step: &PipelineStep) -> i64 {
    match &step.step_type {
        StepType::Internal => match step.worker.as_deref().unwrap_or("") {
            "video" => 30,
            "music" => 120,
            "voice" => 20,
            "threed" => 90,
            _ => 10,
        },
        StepType::External => 15,
    }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn compute_step_hash(prev_hash: &str, step: &PipelineStep) -> String {
    let input = format!(
        "{}|{}|{}|{}",
        prev_hash,
        step.id,
        step.action,
        serde_json::to_string(&step.params).unwrap_or_default()
    );
    hex::encode(Sha256::new().chain_update(input.as_bytes()).finalize())
}

async fn fetch_run_steps(pool: &SqlitePool, run_id: &str) -> Vec<PipelineRunStep> {
    sqlx::query(
        "SELECT id, run_id, step_id, status, input_path, output_path, step_hash,
                error, started_at, completed_at, created_at
         FROM pipeline_run_steps WHERE run_id = ? ORDER BY created_at",
    )
    .bind(run_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| PipelineRunStep {
        id: r.get("id"),
        run_id: r.get("run_id"),
        step_id: r.get("step_id"),
        status: r.get("status"),
        input_path: r.get("input_path"),
        output_path: r.get("output_path"),
        step_hash: r.get("step_hash"),
        error: r.get("error"),
        started_at: r.get("started_at"),
        completed_at: r.get("completed_at"),
        created_at: r.get("created_at"),
    })
    .collect()
}

fn parse_steps(json: &str) -> Vec<PipelineStep> {
    serde_json::from_str(json).unwrap_or_default()
}

fn serialize_steps(steps: &[PipelineStep]) -> String {
    serde_json::to_string(steps).unwrap_or_else(|_| "[]".into())
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn create_pipeline_definition(
    state: State<'_, AppState>,
    name: String,
    description: Option<String>,
    steps: Vec<PipelineStep>,
) -> Result<String, String> {
    let pool: &SqlitePool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let steps_json = serialize_steps(&steps);

    sqlx::query(
        "INSERT INTO pipeline_definitions (id, name, description, steps_json)
         VALUES (?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&description)
    .bind(&steps_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_pipeline_definitions(
    state: State<'_, AppState>,
) -> Result<Vec<PipelineSummary>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT d.id, d.name, d.description, d.status, d.updated_at,
                json_array_length(d.steps_json) AS step_count,
                (SELECT COUNT(*) FROM pipeline_runs WHERE definition_id = d.id) AS run_count
         FROM pipeline_definitions d ORDER BY d.updated_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| PipelineSummary {
            id: r.get("id"),
            name: r.get("name"),
            description: r.get("description"),
            step_count: r.get("step_count"),
            run_count: r.get("run_count"),
            status: r.get("status"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_pipeline_definition(
    state: State<'_, AppState>,
    pipeline_id: String,
) -> Result<PipelineDefinition, String> {
    let pool: &SqlitePool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, description, steps_json, status, created_at, updated_at
         FROM pipeline_definitions WHERE id = ?",
    )
    .bind(&pipeline_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let steps_str: String = row.get("steps_json");
    Ok(PipelineDefinition {
        id: row.get("id"),
        name: row.get("name"),
        description: row.get("description"),
        steps: parse_steps(&steps_str),
        status: row.get("status"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    })
}

#[tauri::command]
pub async fn update_pipeline_definition(
    state: State<'_, AppState>,
    pipeline_id: String,
    name: String,
    description: Option<String>,
    steps: Vec<PipelineStep>,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    let steps_json = serialize_steps(&steps);
    sqlx::query(
        "UPDATE pipeline_definitions
         SET name = ?, description = ?, steps_json = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?",
    )
    .bind(&name)
    .bind(&description)
    .bind(&steps_json)
    .bind(&pipeline_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_pipeline_definition(
    state: State<'_, AppState>,
    pipeline_id: String,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM pipeline_definitions WHERE id = ?")
        .bind(&pipeline_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn preflight_pipeline(
    state: State<'_, AppState>,
    pipeline_id: String,
    input_assets: serde_json::Value,
) -> Result<PreflightPlan, String> {
    let pool: &SqlitePool = &*state.pool;

    let row = sqlx::query("SELECT name, steps_json FROM pipeline_definitions WHERE id = ?")
        .bind(&pipeline_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let pipeline_name: String = row.get("name");
    let steps_str: String = row.get("steps_json");
    let steps = parse_steps(&steps_str);

    // Check external app authorization
    let mut preflight_steps: Vec<PreflightStep> = Vec::new();
    let mut blocked_reasons: Vec<String> = Vec::new();
    let mut has_external_apps = false;
    let mut est_seconds: i64 = 0;

    for step in &steps {
        let (blocked, block_reason, worker_or_app) = match &step.step_type {
            StepType::Internal => {
                let label = internal_worker_label(step.worker.as_deref().unwrap_or("")).to_string();
                (false, None, label)
            }
            StepType::External => {
                has_external_apps = true;
                let app_id = step.app_id.as_deref().unwrap_or("");
                // Check if app is authorized and action is allowed
                let check = sqlx::query(
                    "SELECT display_name, allowed_actions, blocked_actions
                     FROM external_apps WHERE id = ? AND authorized = 1",
                )
                .bind(app_id)
                .fetch_optional(pool)
                .await
                .unwrap_or(None);

                match check {
                    None => {
                        let reason =
                            format!("App '{}' is not registered or not authorized", app_id);
                        blocked_reasons.push(reason.clone());
                        (true, Some(reason), app_id.to_string())
                    }
                    Some(r) => {
                        let display: String = r.get("display_name");
                        let allowed_str: String = r.get("allowed_actions");
                        let blocked_str: String = r.get("blocked_actions");
                        let allowed: Vec<String> =
                            serde_json::from_str(&allowed_str).unwrap_or_default();
                        let bl: Vec<String> =
                            serde_json::from_str(&blocked_str).unwrap_or_default();
                        if bl.contains(&step.action) {
                            let reason = format!(
                                "'{}' is in {}'s blocked_actions list",
                                step.action, display
                            );
                            blocked_reasons.push(reason.clone());
                            (true, Some(reason), display)
                        } else if !allowed.contains(&step.action) {
                            let reason = format!(
                                "'{}' is not declared in {}'s capability contract",
                                step.action, display
                            );
                            blocked_reasons.push(reason.clone());
                            (true, Some(reason), display)
                        } else {
                            (false, None, display)
                        }
                    }
                }
            }
        };

        let secs = est_secs_for_step(step);
        est_seconds += secs;

        preflight_steps.push(PreflightStep {
            step_id: step.id.clone(),
            label: step.label.clone(),
            step_type: match &step.step_type {
                StepType::Internal => "internal".into(),
                StepType::External => "external".into(),
            },
            worker_or_app,
            action: step.action.clone(),
            depends_on: step.depends_on.clone(),
            est_seconds: secs,
            blocked,
            block_reason,
        });
    }

    // Create a pending run record
    let run_id = Uuid::new_v4().to_string();
    let input_json = serde_json::to_string(&input_assets).unwrap_or_else(|_| "{}".into());
    sqlx::query(
        "INSERT INTO pipeline_runs (id, definition_id, status, input_assets) VALUES (?, ?, 'pending', ?)"
    )
    .bind(&run_id).bind(&pipeline_id).bind(&input_json)
    .execute(pool).await.map_err(|e| e.to_string())?;

    // Pre-create run step records with hashes
    let mut prev_hash = run_id.clone();
    for step in &steps {
        let step_run_id = Uuid::new_v4().to_string();
        let step_hash = compute_step_hash(&prev_hash, step);
        prev_hash = step_hash.clone();
        sqlx::query(
            "INSERT INTO pipeline_run_steps (id, run_id, step_id, status, step_hash) VALUES (?, ?, ?, 'pending', ?)"
        )
        .bind(&step_run_id).bind(&run_id).bind(&step.id).bind(&step_hash)
        .execute(pool).await.map_err(|e| e.to_string())?;
    }

    let governance_ok = blocked_reasons.is_empty();

    Ok(PreflightPlan {
        run_id,
        pipeline_name,
        steps: preflight_steps,
        est_seconds,
        all_local: !has_external_apps,
        has_external_apps,
        governance_ok,
        blocked_reasons,
    })
}

#[tauri::command]
pub async fn approve_pipeline_run(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE pipeline_runs SET status = 'approved', started_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status = 'pending'"
    )
    .bind(&run_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn cancel_pipeline_run(state: State<'_, AppState>, run_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE pipeline_runs SET status = 'cancelled' WHERE id = ? AND status IN ('pending','approved')"
    )
    .bind(&run_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn advance_pipeline_step(
    state: State<'_, AppState>,
    run_id: String,
    step_id: String,
    status: String,
    output_path: Option<String>,
    error: Option<String>,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    let now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

    sqlx::query(&format!(
        "UPDATE pipeline_run_steps
         SET status = ?, output_path = ?, error = ?,
             started_at = COALESCE(started_at, {now}),
             completed_at = CASE WHEN ? IN ('success','failed','skipped') THEN {now} ELSE completed_at END
         WHERE run_id = ? AND step_id = ?"
    ))
    .bind(&status).bind(&output_path).bind(&error)
    .bind(&status).bind(&run_id).bind(&step_id)
    .execute(pool).await.map_err(|e| e.to_string())?;

    // Check if all steps are done; if so, finalize the run
    let (total, done): (i64, i64) = {
        let row = sqlx::query(
            "SELECT COUNT(*) as total,
                    SUM(CASE WHEN status IN ('success','failed','skipped') THEN 1 ELSE 0 END) as done
             FROM pipeline_run_steps WHERE run_id = ?"
        )
        .bind(&run_id).fetch_one(pool).await.map_err(|e| e.to_string())?;
        (
            row.get("total"),
            row.get::<Option<i64>, _>("done").unwrap_or(0),
        )
    };

    if total > 0 && done >= total {
        let has_failed: bool = {
            let row = sqlx::query(
                "SELECT COUNT(*) as cnt FROM pipeline_run_steps WHERE run_id = ? AND status = 'failed'"
            )
            .bind(&run_id).fetch_one(pool).await.map_err(|e| e.to_string())?;
            row.get::<i64, _>("cnt") > 0
        };
        let final_status = if has_failed { "failed" } else { "success" };

        // Compute final lineage hash from all step hashes
        let hashes: Vec<String> = sqlx::query(
            "SELECT step_hash FROM pipeline_run_steps WHERE run_id = ? ORDER BY created_at",
        )
        .bind(&run_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| r.get::<Option<String>, _>("step_hash").unwrap_or_default())
        .collect();

        let lineage = hex::encode(
            Sha256::new()
                .chain_update(hashes.join("|").as_bytes())
                .finalize(),
        );

        sqlx::query(
            "UPDATE pipeline_runs SET status = ?, lineage_hash = ?,
             completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
        )
        .bind(final_status)
        .bind(&lineage)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn list_pipeline_runs(
    state: State<'_, AppState>,
    definition_id: String,
    limit: i64,
) -> Result<Vec<PipelineRunSummary>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT r.id, r.definition_id, r.status, r.error, r.started_at, r.completed_at, r.created_at,
                (SELECT COUNT(*) FROM pipeline_run_steps WHERE run_id = r.id) AS step_count,
                (SELECT COUNT(*) FROM pipeline_run_steps WHERE run_id = r.id AND status IN ('success','failed','skipped')) AS completed_steps
         FROM pipeline_runs r WHERE r.definition_id = ? ORDER BY r.created_at DESC LIMIT ?"
    )
    .bind(&definition_id).bind(limit).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| PipelineRunSummary {
            id: r.get("id"),
            definition_id: r.get("definition_id"),
            status: r.get("status"),
            step_count: r.get("step_count"),
            completed_steps: r.get("completed_steps"),
            error: r.get("error"),
            started_at: r.get("started_at"),
            completed_at: r.get("completed_at"),
            created_at: r.get("created_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_pipeline_run(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<PipelineRun, String> {
    let pool: &SqlitePool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, definition_id, status, input_assets, output_assets, lineage_hash,
                error, started_at, completed_at, created_at
         FROM pipeline_runs WHERE id = ?",
    )
    .bind(&run_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let input_str: String = row.get("input_assets");
    let output_str: String = row.get("output_assets");
    let steps = fetch_run_steps(pool, &run_id).await;

    Ok(PipelineRun {
        id: row.get("id"),
        definition_id: row.get("definition_id"),
        status: row.get("status"),
        input_assets: serde_json::from_str(&input_str).unwrap_or(serde_json::json!({})),
        output_assets: serde_json::from_str(&output_str).unwrap_or(serde_json::json!({})),
        lineage_hash: row.get("lineage_hash"),
        error: row.get("error"),
        started_at: row.get("started_at"),
        completed_at: row.get("completed_at"),
        created_at: row.get("created_at"),
        steps,
    })
}

#[tauri::command]
pub async fn list_all_pipeline_runs(
    state: State<'_, AppState>,
    limit: i64,
) -> Result<Vec<PipelineRunSummary>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT r.id, r.definition_id, r.status, r.error, r.started_at, r.completed_at, r.created_at,
                (SELECT COUNT(*) FROM pipeline_run_steps WHERE run_id = r.id) AS step_count,
                (SELECT COUNT(*) FROM pipeline_run_steps WHERE run_id = r.id AND status IN ('success','failed','skipped')) AS completed_steps
         FROM pipeline_runs r ORDER BY r.created_at DESC LIMIT ?"
    )
    .bind(limit).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| PipelineRunSummary {
            id: r.get("id"),
            definition_id: r.get("definition_id"),
            status: r.get("status"),
            step_count: r.get("step_count"),
            completed_steps: r.get("completed_steps"),
            error: r.get("error"),
            started_at: r.get("started_at"),
            completed_at: r.get("completed_at"),
            created_at: r.get("created_at"),
        })
        .collect())
}
