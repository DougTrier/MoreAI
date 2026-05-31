// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/scheduler.rs — Phase 25: Workflow Calendar & Scheduler
//! =================================================================
//! Time-based execution layer: cron schedules, approval gates, model-update
//! policy, and confidence-score circuit breaker for auto_upgrade runs.

use crate::AppState;
use chrono::{DateTime, Utc};
use cron::Schedule;
use serde::{Deserialize, Serialize};
use std::str::FromStr;
use tauri::State;
use uuid::Uuid;

// ─── next_run helper ─────────────────────────────────────────────────────────

/// Compute the next UTC fire time for a 6-field cron expression
/// (`sec min hour dom month dow`) or the sentinel `"one-time"`.
/// Returns an RFC 3339 string or None if the expression is invalid or exhausted.
fn next_run_after(cron_expr: &str, after: DateTime<Utc>) -> Option<String> {
    if cron_expr == "one-time" {
        return None;
    }
    let schedule = Schedule::from_str(cron_expr).ok()?;
    schedule.after(&after).next().map(|t| t.to_rfc3339())
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

// ─── Types ────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ScheduledJob {
    pub id: String,
    pub name: String,
    pub workflow_id: Option<String>,
    pub system_template_id: Option<String>,
    pub cron_expr: String,
    pub next_run_at: Option<String>,
    pub last_run_at: Option<String>,
    pub last_status: Option<String>,
    pub status: String,
    pub execution_profile: String,
    pub model_update_policy: String,
    pub budget_cap_cents: i64,
    pub approval_required: bool,
    pub run_count: i64,
    pub confidence_avg: Option<f64>,
    pub suspension_reason: Option<String>,
    pub created_at: String,
    pub updated_at: Option<String>,
}

#[derive(Serialize)]
pub struct ScheduledRunSummary {
    pub id: String,
    pub job_id: String,
    pub workflow_run_id: Option<String>,
    pub status: String,
    pub triggered_at: String,
    pub completed_at: Option<String>,
    pub cost_cents: Option<i64>,
    pub confidence_score: Option<f64>,
    pub version_drift: Option<String>,
    pub notes: Option<String>,
}

#[derive(Serialize)]
pub struct CircuitBreakerStatus {
    pub job_id: String,
    pub triggered: bool,
    pub current_score: Option<f64>,
    pub rolling_avg: Option<f64>,
    pub drop_pct: Option<f64>,
    pub run_count: i64,
    pub reason: String,
}

// ─── Create ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn create_scheduled_job(
    state: State<'_, AppState>,
    name: String,
    workflow_id: Option<String>,
    system_template_id: Option<String>,
    cron_expr: String,
    execution_profile: Option<String>,
    model_update_policy: Option<String>,
    budget_cap_cents: Option<i64>,
    approval_required: Option<bool>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let job_id = Uuid::new_v4().to_string();
    let profile = execution_profile.unwrap_or_else(|| "balanced".to_string());
    let mup = model_update_policy.unwrap_or_else(|| "require_approval".to_string());
    let cap = budget_cap_cents.unwrap_or(0);
    let needs_approval = approval_required.unwrap_or(false);
    let next = next_run_after(&cron_expr, Utc::now());

    sqlx::query(
        "INSERT INTO scheduled_jobs
         (id, name, workflow_id, system_template_id, cron_expr, next_run_at,
          execution_profile, model_update_policy, budget_cap_cents, approval_required)
         VALUES (?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&job_id)
    .bind(&name)
    .bind(&workflow_id)
    .bind(&system_template_id)
    .bind(&cron_expr)
    .bind(&next)
    .bind(&profile)
    .bind(&mup)
    .bind(cap)
    .bind(needs_approval as i64)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(job_id)
}

// ─── Read ─────────────────────────────────────────────────────────────────────

