// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! executor.rs — Skill Executor (Phase 11B)
//! ==========================================
//! Implements the Executor Contract v1.0.0 (docs/contracts/executor-contract.md).
//!
//! The Executor takes a compiled Skill artifact from skill_registry, walks its
//! validated DAG, and drives each step through the state machine:
//!   pending → running → complete | failed | retrying | blocked | skipped
//!
//! Every step dispatch is preceded by a synchronous intent log write. If the
//! intent log write fails, the step does not run (EXC-E-002). Checkpoints are
//! only written after quality gate PASS (or when no gate is configured).
//!
//! DB operations use sqlx::query() (raw, no compile-time macro) because the new
//! tables are applied at app launch via migrations and are not yet present in the
//! dev database at compile time. Convert to sqlx::query! after first app launch
//! applies migrations 0026-0031.
//!
//! Worker dispatch is delegated to dispatch_step() which routes to worker_dispatch.rs.
//! Text/file/image/voice/music/video workers are wired. generate_3d removed (3D Studio removed).
//! Social publishing workers require external API credentials (see address Stub issues.MD).

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Domain types
// ─────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Running,
    Complete,
    Failed,
    Retrying,
    Blocked,
    Skipped,
}

impl StepStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            StepStatus::Pending => "pending",
            StepStatus::Running => "running",
            StepStatus::Complete => "complete",
            StepStatus::Failed => "failed",
            StepStatus::Retrying => "retrying",
            StepStatus::Blocked => "blocked",
            StepStatus::Skipped => "skipped",
        }
    }

    /// Enforce valid transitions per Executor Contract state machine.
    pub fn validate_transition(&self, to: &StepStatus) -> Result<(), String> {
        let allowed = match self {
            StepStatus::Pending => matches!(
                to,
                StepStatus::Running | StepStatus::Blocked | StepStatus::Skipped
            ),
            StepStatus::Running => matches!(to, StepStatus::Complete | StepStatus::Failed),
            StepStatus::Failed => matches!(
                to,
                StepStatus::Retrying | StepStatus::Skipped | StepStatus::Running
            ),
            StepStatus::Retrying => matches!(to, StepStatus::Running | StepStatus::Failed),
            StepStatus::Blocked => matches!(to, StepStatus::Running | StepStatus::Skipped),
            StepStatus::Complete => false,
            StepStatus::Skipped => false,
        };
        if allowed {
            Ok(())
        } else {
            Err(format!(
                "EXC-E-004: invalid state transition {:?} → {:?}",
                self, to
            ))
        }
    }
}

