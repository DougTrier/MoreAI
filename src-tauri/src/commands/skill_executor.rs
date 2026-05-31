// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! skill_executor.rs — Phase 12C+D: Skill Sandbox Runtime + Run Commands
//! =======================================================================
//! Executes a compiled Skill artifact from the registry under sandbox enforcement.
//!
//! Contract:
//!   - Permissions checked BEFORE any step runs (fail-closed)
//!   - Network actions blocked when sandbox.network_allowed = false
//!   - Filesystem actions blocked when sandbox.filesystem_allowed = false
//!   - Every run produces an immutable audit row in skill_runs
//!   - Step dispatch returns stub outputs for Phase 12; full worker routing in Phase 12F
//!
//! Sandbox enforcement errors use code SKB-E-SANDBOX-* so the UI can surface
//! the exact blocked permission rather than a generic failure message.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::commands::executor::{FailureHandling, ResourceRequirements, StepNode};
use crate::commands::skill_compiler::{CompiledSkill, CompiledStep};
use crate::AppState;

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

const NETWORK_ACTIONS: &[&str] = &["web_search", "fetch_video_metadata"];
const FILESYSTEM_ACTIONS: &[&str] = &["read_file", "write_file"];

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StepResult {
    pub step_id: String,
    pub action: String,
    pub status: String, // "completed" | "failed" | "skipped" | "blocked"
    pub output: serde_json::Value,
    pub worker_id: String,
    pub duration_ms: u64,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SkillRunResult {
    pub run_id: String,
    pub skill_id: String,
    pub status: String,
    pub step_results: Vec<StepResult>,
    pub outputs_json: serde_json::Value,
    pub started_at: String,
    pub completed_at: String,
    pub error_message: Option<String>,
}

// ─────────────────────────────────────────────
// SHA-256 helper
// ─────────────────────────────────────────────

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

// ─────────────────────────────────────────────
// Sandbox permission check
// ─────────────────────────────────────────────

fn check_permissions(skill: &CompiledSkill) -> Result<(), String> {
    let sandbox = &skill.sandbox;

    for step in &skill.steps {
        let action = step.action.as_str();
        if NETWORK_ACTIONS.contains(&action) && !sandbox.network_allowed {
            return Err(format!(
                "SKB-E-SANDBOX-NET: step '{}' uses action '{}' but network permission is false — \
                 set permissions.network = true in the skill plan",
                step.step_id, action
            ));
        }
        if FILESYSTEM_ACTIONS.contains(&action) && !sandbox.filesystem_allowed {
            return Err(format!(
                "SKB-E-SANDBOX-FS: step '{}' uses action '{}' but filesystem permission is false — \
                 set permissions.filesystem = true in the skill plan",
                step.step_id, action
            ));
        }
    }
    Ok(())
}

// ─────────────────────────────────────────────
// Step dispatch — real worker routing
// ─────────────────────────────────────────────

async fn dispatch_step(
    pool: &sqlx::SqlitePool,
    app: &AppHandle,
    run_id: &str,
    step: &CompiledStep,
    inputs: serde_json::Value,
) -> StepResult {
    let t_start = std::time::Instant::now();

    let node = StepNode {
        step_id: step.step_id.clone(),
        action: step.action.clone(),
        depends_on: step.depends_on.clone(),
        idempotency_class: "non_idempotent".to_string(),
        execution_context: "skill".to_string(),
        worker: step.worker.worker_id.clone(),
        inputs,
        failure_handling: FailureHandling {
            retry: step.worker.retry_count,
            fallback: None,
        },
        quality_gate: None,
        resource_requirements: ResourceRequirements {
            vram_gb: step.worker.required_vram_gb as u32,
        },
    };

    let idempotency_key = format!("{}:{}", run_id, step.step_id);

    let app_data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            let err = format!("cannot resolve app data dir: {e}");
            return StepResult {
                step_id: step.step_id.clone(),
                action: step.action.clone(),
                status: "failed".to_string(),
                output: serde_json::json!({ "error": &err }),
                worker_id: step.worker.worker_id.clone(),
                duration_ms: t_start.elapsed().as_millis() as u64,
                error: Some(err),
            };
        }
    };

    match crate::commands::worker_dispatch::dispatch(
        pool,
        run_id,
        &node,
        &idempotency_key,
        app_data_dir,
    )
    .await
    {
        Ok(wr) => StepResult {
            step_id: step.step_id.clone(),
            action: step.action.clone(),
            status: "completed".to_string(),
            output: serde_json::json!({
                "artifact_key":   wr.artifact_key,
                "file_path":      wr.file_path,
                "output_hash":    wr.output_hash,
                "quality_score":  wr.quality_score,
                "result":         wr.artifact_data,
            }),
            worker_id: step.worker.worker_id.clone(),
            duration_ms: t_start.elapsed().as_millis() as u64,
            error: None,
        },
        Err(e) => StepResult {
            step_id: step.step_id.clone(),
            action: step.action.clone(),
            status: "failed".to_string(),
            output: serde_json::json!({ "error": &e }),
            worker_id: step.worker.worker_id.clone(),
            duration_ms: t_start.elapsed().as_millis() as u64,
            error: Some(e),
        },
    }
}