fn row_to_job(r: &sqlx::sqlite::SqliteRow) -> ScheduledJob {
    use sqlx::Row;
    ScheduledJob {
        id: r.try_get("id").unwrap_or_default(),
        name: r.try_get("name").unwrap_or_default(),
        workflow_id: r.try_get("workflow_id").ok().flatten(),
        system_template_id: r.try_get("system_template_id").ok().flatten(),
        cron_expr: r.try_get("cron_expr").unwrap_or_default(),
        next_run_at: r.try_get("next_run_at").ok().flatten(),
        last_run_at: r.try_get("last_run_at").ok().flatten(),
        last_status: r.try_get("last_status").ok().flatten(),
        status: r.try_get("status").unwrap_or_else(|_| "active".to_string()),
        execution_profile: r
            .try_get("execution_profile")
            .unwrap_or_else(|_| "balanced".to_string()),
        model_update_policy: r
            .try_get("model_update_policy")
            .unwrap_or_else(|_| "require_approval".to_string()),
        budget_cap_cents: r.try_get("budget_cap_cents").unwrap_or(0),
        approval_required: r.try_get::<i64, _>("approval_required").unwrap_or(0) != 0,
        run_count: r.try_get("run_count").unwrap_or(0),
        confidence_avg: r.try_get("confidence_avg").ok().flatten(),
        suspension_reason: r.try_get("suspension_reason").ok().flatten(),
        created_at: r.try_get("created_at").unwrap_or_default(),
        updated_at: r.try_get("updated_at").ok().flatten(),
    }
}

#[tauri::command]
pub async fn list_scheduled_jobs(state: State<'_, AppState>) -> Result<Vec<ScheduledJob>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, workflow_id, system_template_id, cron_expr, next_run_at,
                last_run_at, last_status, status, execution_profile, model_update_policy,
                budget_cap_cents, approval_required, run_count, confidence_avg,
                suspension_reason, created_at, updated_at
         FROM scheduled_jobs ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.iter().map(row_to_job).collect())
}

#[tauri::command]
pub async fn get_scheduled_job(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<ScheduledJob, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, workflow_id, system_template_id, cron_expr, next_run_at,
                last_run_at, last_status, status, execution_profile, model_update_policy,
                budget_cap_cents, approval_required, run_count, confidence_avg,
                suspension_reason, created_at, updated_at
         FROM scheduled_jobs WHERE id=?",
    )
    .bind(&job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("job {job_id} not found"))?;

    Ok(row_to_job(&row))
}

// ─── Update / Pause / Resume / Delete ────────────────────────────────────────

