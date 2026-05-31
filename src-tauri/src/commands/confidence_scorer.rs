// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! commands/confidence_scorer.rs — Phase 6 Task 6: Trace Confidence Scoring & Decay
//! ====================================================================================
//! Differentiates between stable/reliable traces and fragile/noisy ones in the KG.
//! Implements three mechanisms:
//!   1. Replay Propagation — replay success boosts confidence; failure decays it.
//!   2. Downstream Failure Decay — if a dependent trace fails, cascade confidence penalty.
//!   3. Time Decay — traces slowly lose confidence unless recently reinforced.
//!
//! KG recall is weighted by `confidence_score` so high-variance traces are
//! deprioritized during context injection and routing decisions.
//! AI-17 compliance: confidence scores must be replay-validated, not self-reported.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConfidenceEvent {
    pub id: String,
    pub trace_id: String,
    pub event_type: String,
    pub delta: f64,
    pub before_score: f64,
    pub after_score: f64,
    pub reason: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DecaySweepResult {
    pub traces_processed: usize,
    pub decayed: usize,
    pub total_delta: f64,
    pub timestamp: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConfidenceSummary {
    pub trace_id: String,
    pub current_score: f64,
    pub replay_verifications: i64,
    pub replay_passes: i64,
    pub replay_pass_rate: f64,
    pub last_update: Option<String>,
    pub age_days: f64,
}

const MIN_CONFIDENCE: f64 = 0.05;
const MAX_CONFIDENCE: f64 = 1.0;
const REPLAY_BOOST: f64 = 0.08;
const REPLAY_PENALTY: f64 = 0.15;
const DOWNSTREAM_PENALTY: f64 = 0.10;
const DAILY_DECAY_RATE: f64 = 0.02;

/// Clamp confidence to valid range.
fn clamp_conf(v: f64) -> f64 {
    v.clamp(MIN_CONFIDENCE, MAX_CONFIDENCE)
}

/// Apply a confidence delta to a trace and log the event.
async fn apply_confidence_delta(
    pool: &sqlx::SqlitePool,
    trace_id: &str,
    delta: f64,
    event_type: &str,
    reason: &str,
    now: &str,
) -> Result<f64, String> {
    let current: f64 = sqlx::query_scalar(
        "SELECT COALESCE(confidence_score, 1.0) FROM execution_traces WHERE id=?",
    )
    .bind(trace_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .unwrap_or(1.0);

    let new_score = clamp_conf(current + delta);

    sqlx::query(
        "UPDATE execution_traces SET confidence_score=?, last_confidence_update=? WHERE id=?",
    )
    .bind(new_score)
    .bind(now)
    .bind(trace_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Log the event for auditability.
    let event_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"INSERT INTO confidence_events
           (id, trace_id, event_type, delta, before_score, after_score, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
    )
    .bind(&event_id)
    .bind(trace_id)
    .bind(event_type)
    .bind(delta)
    .bind(current)
    .bind(new_score)
    .bind(reason)
    .bind(now)
    .execute(pool)
    .await
    .ok();

    Ok(new_score)
}

/// Task 6.2: Propagate replay verification result into trace confidence.
/// Called after replay engine finishes a scenario — links replay results to source traces.
#[tauri::command]
pub async fn propagate_replay_confidence(
    state: State<'_, AppState>,
    source_run_id: String,
    is_deterministic: bool,
    variance_score: f64,
) -> Result<f64, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    // Update replay verification counters.
    sqlx::query(
        r#"UPDATE execution_traces
           SET replay_verifications = COALESCE(replay_verifications, 0) + 1,
               replay_passes = COALESCE(replay_passes, 0) + ?
           WHERE id = ?"#,
    )
    .bind(if is_deterministic { 1_i64 } else { 0_i64 })
    .bind(&source_run_id)
    .execute(pool)
    .await
    .ok();

    let delta = if is_deterministic {
        REPLAY_BOOST
    } else {
        -(REPLAY_PENALTY * (1.0 + variance_score))
    };

    let reason = if is_deterministic {
        format!("Replay passed with variance={:.3}", variance_score)
    } else {
        format!(
            "Replay diverged: variance_score={:.3}, confidence penalized",
            variance_score
        )
    };

    apply_confidence_delta(
        pool,
        &source_run_id,
        delta,
        if is_deterministic {
            "replay_pass"
        } else {
            "replay_fail"
        },
        &reason,
        &now,
    )
    .await
}

/// Task 6.2: Decay confidence of upstream traces when a downstream trace fails.
/// Called after output_accepted=0 is recorded on a trace.
#[tauri::command]
pub async fn propagate_downstream_failure(
    state: State<'_, AppState>,
    failed_trace_id: String,
    session_id: String,
) -> Result<usize, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    // Find traces from the same session that ran BEFORE the failed one.
    let upstream: Vec<String> = {
        let rows = sqlx::query(
            r#"SELECT id FROM execution_traces
               WHERE session_id=? AND id != ?
                 AND created_at < (SELECT created_at FROM execution_traces WHERE id=?)
                 AND output_accepted=1
               ORDER BY created_at DESC LIMIT 5"#,
        )
        .bind(&session_id)
        .bind(&failed_trace_id)
        .bind(&failed_trace_id)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        use sqlx::Row;
        rows.into_iter()
            .map(|r| r.try_get("id").unwrap_or_default())
            .collect()
    };

    let mut decayed = 0usize;
    for trace_id in &upstream {
        apply_confidence_delta(
            pool,
            trace_id,
            -DOWNSTREAM_PENALTY,
            "downstream_failure",
            &format!(
                "Downstream trace {} failed in session {}",
                failed_trace_id, session_id
            ),
            &now,
        )
        .await
        .ok();
        decayed += 1;
    }

    Ok(decayed)
}

/// Task 6.3: Time decay sweep — older traces slowly lose confidence weight.
/// Run as a background cron (daily). Uses age in days × decay rate per day.
#[tauri::command]
pub async fn run_confidence_decay_sweep(
    state: State<'_, AppState>,
) -> Result<DecaySweepResult, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    // Only decay traces not updated in the last 24 hours, with confidence above floor.
    let rows = sqlx::query(
        r#"SELECT id, COALESCE(confidence_score, 1.0) as conf,
                  CAST(julianday('now') - julianday(created_at) AS REAL) as age_days
           FROM execution_traces
           WHERE (last_confidence_update IS NULL
                  OR last_confidence_update < datetime('now', '-1 day'))
             AND COALESCE(confidence_score, 1.0) > ?
           ORDER BY created_at ASC
           LIMIT 500"#,
    )
    .bind(MIN_CONFIDENCE)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let mut decayed = 0usize;
    let mut total_delta = 0.0f64;

    for row in &rows {
        let trace_id: String = row.try_get("id").unwrap_or_default();
        let conf: f64 = row.try_get("conf").unwrap_or(1.0);
        let age: f64 = row.try_get("age_days").unwrap_or(0.0);

        if age < 1.0 {
            continue;
        }

        // Decay proportional to age: older traces decay faster.
        let decay = -(DAILY_DECAY_RATE * age.min(30.0) / 30.0 * conf);
        if decay.abs() < 0.001 {
            continue;
        }

        apply_confidence_delta(
            pool,
            &trace_id,
            decay,
            "time_decay",
            &format!(
                "Time decay: age={:.1} days, rate={:.4}",
                age, DAILY_DECAY_RATE
            ),
            &now,
        )
        .await
        .ok();

        total_delta += decay;
        decayed += 1;
    }

    Ok(DecaySweepResult {
        traces_processed: rows.len(),
        decayed,
        total_delta,
        timestamp: now,
    })
}

