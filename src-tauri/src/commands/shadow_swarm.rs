// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/shadow_swarm.rs — I2: Shadow Swarm
//! ============================================
//! Every important execution runs a silent parallel version with a different
//! configuration. The fallback is already done before you need it.
//!
//! Shadow modes:
//!   auto           — triggered by High/Critical risk score; best alternative model
//!   comparative    — user explicitly requests; user-selected config vs primary
//!   counterfactual — post-hoc analysis only; replayed from trace data
//!
//! Shadow results are shown only when:
//!   1. The primary execution fails or produces a low-confidence result
//!   2. The user explicitly requests a comparison
//!   3. The primary result was rejected and the system offers an alternative
//!
//! Governance rules (never break):
//!   - Shadow executions go through the SAME governance gates as primary runs.
//!   - Shadow API calls count against cost tracking.
//!   - Shadow mode is configurable per intent type — never forced on.
//!   - Shadow budget limit is enforced by the frontend scheduler.
//!
//! Registered Tauri commands:
//!   register_shadow_run(...)            → ShadowRunResult
//!   complete_shadow_run(...)            → ()
//!   set_shadow_acceptance(...)          → ()
//!   mark_primary_accepted(...)          → ()
//!   get_shadow_runs_for_primary(...)    → Vec<ShadowRun>
//!   get_counterfactual_report(days)     → CounterfactualReport
//!   get_shadow_summary()                → ShadowSummary

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// Confirmation returned after registering a new shadow run.
#[derive(Debug, Serialize, Deserialize)]
pub struct ShadowRunResult {
    pub id: String,
    pub primary_run_id: String,
    pub mode: String,
    pub run_at: String,
}

/// A full shadow_runs row.
#[derive(Debug, Serialize, Deserialize)]
pub struct ShadowRun {
    pub id: String,
    pub primary_run_id: String,
    pub trace_id: String,
    pub mode: String,
    pub config_json: String,
    pub result_text: Option<String>,
    pub acceptance: String,
    pub latency_ms: i64,
    pub cost_usd: f64,
    pub primary_accepted: bool,
    pub run_at: String,
    pub completed_at: Option<String>,
}

/// A single insight from the counterfactual engine — one shadow config
/// that consistently outperformed (or underperformed) the primary.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CounterfactualInsight {
    /// A key extracted from config_json identifying the shadow config
    /// (e.g. "claude-opus-4-7", "temperature:0.3", "shape:4-model").
    pub config_key: String,
    pub shadow_runs: i64,
    pub shadow_accepted: i64,
    pub shadow_acceptance_rate: f64,
    pub primary_accepted: i64,
    pub primary_acceptance_rate: f64,
    /// True when shadow acceptance rate is meaningfully higher than primary.
    pub shadow_outperformed: bool,
    /// Estimated cost delta vs primary — positive means shadow was more expensive.
    pub avg_cost_delta_usd: f64,
}

/// Full counterfactual report for the requested period.
#[derive(Debug, Serialize, Deserialize)]
pub struct CounterfactualReport {
    pub period_days: i64,
    pub total_shadow_runs: i64,
    pub total_cost_usd: f64,
    pub insights: Vec<CounterfactualInsight>,
    pub best_alternative: Option<String>, // config_key of the top performer
    pub summary_text: String,
    pub generated_at: String,
}

/// High-level shadow swarm statistics.
#[derive(Debug, Serialize, Deserialize)]
pub struct ShadowSummary {
    pub total_runs: i64,
    pub pending_runs: i64,
    pub accepted_runs: i64,
    pub rejected_runs: i64,
    pub not_shown_runs: i64,
    pub total_cost_usd: f64,
    pub avg_cost_usd: f64,
    pub avg_latency_ms: i64,
    pub generated_at: String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Register a new shadow run when a significant task starts.
///
/// `primary_run_id` — the CLI command ID or swarm session ID of the primary run
/// `trace_id`       — shared trace ID linking primary and shadow
/// `mode`           — "auto" | "comparative" | "counterfactual"
/// `config_json`    — JSON describing the shadow config: model, temperature, shape
#[tauri::command]
pub async fn register_shadow_run(
    state: State<'_, AppState>,
    primary_run_id: String,
    trace_id: String,
    mode: String,
    config_json: String,
) -> Result<ShadowRunResult, String> {
    if !matches!(mode.as_str(), "auto" | "comparative" | "counterfactual") {
        return Err("mode must be auto, comparative, or counterfactual".to_string());
    }
    let _: serde_json::Value = serde_json::from_str(&config_json)
        .map_err(|_| "config_json must be valid JSON".to_string())?;

    let id = Uuid::new_v4().to_string();
    let now = now_utc();

    sqlx::query(
        "INSERT INTO shadow_runs
             (id, primary_run_id, trace_id, mode, config_json,
              acceptance, latency_ms, cost_usd, primary_accepted, run_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, 0.0, 0, ?)",
    )
    .bind(&id)
    .bind(&primary_run_id)
    .bind(&trace_id)
    .bind(&mode)
    .bind(&config_json)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ShadowRunResult {
        id,
        primary_run_id,
        mode,
        run_at: now,
    })
}