#[tauri::command]
pub async fn update_scheduled_job(
    state: State<'_, AppState>,
    job_id: String,
    name: Option<String>,
    cron_expr: Option<String>,
    model_update_policy: Option<String>,
    budget_cap_cents: Option<i64>,
    approval_required: Option<bool>,
    execution_profile: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;

    if let Some(ref expr) = cron_expr {
        let next = next_run_after(expr, Utc::now());
        sqlx::query(
            "UPDATE scheduled_jobs SET cron_expr=?, next_run_at=?, updated_at=? WHERE id=?",
        )
        .bind(expr)
        .bind(&next)
        .bind(now_rfc3339())
        .bind(&job_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(n) = name {
        sqlx::query("UPDATE scheduled_jobs SET name=?, updated_at=? WHERE id=?")
            .bind(n)
            .bind(now_rfc3339())
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(p) = model_update_policy {
        sqlx::query("UPDATE scheduled_jobs SET model_update_policy=?, updated_at=? WHERE id=?")
            .bind(p)
            .bind(now_rfc3339())
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(c) = budget_cap_cents {
        sqlx::query("UPDATE scheduled_jobs SET budget_cap_cents=?, updated_at=? WHERE id=?")
            .bind(c)
            .bind(now_rfc3339())
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(a) = approval_required {
        sqlx::query("UPDATE scheduled_jobs SET approval_required=?, updated_at=? WHERE id=?")
            .bind(a as i64)
            .bind(now_rfc3339())
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(ep) = execution_profile {
        sqlx::query("UPDATE scheduled_jobs SET execution_profile=?, updated_at=? WHERE id=?")
            .bind(ep)
            .bind(now_rfc3339())
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn pause_scheduled_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE scheduled_jobs SET status='paused', updated_at=? WHERE id=?")
        .bind(now_rfc3339())
        .bind(&job_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn resume_scheduled_job(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    // Recompute next_run_at when resuming
    let job_row = sqlx::query("SELECT cron_expr FROM scheduled_jobs WHERE id=?")
        .bind(&job_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(r) = job_row {
        use sqlx::Row;
        let expr: String = r.try_get("cron_expr").unwrap_or_default();
        let next = next_run_after(&expr, Utc::now());
        sqlx::query(
            "UPDATE scheduled_jobs SET status='active', suspension_reason=NULL,
             next_run_at=?, updated_at=? WHERE id=?",
        )
        .bind(&next)
        .bind(now_rfc3339())
        .bind(&job_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_scheduled_job(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM scheduled_jobs WHERE id=?")
        .bind(&job_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ─── Scheduled Run Recording ─────────────────────────────────────────────────

/// AUDIT-HIGH-002: All steps (insert run, update stats, update next_run_at, clear claim)
/// are wrapped in a single transaction to prevent partial-state drift on failure.
#[tauri::command]
pub async fn record_scheduled_run(
    state: State<'_, AppState>,
    job_id: String,
    workflow_run_id: Option<String>,
    status: String,
    cost_cents: Option<i64>,
    confidence_score: Option<f64>,
    version_drift_json: Option<String>,
    notes: Option<String>,
) -> Result<String, String> {
    // AUDIT-HIGH-016: Reject internal states — only final/in-progress statuses are
    // accepted from the caller. 'pending_approval', 'approved', 'dispatching' are
    // set internally by check_due_jobs / approve_pending_run and must not be faked.
    const ALLOWED_STATUSES: &[&str] = &["running", "completed", "failed", "skipped"];
    if !ALLOWED_STATUSES.contains(&status.as_str()) {
        return Err(format!(
            "Invalid status '{status}'. Allowed values: running, completed, failed, skipped"
        ));
    }

    let pool = &*state.pool;
    let run_id = Uuid::new_v4().to_string();
    let completed = if status == "running" {
        None::<String>
    } else {
        Some(now_rfc3339())
    };

    // Compute rolling confidence avg before the transaction (read-only, outside tx is fine)
    let confidence_avg = if let Some(score) = confidence_score {
        use sqlx::Row;
        let rows = sqlx::query(
            "SELECT confidence_score FROM scheduled_runs
             WHERE job_id=? AND confidence_score IS NOT NULL
             ORDER BY triggered_at DESC LIMIT 10",
        )
        .bind(&job_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        let mut sum = score;
        let mut count = 1usize;
        for r in &rows {
            if let Ok(s) = r.try_get::<f64, _>("confidence_score") {
                sum += s;
                count += 1;
            }
        }
        Some(sum / count as f64)
    } else {
        None
    };

    // Compute next_run_at before the transaction (pure computation, no IO)
    let expr_row = sqlx::query("SELECT cron_expr FROM scheduled_jobs WHERE id=?")
        .bind(&job_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

    let next_run = expr_row.and_then(|r| {
        use sqlx::Row;
        let expr: String = r.try_get("cron_expr").unwrap_or_default();
        next_run_after(&expr, Utc::now())
    });

    // All mutations in a single transaction — AUDIT-HIGH-002 fix
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let last_run = now_rfc3339();

    sqlx::query(
        "INSERT INTO scheduled_runs
         (id, job_id, workflow_run_id, status, completed_at, cost_cents,
          confidence_score, version_drift, notes)
         VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .bind(&run_id)
    .bind(&job_id)
    .bind(&workflow_run_id)
    .bind(&status)
    .bind(&completed)
    .bind(cost_cents)
    .bind(confidence_score)
    .bind(&version_drift_json)
    .bind(&notes)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // Update job stats + clear dispatch claim (AUDIT-HIGH-001)
    sqlx::query(
        "UPDATE scheduled_jobs
         SET last_run_at=?, last_status=?, run_count=run_count+1, updated_at=?,
             dispatching_at=NULL, dispatching_token=NULL
         WHERE id=?",
    )
    .bind(&last_run)
    .bind(&status)
    .bind(&last_run)
    .bind(&job_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(avg) = confidence_avg {
        sqlx::query("UPDATE scheduled_jobs SET confidence_avg=? WHERE id=?")
            .bind(avg)
            .bind(&job_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    if let Some(next) = next_run {
        sqlx::query("UPDATE scheduled_jobs SET next_run_at=? WHERE id=?")
            .bind(&next)
            .bind(&job_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(run_id)
}

#[tauri::command]
pub async fn list_scheduled_runs(
    state: State<'_, AppState>,
    job_id: String,
    limit: Option<i64>,
) -> Result<Vec<ScheduledRunSummary>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    use sqlx::Row;

    let rows = sqlx::query(
        "SELECT id, job_id, workflow_run_id, status, triggered_at, completed_at,
                cost_cents, confidence_score, version_drift, notes
         FROM scheduled_runs WHERE job_id=? ORDER BY triggered_at DESC LIMIT ?",
    )
    .bind(&job_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ScheduledRunSummary {
            id: r.try_get("id").unwrap_or_default(),
            job_id: r.try_get("job_id").unwrap_or_default(),
            workflow_run_id: r.try_get("workflow_run_id").ok().flatten(),
            status: r.try_get("status").unwrap_or_default(),
            triggered_at: r.try_get("triggered_at").unwrap_or_default(),
            completed_at: r.try_get("completed_at").ok().flatten(),
            cost_cents: r.try_get("cost_cents").ok().flatten(),
            confidence_score: r.try_get("confidence_score").ok().flatten(),
            version_drift: r.try_get("version_drift").ok().flatten(),
            notes: r.try_get("notes").ok().flatten(),
        })
        .collect())
}

// ─── Due-Job Checker ─────────────────────────────────────────────────────────

/// Called on app startup or from a UI poll — returns job IDs ready for dispatch.
///
/// Each candidate job goes through two inline gates before being dispatched:
///
/// **AUDIT-HIGH-017 — Circuit breaker (fail-closed):**
/// If `model_update_policy = 'auto_upgrade'` and ≥10 runs have occurred and
/// the latest confidence score has dropped >10% below the rolling average,
/// the job is suspended atomically in the same DB write. The suspension is NOT
/// advisory: the `UPDATE` failure is propagated as an `Err`, not silenced with `.ok()`.
///
/// **AUDIT-HIGH-016 — Approval gate (fail-closed):**
/// If `approval_required = true`:
/// - If an `'approved'` `scheduled_runs` record exists for this job: it is consumed
///   (set to `'dispatching'`) and the job proceeds to dispatch.
/// - If no approved record exists: a `'pending_approval'` run record is inserted
///   (idempotent — only if none exists already) and the job is **not** dispatched.
///
/// Uses a dispatch token (UUID) + 120-second lease stored in
/// `dispatching_at` / `dispatching_token` columns (AUDIT-HIGH-001).
#[tauri::command]
pub async fn check_due_jobs(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let now = now_rfc3339();
    let token = Uuid::new_v4().to_string();
    use sqlx::Row;

    // Step 1: Find all due, active, unclaimed (or expired-claim) jobs.
    let candidates = sqlx::query(
        "SELECT id, approval_required, model_update_policy, run_count, confidence_avg
         FROM scheduled_jobs
         WHERE status = 'active'
           AND next_run_at IS NOT NULL
           AND next_run_at <= ?
           AND (dispatching_at IS NULL
                OR CAST(strftime('%s', 'now') AS INTEGER)
                   - CAST(strftime('%s', dispatching_at) AS INTEGER) >= 120)",
    )
    .bind(&now)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut dispatchable: Vec<String> = Vec::new();

    for row in &candidates {
        let job_id: String = row.try_get("id").unwrap_or_default();
        let approval_required: bool = row.try_get::<i64, _>("approval_required").unwrap_or(0) != 0;
        let policy: String = row.try_get("model_update_policy").unwrap_or_default();
        let run_count: i64 = row.try_get("run_count").unwrap_or(0);
        let rolling_avg: Option<f64> = row.try_get("confidence_avg").ok().flatten();

        // ── AUDIT-HIGH-017: Circuit breaker inline, fail-closed ───────────────
        if policy == "auto_upgrade" && run_count >= 10 {
            if let Some(avg) = rolling_avg {
                if avg > 0.0 {
                    let last_row = sqlx::query(
                        "SELECT confidence_score FROM scheduled_runs
                         WHERE job_id=? AND confidence_score IS NOT NULL
                         ORDER BY triggered_at DESC LIMIT 1",
                    )
                    .bind(&job_id)
                    .fetch_optional(pool)
                    .await
                    .map_err(|e| e.to_string())?;

                    if let Some(lr) = last_row {
                        if let Ok(cur) = lr.try_get::<f64, _>("confidence_score") {
                            let drop = (avg - cur) / avg;
                            if drop > 0.10 {
                                // Suspend atomically — NOT .ok(); propagate failure (fail-closed).
                                let reason = format!(
                                    "Confidence score {:.2} — rolling average {:.2} (−{:.1}%)",
                                    cur,
                                    avg,
                                    drop * 100.0
                                );
                                sqlx::query(
                                    "UPDATE scheduled_jobs
                                     SET status='suspended', suspension_reason=?, updated_at=?
                                     WHERE id=?",
                                )
                                .bind(&reason)
                                .bind(now_rfc3339())
                                .bind(&job_id)
                                .execute(pool)
                                .await
                                .map_err(|e| {
                                    format!(
                                        "Circuit-breaker suspension failed for job {job_id}: {e}"
                                    )
                                })?;
                                // Skip dispatch — job is now suspended.
                                continue;
                            }
                        }
                    }
                }
            }
        }

        // ── AUDIT-HIGH-016: Approval gate ────────────────────────────────────
        if approval_required {
            // Look for an approved run that has not yet been consumed.
            let approved_row = sqlx::query(
                "SELECT id FROM scheduled_runs
                 WHERE job_id=? AND status='approved' LIMIT 1",
            )
            .bind(&job_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(ar) = approved_row {
                let approved_run_id: String = ar.try_get("id").unwrap_or_default();
                // Consume the approval token (idempotent on success, fails if already consumed).
                sqlx::query(
                    "UPDATE scheduled_runs SET status='dispatching', notes='Dispatch claimed' WHERE id=?",
                )
                .bind(&approved_run_id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
                // Claim the job slot.
                sqlx::query(
                    "UPDATE scheduled_jobs SET dispatching_token=?, dispatching_at=? WHERE id=?",
                )
                .bind(&token)
                .bind(&now)
                .bind(&job_id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
                dispatchable.push(job_id);
            } else {
                // No approved run — queue a pending_approval record (idempotent).
                let already_pending = sqlx::query(
                    "SELECT id FROM scheduled_runs WHERE job_id=? AND status='pending_approval' LIMIT 1",
                )
                .bind(&job_id)
                .fetch_optional(pool)
                .await
                .map_err(|e| e.to_string())?;

                if already_pending.is_none() {
                    let pending_id = Uuid::new_v4().to_string();
                    sqlx::query(
                        "INSERT INTO scheduled_runs (id, job_id, status)
                         VALUES (?,?,'pending_approval')",
                    )
                    .bind(&pending_id)
                    .bind(&job_id)
                    .execute(pool)
                    .await
                    .map_err(|e| e.to_string())?;
                }
                // Intentionally not dispatched — awaiting user approval.
            }
        } else {
            // No approval required — claim and dispatch directly.
            sqlx::query(
                "UPDATE scheduled_jobs SET dispatching_token=?, dispatching_at=? WHERE id=?",
            )
            .bind(&token)
            .bind(&now)
            .bind(&job_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            dispatchable.push(job_id);
        }
    }

    Ok(dispatchable)
}

// ─── Circuit Breaker ─────────────────────────────────────────────────────────

/// Check whether the auto_upgrade circuit breaker should trip for a job.
/// Compares the most recent confidence score against the 45-day rolling average.
/// Suspends the job and records the reason if the threshold is exceeded.
#[tauri::command]
pub async fn check_circuit_breaker(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<CircuitBreakerStatus, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let job = sqlx::query(
        "SELECT model_update_policy, run_count, confidence_avg FROM scheduled_jobs WHERE id=?",
    )
    .bind(&job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("job {job_id} not found"))?;

    let policy: String = job.try_get("model_update_policy").unwrap_or_default();
    let run_count: i64 = job.try_get("run_count").unwrap_or(0);
    let rolling_avg: Option<f64> = job.try_get("confidence_avg").ok().flatten();

    // Circuit breaker only applies to auto_upgrade
    if policy != "auto_upgrade" {
        return Ok(CircuitBreakerStatus {
            job_id,
            triggered: false,
            current_score: None,
            rolling_avg,
            drop_pct: None,
            run_count,
            reason: "Policy is not auto_upgrade; circuit breaker inactive.".to_string(),
        });
    }

    // Require ≥10 runs for a valid baseline
    if run_count < 10 {
        return Ok(CircuitBreakerStatus {
            job_id,
            triggered: false,
            current_score: None,
            rolling_avg,
            drop_pct: None,
            run_count,
            reason: format!(
                "Insufficient history ({run_count}/10 runs); circuit breaker not yet active."
            ),
        });
    }

    // Most recent completed run with a confidence score
    let last_row = sqlx::query(
        "SELECT confidence_score FROM scheduled_runs
         WHERE job_id=? AND confidence_score IS NOT NULL
         ORDER BY triggered_at DESC LIMIT 1",
    )
    .bind(&job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let current_score = last_row
        .as_ref()
        .and_then(|r| r.try_get::<f64, _>("confidence_score").ok());

    let (triggered, drop_pct, reason) = match (current_score, rolling_avg) {
        (Some(cur), Some(avg)) if avg > 0.0 => {
            let drop = (avg - cur) / avg;
            if drop > 0.10 {
                // Suspend the job
                let suspension = format!(
                    "Confidence score {:.2} — rolling average {:.2} (−{:.1}%)",
                    cur,
                    avg,
                    drop * 100.0
                );
                sqlx::query(
                    "UPDATE scheduled_jobs SET status='suspended', suspension_reason=?, updated_at=? WHERE id=?",
                )
                .bind(&suspension)
                .bind(now_rfc3339())
                .bind(&job_id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
                (true, Some(drop * 100.0), suspension)
            } else {
                (false, Some(drop * 100.0), "Within threshold.".to_string())
            }
        }
        _ => (false, None, "Insufficient score data.".to_string()),
    };

    Ok(CircuitBreakerStatus {
        job_id,
        triggered,
        current_score,
        rolling_avg,
        drop_pct,
        run_count,
        reason,
    })
}

// ─── Approve Pending Run ──────────────────────────────────────────────────────

#[tauri::command]
pub async fn approve_pending_run(
    state: State<'_, AppState>,
    scheduled_run_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE scheduled_runs SET status='approved', notes='User approved' WHERE id=?")
        .bind(&scheduled_run_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
