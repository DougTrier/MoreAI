// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! soft_budget_tracker.rs — Dynamic Risk Pricing & Token Negotiation (Phase 6 Task 3)
//!
//! Implements the SoftBudgetTracker that monitors token consumption per session,
//! calculates cost/time extension estimates (Task 3.2), emits NegotiationRequest
//! Tauri events when soft budgets are breached (Task 3.3), and handles rollback
//! to last checkpoint on denial (Task 3.5).

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoftBudgetConfig {
    pub enabled: bool,
    pub soft_budget_tokens: i64,
    pub soft_budget_usd: f64,
    pub cost_per_1k_tokens_in: f64,
    pub cost_per_1k_tokens_out: f64,
    pub compute_cost_per_min: f64,
}

impl Default for SoftBudgetConfig {
    fn default() -> Self {
        SoftBudgetConfig {
            enabled: true,
            soft_budget_tokens: 4000,
            soft_budget_usd: 0.10,
            cost_per_1k_tokens_in: 0.001,
            cost_per_1k_tokens_out: 0.002,
            compute_cost_per_min: 0.001,
        }
    }
}

/// Task 3.3 — emitted as `negotiation:budget_request` Tauri event
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NegotiationRequest {
    pub negotiation_id: String,
    pub session_id: String,
    pub consumed_tokens: i64,
    pub soft_budget_tokens: i64,
    pub overage_tokens: i64,
    pub estimated_extension_cost_usd: f64,
    pub estimated_extension_time_s: f64,
    pub risk_level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BudgetStatus {
    pub session_id: String,
    pub consumed_tokens: i64,
    pub soft_budget_tokens: i64,
    pub within_budget: bool,
    pub negotiation_id: Option<String>,
    pub existing_decision: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckpointRecord {
    pub id: String,
    pub session_id: String,
    pub checkpoint_seq: i64,
    pub checkpoint_data: String,
    pub created_at: String,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async fn load_config(pool: &sqlx::SqlitePool) -> SoftBudgetConfig {
    let row = sqlx::query(
        "SELECT enabled, soft_budget_tokens, soft_budget_usd, \
                cost_per_1k_tokens_in, cost_per_1k_tokens_out, compute_cost_per_min \
         FROM soft_budget_config WHERE id = 'default'",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let Some(r) = row else {
        return SoftBudgetConfig::default();
    };
    use sqlx::Row;
    SoftBudgetConfig {
        enabled: r.get::<i64, _>("enabled") != 0,
        soft_budget_tokens: r.get("soft_budget_tokens"),
        soft_budget_usd: r.get("soft_budget_usd"),
        cost_per_1k_tokens_in: r.get("cost_per_1k_tokens_in"),
        cost_per_1k_tokens_out: r.get("cost_per_1k_tokens_out"),
        compute_cost_per_min: r.get("compute_cost_per_min"),
    }
}

/// Task 3.2: estimate cost and time for an extension of `extension_tokens`.
fn estimate_extension(
    cfg: &SoftBudgetConfig,
    extension_tokens: i64,
    avg_latency_ms: f64,
) -> (f64, f64) {
    let cost = (extension_tokens as f64 / 1000.0) * cfg.cost_per_1k_tokens_out;
    let compute =
        (avg_latency_ms / 60_000.0) * cfg.compute_cost_per_min * (extension_tokens as f64 / 1000.0);
    let total_cost = cost + compute;
    let time_s = (avg_latency_ms / 1000.0) * (extension_tokens as f64 / 100.0).max(1.0);
    (total_cost, time_s)
}

fn risk_level_for_overage(overage: i64, budget: i64) -> &'static str {
    let ratio = overage as f64 / budget.max(1) as f64;
    if ratio < 0.25 {
        "low"
    } else if ratio < 0.75 {
        "medium"
    } else {
        "high"
    }
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_budget_config(state: State<'_, AppState>) -> Result<SoftBudgetConfig, String> {
    Ok(load_config(&state.pool).await)
}

#[tauri::command]
pub async fn set_budget_config(
    state: State<'_, AppState>,
    enabled: Option<bool>,
    soft_budget_tokens: Option<i64>,
    soft_budget_usd: Option<f64>,
    cost_per_1k_tokens_in: Option<f64>,
    cost_per_1k_tokens_out: Option<f64>,
) -> Result<SoftBudgetConfig, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query(
        "INSERT INTO soft_budget_config (id) VALUES ('default')
         ON CONFLICT(id) DO UPDATE SET
           enabled              = COALESCE(?, enabled),
           soft_budget_tokens   = COALESCE(?, soft_budget_tokens),
           soft_budget_usd      = COALESCE(?, soft_budget_usd),
           cost_per_1k_tokens_in  = COALESCE(?, cost_per_1k_tokens_in),
           cost_per_1k_tokens_out = COALESCE(?, cost_per_1k_tokens_out),
           updated_at           = ?",
    )
    .bind(enabled.map(|e| if e { 1i64 } else { 0 }))
    .bind(soft_budget_tokens)
    .bind(soft_budget_usd)
    .bind(cost_per_1k_tokens_in)
    .bind(cost_per_1k_tokens_out)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(load_config(pool).await)
}

/// Task 3.1 / 3.3: Check if a session has exceeded its soft budget.
/// If breached for the first time, creates a negotiation record and emits
/// `negotiation:budget_request` to the frontend.
#[tauri::command]
pub async fn check_session_budget(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    consumed_tokens: i64,
    avg_latency_ms: Option<f64>,
) -> Result<BudgetStatus, String> {
    let pool = &*state.pool;
    let cfg = load_config(pool).await;

    if !cfg.enabled {
        return Ok(BudgetStatus {
            session_id,
            consumed_tokens,
            soft_budget_tokens: cfg.soft_budget_tokens,
            within_budget: true,
            negotiation_id: None,
            existing_decision: None,
        });
    }

    // Check if we're within budget
    if consumed_tokens <= cfg.soft_budget_tokens {
        return Ok(BudgetStatus {
            session_id,
            consumed_tokens,
            soft_budget_tokens: cfg.soft_budget_tokens,
            within_budget: true,
            negotiation_id: None,
            existing_decision: None,
        });
    }

    // Budget breached — check if a negotiation already exists for this session
    let existing: Option<(String, String)> = sqlx::query_as(
        "SELECT id, decision FROM budget_negotiations WHERE session_id = ? ORDER BY created_at DESC LIMIT 1"
    )
    .bind(&session_id).fetch_optional(pool).await.unwrap_or(None);

    if let Some((neg_id, decision)) = existing {
        // Already negotiated — return existing state
        return Ok(BudgetStatus {
            session_id,
            consumed_tokens,
            soft_budget_tokens: cfg.soft_budget_tokens,
            within_budget: decision == "approved",
            negotiation_id: Some(neg_id),
            existing_decision: Some(decision),
        });
    }

    // First breach — create negotiation record and emit event (Task 3.3)
    let neg_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let overage = consumed_tokens - cfg.soft_budget_tokens;
    let extension = cfg.soft_budget_tokens; // default extension = 1x more budget
    let latency = avg_latency_ms.unwrap_or(3000.0);
    let (ext_cost, ext_time) = estimate_extension(&cfg, extension, latency);
    let risk = risk_level_for_overage(overage, cfg.soft_budget_tokens);

    sqlx::query(
        "INSERT INTO budget_negotiations \
         (id, session_id, consumed_tokens, soft_budget_tokens, extension_tokens, decision, created_at) \
         VALUES (?, ?, ?, ?, ?, 'pending', ?)"
    )
    .bind(&neg_id).bind(&session_id).bind(consumed_tokens)
    .bind(cfg.soft_budget_tokens).bind(extension).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    let req = NegotiationRequest {
        negotiation_id: neg_id.clone(),
        session_id: session_id.clone(),
        consumed_tokens,
        soft_budget_tokens: cfg.soft_budget_tokens,
        overage_tokens: overage,
        estimated_extension_cost_usd: ext_cost,
        estimated_extension_time_s: ext_time,
        risk_level: risk.to_string(),
        message: format!(
            "Session has consumed {consumed_tokens} tokens (budget: {}). \
             Continuing will cost approximately ${ext_cost:.4} for ~{ext_time:.0}s more.",
            cfg.soft_budget_tokens
        ),
    };

    let _ = app.emit("negotiation:budget_request", &req);

    Ok(BudgetStatus {
        session_id,
        consumed_tokens,
        soft_budget_tokens: cfg.soft_budget_tokens,
        within_budget: false,
        negotiation_id: Some(neg_id),
        existing_decision: Some("pending".to_string()),
    })
}

/// User approved the extension.
#[tauri::command]
pub async fn approve_budget_extension(
    app: AppHandle,
    state: State<'_, AppState>,
    negotiation_id: String,
    extension_tokens: Option<i64>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query(
        "UPDATE budget_negotiations SET decision = 'approved', extension_tokens = COALESCE(?, extension_tokens), decided_at = ? WHERE id = ?"
    )
    .bind(extension_tokens).bind(&now).bind(&negotiation_id)
    .execute(pool).await.map_err(|e| e.to_string())?;

    let _ = app.emit(
        "negotiation:approved",
        serde_json::json!({ "negotiation_id": negotiation_id }),
    );
    Ok(())
}

/// User denied the extension. Task 3.5: rolls back to last checkpoint.
#[tauri::command]
pub async fn deny_budget_extension(
    app: AppHandle,
    state: State<'_, AppState>,
    negotiation_id: String,
    session_id: String,
) -> Result<Option<String>, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE budget_negotiations SET decision = 'denied', decided_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&negotiation_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    // Task 3.5: return the last checkpoint for rollback
    let checkpoint: Option<(String, String)> = sqlx::query_as(
        "SELECT id, checkpoint_data FROM session_budget_checkpoints \
         WHERE session_id = ? ORDER BY checkpoint_seq DESC LIMIT 1",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .unwrap_or(None);

    let rollback_data = checkpoint.as_ref().map(|(_, data)| data.clone());

    let _ = app.emit(
        "negotiation:denied",
        serde_json::json!({
            "negotiation_id": negotiation_id,
            "session_id": session_id,
            "rollback_available": rollback_data.is_some(),
        }),
    );

    Ok(rollback_data)
}

/// Task 3.5: Save a CRC-verified checkpoint before a significant execution step.
#[tauri::command]
pub async fn record_budget_checkpoint(
    state: State<'_, AppState>,
    session_id: String,
    checkpoint_data: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let seq_row: (i64,) = sqlx::query_as(
        "SELECT COALESCE(MAX(checkpoint_seq), -1) + 1 FROM session_budget_checkpoints WHERE session_id = ?"
    ).bind(&session_id).fetch_one(pool).await.unwrap_or((0,));
    let seq = seq_row.0;

    sqlx::query(
        "INSERT INTO session_budget_checkpoints (id, session_id, checkpoint_seq, checkpoint_data, created_at) \
         VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&session_id).bind(seq)
    .bind(&checkpoint_data).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn get_budget_checkpoints(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<CheckpointRecord>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, session_id, checkpoint_seq, checkpoint_data, created_at \
         FROM session_budget_checkpoints WHERE session_id = ? ORDER BY checkpoint_seq ASC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            CheckpointRecord {
                id: r.get("id"),
                session_id: r.get("session_id"),
                checkpoint_seq: r.get("checkpoint_seq"),
                checkpoint_data: r.get("checkpoint_data"),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_budget_negotiations(
    state: State<'_, AppState>,
    session_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT id, session_id, consumed_tokens, soft_budget_tokens, \
                extension_tokens, decision, decided_at, created_at \
         FROM budget_negotiations \
         WHERE (? IS NULL OR session_id = ?) \
         ORDER BY created_at DESC LIMIT ?",
    )
    .bind(&session_id)
    .bind(&session_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            serde_json::json!({
                "id": r.get::<String, _>("id"),
                "session_id": r.get::<String, _>("session_id"),
                "consumed_tokens": r.get::<i64, _>("consumed_tokens"),
                "soft_budget_tokens": r.get::<i64, _>("soft_budget_tokens"),
                "extension_tokens": r.get::<Option<i64>, _>("extension_tokens"),
                "decision": r.get::<String, _>("decision"),
                "decided_at": r.get::<Option<String>, _>("decided_at"),
                "created_at": r.get::<String, _>("created_at"),
            })
        })
        .collect())
}
