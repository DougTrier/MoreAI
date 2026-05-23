// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O13 — Context Window Budget Manager
// =====================================
// Tracks context window utilisation across sessions. For each session/model
// pair we estimate how tokens are distributed across priority tiers, compute
// pressure percentage, and store a snapshot that the frontend can display as
// a real-time budget gauge.
//
// Tier model (estimated from available data — engine does not label tiers):
//   tier_system     ≈ min(2 000, tokens_in × 0.15)  — system prompt + governance (never evicted)
//   tier_task       ≈ min(800,   tokens_in × 0.10)  — task instructions           (never evicted)
//   tier_history    =  real swarm_messages.token_est sum for session              (managed)
//   tier_files      =  tokens_in − tier_system − tier_task − tier_history         (managed)
//   tier_speculative=  0 (not separately tracked; placeholder for future)          (first-evict)
//
// Pressure events (set when threshold crossed at snapshot time):
//   ≥ 95 % → 'distill_history'
//   ≥ 85 % → 'evict_speculative'
//   ≥ 70 % → 'distill_files'
//   <  70 % → NULL
//
// Window limit source: models.max_context_tokens (seeded by api_catalog).
// If the model row is missing or has NULL, falls back to 128 000 (Claude/GPT-4).
//
// Migration: 0273_context_budget_snapshots.sql
//
// Tauri commands:
//   analyze_context_budgets(days?)              → ContextBudgetReport
//   get_context_budget(session_id)              → Option<ContextBudgetSnapshot>
//   get_budget_stats(days?)                     → BudgetStats
//   list_high_pressure_sessions(days?, threshold?) → Vec<HighPressureSession>

use serde::Serialize;
use tauri::State;

use crate::AppState;

const DEFAULT_WINDOW: i64 = 128_000;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone, sqlx::FromRow)]
pub struct ContextBudgetSnapshot {
    pub id:               String,
    pub session_id:       String,
    pub model_id:         String,
    pub window_limit:     i64,
    pub tokens_used:      i64,
    pub pressure_pct:     f64,
    pub tier_system:      i64,
    pub tier_task:        i64,
    pub tier_history:     i64,
    pub tier_files:       i64,
    pub tier_speculative: i64,
    pub pressure_event:   Option<String>,
    pub created_at:       String,
}

#[derive(Debug, Serialize)]
pub struct ContextBudgetReport {
    pub snapshots_created: usize,
    pub sessions_scanned:  usize,
    pub high_pressure:     usize,   // snapshots with pressure_pct ≥ 70
    pub avg_pressure_pct:  f64,
}

#[derive(Debug, Serialize)]
pub struct BudgetStats {
    pub total_snapshots:   i64,
    pub avg_pressure_pct:  f64,
    pub high_pressure_count: i64,  // pressure_pct ≥ 70
    pub event_distill_history:  i64,
    pub event_evict_speculative: i64,
    pub event_distill_files:     i64,
}

