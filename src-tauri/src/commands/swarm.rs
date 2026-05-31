// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/swarm.rs — Phase 23 Model Swarm Execution
//! ====================================================
//! State management for swarm runs. The frontend drives all model calls
//! (issue_antigravity_challenge → execute_prompt → stream:done listeners);
//! this module handles run/branch persistence, audit trail, and result storage.
//!
//! A swarm can have 2–20+ parallel branches. Each branch is independent.
//! After all branches complete, a Conductor model merges the outputs.
//! A Verifier model (separate from Conductor) validates the merged result.
//! The Conductor never verifies its own merge.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::Emitter;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SwarmRunSummary {
    pub id: String,
    pub goal: String,
    pub status: String,
    pub branch_count: i64,
    pub conductor_model_id: Option<String>,
    pub quality_score: Option<f64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize)]
pub struct SwarmRunDetail {
    pub id: String,
    pub goal: String,
    pub status: String,
    pub plan_json: Option<String>,
    pub conductor_model_id: Option<String>,
    pub verifier_model_id: Option<String>,
    pub merged_output: Option<String>,
    pub quality_score: Option<f64>,
    pub created_at: String,
    pub branches: Vec<SwarmBranchRow>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SwarmBranchRow {
    pub id: String,
    pub run_id: String,
    pub role: String,
    pub task: String,
    pub model_id: Option<String>,
    pub model_name: Option<String>,
    pub assignment_mode: String,
    pub status: String,
    pub output: Option<String>,
    pub latency_ms: Option<i64>,
}

#[derive(Deserialize)]
pub struct BranchSpec {
    pub id: String,
    pub role: String,
    pub task: String,
    pub model_id: Option<String>,
    pub model_name: Option<String>,
}

// ── Commands ───────────────────────────────────────────────────────────────────

/// Create a new swarm run with all branches pre-registered.
/// Returns the run_id. Frontend then dispatches model calls per branch.
#[tauri::command]
pub async fn start_swarm_run(
    state: tauri::State<'_, AppState>,
    goal: String,
    plan_json: String,
    branches: Vec<BranchSpec>,
    conductor_model_id: Option<String>,
    verifier_model_id: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query(
        "INSERT INTO swarm_runs (id, goal, status, plan_json, conductor_model_id, verifier_model_id, created_at, updated_at)
         VALUES (?, ?, 'running', ?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&goal).bind(&plan_json)
    .bind(&conductor_model_id).bind(&verifier_model_id)
    .bind(&now).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    for branch in &branches {
        let bid = uuid::Uuid::new_v4().to_string();
        let mode = if branch.model_id.is_some() {
            "pinned"
        } else {
            "smart"
        };
        sqlx::query(
            "INSERT INTO swarm_branches
             (id, run_id, role, task, model_id, model_name, assignment_mode, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)"
        )
        .bind(&bid).bind(&id).bind(&branch.role).bind(&branch.task)
        .bind(&branch.model_id).bind(&branch.model_name)
        .bind(mode).bind(&now).bind(&now)
        .execute(pool).await.map_err(|e| e.to_string())?;
    }

    Ok(id)
}

/// Record the output of a single branch after its model call completes.
#[tauri::command]
pub async fn record_branch_output(
    state: tauri::State<'_, AppState>,
    run_id: String,
    branch_role: String,
    output: String,
    latency_ms: i64,
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "UPDATE swarm_branches
         SET status = 'complete', output = ?, latency_ms = ?, updated_at = ?
         WHERE run_id = ? AND role = ? AND status = 'pending'",
    )
    .bind(&output)
    .bind(latency_ms)
    .bind(&now)
    .bind(&run_id)
    .bind(&branch_role)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    // --- Task 1: Trace Writer ---
    if let Ok(Some(row)) = sqlx::query!(
        "SELECT id, model_id FROM swarm_branches WHERE run_id = ? AND role = ?",
        run_id,
        branch_role
    )
    .fetch_optional(&*state.pool)
    .await
    {
        let trace = crate::commands::trace_writer::SwarmTrace {
            id: uuid::Uuid::new_v4().to_string(),
            swarm_id: run_id.clone(),
            branch_id: row.id.unwrap_or_default(),
            model_id: row.model_id.unwrap_or_default(),
            latency_ms,
            tokens_in: 0,
            tokens_out: output.len() as i64 / 4,
            confidence_score: None,
            branch_convergence: false,
            status: "complete".to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        let _ = crate::commands::trace_writer::write_swarm_trace(&*state.pool, trace).await;
    }

    Ok(())
}

/// Mark branch as failed.
#[tauri::command]
pub async fn mark_branch_failed(
    state: tauri::State<'_, AppState>,
    run_id: String,
    branch_role: String,
    error: String,
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "UPDATE swarm_branches SET status = 'failed', output = ?, updated_at = ?
         WHERE run_id = ? AND role = ?",
    )
    .bind(&error)
    .bind(&now)
    .bind(&run_id)
    .bind(&branch_role)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Store final merged output and mark run complete.
#[tauri::command]
pub async fn complete_swarm_run(
    state: tauri::State<'_, AppState>,
    run_id: String,
    merged_output: String,
    quality_score: Option<f64>,
    status: String, // "complete" | "aborted"
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "UPDATE swarm_runs
         SET status = ?, merged_output = ?, quality_score = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&status)
    .bind(&merged_output)
    .bind(quality_score)
    .bind(&now)
    .bind(&run_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Abort an in-progress run.
#[tauri::command]
pub async fn abort_swarm_run(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query("UPDATE swarm_runs SET status = 'aborted', updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&run_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// List recent swarm runs with branch counts.
#[tauri::command]
pub async fn list_swarm_runs(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<SwarmRunSummary>, String> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT r.id, r.goal, r.status, r.conductor_model_id, r.quality_score,
                r.created_at, r.updated_at, COUNT(b.id) as branch_count
         FROM swarm_runs r
         LEFT JOIN swarm_branches b ON b.run_id = r.id
         GROUP BY r.id
         ORDER BY r.created_at DESC
         LIMIT 30",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| SwarmRunSummary {
            id: r.get("id"),
            goal: r.get("goal"),
            status: r.get("status"),
            branch_count: r.get("branch_count"),
            conductor_model_id: r.get("conductor_model_id"),
            quality_score: r.get("quality_score"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

// ── Task 17: Adaptive Swarm Optimization ──────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct ClusterResult {
    pub kept_branches: Vec<String>, // IDs of representative branches to dispatch
    pub eliminated_branches: Vec<String>,
    pub duplicate_count: usize,
}

#[derive(Serialize, Deserialize)]
pub struct ConvergenceCheck {
    pub converged: bool,
    pub agreement_score: f64,
    pub completed_count: usize,
    pub total_count: usize,
    pub cancellable_branch_ids: Vec<String>,
}

/// Jaccard word-overlap similarity as a proxy for semantic similarity.
fn jaccard_similarity(a: &str, b: &str) -> f64 {
    let set_a: std::collections::HashSet<&str> = a.split_whitespace().collect();
    let set_b: std::collections::HashSet<&str> = b.split_whitespace().collect();
    let intersection = set_a.intersection(&set_b).count();
    let union = set_a.union(&set_b).count();
    if union == 0 {
        return 1.0;
    }
    intersection as f64 / union as f64
}

/// Clusters branches before dispatch; eliminates semantic duplicates.
/// Returns the representative subset to actually run.
#[tauri::command]
pub async fn cluster_swarm_branches(
    run_id: String,
    convergence_threshold: Option<f64>,
    state: tauri::State<'_, AppState>,
) -> Result<ClusterResult, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let sim_threshold = convergence_threshold.unwrap_or(0.88);

    let branches = sqlx::query(
        "SELECT id, task, model_id FROM swarm_branches WHERE run_id = ? AND status = 'pending'",
    )
    .bind(&run_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut kept: Vec<(String, String, Option<String>)> = Vec::new(); // (id, task, model_id)
    let mut eliminated: Vec<String> = Vec::new();

    for branch in &branches {
        let bid: String = branch.get("id");
        let task: String = branch.get("task");
        let mid: Option<String> = branch.get("model_id");

        // Exact duplicate: same model_id + very high task similarity
        let is_duplicate = kept.iter().any(|(_, ktask, kmid)| {
            let same_model = kmid == &mid;
            let sim = jaccard_similarity(&task, ktask);
            same_model && sim >= sim_threshold
        });

        if is_duplicate {
            eliminated.push(bid.clone());
            // Cancel the branch in DB
            let now = chrono::Utc::now()
                .format("%Y-%m-%dT%H:%M:%S%.3fZ")
                .to_string();
            let _ = sqlx::query(
                "UPDATE swarm_branches SET status = 'cancelled', output = 'eliminated:duplicate', updated_at = ? WHERE id = ?"
            )
            .bind(&now).bind(&bid)
            .execute(pool).await;
        } else {
            kept.push((bid, task, mid));
        }
    }

    let duplicate_count = eliminated.len();
    Ok(ClusterResult {
        kept_branches: kept.into_iter().map(|(id, _, _)| id).collect(),
        eliminated_branches: eliminated,
        duplicate_count,
    })
}

/// Checks whether completed branches have converged above threshold.
/// Cancels remaining pending branches if converged.
#[tauri::command]
pub async fn check_swarm_convergence(
    run_id: String,
    threshold: Option<f64>,
    min_branches: Option<usize>,
    app_handle: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<ConvergenceCheck, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let threshold = threshold.unwrap_or(0.85);
    let min_required = min_branches.unwrap_or(2);

    let branches = sqlx::query("SELECT id, status, output FROM swarm_branches WHERE run_id = ?")
        .bind(&run_id)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let completed: Vec<(String, String)> = branches
        .iter()
        .filter(|b| b.get::<String, _>("status") == "complete")
        .filter_map(|b| {
            let output: Option<String> = b.get("output");
            output.map(|o| (b.get::<String, _>("id"), o))
        })
        .collect();

    let pending_ids: Vec<String> = branches
        .iter()
        .filter(|b| b.get::<String, _>("status") == "pending")
        .map(|b| b.get("id"))
        .collect();

    let total = branches.len();
    let completed_count = completed.len();

    if completed_count < min_required {
        return Ok(ConvergenceCheck {
            converged: false,
            agreement_score: 0.0,
            completed_count,
            total_count: total,
            cancellable_branch_ids: Vec::new(),
        });
    }

    // Compute pairwise similarity among completed outputs
    let mut sim_sum = 0.0;
    let mut pair_count = 0;
    for i in 0..completed.len() {
        for j in (i + 1)..completed.len() {
            sim_sum += jaccard_similarity(&completed[i].1, &completed[j].1);
            pair_count += 1;
        }
    }
    let agreement_score = if pair_count > 0 {
        sim_sum / pair_count as f64
    } else {
        0.0
    };

    let converged = agreement_score >= threshold && completed_count >= min_required;

    if converged && !pending_ids.is_empty() {
        // Cancel remaining pending branches
        let now = chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string();
        for pid in &pending_ids {
            let _ = sqlx::query(
                "UPDATE swarm_branches SET status = 'cancelled', output = 'early_convergence', updated_at = ? WHERE id = ?"
            )
            .bind(&now).bind(pid)
            .execute(pool).await;
        }
        // Emit convergence event
        let _ = app_handle.emit(
            "swarm:converged_early",
            serde_json::json!({
                "run_id": run_id,
                "agreement_score": agreement_score,
                "branches_cancelled": pending_ids.len()
            }),
        );
    }

    Ok(ConvergenceCheck {
        converged,
        agreement_score,
        completed_count,
        total_count: total,
        cancellable_branch_ids: if converged { pending_ids } else { Vec::new() },
    })
}

/// Reroutes a low-confidence branch to the next-best model.
/// Records the rerouting event and updates the branch model assignment.
#[tauri::command]
pub async fn reroute_low_confidence_branch(
    branch_id: String,
    confidence_score: f64,
    next_model_id: String,
    confidence_threshold: Option<f64>,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let threshold = confidence_threshold.unwrap_or(0.5);
    if confidence_score >= threshold {
        return Ok(false); // No rerouting needed
    }

    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "UPDATE swarm_branches SET model_id = ?, status = 'pending',
         output = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(&next_model_id)
    .bind(&now)
    .bind(&branch_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(true)
}

/// Records per-model branch performance across swarms.
/// Flags persistently underperforming models in model_performance_profiles.
#[tauri::command]
pub async fn record_swarm_branch_performance(
    model_id: String,
    output_accepted: bool,
    latency_ms: i64,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Count recent underperformance: if model has ≥5 rejected branches → reduce acceptance_rate
    let recent_failures = sqlx::query(
        r#"SELECT COUNT(*) as cnt FROM swarm_branches
           WHERE model_id = ? AND status = 'complete'
           AND output LIKE '%low_confidence%'
           AND updated_at >= datetime('now', '-7 days')"#,
    )
    .bind(&model_id)
    .fetch_one(pool)
    .await;

    let failure_count: i64 = recent_failures
        .ok()
        .and_then(|r| {
            use sqlx::Row;
            r.try_get("cnt").ok()
        })
        .unwrap_or(0);

    let acceptance = if output_accepted { 1.0_f64 } else { 0.0_f64 };
    let lat = latency_ms as f64;

    // Upsert: update running stats in model_performance_profiles
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        r#"INSERT INTO model_performance_profiles
           (model_id, latency_avg_ms, latency_p95_ms, acceptance_rate, sample_count, last_updated_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(model_id) DO UPDATE SET
             latency_avg_ms = (latency_avg_ms * sample_count + excluded.latency_avg_ms) / (sample_count + 1),
             acceptance_rate = (acceptance_rate * sample_count + excluded.acceptance_rate) / (sample_count + 1),
             sample_count = sample_count + 1,
             last_updated_at = excluded.last_updated_at"#,
    )
    .bind(&model_id)
    .bind(lat)
    .bind(lat * 1.5) // p95 approximation
    .bind(acceptance)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Flag if ≥5 recent failures
    if failure_count >= 5 {
        let flagged_json = serde_json::json!(["consistent_swarm_underperformance"]).to_string();
        let _ = sqlx::query(
            "UPDATE model_performance_profiles SET failure_patterns = ? WHERE model_id = ?",
        )
        .bind(&flagged_json)
        .bind(&model_id)
        .execute(pool)
        .await;
    }

    Ok(())
}

/// Get full detail for a run including all branch records.
#[tauri::command]
pub async fn get_swarm_run(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<SwarmRunDetail, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    let r = sqlx::query(
        "SELECT id, goal, status, plan_json, conductor_model_id, verifier_model_id,
                merged_output, quality_score, created_at
         FROM swarm_runs WHERE id = ?",
    )
    .bind(&run_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let branches = sqlx::query(
        "SELECT id, run_id, role, task, model_id, model_name, assignment_mode, status, output, latency_ms
         FROM swarm_branches WHERE run_id = ? ORDER BY rowid ASC"
    )
    .bind(&run_id)
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(SwarmRunDetail {
        id: r.get("id"),
        goal: r.get("goal"),
        status: r.get("status"),
        plan_json: r.get("plan_json"),
        conductor_model_id: r.get("conductor_model_id"),
        verifier_model_id: r.get("verifier_model_id"),
        merged_output: r.get("merged_output"),
        quality_score: r.get("quality_score"),
        created_at: r.get("created_at"),
        branches: branches
            .iter()
            .map(|b| SwarmBranchRow {
                id: b.get("id"),
                run_id: b.get("run_id"),
                role: b.get("role"),
                task: b.get("task"),
                model_id: b.get("model_id"),
                model_name: b.get("model_name"),
                assignment_mode: b.get("assignment_mode"),
                status: b.get("status"),
                output: b.get("output"),
                latency_ms: b.get("latency_ms"),
            })
            .collect(),
    })
}