// ─────────────────────────────────────────────
// Core skill execution
// ─────────────────────────────────────────────

async fn execute_skill_inner(
    pool: &sqlx::SqlitePool,
    app: &AppHandle,
    skill_id: &str,
    inputs: serde_json::Value,
    model_id: Option<String>,
) -> Result<SkillRunResult, String> {
    // ── Look up the skill ─────────────────────────────────
    let row =
        sqlx::query("SELECT compiled_skill_json, status FROM skill_registry WHERE skill_id = ?")
            .bind(skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error looking up skill: {e}"))?
            .ok_or_else(|| format!("skill '{}' not found", skill_id))?;

    let reg_status: String = row.try_get("status").unwrap_or_default();
    if reg_status != "registered" {
        return Err(format!(
            "skill '{}' has status '{}' — only 'registered' skills can run",
            skill_id, reg_status
        ));
    }

    let artifact_json: String = row
        .try_get("compiled_skill_json")
        .map_err(|e| format!("failed to read compiled artifact: {e}"))?;

    let skill: CompiledSkill = serde_json::from_str(&artifact_json)
        .map_err(|e| format!("compiled artifact is not valid CompiledSkill JSON: {e}"))?;

    // ── Sandbox permission check ──────────────────────────
    check_permissions(&skill)?;

    // ── Create audit row ──────────────────────────────────
    let run_id = Uuid::new_v4().to_string();
    let started_at = chrono::Utc::now().to_rfc3339();
    let inputs_hash = sha256_hex(
        serde_json::to_string(&inputs)
            .unwrap_or_default()
            .as_bytes(),
    );

    sqlx::query(
        "INSERT INTO skill_runs (run_id, skill_id, status, inputs_hash, started_at)
         VALUES (?, ?, 'running', ?, ?)",
    )
    .bind(&run_id)
    .bind(skill_id)
    .bind(&inputs_hash)
    .bind(&started_at)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error creating skill run: {e}"))?;

    // ── Execute steps in topological order ────────────────
    let step_map: std::collections::HashMap<String, &CompiledStep> =
        skill.steps.iter().map(|s| (s.step_id.clone(), s)).collect();

    let mut step_results: Vec<StepResult> = Vec::new();
    let mut worker_chain: Vec<String> = Vec::new();
    let mut step_outputs: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    let mut run_failed = false;
    let mut fail_message: Option<String> = None;

    for step_id in &skill.execution_order {
        let step = match step_map.get(step_id) {
            Some(s) => s,
            None => {
                run_failed = true;
                fail_message = Some(format!(
                    "step '{}' in execution_order not found in steps",
                    step_id
                ));
                break;
            }
        };

        // Merge outputs of dependency steps into the inputs for this step
        let mut step_input = inputs.clone();
        for dep_id in &step.depends_on {
            if let Some(dep_out) = step_outputs.get(dep_id) {
                // Merge dep output fields into step_input
                if let (Some(obj), Some(dep_obj)) =
                    (step_input.as_object_mut(), dep_out.as_object())
                {
                    for (k, v) in dep_obj {
                        obj.insert(k.clone(), v.clone());
                    }
                }
            }
        }

        let result = dispatch_step(pool, app, &run_id, step, step_input).await;
        worker_chain.push(step.worker.worker_id.clone());
        step_outputs.insert(step_id.clone(), result.output.clone());

        if result.status == "failed" || result.status == "blocked" {
            run_failed = true;
            fail_message = result
                .error
                .clone()
                .or_else(|| Some(format!("step '{}' {}", step_id, result.status)));
            step_results.push(result);
            break;
        }
        step_results.push(result);
    }

    // ── Collect outputs ───────────────────────────────────
    let mut outputs_map = serde_json::Map::new();
    for out_decl in &skill.outputs {
        let from_id = out_decl["from"].as_str().unwrap_or("");
        let name = out_decl["name"].as_str().unwrap_or(from_id);
        if let Some(out) = step_outputs.get(from_id) {
            outputs_map.insert(name.to_string(), out.clone());
        }
    }
    let outputs_json = serde_json::Value::Object(outputs_map);

    // ── Finalise audit row ────────────────────────────────
    let completed_at = chrono::Utc::now().to_rfc3339();
    let final_status = if run_failed { "failed" } else { "completed" };
    let worker_chain_json = serde_json::to_string(&worker_chain).unwrap_or_default();
    let outputs_json_str = serde_json::to_string(&outputs_json).unwrap_or_default();

    sqlx::query(
        "UPDATE skill_runs SET status=?, outputs_json=?, worker_chain=?, model_used=?, \
         error_message=?, completed_at=? WHERE run_id=?",
    )
    .bind(final_status)
    .bind(&outputs_json_str)
    .bind(&worker_chain_json)
    .bind(model_id.as_deref())
    .bind(fail_message.as_deref())
    .bind(&completed_at)
    .bind(&run_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error finalizing skill run: {e}"))?;

    Ok(SkillRunResult {
        run_id,
        skill_id: skill_id.to_string(),
        status: final_status.to_string(),
        step_results,
        outputs_json,
        started_at,
        completed_at,
        error_message: fail_message,
    })
}

// ─────────────────────────────────────────────
// Tauri commands — Phase 12D
// ─────────────────────────────────────────────

/// Execute a registered skill. Returns SkillRunResult with step-by-step results.
#[tauri::command]
pub async fn run_skill(
    state: State<'_, AppState>,
    app: AppHandle,
    skill_id: String,
    inputs: serde_json::Value,
    model_id: Option<String>,
) -> Result<SkillRunResult, String> {
    let pool = &*state.pool;
    execute_skill_inner(pool, &app, &skill_id, inputs, model_id).await
}

/// Get the status and results of a specific skill run by run_id.
#[tauri::command]
pub async fn get_skill_run(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT run_id, skill_id, status, inputs_hash, outputs_json, worker_chain, \
                model_used, error_message, started_at, completed_at \
         FROM skill_runs WHERE run_id = ?",
    )
    .bind(&run_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("run '{}' not found", run_id))?;

    let outputs: serde_json::Value = row
        .try_get::<Option<String>, _>("outputs_json")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::Value::Null);

    let workers: serde_json::Value = row
        .try_get::<Option<String>, _>("worker_chain")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::Value::Array(vec![]));

    Ok(serde_json::json!({
        "run_id":        row.try_get::<String,_>("run_id").unwrap_or_default(),
        "skill_id":      row.try_get::<String,_>("skill_id").unwrap_or_default(),
        "status":        row.try_get::<String,_>("status").unwrap_or_default(),
        "inputs_hash":   row.try_get::<String,_>("inputs_hash").unwrap_or_default(),
        "outputs":       outputs,
        "worker_chain":  workers,
        "model_used":    row.try_get::<Option<String>,_>("model_used").ok().flatten(),
        "error_message": row.try_get::<Option<String>,_>("error_message").ok().flatten(),
        "started_at":    row.try_get::<String,_>("started_at").unwrap_or_default(),
        "completed_at":  row.try_get::<Option<String>,_>("completed_at").ok().flatten(),
    }))
}