/// Store the shadow result when the shadow execution completes.
#[tauri::command]
pub async fn complete_shadow_run(
    state: State<'_, AppState>,
    id: String,
    result_text: String,
    latency_ms: i64,
    cost_usd: f64,
) -> Result<(), String> {
    let now = now_utc();
    sqlx::query(
        "UPDATE shadow_runs
         SET result_text = ?, latency_ms = ?, cost_usd = ?, completed_at = ?
         WHERE id = ?",
    )
    .bind(&result_text)
    .bind(latency_ms)
    .bind(cost_usd)
    .bind(&now)
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Record whether the shadow result was ultimately used.
/// acceptance: "accepted" | "rejected" | "not_shown"
#[tauri::command]
pub async fn set_shadow_acceptance(
    state: State<'_, AppState>,
    id: String,
    acceptance: String,
) -> Result<(), String> {
    if !matches!(acceptance.as_str(), "accepted" | "rejected" | "not_shown") {
        return Err("acceptance must be accepted, rejected, or not_shown".to_string());
    }

    sqlx::query("UPDATE shadow_runs SET acceptance = ? WHERE id = ?")
        .bind(&acceptance)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Record whether the PRIMARY run (linked via primary_run_id) was accepted.
/// Used by the counterfactual engine to compare primary vs shadow performance.
#[tauri::command]
pub async fn mark_primary_accepted(
    state: State<'_, AppState>,
    primary_run_id: String,
    accepted: bool,
) -> Result<(), String> {
    let val = if accepted { 1i64 } else { 0i64 };

    sqlx::query("UPDATE shadow_runs SET primary_accepted = ? WHERE primary_run_id = ?")
        .bind(val)
        .bind(&primary_run_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Fetch all shadow runs linked to a given primary run.
#[tauri::command]
pub async fn get_shadow_runs_for_primary(
    state: State<'_, AppState>,
    primary_run_id: String,
) -> Result<Vec<ShadowRun>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, primary_run_id, trace_id, mode, config_json, result_text,
                acceptance, latency_ms, cost_usd, primary_accepted, run_at, completed_at
         FROM shadow_runs
         WHERE primary_run_id = ?
         ORDER BY run_at DESC",
    )
    .bind(&primary_run_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    Ok(rows
        .iter()
        .map(|row| ShadowRun {
            id: row.try_get("id").unwrap_or_default(),
            primary_run_id: row.try_get("primary_run_id").unwrap_or_default(),
            trace_id: row.try_get("trace_id").unwrap_or_default(),
            mode: row.try_get("mode").unwrap_or_default(),
            config_json: row.try_get("config_json").unwrap_or_default(),
            result_text: row.try_get("result_text").ok().flatten(),
            acceptance: row.try_get("acceptance").unwrap_or_default(),
            latency_ms: row.try_get("latency_ms").unwrap_or(0),
            cost_usd: row.try_get("cost_usd").unwrap_or(0.0),
            primary_accepted: row.try_get::<i64, _>("primary_accepted").unwrap_or(0) != 0,
            run_at: row.try_get("run_at").unwrap_or_default(),
            completed_at: row.try_get("completed_at").ok().flatten(),
        })
        .collect())
}

/// Counterfactual engine — analyse shadow runs from the last `days` days.
///
/// For each distinct shadow config (identified by a key extracted from config_json),
/// compare the shadow acceptance rate vs the primary acceptance rate.
/// When shadow consistently outperformed primary, flag it as a better alternative.
///
/// This answers: "If you'd used config X instead of your primary, would you have
/// gotten better results?"
#[tauri::command]
pub async fn get_counterfactual_report(
    state: State<'_, AppState>,
    days: i64,
) -> Result<CounterfactualReport, String> {
    let days = days.clamp(1, 365);
    let pool = &*state.pool;
    let now = now_utc();

    // Fetch completed shadow runs within the period
    let rows = sqlx::query(
        "SELECT config_json, acceptance, primary_accepted, cost_usd
         FROM shadow_runs
         WHERE completed_at IS NOT NULL
           AND acceptance != 'pending'
           AND (julianday('now') - julianday(run_at)) <= ?",
    )
    .bind(days)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    use std::collections::HashMap;

    // Group by config_key (extract "model" field from config_json, fallback to hash)
    // Stats per config: (shadow_runs, shadow_accepted, primary_accepted_for_these, total_cost)
    let mut config_map: HashMap<String, (i64, i64, i64, f64)> = HashMap::new();
    let mut total_cost = 0.0f64;
    let total_runs = rows.len() as i64;

    for row in &rows {
        let config_json: String = row.try_get("config_json").unwrap_or_default();
        let acceptance: String = row.try_get("acceptance").unwrap_or_default();
        let primary_accepted: i64 = row.try_get("primary_accepted").unwrap_or(0);
        let cost: f64 = row.try_get("cost_usd").unwrap_or(0.0);

        total_cost += cost;

        // Extract a human-readable config key from the JSON
        let config_key = if let Ok(v) = serde_json::from_str::<serde_json::Value>(&config_json) {
            v.get("model")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
                .or_else(|| {
                    v.get("shape")
                        .and_then(|s| s.as_str())
                        .map(|s| format!("shape:{}", s))
                })
                .unwrap_or_else(|| "unknown_config".to_string())
        } else {
            "unknown_config".to_string()
        };

        let entry = config_map.entry(config_key).or_insert((0, 0, 0, 0.0));
        entry.0 += 1; // shadow_runs
        if acceptance == "accepted" {
            entry.1 += 1;
        } // shadow_accepted
        entry.2 += primary_accepted; // primary accepted for this shadow's primary
        entry.3 += cost;
    }

    let mut insights: Vec<CounterfactualInsight> = config_map
        .into_iter()
        .filter(|(_, (runs, _, _, _))| *runs >= 2)
        .map(
            |(config_key, (shadow_runs, shadow_accepted, primary_accepted_sum, cost_sum))| {
                let shadow_acceptance_rate = shadow_accepted as f64 / shadow_runs as f64;
                let primary_acceptance_rate = primary_accepted_sum as f64 / shadow_runs as f64;
                let shadow_outperformed = shadow_acceptance_rate > primary_acceptance_rate + 0.10;
                let avg_cost_delta_usd = cost_sum / shadow_runs as f64;

                CounterfactualInsight {
                    config_key,
                    shadow_runs,
                    shadow_accepted,
                    shadow_acceptance_rate,
                    primary_accepted: primary_accepted_sum,
                    primary_acceptance_rate,
                    shadow_outperformed,
                    avg_cost_delta_usd,
                }
            },
        )
        .collect();

    // Sort: outperforming configs first, then by acceptance rate
    insights.sort_by(|a, b| {
        b.shadow_outperformed.cmp(&a.shadow_outperformed).then(
            b.shadow_acceptance_rate
                .partial_cmp(&a.shadow_acceptance_rate)
                .unwrap_or(std::cmp::Ordering::Equal),
        )
    });

    let best_alternative = insights
        .iter()
        .find(|i| i.shadow_outperformed)
        .map(|i| i.config_key.clone());

    let summary_text = if total_runs == 0 {
        format!("No completed shadow runs in the last {} day(s).", days)
    } else if let Some(ref best) = best_alternative {
        let best_insight = insights.iter().find(|i| &i.config_key == best).unwrap();
        format!(
            "Over {} days: {} shadow runs totalling ${:.4}. \
             Best alternative: {} ({:.0}% acceptance vs {:.0}% primary).",
            days,
            total_runs,
            total_cost,
            best,
            best_insight.shadow_acceptance_rate * 100.0,
            best_insight.primary_acceptance_rate * 100.0,
        )
    } else {
        format!(
            "Over {} days: {} shadow runs, ${:.4} total. \
             No shadow config consistently outperformed primary.",
            days, total_runs, total_cost
        )
    };

    Ok(CounterfactualReport {
        period_days: days,
        total_shadow_runs: total_runs,
        total_cost_usd: total_cost,
        insights,
        best_alternative,
        summary_text,
        generated_at: now,
    })
}

/// High-level shadow swarm statistics for the Intelligence panel.
#[tauri::command]
pub async fn get_shadow_summary(state: State<'_, AppState>) -> Result<ShadowSummary, String> {
    let pool = &*state.pool;
    let now = now_utc();

    use sqlx::Row;

    let total_row = sqlx::query("SELECT COUNT(*) AS cnt FROM shadow_runs")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let pending_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM shadow_runs WHERE acceptance = 'pending'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let accepted_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM shadow_runs WHERE acceptance = 'accepted'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let rejected_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM shadow_runs WHERE acceptance = 'rejected'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let not_shown_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM shadow_runs WHERE acceptance = 'not_shown'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let cost_row = sqlx::query(
        "SELECT COALESCE(SUM(cost_usd), 0.0) AS total,
                COALESCE(AVG(cost_usd), 0.0) AS avg,
                COALESCE(AVG(latency_ms), 0)  AS avg_lat
         FROM shadow_runs WHERE completed_at IS NOT NULL",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ShadowSummary {
        total_runs: total_row.try_get("cnt").unwrap_or(0),
        pending_runs: pending_row.try_get("cnt").unwrap_or(0),
        accepted_runs: accepted_row.try_get("cnt").unwrap_or(0),
        rejected_runs: rejected_row.try_get("cnt").unwrap_or(0),
        not_shown_runs: not_shown_row.try_get("cnt").unwrap_or(0),
        total_cost_usd: cost_row.try_get("total").unwrap_or(0.0),
        avg_cost_usd: cost_row.try_get("avg").unwrap_or(0.0),
        avg_latency_ms: cost_row.try_get::<f64, _>("avg_lat").unwrap_or(0.0) as i64,
        generated_at: now,
    })
}
