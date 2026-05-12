// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 36 — Negotiated Autonomy Protocol

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentProposal {
    pub id: String,
    pub session_id: String,
    pub round: i64,
    pub proposer: String,
    pub current_profile: String,
    pub goal_completion_pct: f64,
    pub current_cost_usd: f64,
    pub proposed_additional_cost_usd: f64,
    pub proposed_additional_time_sec: i64,
    pub proposed_profile_upgrade: Option<String>,
    pub rationale: String,
    pub steps_requiring_upgrade: Vec<String>,
    pub status: String,
    pub human_response: Option<String>,
    pub expires_at: String,
    pub responded_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateProposalInput {
    pub session_id: String,
    pub current_profile: String,
    pub goal_completion_pct: f64,
    pub current_cost_usd: f64,
    pub proposed_additional_cost_usd: f64,
    pub proposed_additional_time_sec: i64,
    pub proposed_profile_upgrade: Option<String>,
    pub rationale: String,
    pub steps_requiring_upgrade: Vec<String>,
    pub expires_in_secs: Option<i64>,
    pub round: Option<i64>,
    pub proposer: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RespondInput {
    pub proposal_id: String,
    pub response: String,   // accept | accept_all | decline | renegotiate | abort
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NegotiationPreferences {
    pub max_rounds: i64,
    pub default_expiry_secs: i64,
    pub auto_decline_on_expiry: bool,
    pub notify_on_proposal: bool,
}

// ── Row mapper ────────────────────────────────────────────────────────────────

fn map_proposal(row: &sqlx::sqlite::SqliteRow) -> AgentProposal {
    let steps_json: String = row.get("steps_requiring_upgrade");
    let steps: Vec<String> = serde_json::from_str(&steps_json).unwrap_or_default();
    AgentProposal {
        id:                          row.get("id"),
        session_id:                  row.get("session_id"),
        round:                       row.get("round"),
        proposer:                    row.get("proposer"),
        current_profile:             row.get("current_profile"),
        goal_completion_pct:         row.get("goal_completion_pct"),
        current_cost_usd:            row.get("current_cost_usd"),
        proposed_additional_cost_usd: row.get("proposed_additional_cost_usd"),
        proposed_additional_time_sec: row.get("proposed_additional_time_sec"),
        proposed_profile_upgrade:    row.get("proposed_profile_upgrade"),
        rationale:                   row.get("rationale"),
        steps_requiring_upgrade:     steps,
        status:                      row.get("status"),
        human_response:              row.get("human_response"),
        expires_at:                  row.get("expires_at"),
        responded_at:                row.get("responded_at"),
        created_at:                  row.get("created_at"),
    }
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn create_agent_proposal(
    state: State<'_, AppState>,
    input: CreateProposalInput,
) -> Result<AgentProposal, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now();
    let expiry_secs = input.expires_in_secs.unwrap_or(300);
    let expires_at = (now + chrono::Duration::seconds(expiry_secs))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let created_at = now.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let round = input.round.unwrap_or(1);
    let proposer = input.proposer.clone().unwrap_or_else(|| "agent".to_string());
    let steps_json = serde_json::to_string(&input.steps_requiring_upgrade)
        .unwrap_or_else(|_| "[]".to_string());

    sqlx::query(
        r#"INSERT INTO negotiation_proposals
           (id, session_id, round, proposer, current_profile, goal_completion_pct,
            current_cost_usd, proposed_additional_cost_usd, proposed_additional_time_sec,
            proposed_profile_upgrade, rationale, steps_requiring_upgrade,
            status, expires_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)"#
    )
    .bind(&id).bind(&input.session_id).bind(round).bind(&proposer)
    .bind(&input.current_profile).bind(input.goal_completion_pct)
    .bind(input.current_cost_usd).bind(input.proposed_additional_cost_usd)
    .bind(input.proposed_additional_time_sec).bind(&input.proposed_profile_upgrade)
    .bind(&input.rationale).bind(&steps_json).bind(&expires_at).bind(&created_at)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(AgentProposal {
        id, session_id: input.session_id, round, proposer,
        current_profile: input.current_profile,
        goal_completion_pct: input.goal_completion_pct,
        current_cost_usd: input.current_cost_usd,
        proposed_additional_cost_usd: input.proposed_additional_cost_usd,
        proposed_additional_time_sec: input.proposed_additional_time_sec,
        proposed_profile_upgrade: input.proposed_profile_upgrade,
        rationale: input.rationale,
        steps_requiring_upgrade: input.steps_requiring_upgrade,
        status: "pending".to_string(),
        human_response: None, expires_at, responded_at: None, created_at,
    })
}

#[tauri::command]
pub async fn list_pending_proposals(
    state: State<'_, AppState>,
) -> Result<Vec<AgentProposal>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    expire_proposals(pool).await;

    let rows = sqlx::query(
        r#"SELECT id, session_id, round, proposer, current_profile, goal_completion_pct,
                  current_cost_usd, proposed_additional_cost_usd, proposed_additional_time_sec,
                  proposed_profile_upgrade, rationale, steps_requiring_upgrade,
                  status, human_response, expires_at, responded_at, created_at
           FROM negotiation_proposals WHERE status = 'pending' ORDER BY created_at ASC"#
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.iter().map(map_proposal).collect())
}

#[tauri::command]
pub async fn respond_to_proposal(
    state: State<'_, AppState>,
    input: RespondInput,
) -> Result<AgentProposal, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let valid = ["accept", "accept_all", "decline", "renegotiate", "abort"];
    if !valid.contains(&input.response.as_str()) {
        return Err(format!("Invalid response: {}", input.response));
    }
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    sqlx::query(
        "UPDATE negotiation_proposals SET status=?, human_response=?, responded_at=? WHERE id=? AND status='pending'"
    )
    .bind(&input.response).bind(&input.notes).bind(&now).bind(&input.proposal_id)
    .execute(pool).await.map_err(|e| e.to_string())?;

    fetch_proposal(pool, &input.proposal_id).await
}

#[tauri::command]
pub async fn get_proposal(
    state: State<'_, AppState>,
    proposal_id: String,
) -> Result<AgentProposal, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    fetch_proposal(pool, &proposal_id).await
}

