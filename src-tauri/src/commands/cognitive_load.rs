// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cognitive_load.rs — I9: Cognitive Load Balancing
//! ==========================================================
//! Agents are smart about their work. This makes them smart about you.
//!
//! More AI monitors the human operator's cognitive bandwidth — pending decisions,
//! active notifications, open approval requests, and interrupted tasks. When load
//! crosses a threshold, the system throttles new agent launches and batches approvals.
//!
//! Load scoring formula (capped at 100):
//!   pending_approvals  × 8    (max contribution: 40)
//!   interrupted_tasks  × 6    (max contribution: 24)
//!   active_swarm_runs  × 4    (max contribution: 20)
//!   unread_cli_events  × 0.5  (max contribution: 16)
//!
//! Default thresholds (fully configurable via set_load_thresholds):
//!   0–30   Normal    — all new agent launches proceed immediately
//!   31–55  Moderate  — low-priority launches queued; user notified gently
//!   56–75  High      — only critical/user-initiated runs launch; others queue
//!   76–100 Critical  — all non-urgent launches paused; approvals batched
//!
//! Governance rules (never break):
//!   - Load balancing is ADVISORY to the scheduler only — never overrides
//!     user-initiated commands or Critical-risk governance gates.
//!   - "Override — Launch Anyway" is always available.
//!   - Load scoring uses only local app state — no external monitoring.
//!
//! Registered Tauri commands:
//!   compute_cognitive_load(...)    → CognitiveLoadReport
//!   get_load_directive()           → LoadDirective
//!   get_load_history(limit)        → Vec<CognitiveLoadReport>
//!   get_load_thresholds()          → LoadThresholds
//!   set_load_thresholds(...)       → ()

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Load scoring ─────────────────────────────────────────────────────────────

/// Compute the raw load score from individual input counts.
/// Returns (score 0–100, breakdown of each component's contribution).
fn compute_score(
    pending_approvals: i64,
    interrupted_tasks: i64,
    active_swarm_runs: i64,
    unread_cli_events: i64,
) -> (f64, LoadBreakdown) {
    let approvals_contrib  = (pending_approvals  as f64 * 8.0).min(40.0);
    let interrupted_contrib = (interrupted_tasks as f64 * 6.0).min(24.0);
    let swarm_contrib       = (active_swarm_runs  as f64 * 4.0).min(20.0);
    let cli_contrib         = (unread_cli_events  as f64 * 0.5).min(16.0);

    let total = (approvals_contrib + interrupted_contrib + swarm_contrib + cli_contrib).min(100.0);

    (total, LoadBreakdown {
        approvals_contribution:   approvals_contrib,
        interrupted_contribution: interrupted_contrib,
        swarm_contribution:       swarm_contrib,
        cli_contribution:         cli_contrib,
    })
}

/// Classify a raw score into a level string using thresholds.
fn classify_level(score: f64, moderate: i64, high: i64, critical: i64) -> &'static str {
    if score >= critical as f64      { "critical" }
    else if score >= high as f64     { "high" }
    else if score >= moderate as f64 { "moderate" }
    else                             { "normal" }
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// How each input contributes to the total load score.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LoadBreakdown {
    pub approvals_contribution:   f64,
    pub interrupted_contribution: f64,
    pub swarm_contribution:       f64,
    pub cli_contribution:         f64,
}

/// A full load snapshot — stored in cognitive_load_log.
#[derive(Debug, Serialize, Deserialize)]
pub struct CognitiveLoadReport {
    pub id:                  String,
    pub pending_approvals:   i64,
    pub interrupted_tasks:   i64,
    pub active_swarm_runs:   i64,
    pub unread_cli_events:   i64,
    pub load_score:          f64,
    pub load_level:          String,   // "normal" | "moderate" | "high" | "critical"
    pub breakdown:           LoadBreakdown,
    pub recorded_at:         String,
}

/// What the scheduler should do at the current load level.
#[derive(Debug, Serialize, Deserialize)]
pub struct LoadDirective {
    pub load_score:            f64,
    pub load_level:            String,
    pub allow_auto_launches:   bool,    // false → scheduler must queue new launches
    pub batch_approvals:       bool,    // true  → group pending approvals into digest
    pub queue_low_priority:    bool,    // true  → low-priority tasks wait in queue
    pub estimated_clear_mins:  i64,     // rough estimate until load drops below moderate
    pub status_bar_text:       String,  // ready-to-display status bar message
    pub tray_color:            String,  // "green" | "yellow" | "orange" | "red"
    pub user_override_allowed: bool,    // always true — never lock the user out
}