#[derive(Debug, Serialize)]
pub struct HighPressureSession {
    pub session_id:     String,
    pub model_id:       String,
    pub pressure_pct:   f64,
    pub tokens_used:    i64,
    pub window_limit:   i64,
    pub pressure_event: Option<String>,
    pub created_at:     String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers

fn pressure_event(pct: f64) -> Option<String> {
    if pct >= 95.0 {
        Some("distill_history".into())
    } else if pct >= 85.0 {
        Some("evict_speculative".into())
    } else if pct >= 70.0 {
        Some("distill_files".into())
    } else {
        None
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Scan recent execution traces and upsert context budget snapshots.
/// Pass `days` to limit lookback window (default: 30 days).
#[tauri::command]
pub async fn analyze_context_budgets(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<ContextBudgetReport, String> {
    let pool = &*state.pool;
    let days = days.unwrap_or(30).max(1);

    // ── 1. Collect distinct (session_id, model_id, tokens_in) pairs ──────────
    #[derive(sqlx::FromRow)]
    struct TraceRow {
        session_id: String,
        model_id:   String,
        tokens_in:  i64,
    }

    let traces = sqlx::query_as::<_, TraceRow>(
        "SELECT session_id, model_id, COALESCE(SUM(tokens_in), 0) AS tokens_in
         FROM execution_traces
         WHERE created_at >= datetime('now', ? || ' days')
           AND tokens_in IS NOT NULL
           AND tokens_in > 0
         GROUP BY session_id, model_id",
    )
    .bind(format!("-{days}"))
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading traces: {e}"))?;

    let sessions_scanned = traces.len();
    if sessions_scanned == 0 {
        return Ok(ContextBudgetReport {
            snapshots_created: 0,
            sessions_scanned:  0,
            high_pressure:     0,
            avg_pressure_pct:  0.0,
        });
    }

    // ── 2. Pre-fetch window limits from models table ──────────────────────────
    #[derive(sqlx::FromRow)]
    struct ModelRow {
        id:                 String,
        max_context_tokens: Option<i64>,
    }

    let models = sqlx::query_as::<_, ModelRow>(
        "SELECT id, max_context_tokens FROM models",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading models: {e}"))?;

    let model_limits: std::collections::HashMap<String, i64> = models
        .into_iter()
        .map(|m| (m.id, m.max_context_tokens.unwrap_or(DEFAULT_WINDOW)))
        .collect();

    // ── 3. For each (session, model) compute tier breakdown and upsert ────────
    let mut snapshots_created = 0usize;
    let mut total_pressure    = 0.0f64;
    let mut high_pressure     = 0usize;

    for trace in &traces {
        let window_limit = *model_limits
            .get(&trace.model_id)
            .unwrap_or(&DEFAULT_WINDOW);

        let tokens_in = trace.tokens_in;

        // Tier estimation
        let tier_system: i64 = (2_000).min((tokens_in as f64 * 0.15) as i64);
        let tier_task:   i64 = (800).min((tokens_in as f64 * 0.10) as i64);

        // Real conversation history token estimate from swarm_messages
        let history_sum: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(token_est), 0)
             FROM swarm_messages
             WHERE session_id = ?
               AND token_est IS NOT NULL",
        )
        .bind(&trace.session_id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        let tier_history: i64     = history_sum.min(tokens_in);
        let remainder: i64        = (tokens_in - tier_system - tier_task - tier_history).max(0);
        let tier_files: i64       = remainder;
        let tier_speculative: i64 = 0;

        let pressure_pct = if window_limit > 0 {
            tokens_in as f64 / window_limit as f64 * 100.0
        } else {
            0.0
        };

        let event = pressure_event(pressure_pct);
        let snapshot_id = uuid::Uuid::new_v4().to_string();

        sqlx::query(
            "INSERT INTO context_budget_snapshots
                 (id, session_id, model_id, window_limit, tokens_used, pressure_pct,
                  tier_system, tier_task, tier_history, tier_files, tier_speculative,
                  pressure_event, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(session_id, model_id) DO UPDATE SET
                 window_limit     = excluded.window_limit,
                 tokens_used      = excluded.tokens_used,
                 pressure_pct     = excluded.pressure_pct,
                 tier_system      = excluded.tier_system,
                 tier_task        = excluded.tier_task,
                 tier_history     = excluded.tier_history,
                 tier_files       = excluded.tier_files,
                 tier_speculative = excluded.tier_speculative,
                 pressure_event   = excluded.pressure_event,
                 created_at       = datetime('now')",
        )
        .bind(&snapshot_id)
        .bind(&trace.session_id)
        .bind(&trace.model_id)
        .bind(window_limit)
        .bind(tokens_in)
        .bind(pressure_pct)
        .bind(tier_system)
        .bind(tier_task)
        .bind(tier_history)
        .bind(tier_files)
        .bind(tier_speculative)
        .bind(&event)
        .execute(pool)
        .await
        .map_err(|e| format!("DB upsert error: {e}"))?;

        snapshots_created += 1;
        total_pressure += pressure_pct;
        if pressure_pct >= 70.0 {
            high_pressure += 1;
        }
    }

    let avg_pressure_pct = if snapshots_created > 0 {
        total_pressure / snapshots_created as f64
    } else {
        0.0
    };

    Ok(ContextBudgetReport {
        snapshots_created,
        sessions_scanned,
        high_pressure,
        avg_pressure_pct,
    })
}

/// Retrieve the latest context budget snapshot for a specific session.
/// Returns None if the session has no snapshot yet (run analyze_context_budgets first).
#[tauri::command]
pub async fn get_context_budget(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Option<ContextBudgetSnapshot>, String> {
    let pool = &*state.pool;

    let row = sqlx::query_as::<_, ContextBudgetSnapshot>(
        "SELECT id, session_id, model_id, window_limit, tokens_used, pressure_pct,
                tier_system, tier_task, tier_history, tier_files, tier_speculative,
                pressure_event, created_at
         FROM context_budget_snapshots
         WHERE session_id = ?
         ORDER BY pressure_pct DESC
         LIMIT 1",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(row)
}

/// Aggregate statistics across all snapshots in the lookback window.
#[tauri::command]
pub async fn get_budget_stats(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<BudgetStats, String> {
    let pool = &*state.pool;
    let days = days.unwrap_or(30).max(1);

    #[derive(sqlx::FromRow)]
    struct StatsRow {
        total_snapshots:         i64,
        avg_pressure_pct:        f64,
        high_pressure_count:     i64,
        event_distill_history:   i64,
        event_evict_speculative: i64,
        event_distill_files:     i64,
    }

    let row = sqlx::query_as::<_, StatsRow>(
        "SELECT
             COUNT(*)                                                  AS total_snapshots,
             COALESCE(AVG(pressure_pct), 0.0)                         AS avg_pressure_pct,
             SUM(CASE WHEN pressure_pct >= 70 THEN 1 ELSE 0 END)      AS high_pressure_count,
             SUM(CASE WHEN pressure_event = 'distill_history'   THEN 1 ELSE 0 END) AS event_distill_history,
             SUM(CASE WHEN pressure_event = 'evict_speculative' THEN 1 ELSE 0 END) AS event_evict_speculative,
             SUM(CASE WHEN pressure_event = 'distill_files'     THEN 1 ELSE 0 END) AS event_distill_files
         FROM context_budget_snapshots
         WHERE created_at >= datetime('now', ? || ' days')",
    )
    .bind(format!("-{days}"))
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(BudgetStats {
        total_snapshots:         row.total_snapshots,
        avg_pressure_pct:        row.avg_pressure_pct,
        high_pressure_count:     row.high_pressure_count,
        event_distill_history:   row.event_distill_history,
        event_evict_speculative: row.event_evict_speculative,
        event_distill_files:     row.event_distill_files,
    })
}

/// Return sessions ordered by context pressure (highest first).
/// `threshold` defaults to 0.0 (all sessions); `days` defaults to 30.
#[tauri::command]
pub async fn list_high_pressure_sessions(
    state: State<'_, AppState>,
    days:      Option<i64>,
    threshold: Option<f64>,
) -> Result<Vec<HighPressureSession>, String> {
    let pool      = &*state.pool;
    let days      = days.unwrap_or(30).max(1);
    let threshold = threshold.unwrap_or(0.0).clamp(0.0, 100.0);

    #[derive(sqlx::FromRow)]
    struct Row {
        session_id:     String,
        model_id:       String,
        pressure_pct:   f64,
        tokens_used:    i64,
        window_limit:   i64,
        pressure_event: Option<String>,
        created_at:     String,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT session_id, model_id, pressure_pct, tokens_used, window_limit,
                pressure_event, created_at
         FROM context_budget_snapshots
         WHERE created_at >= datetime('now', ? || ' days')
           AND pressure_pct >= ?
         ORDER BY pressure_pct DESC
         LIMIT 100",
    )
    .bind(format!("-{days}"))
    .bind(threshold)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| HighPressureSession {
            session_id:     r.session_id,
            model_id:       r.model_id,
            pressure_pct:   r.pressure_pct,
            tokens_used:    r.tokens_used,
            window_limit:   r.window_limit,
            pressure_event: r.pressure_event,
            created_at:     r.created_at,
        })
        .collect())
}