#[tauri::command]
pub async fn list_negotiation_log(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<AgentProposal>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let rows = sqlx::query(
        r#"SELECT id, session_id, round, proposer, current_profile, goal_completion_pct,
                  current_cost_usd, proposed_additional_cost_usd, proposed_additional_time_sec,
                  proposed_profile_upgrade, rationale, steps_requiring_upgrade,
                  status, human_response, expires_at, responded_at, created_at
           FROM negotiation_proposals WHERE session_id=? ORDER BY created_at ASC"#
    ).bind(&session_id).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.iter().map(map_proposal).collect())
}

#[tauri::command]
pub async fn get_negotiation_preferences(
    state: State<'_, AppState>,
) -> Result<NegotiationPreferences, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query(
        "SELECT max_rounds, default_expiry_secs, auto_decline_on_expiry, notify_on_proposal FROM negotiation_preferences WHERE id=1"
    ).fetch_one(pool).await.map_err(|e| e.to_string())?;

    Ok(NegotiationPreferences {
        max_rounds:            row.get("max_rounds"),
        default_expiry_secs:   row.get("default_expiry_secs"),
        auto_decline_on_expiry: row.get::<i64, _>("auto_decline_on_expiry") != 0,
        notify_on_proposal:    row.get::<i64, _>("notify_on_proposal") != 0,
    })
}

#[tauri::command]
pub async fn update_negotiation_preferences(
    state: State<'_, AppState>,
    prefs: NegotiationPreferences,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE negotiation_preferences SET max_rounds=?, default_expiry_secs=?, auto_decline_on_expiry=?, notify_on_proposal=?, updated_at=datetime('now') WHERE id=1"
    )
    .bind(prefs.max_rounds).bind(prefs.default_expiry_secs)
    .bind(if prefs.auto_decline_on_expiry { 1i64 } else { 0 })
    .bind(if prefs.notify_on_proposal { 1i64 } else { 0 })
    .execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── Internal helpers ──────────────────────────────────────────────────────────

async fn fetch_proposal(pool: &sqlx::SqlitePool, id: &str) -> Result<AgentProposal, String> {
    let row = sqlx::query(
        r#"SELECT id, session_id, round, proposer, current_profile, goal_completion_pct,
                  current_cost_usd, proposed_additional_cost_usd, proposed_additional_time_sec,
                  proposed_profile_upgrade, rationale, steps_requiring_upgrade,
                  status, human_response, expires_at, responded_at, created_at
           FROM negotiation_proposals WHERE id=?"#
    ).bind(id).fetch_one(pool).await.map_err(|e| e.to_string())?;
    Ok(map_proposal(&row))
}

async fn expire_proposals(pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let _ = sqlx::query(
        "UPDATE negotiation_proposals SET status='expired' WHERE status='pending' AND expires_at < ?"
    ).bind(now).execute(pool).await;
}