/// Compiled skill artifact shape — deserialized from skill_registry.compiled_skill_json.
#[derive(Debug, Clone, Deserialize)]
pub struct CompiledSkill {
    pub skill_id: String,
    pub name: String,
    pub compilation_hash: String,
    pub policy_snapshot_id: String,
    pub worker_registry_version: String,
    pub steps: Vec<StepNode>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StepNode {
    pub step_id: String,
    pub action: String,
    pub depends_on: Vec<String>,
    #[serde(default = "default_idempotency")]
    pub idempotency_class: String,
    pub execution_context: String,
    pub worker: String,
    pub inputs: serde_json::Value,
    pub failure_handling: FailureHandling,
    pub quality_gate: Option<QualityGate>,
    pub resource_requirements: ResourceRequirements,
}

fn default_idempotency() -> String {
    "non_idempotent".to_string()
}

#[derive(Debug, Clone, Deserialize)]
pub struct FailureHandling {
    #[serde(default = "default_retry")]
    pub retry: u32,
    pub fallback: Option<String>,
}
fn default_retry() -> u32 {
    0
}

#[derive(Debug, Clone, Deserialize)]
pub struct QualityGate {
    pub min_score: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ResourceRequirements {
    #[serde(default)]
    pub vram_gb: u32,
}

/// Result returned from worker dispatch.
#[derive(Debug, Clone)]
pub struct WorkerResult {
    pub artifact_key: String,
    pub file_path: Option<String>,
    pub size_bytes: Option<i64>,
    pub output_hash: String,
    pub quality_score: Option<f64>,
    /// Inline artifact content (e.g. generated text). None for file-backed artifacts.
    pub artifact_data: Option<String>,
}

// ─────────────────────────────────────────────
// DB helpers
// ─────────────────────────────────────────────

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// SHA-256 of raw bytes, returned as lowercase hex string.
fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Canonical sorted-key JSON hash of a serde_json::Value (for inputs/outputs).
fn compute_input_hash(inputs: &serde_json::Value) -> String {
    use std::collections::BTreeMap;
    let canonical = if let Some(obj) = inputs.as_object() {
        let sorted: BTreeMap<_, _> = obj.iter().collect();
        serde_json::to_string(&sorted).unwrap_or_default()
    } else {
        inputs.to_string()
    };
    sha256_hex(canonical.as_bytes())
}

// ─────────────────────────────────────────────
// DB operations — Section 6 of Executor Contract
// All use raw sqlx::query() (no macro) because tables are new (migrations 0026-0031)
// and not yet in the compile-time dev database. Safe to convert to sqlx::query! after
// first app launch applies the migrations.
// ─────────────────────────────────────────────

async fn write_run_initialization(
    pool: &SqlitePool,
    run_id: &str,
    skill_id: &str,
    triggered_by: &str,
    execution_profile: &str,
    compilation_hash: &str,
) -> Result<(), String> {
    let now = now_iso();
    sqlx::query(
        "INSERT INTO workflow_runs
         (run_id, skill_id, triggered_by, status, execution_profile, compilation_hash, created_at, updated_at)
         VALUES (?, ?, ?, 'running', ?, ?, ?, ?)"
    )
    .bind(run_id).bind(skill_id).bind(triggered_by)
    .bind(execution_profile).bind(compilation_hash).bind(&now).bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("EXC-E-002: failed to initialize run: {e}"))?;
    Ok(())
}

/// Synchronous intent log write — MUST commit before Worker dispatch (EXC-E-002).
async fn write_step_intent(
    pool: &SqlitePool,
    run_id: &str,
    step: &StepNode,
    status: &str,
    blocked_reason: Option<serde_json::Value>,
) -> Result<(), String> {
    let about_to_do = serde_json::json!({
        "action": step.action, "worker": step.worker,
        "execution_context": step.execution_context, "estimated_cost": null
    })
    .to_string();
    let allowed_to_do = serde_json::json!({
        "read_paths": [], "write_paths": [],
        "vram_required": step.resource_requirements.vram_gb
    })
    .to_string();
    let blocked_str = blocked_reason.map(|v| v.to_string());

    sqlx::query(
        "INSERT INTO intent_log
         (run_id, step_id, timestamp, status, about_to_do_json, allowed_to_do_json, blocked_reason_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(run_id).bind(&step.step_id).bind(now_iso()).bind(status)
    .bind(about_to_do).bind(allowed_to_do).bind(blocked_str)
    .execute(pool)
    .await
    .map_err(|e| format!("EXC-E-002: intent log write failed: {e}"))?;
    Ok(())
}

async fn update_step_running(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    input_hash: &str,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE workflow_run_steps SET status='running', started_at=?, input_hash=? WHERE run_id=? AND step_id=?"
    )
    .bind(now_iso()).bind(input_hash).bind(run_id).bind(step_id)
    .execute(pool).await
    .map_err(|e| format!("DB error updating step to running: {e}"))?;
    Ok(())
}

async fn write_step_artifact(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    result: &WorkerResult,
    artifact_status: &str,
) -> Result<String, String> {
    let artifact_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO workflow_run_artifacts
         (artifact_id, run_id, step_id, artifact_key, file_path, size_bytes, output_hash, artifact_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&artifact_id).bind(run_id).bind(step_id)
    .bind(&result.artifact_key).bind(&result.file_path).bind(result.size_bytes)
    .bind(&result.output_hash).bind(artifact_status).bind(now_iso())
    .execute(pool).await
    .map_err(|e| format!("DB error writing artifact: {e}"))?;
    Ok(artifact_id)
}

/// Checkpoint write — only called after quality gate PASS. "Only verified state can advance."
async fn write_step_checkpoint(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    output_hash: &str,
    output_ref: &str,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE workflow_run_steps
         SET status='complete', completed_at=?, output_hash=?, output_ref=?
         WHERE run_id=? AND step_id=?",
    )
    .bind(now_iso())
    .bind(output_hash)
    .bind(output_ref)
    .bind(run_id)
    .bind(step_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error writing checkpoint: {e}"))?;
    Ok(())
}

async fn update_step_failed(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    status: &str,
    error: serde_json::Value,
    retry_count: u32,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE workflow_run_steps
         SET status=?, completed_at=?, error_json=?, retry_count=?
         WHERE run_id=? AND step_id=?",
    )
    .bind(status)
    .bind(now_iso())
    .bind(error.to_string())
    .bind(retry_count as i64)
    .bind(run_id)
    .bind(step_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error updating step failed: {e}"))?;
    Ok(())
}

async fn skip_step(
    pool: &SqlitePool,
    run_id: &str,
    step_id: &str,
    reason: &str,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE workflow_run_steps SET status='skipped', completed_at=?, skip_reason=? WHERE run_id=? AND step_id=?"
    )
    .bind(now_iso()).bind(reason).bind(run_id).bind(step_id)
    .execute(pool).await
    .map_err(|e| format!("DB error skipping step: {e}"))?;
    Ok(())
}

async fn finalize_run(pool: &SqlitePool, run_id: &str, status: &str) -> Result<(), String> {
    sqlx::query("UPDATE workflow_runs SET status=?, updated_at=? WHERE run_id=?")
        .bind(status)
        .bind(now_iso())
        .bind(run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error finalizing run: {e}"))?;

    // O10 — evict the run-scoped sub-query cache and persist the stats
    evict_sub_query_cache(pool, run_id).await;

    Ok(())
}

/// O10: Evict the in-memory sub-query cache for this run and persist hit/miss stats.
async fn evict_sub_query_cache(pool: &SqlitePool, run_id: &str) {
    let stats = super::sub_query_cache::cache_evict_run(run_id);
    if stats.hit_count == 0 && stats.miss_count == 0 {
        return; // nothing to persist — run never used the cache
    }
    let id = Uuid::new_v4().to_string();
    let _ = sqlx::query(
        "INSERT OR IGNORE INTO sub_query_cache_stats
         (id, run_id, hit_count, miss_count, ops_deduped, bytes_saved)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(run_id)
    .bind(stats.hit_count as i64)
    .bind(stats.miss_count as i64)
    .bind(stats.ops_deduped as i64)
    .bind(stats.bytes_saved as i64)
    .execute(pool)
    .await;
}

// ─────────────────────────────────────────────
// Worker dispatch — routes to worker_dispatch.rs (Phase 11C)
// ─────────────────────────────────────────────

async fn dispatch_step(
    pool: &SqlitePool,
    app: &AppHandle,
    run_id: &str,
    step: &StepNode,
    idempotency_key: &str,
) -> Result<WorkerResult, String> {
    use tauri::Manager;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("EXC-E-008: cannot resolve app data dir: {e}"))?;
    super::worker_dispatch::dispatch(pool, run_id, step, idempotency_key, app_data_dir).await
}

// ─────────────────────────────────────────────
// Executor core loop
// ─────────────────────────────────────────────

async fn seed_step_rows(
    pool: &SqlitePool,
    run_id: &str,
    skill: &CompiledSkill,
) -> Result<(), String> {
    let now = now_iso();
    for step in &skill.steps {
        sqlx::query(
            "INSERT OR IGNORE INTO workflow_run_steps (run_id, step_id, status, created_at) VALUES (?, ?, 'pending', ?)"
        )
        .bind(run_id).bind(&step.step_id).bind(&now)
        .execute(pool).await
        .map_err(|e| format!("DB error seeding step {}: {e}", step.step_id))?;
    }
    Ok(())
}

/// Main executor loop — spawned as an independent Tokio task.
/// Emits `executor:step_update` and `executor:run_complete` events to the frontend.
async fn execute_run(pool: SqlitePool, app: AppHandle, run_id: String, skill: CompiledSkill) {
    let _step_map: std::collections::HashMap<String, StepNode> = skill
        .steps
        .iter()
        .map(|s| (s.step_id.clone(), s.clone()))
        .collect();

    let mut retry_counts: std::collections::HashMap<String, u32> = skill
        .steps
        .iter()
        .map(|s| (s.step_id.clone(), 0u32))
        .collect();

    let mut hard_failed: std::collections::HashSet<String> = Default::default();
    let max_iterations = skill.steps.len() * 10 + 20;
    let mut iterations = 0usize;

    loop {
        iterations += 1;
        if iterations > max_iterations {
            let _ = finalize_run(&pool, &run_id, "failed").await;
            let _ = app.emit("executor:run_complete", serde_json::json!({"run_id": &run_id, "status": "failed", "reason": "max_iterations"}));
            return;
        }

        // Check for external abort
        let cancelled = sqlx::query("SELECT status FROM workflow_runs WHERE run_id=?")
            .bind(&run_id)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten()
            .and_then(|r| r.try_get::<String, _>("status").ok())
            .map(|s| s == "cancelled")
            .unwrap_or(false);
        if cancelled {
            return;
        }

        // Load all step statuses
        let rows = sqlx::query(
            "SELECT step_id, status, output_ref, input_hash FROM workflow_run_steps WHERE run_id=?",
        )
        .bind(&run_id)
        .fetch_all(&pool)
        .await
        .unwrap_or_default();

        let statuses: std::collections::HashMap<String, String> = rows
            .iter()
            .filter_map(|r| {
                Some((
                    r.try_get::<String, _>("step_id").ok()?,
                    r.try_get::<String, _>("status").ok()?,
                ))
            })
            .collect();

        // Terminal check
        let all_terminal = statuses
            .values()
            .all(|s| matches!(s.as_str(), "complete" | "failed" | "skipped"));
        if all_terminal {
            let final_status = if statuses.values().any(|s| s == "failed") {
                "failed"
            } else {
                "complete"
            };
            let _ = finalize_run(&pool, &run_id, final_status).await;
            let _ = app.emit(
                "executor:run_complete",
                serde_json::json!({"run_id": &run_id, "status": final_status}),
            );
            return;
        }

        // Determine which steps to dispatch this tick
        let mut ready: Vec<&StepNode> = Vec::new();
        let mut to_skip: Vec<(&StepNode, &'static str)> = Vec::new();

        for step in &skill.steps {
            let current = statuses
                .get(&step.step_id)
                .map(|s| s.as_str())
                .unwrap_or("pending");
            if current != "pending" {
                continue;
            }

            let dep_hard_failed = step.depends_on.iter().any(|d| hard_failed.contains(d));
            if dep_hard_failed {
                to_skip.push((step, "dependency_failed"));
                continue;
            }
            let deps_complete = step
                .depends_on
                .iter()
                .all(|d| statuses.get(d).map(|s| s == "complete").unwrap_or(false));
            if deps_complete {
                ready.push(step);
            }
        }

        for (step, reason) in to_skip {
            let _ = skip_step(&pool, &run_id, &step.step_id, reason).await;
            let _ = app.emit("executor:step_update", serde_json::json!({
                "run_id": &run_id, "step_id": &step.step_id, "status": "skipped", "reason": reason
            }));
        }

        if ready.is_empty() {
            tokio::time::sleep(tokio::time::Duration::from_millis(150)).await;
            continue;
        }

        let concurrency_limit = 5;
        let batch = ready
            .into_iter()
            .take(concurrency_limit)
            .collect::<Vec<_>>();

        // Dispatch batch concurrently
        let mut handles = Vec::new();
        for step in &batch {
            let pool_c = pool.clone();
            let app_c = app.clone();
            let run_id_c = run_id.clone();
            let step_c = (*step).clone();
            let retry_c = *retry_counts.get(&step.step_id).unwrap_or(&0);
            handles.push(tokio::spawn(async move {
                execute_step(pool_c, app_c, run_id_c, step_c, retry_c).await
            }));
        }

        for (i, handle) in handles.into_iter().enumerate() {
            let step_id = batch[i].step_id.clone();
            match handle.await {
                Ok(Ok((sid, new_retry, hard_fail))) => {
                    if let Some(c) = retry_counts.get_mut(&sid) {
                        *c = new_retry;
                    }
                    if hard_fail {
                        hard_failed.insert(sid);
                    }
                }
                _ => {
                    hard_failed.insert(step_id);
                }
            }
        }
    }
}

/// Execute a single step through the full state machine lifecycle.
/// Returns (step_id, retry_count, hard_failed).
async fn execute_step(
    pool: SqlitePool,
    app: AppHandle,
    run_id: String,
    step: StepNode,
    retry_count: u32,
) -> Result<(String, u32, bool), String> {
    let idempotency_key = format!("{}:{}", run_id, step.step_id);
    let input_hash = compute_input_hash(&step.inputs);

    // ── Cache check for idempotent steps ──────────────────────────────────────
    if step.idempotency_class == "idempotent" {
        let cached_row = sqlx::query(
            "SELECT wrs.output_ref, wrs.output_hash
             FROM workflow_run_steps wrs
             WHERE wrs.step_id = ? AND wrs.input_hash = ? AND wrs.status = 'complete'
             ORDER BY wrs.completed_at DESC LIMIT 1",
        )
        .bind(&step.step_id)
        .bind(&input_hash)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten();

        if let Some(row) = cached_row {
            let output_ref: Option<String> = row.try_get("output_ref").ok().flatten();
            let output_hash: Option<String> = row.try_get("output_hash").ok().flatten();
            if let (Some(ref oref), Some(ref ohash)) = (output_ref, output_hash) {
                let valid = if oref.contains('/') || oref.contains('\\') {
                    std::path::Path::new(oref).exists()
                } else {
                    true // non-file refs (URIs) are always valid
                };
                if valid {
                    sqlx::query(
                        "UPDATE workflow_run_steps SET status='complete', completed_at=?, output_hash=?, output_ref=?, from_cache=1 WHERE run_id=? AND step_id=?"
                    )
                    .bind(now_iso()).bind(ohash).bind(oref).bind(&run_id).bind(&step.step_id)
                    .execute(&pool).await.map_err(|e| format!("Failed to record cache hit: {e}"))?;
                    let _ = app.emit("executor:step_update", serde_json::json!({
                        "run_id": &run_id, "step_id": &step.step_id, "status": "complete", "from_cache": true
                    }));
                    return Ok((step.step_id, retry_count, false));
                }
            }
        }
    }

    // ── Policy pre-flight (Phase 11F) ─────────────────────────────────────────
    let policy_result = super::policy_engine::pre_flight(&step, None, 0);

    if policy_result.is_blocked() {
        let blocked_json = policy_result.to_blocked_reason_json();
        // Synchronous intent log write — blocked entry
        let _ = write_step_intent(&pool, &run_id, &step, "blocked_from_doing", blocked_json).await;
        // Mark step blocked
        sqlx::query("UPDATE workflow_run_steps SET status='blocked', error_json=? WHERE run_id=? AND step_id=?")
            .bind(policy_result.to_blocked_reason_json().map(|v| v.to_string()))
            .bind(&run_id).bind(&step.step_id)
            .execute(&pool).await.map_err(|e| format!("Failed to record blocked step: {e}"))?;
        let _ = app.emit(
            "executor:step_update",
            serde_json::json!({
                "run_id": &run_id, "step_id": &step.step_id, "status": "blocked"
            }),
        );
        return Ok((step.step_id, retry_count, true));
    }

    // ── Intent log write (synchronous — must commit before dispatch) ───────────
    write_step_intent(&pool, &run_id, &step, "about_to_do", None)
        .await
        .map_err(|e| format!("EXC-E-002: {e}"))?;

    // ── Transition to running ──────────────────────────────────────────────────
    update_step_running(&pool, &run_id, &step.step_id, &input_hash).await?;
    let _ = app.emit(
        "executor:step_update",
        serde_json::json!({
            "run_id": &run_id, "step_id": &step.step_id, "status": "running"
        }),
    );

    // ── Worker dispatch ───────────────────────────────────────────────────────
    match dispatch_step(&pool, &app, &run_id, &step, &idempotency_key).await {
        Err(e) => {
            let new_count = retry_count + 1;
            if new_count <= step.failure_handling.retry {
                let _ = update_step_failed(
                    &pool,
                    &run_id,
                    &step.step_id,
                    "retrying",
                    serde_json::json!({"code": "EXC-W-002", "message": &e}),
                    new_count,
                )
                .await;
                // Reset to pending so main loop re-dispatches after delay
                sqlx::query(
                    "UPDATE workflow_run_steps SET status='pending' WHERE run_id=? AND step_id=?",
                )
                .bind(&run_id)
                .bind(&step.step_id)
                .execute(&pool)
                .await
                .map_err(|e| format!("Failed to reset step to pending for retry: {e}"))?;
                let _ = app.emit("executor:step_update", serde_json::json!({
                    "run_id": &run_id, "step_id": &step.step_id, "status": "retrying", "retry_count": new_count
                }));
                return Ok((step.step_id, new_count, false));
            }
            let _ = update_step_failed(
                &pool,
                &run_id,
                &step.step_id,
                "failed",
                serde_json::json!({"code": "EXC-E-003", "message": e}),
                new_count,
            )
            .await;
            let _ = app.emit(
                "executor:step_update",
                serde_json::json!({
                    "run_id": &run_id, "step_id": &step.step_id, "status": "failed"
                }),
            );
            Ok((step.step_id, new_count, true))
        }

        Ok(result) => {
            // Write artifact before quality gate evaluation
            let _ = write_step_artifact(&pool, &run_id, &step.step_id, &result, "active").await?;

            // ── Quality gate ───────────────────────────────────────────────────
            let gate_passed = match &step.quality_gate {
                None => true,
                Some(gate) => match result.quality_score {
                    Some(score) if score >= gate.min_score => true,
                    Some(score) => {
                        let _ = update_step_failed(
                            &pool,
                            &run_id,
                            &step.step_id,
                            "failed",
                            serde_json::json!({
                                "code": "EXC-E-003",
                                "message": "Quality gate failed — checkpoint withheld",
                                "score": score, "min_score": gate.min_score
                            }),
                            retry_count,
                        )
                        .await;
                        let _ = app.emit("executor:step_update", serde_json::json!({
                            "run_id": &run_id, "step_id": &step.step_id, "status": "failed",
                            "quality_gate_failed": true, "score": score, "min_score": gate.min_score
                        }));
                        return Ok((step.step_id, retry_count, true));
                    }
                    None => {
                        let _ = update_step_failed(&pool, &run_id, &step.step_id, "failed",
                            serde_json::json!({"code": "EXC-E-003", "message": "Quality gate produced no score"}),
                            retry_count).await;
                        return Ok((step.step_id, retry_count, true));
                    }
                },
            };

            // ── Checkpoint (only on gate PASS) ─────────────────────────────────
            let output_ref = result.file_path.clone().unwrap_or_default();
            write_step_checkpoint(
                &pool,
                &run_id,
                &step.step_id,
                &result.output_hash,
                &output_ref,
            )
            .await?;
            let _ = app.emit(
                "executor:step_update",
                serde_json::json!({
                    "run_id": &run_id, "step_id": &step.step_id,
                    "status": "complete", "output_ref": &output_ref
                }),
            );
            let _ = gate_passed; // used above; suppress lint
            Ok((step.step_id, retry_count, false))
        }
    }
}

// ─────────────────────────────────────────────
// Response types
// ─────────────────────────────────────────────

#[derive(Serialize)]
pub struct WorkflowRunSummary {
    pub run_id: String,
    pub skill_id: String,
    pub status: String,
    pub execution_profile: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub cost_cents_actual: Option<i64>,
}

#[derive(Serialize)]
pub struct WorkflowRunStepView {
    pub step_id: String,
    pub status: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub retry_count: i64,
    pub from_cache: bool,
    pub error_json: Option<String>,
    pub output_ref: Option<String>,
}

// ─────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────

/// Start a new workflow run. Spawns executor as background task, returns run_id immediately.
#[tauri::command]
pub async fn start_workflow_run(
    state: State<'_, AppState>,
    app: AppHandle,
    skill_id: String,
    triggered_by: Option<String>,
    execution_profile: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT compiled_skill_json, compilation_hash, status FROM skill_registry WHERE skill_id=?",
    )
    .bind(&skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error loading skill: {e}"))?
    .ok_or("EXC-E-001: skill not found in registry")?;

    let status: String = row.try_get("status").map_err(|e| e.to_string())?;
    if status != "registered" {
        return Err(format!("EXC-E-001: skill '{}' is deprecated", skill_id));
    }

    let compiled_json: String = row
        .try_get("compiled_skill_json")
        .map_err(|e| e.to_string())?;
    let compilation_hash: String = row.try_get("compilation_hash").map_err(|e| e.to_string())?;

    let skill: CompiledSkill = serde_json::from_str(&compiled_json)
        .map_err(|e| format!("EXC-E-001: compiled skill JSON is malformed: {e}"))?;

    if skill.compilation_hash.is_empty() {
        return Err("EXC-E-001: cannot execute uncompiled artifact".to_string());
    }

    let run_id = Uuid::new_v4().to_string();
    let trigger = triggered_by.unwrap_or_else(|| "user".to_string());
    let profile = execution_profile.unwrap_or_else(|| "balanced".to_string());

    write_run_initialization(
        pool,
        &run_id,
        &skill_id,
        &trigger,
        &profile,
        &compilation_hash,
    )
    .await?;
    seed_step_rows(pool, &run_id, &skill).await?;

    let pool_bg = pool.clone();
    tokio::spawn(execute_run(pool_bg, app, run_id.clone(), skill));

    Ok(run_id)
}

/// Get the top-level status of a workflow run.
#[tauri::command]
pub async fn get_workflow_run(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<WorkflowRunSummary, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT run_id, skill_id, status, execution_profile, created_at, updated_at, cost_cents_actual FROM workflow_runs WHERE run_id=?"
    )
    .bind(&run_id)
    .fetch_optional(pool).await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("run '{}' not found", run_id))?;

    Ok(WorkflowRunSummary {
        run_id: row.try_get("run_id").unwrap_or_default(),
        skill_id: row.try_get("skill_id").unwrap_or_default(),
        status: row.try_get("status").unwrap_or_default(),
        execution_profile: row.try_get("execution_profile").unwrap_or_default(),
        created_at: row.try_get("created_at").unwrap_or_default(),
        updated_at: row.try_get("updated_at").ok().flatten(),
        cost_cents_actual: row.try_get("cost_cents_actual").ok().flatten(),
    })
}

/// Get all steps for a run (for the Transparency Panel).
#[tauri::command]
pub async fn get_run_steps(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<WorkflowRunStepView>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT step_id, status, started_at, completed_at, retry_count, from_cache, error_json, output_ref FROM workflow_run_steps WHERE run_id=? ORDER BY id ASC"
    )
    .bind(&run_id)
    .fetch_all(pool).await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| WorkflowRunStepView {
            step_id: r.try_get("step_id").unwrap_or_default(),
            status: r.try_get("status").unwrap_or_default(),
            started_at: r.try_get("started_at").ok().flatten(),
            completed_at: r.try_get("completed_at").ok().flatten(),
            retry_count: r.try_get::<i64, _>("retry_count").unwrap_or(0),
            from_cache: r.try_get::<i64, _>("from_cache").unwrap_or(0) != 0,
            error_json: r.try_get("error_json").ok().flatten(),
            output_ref: r.try_get("output_ref").ok().flatten(),
        })
        .collect())
}