/// Task 6.4: Get high-confidence traces for KG recall, penalizing high-variance ones.
/// Used by the predictive prewarmer and context injection to prefer reliable traces.
#[tauri::command]
pub async fn get_weighted_traces(
    state: State<'_, AppState>,
    task_type: Option<String>,
    min_confidence: Option<f64>,
    limit: Option<i64>,
) -> Result<Vec<ConfidenceSummary>, String> {
    let pool = &*state.pool;
    let min_conf = min_confidence.unwrap_or(0.4_f64);
    let lim = limit.unwrap_or(20_i64);

    let rows = if let Some(tt) = task_type {
        sqlx::query(
            r#"SELECT id,
                      COALESCE(confidence_score, 1.0) as conf,
                      COALESCE(replay_verifications, 0) as rv,
                      COALESCE(replay_passes, 0) as rp,
                      last_confidence_update,
                      CAST(julianday('now') - julianday(created_at) AS REAL) as age_days
               FROM execution_traces
               WHERE task_type=?
                 AND output_accepted=1
                 AND COALESCE(confidence_score, 1.0) >= ?
               ORDER BY confidence_score DESC LIMIT ?"#,
        )
        .bind(tt)
        .bind(min_conf)
        .bind(lim)
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(
            r#"SELECT id,
                      COALESCE(confidence_score, 1.0) as conf,
                      COALESCE(replay_verifications, 0) as rv,
                      COALESCE(replay_passes, 0) as rp,
                      last_confidence_update,
                      CAST(julianday('now') - julianday(created_at) AS REAL) as age_days
               FROM execution_traces
               WHERE output_accepted=1
                 AND COALESCE(confidence_score, 1.0) >= ?
               ORDER BY confidence_score DESC LIMIT ?"#,
        )
        .bind(min_conf)
        .bind(lim)
        .fetch_all(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| {
            let rv: i64 = r.try_get("rv").unwrap_or(0);
            let rp: i64 = r.try_get("rp").unwrap_or(0);
            ConfidenceSummary {
                trace_id: r.try_get("id").unwrap_or_default(),
                current_score: r.try_get("conf").unwrap_or(1.0),
                replay_verifications: rv,
                replay_passes: rp,
                replay_pass_rate: if rv > 0 { rp as f64 / rv as f64 } else { 1.0 },
                last_update: r.try_get("last_confidence_update").unwrap_or(None),
                age_days: r.try_get("age_days").unwrap_or(0.0),
            }
        })
        .collect())
}

/// Get confidence event history for a specific trace.
#[tauri::command]
pub async fn get_confidence_events(
    state: State<'_, AppState>,
    trace_id: String,
    limit: Option<i64>,
) -> Result<Vec<ConfidenceEvent>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50_i64);

    let rows = sqlx::query(
        "SELECT id, trace_id, event_type, delta, before_score, after_score, reason, created_at
         FROM confidence_events WHERE trace_id=? ORDER BY created_at DESC LIMIT ?",
    )
    .bind(&trace_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| ConfidenceEvent {
            id: r.try_get("id").unwrap_or_default(),
            trace_id: r.try_get("trace_id").unwrap_or_default(),
            event_type: r.try_get("event_type").unwrap_or_default(),
            delta: r.try_get("delta").unwrap_or(0.0),
            before_score: r.try_get("before_score").unwrap_or(1.0),
            after_score: r.try_get("after_score").unwrap_or(1.0),
            reason: r.try_get("reason").unwrap_or_default(),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}