/// List skill runs for a given skill_id (most recent first, capped at 100).
#[tauri::command]
pub async fn list_skill_runs(
    state: State<'_, AppState>,
    skill_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT run_id, skill_id, status, inputs_hash, model_used, error_message, started_at, completed_at \
         FROM skill_runs WHERE skill_id = ? ORDER BY started_at DESC LIMIT 100"
    )
    .bind(&skill_id)
    .fetch_all(pool).await
    .map_err(|e| format!("DB error listing skill runs: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "run_id":        r.try_get::<String,_>("run_id").unwrap_or_default(),
                "skill_id":      r.try_get::<String,_>("skill_id").unwrap_or_default(),
                "status":        r.try_get::<String,_>("status").unwrap_or_default(),
                "inputs_hash":   r.try_get::<String,_>("inputs_hash").unwrap_or_default(),
                "model_used":    r.try_get::<Option<String>,_>("model_used").ok().flatten(),
                "error_message": r.try_get::<Option<String>,_>("error_message").ok().flatten(),
                "started_at":    r.try_get::<String,_>("started_at").unwrap_or_default(),
                "completed_at":  r.try_get::<Option<String>,_>("completed_at").ok().flatten(),
            })
        })
        .collect())
}

/// Uninstall (deprecate) a skill and mark any running runs as aborted.
#[tauri::command]
pub async fn uninstall_skill(state: State<'_, AppState>, skill_id: String) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    // Abort any in-flight runs first
    sqlx::query("UPDATE skill_runs SET status='aborted', completed_at=? WHERE skill_id=? AND status='running'")
        .bind(&now).bind(&skill_id)
        .execute(pool).await
        .map_err(|e| format!("DB error aborting runs: {e}"))?;

    // Deprecate the skill in registry
    let result = sqlx::query(
        "UPDATE skill_registry SET status='deprecated', deprecated_at=? WHERE skill_id=? AND status='registered'"
    )
    .bind(&now).bind(&skill_id)
    .execute(pool).await
    .map_err(|e| format!("DB error deprecating skill: {e}"))?;

    if result.rows_affected() == 0 {
        return Err(format!(
            "skill '{}' not found or already uninstalled",
            skill_id
        ));
    }
    Ok(())
}