/// List all runs, most recent first.
#[tauri::command]
pub async fn list_workflow_runs(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<WorkflowRunSummary>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT run_id, skill_id, status, execution_profile, created_at, updated_at, cost_cents_actual FROM workflow_runs ORDER BY created_at DESC LIMIT ?"
    )
    .bind(lim)
    .fetch_all(pool).await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| WorkflowRunSummary {
            run_id: r.try_get("run_id").unwrap_or_default(),
            skill_id: r.try_get("skill_id").unwrap_or_default(),
            status: r.try_get("status").unwrap_or_default(),
            execution_profile: r.try_get("execution_profile").unwrap_or_default(),
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").ok().flatten(),
            cost_cents_actual: r.try_get("cost_cents_actual").ok().flatten(),
        })
        .collect())
}

/// Abort a running workflow. Executor checks this flag on each tick.
#[tauri::command]
pub async fn abort_workflow_run(state: State<'_, AppState>, run_id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE workflow_runs SET status='cancelled', updated_at=? WHERE run_id=? AND status='running'")
        .bind(now_iso()).bind(&run_id)
        .execute(pool).await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Replay a completed workflow run (Phase 11D — Deterministic Replay).
/// Creates a new run from the same compiled skill and records it as a replay
/// of the original. Output hashes can be compared to detect model drift.
#[tauri::command]
pub async fn replay_workflow_run(
    state: State<'_, AppState>,
    app: AppHandle,
    source_run_id: String,
    execution_profile: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Load source run
    let source_row = sqlx::query(
        "SELECT skill_id, compilation_hash, execution_profile FROM workflow_runs WHERE run_id=? AND status='complete'"
    )
    .bind(&source_run_id)
    .fetch_optional(pool).await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("EXC-E-007: source run '{}' not found or not complete", source_run_id))?;

    let skill_id: String = source_row.try_get("skill_id").map_err(|e| e.to_string())?;
    let compilation_hash: String = source_row
        .try_get("compilation_hash")
        .map_err(|e| e.to_string())?;
    let orig_profile: String = source_row
        .try_get("execution_profile")
        .map_err(|e| e.to_string())?;
    let profile = execution_profile.unwrap_or(orig_profile);

    // Load the compiled skill from skill_registry
    let skill_row =
        sqlx::query("SELECT compiled_skill_json, status FROM skill_registry WHERE skill_id=?")
            .bind(&skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error loading skill: {e}"))?
            .ok_or_else(|| format!("EXC-E-001: skill '{}' not found", skill_id))?;

    let status: String = skill_row.try_get("status").map_err(|e| e.to_string())?;
    if status != "registered" {
        return Err(format!(
            "EXC-E-001: skill '{}' is deprecated — cannot replay",
            skill_id
        ));
    }

    let compiled_json: String = skill_row
        .try_get("compiled_skill_json")
        .map_err(|e| e.to_string())?;
    let skill: CompiledSkill = serde_json::from_str(&compiled_json)
        .map_err(|e| format!("EXC-E-001: compiled skill JSON is malformed: {e}"))?;

    let new_run_id = Uuid::new_v4().to_string();
    let now = now_iso();

    // Initialize the replay run row with replay_of_run_id set
    sqlx::query(
        "INSERT INTO workflow_runs
         (run_id, skill_id, triggered_by, status, execution_profile, compilation_hash,
          replay_of_run_id, created_at, updated_at)
         VALUES (?, ?, 'user', 'running', ?, ?, ?, ?, ?)",
    )
    .bind(&new_run_id)
    .bind(&skill_id)
    .bind(&profile)
    .bind(&compilation_hash)
    .bind(&source_run_id)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("EXC-E-002: failed to initialize replay run: {e}"))?;

    seed_step_rows(pool, &new_run_id, &skill).await?;

    let pool_bg = pool.clone();
    tokio::spawn(execute_run(pool_bg, app, new_run_id.clone(), skill));

    Ok(new_run_id)
}