/// The configurable threshold values.
#[derive(Debug, Serialize, Deserialize)]
pub struct LoadThresholds {
    pub moderate_threshold:  i64,   // default 31
    pub high_threshold:      i64,   // default 56
    pub critical_threshold:  i64,   // default 76
    pub updated_at:          String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Compute the current cognitive load score from live input counts, persist a
/// snapshot to `cognitive_load_log`, and return the full report.
///
/// Call this whenever any of the input values changes — typically on every
/// approval state change, swarm start/stop, or CLI event flush.
#[tauri::command]
pub async fn compute_cognitive_load(
    state:             State<'_, AppState>,
    pending_approvals: i64,
    interrupted_tasks: i64,
    active_swarm_runs: i64,
    unread_cli_events: i64,
) -> Result<CognitiveLoadReport, String> {
    let pool = &*state.pool;

    // Fetch current thresholds
    let thresholds_row = sqlx::query(
        "SELECT moderate_threshold, high_threshold, critical_threshold
         FROM cognitive_load_config WHERE id = 'default'"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let moderate:  i64 = thresholds_row.try_get("moderate_threshold").unwrap_or(31);
    let high:      i64 = thresholds_row.try_get("high_threshold").unwrap_or(56);
    let critical:  i64 = thresholds_row.try_get("critical_threshold").unwrap_or(76);

    let (load_score, breakdown) = compute_score(
        pending_approvals, interrupted_tasks, active_swarm_runs, unread_cli_events
    );
    let load_level = classify_level(load_score, moderate, high, critical).to_string();

    let id  = Uuid::new_v4().to_string();
    let now = now_utc();

    sqlx::query(
        "INSERT INTO cognitive_load_log
             (id, pending_approvals, interrupted_tasks, active_swarm_runs,
              unread_cli_events, load_score, load_level, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(pending_approvals)
    .bind(interrupted_tasks)
    .bind(active_swarm_runs)
    .bind(unread_cli_events)
    .bind(load_score)
    .bind(&load_level)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(CognitiveLoadReport {
        id,
        pending_approvals,
        interrupted_tasks,
        active_swarm_runs,
        unread_cli_events,
        load_score,
        load_level,
        breakdown,
        recorded_at: now,
    })
}

/// Return a LoadDirective based on the most recent load snapshot.
/// The directive tells the scheduler exactly what to do right now.
#[tauri::command]
pub async fn get_load_directive(
    state: State<'_, AppState>,
) -> Result<LoadDirective, String> {
    let pool = &*state.pool;

    // Fetch thresholds
    let thresholds_row = sqlx::query(
        "SELECT moderate_threshold, high_threshold, critical_threshold
         FROM cognitive_load_config WHERE id = 'default'"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let moderate: i64 = thresholds_row.try_get("moderate_threshold").unwrap_or(31);

    // Fetch most recent log entry
    let log_row = sqlx::query(
        "SELECT load_score, load_level, pending_approvals, interrupted_tasks, active_swarm_runs
         FROM cognitive_load_log
         ORDER BY recorded_at DESC LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let (load_score, load_level) = if let Some(row) = log_row {
        let score: f64    = row.try_get("load_score").unwrap_or(0.0);
        let level: String = row.try_get("load_level").unwrap_or_else(|_| "normal".to_string());
        (score, level)
    } else {
        (0.0, "normal".to_string())
    };

    // Derive directive from level
    let (allow_auto, batch, queue_low, tray_color) = match load_level.as_str() {
        "critical" => (false, true,  true,  "red"),
        "high"     => (false, false, true,  "orange"),
        "moderate" => (true,  false, true,  "yellow"),
        _          => (true,  false, false, "green"),
    };

    // Rough clear estimate: each pending_approval typically resolved in ~2 min
    // Each interrupted task ~4 min. Rough heuristic only.
    let estimated_clear_mins = match load_level.as_str() {
        "critical" => 15,
        "high"     => 8,
        "moderate" => 4,
        _          => 0,
    };

    let status_bar_text = if load_score < moderate as f64 {
        format!("Load: {:.0} (Normal)", load_score)
    } else {
        let level_display = match load_level.as_str() {
            "moderate" => "Moderate",
            "high"     => "High",
            "critical" => "Critical",
            _          => "Normal",
        };
        format!(
            "Load: {:.0} ({})  ·  Est. clear: {}min",
            load_score, level_display, estimated_clear_mins
        )
    };

    Ok(LoadDirective {
        load_score,
        load_level,
        allow_auto_launches: allow_auto,
        batch_approvals: batch,
        queue_low_priority: queue_low,
        estimated_clear_mins,
        status_bar_text,
        tray_color: tray_color.to_string(),
        user_override_allowed: true, // always — never lock the user out
    })
}

/// Return recent load snapshots for the trend sparkline in the UI.
#[tauri::command]
pub async fn get_load_history(
    state: State<'_, AppState>,
    limit: i64,
) -> Result<Vec<CognitiveLoadReport>, String> {
    let limit = limit.clamp(1, 500);
    let pool  = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, pending_approvals, interrupted_tasks, active_swarm_runs,
                unread_cli_events, load_score, load_level, recorded_at
         FROM cognitive_load_log
         ORDER BY recorded_at DESC
         LIMIT ?"
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let mut reports = Vec::new();
    for row in &rows {
        let pending:    i64    = row.try_get("pending_approvals").unwrap_or(0);
        let tasks:      i64    = row.try_get("interrupted_tasks").unwrap_or(0);
        let swarms:     i64    = row.try_get("active_swarm_runs").unwrap_or(0);
        let cli:        i64    = row.try_get("unread_cli_events").unwrap_or(0);
        let score:      f64    = row.try_get("load_score").unwrap_or(0.0);
        let level:      String = row.try_get("load_level").unwrap_or_default();
        let id:         String = row.try_get("id").unwrap_or_default();
        let recorded:   String = row.try_get("recorded_at").unwrap_or_default();

        let (_, breakdown) = compute_score(pending, tasks, swarms, cli);

        reports.push(CognitiveLoadReport {
            id,
            pending_approvals: pending,
            interrupted_tasks: tasks,
            active_swarm_runs: swarms,
            unread_cli_events: cli,
            load_score: score,
            load_level: level,
            breakdown,
            recorded_at: recorded,
        });
    }

    Ok(reports)
}

/// Fetch the current configurable threshold values.
#[tauri::command]
pub async fn get_load_thresholds(
    state: State<'_, AppState>,
) -> Result<LoadThresholds, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT moderate_threshold, high_threshold, critical_threshold, updated_at
         FROM cognitive_load_config WHERE id = 'default'"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    Ok(LoadThresholds {
        moderate_threshold: row.try_get("moderate_threshold").unwrap_or(31),
        high_threshold:     row.try_get("high_threshold").unwrap_or(56),
        critical_threshold: row.try_get("critical_threshold").unwrap_or(76),
        updated_at:         row.try_get("updated_at").unwrap_or_default(),
    })
}

/// Update the configurable load thresholds.
/// Settings → Intelligence → Cognitive Load Thresholds.
///
/// Validation: moderate < high < critical, all in range 1–99.
#[tauri::command]
pub async fn set_load_thresholds(
    state:              State<'_, AppState>,
    moderate_threshold: i64,
    high_threshold:     i64,
    critical_threshold: i64,
) -> Result<(), String> {
    if !(1..=99).contains(&moderate_threshold) ||
       !(1..=99).contains(&high_threshold)     ||
       !(1..=99).contains(&critical_threshold)
    {
        return Err("All thresholds must be between 1 and 99".to_string());
    }
    if !(moderate_threshold < high_threshold && high_threshold < critical_threshold) {
        return Err("Thresholds must be in order: moderate < high < critical".to_string());
    }

    let now = now_utc();

    sqlx::query(
        "UPDATE cognitive_load_config
         SET moderate_threshold = ?, high_threshold = ?, critical_threshold = ?,
             updated_at = ?
         WHERE id = 'default'"
    )
    .bind(moderate_threshold)
    .bind(high_threshold)
    .bind(critical_threshold)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