/// Get the current status of a skill (registered / deprecated / not found).
#[tauri::command]
pub async fn get_skill_status(
    state: State<'_, AppState>,
    skill_id: String,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT skill_id, name, version, status, compilation_hash, created_at, deprecated_at \
         FROM skill_registry WHERE skill_id = ?",
    )
    .bind(&skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let (total_runs, last_run_at) =
        if row.is_some() {
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM skill_runs WHERE skill_id=?")
                .bind(&skill_id)
                .fetch_one(pool)
                .await
                .unwrap_or(0);
            let last: Option<String> = sqlx::query_scalar(
            "SELECT started_at FROM skill_runs WHERE skill_id=? ORDER BY started_at DESC LIMIT 1"
        )
        .bind(&skill_id)
        .fetch_optional(pool).await.unwrap_or(None);
            (count, last)
        } else {
            (0, None)
        };

    match row {
        None => Ok(serde_json::json!({ "found": false, "skill_id": skill_id })),
        Some(r) => Ok(serde_json::json!({
            "found":            true,
            "skill_id":         r.try_get::<String,_>("skill_id").unwrap_or_default(),
            "name":             r.try_get::<String,_>("name").unwrap_or_default(),
            "version":          r.try_get::<String,_>("version").unwrap_or_default(),
            "status":           r.try_get::<String,_>("status").unwrap_or_default(),
            "compilation_hash": r.try_get::<String,_>("compilation_hash").unwrap_or_default(),
            "created_at":       r.try_get::<String,_>("created_at").unwrap_or_default(),
            "deprecated_at":    r.try_get::<Option<String>,_>("deprecated_at").ok().flatten(),
            "total_runs":       total_runs,
            "last_run_at":      last_run_at,
        })),
    }
}