/// Export a completed run as a structured report for audit / download (Phase 11J).
/// Returns JSON containing run metadata, all step records, and intent log entries.
/// The report includes a SHA-256 hash of its own contents for tamper evidence.
#[tauri::command]
pub async fn get_run_report(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    // Load run header
    let run_row = sqlx::query(
        "SELECT run_id, skill_id, status, execution_profile, compilation_hash, governance_hash,
                model_fingerprint_hash, cost_cents_actual, created_at, updated_at, replay_of_run_id
         FROM workflow_runs WHERE run_id=?",
    )
    .bind(&run_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("run '{}' not found", run_id))?;

    // Load steps
    let steps = sqlx::query(
        "SELECT step_id, status, started_at, completed_at, input_hash, output_hash, output_ref,
                from_cache, retry_count, skip_reason, error_json
         FROM workflow_run_steps WHERE run_id=? ORDER BY id ASC",
    )
    .bind(&run_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Load intent log
    let intent_rows = sqlx::query(
        "SELECT step_id, timestamp, status, about_to_do_json, allowed_to_do_json, blocked_reason_json
         FROM intent_log WHERE run_id=? ORDER BY id ASC"
    )
    .bind(&run_id).fetch_all(pool).await.map_err(|e| e.to_string())?;

    let steps_json: Vec<serde_json::Value> = steps
        .iter()
        .map(|r| {
            serde_json::json!({
                "step_id":      r.try_get::<String, _>("step_id").unwrap_or_default(),
                "status":       r.try_get::<String, _>("status").unwrap_or_default(),
                "started_at":   r.try_get::<Option<String>, _>("started_at").ok().flatten(),
                "completed_at": r.try_get::<Option<String>, _>("completed_at").ok().flatten(),
                "input_hash":   r.try_get::<Option<String>, _>("input_hash").ok().flatten(),
                "output_hash":  r.try_get::<Option<String>, _>("output_hash").ok().flatten(),
                "output_ref":   r.try_get::<Option<String>, _>("output_ref").ok().flatten(),
                "from_cache":   r.try_get::<i64, _>("from_cache").unwrap_or(0) != 0,
                "retry_count":  r.try_get::<i64, _>("retry_count").unwrap_or(0),
                "skip_reason":  r.try_get::<Option<String>, _>("skip_reason").ok().flatten(),
                "error":        r.try_get::<Option<String>, _>("error_json").ok().flatten()
                                  .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
            })
        })
        .collect();

    let intent_json: Vec<serde_json::Value> = intent_rows.iter().map(|r| serde_json::json!({
        "step_id":        r.try_get::<String, _>("step_id").unwrap_or_default(),
        "timestamp":      r.try_get::<String, _>("timestamp").unwrap_or_default(),
        "status":         r.try_get::<String, _>("status").unwrap_or_default(),
        "about_to_do":    r.try_get::<String, _>("about_to_do_json").ok()
                           .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
        "allowed_to_do":  r.try_get::<String, _>("allowed_to_do_json").ok()
                           .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
        "blocked_reason": r.try_get::<Option<String>, _>("blocked_reason_json").ok().flatten()
                           .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
    })).collect();

    let report_body = serde_json::json!({
        "report_version": "1.0",
        "run": {
            "run_id":               run_row.try_get::<String, _>("run_id").unwrap_or_default(),
            "skill_id":             run_row.try_get::<String, _>("skill_id").unwrap_or_default(),
            "status":               run_row.try_get::<String, _>("status").unwrap_or_default(),
            "execution_profile":    run_row.try_get::<String, _>("execution_profile").unwrap_or_default(),
            "compilation_hash":     run_row.try_get::<String, _>("compilation_hash").unwrap_or_default(),
            "governance_hash":      run_row.try_get::<Option<String>, _>("governance_hash").ok().flatten(),
            "model_fingerprint":    run_row.try_get::<Option<String>, _>("model_fingerprint_hash").ok().flatten(),
            "cost_cents_actual":    run_row.try_get::<Option<i64>, _>("cost_cents_actual").ok().flatten(),
            "created_at":           run_row.try_get::<String, _>("created_at").unwrap_or_default(),
            "updated_at":           run_row.try_get::<Option<String>, _>("updated_at").ok().flatten(),
            "replay_of_run_id":     run_row.try_get::<Option<String>, _>("replay_of_run_id").ok().flatten(),
        },
        "steps": steps_json,
        "intent_log": intent_json,
        "generated_at": now_iso(),
    });

    // Tamper-evident hash of the report body
    let body_str = serde_json::to_string(&report_body).unwrap_or_default();
    let report_hash = sha256_hex(body_str.as_bytes());

    let mut final_report = report_body;
    final_report["report_hash"] = serde_json::Value::String(report_hash);

    Ok(final_report)
}

/// Get intent log entries for a run (for audit / Transparency Panel).
#[tauri::command]
pub async fn get_intent_log(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, step_id, timestamp, status, about_to_do_json, allowed_to_do_json, blocked_reason_json FROM intent_log WHERE run_id=? ORDER BY id ASC"
    )
    .bind(&run_id)
    .fetch_all(pool).await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            let about: serde_json::Value = r
                .try_get::<String, _>("about_to_do_json")
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let allowed: serde_json::Value = r
                .try_get::<String, _>("allowed_to_do_json")
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let blocked: Option<serde_json::Value> = r
                .try_get::<Option<String>, _>("blocked_reason_json")
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok());
            serde_json::json!({
                "id":             r.try_get::<i64, _>("id").unwrap_or(0),
                "step_id":        r.try_get::<String, _>("step_id").unwrap_or_default(),
                "timestamp":      r.try_get::<String, _>("timestamp").unwrap_or_default(),
                "status":         r.try_get::<String, _>("status").unwrap_or_default(),
                "about_to_do":    about,
                "allowed_to_do":  allowed,
                "blocked_reason": blocked,
            })
        })
        .collect())
}
