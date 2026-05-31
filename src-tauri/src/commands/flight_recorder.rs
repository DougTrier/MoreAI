// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! flight_recorder.rs — Unified Execution Timeline & Audit Package
//! ================================================================
//! Reads from execution_metrics, swarm_runs, swarm_branches, pipeline_runs,
//! and agent_traces to produce a unified chronological timeline for Run Intel.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct TimelineEvent {
    pub id: String,
    pub event_type: String, // model_call / swarm_branch / pipeline_step / agent_action
    pub label: String,
    pub session_id: Option<String>,
    pub model_id: Option<String>,
    pub status: String,
    pub latency_ms: Option<i64>,
    pub tokens_in: Option<i64>,
    pub tokens_out: Option<i64>,
    pub confidence_score: Option<f64>,
    pub timestamp: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FlightRecorderTimeline {
    pub events: Vec<TimelineEvent>,
    pub total_events: usize,
    pub total_latency_ms: i64,
    pub total_tokens: i64,
    pub error_count: i64,
}

/// Get unified execution timeline across all trace sources.
#[tauri::command]
pub async fn get_flight_recorder_timeline(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<FlightRecorderTimeline, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(100);
    let quarter = n / 4;

    // Model-level events from execution_metrics
    let model_events = sqlx::query!(
        r#"SELECT em.id, em.session_id, em.model_id, em.status,
                  COALESCE(em.latency_ms, 0) as latency_ms,
                  COALESCE(em.token_estimate_in, 0) as tokens_in,
                  COALESCE(em.token_estimate_out, 0) as tokens_out,
                  COALESCE(em.start_ts, '') as ts,
                  COALESCE(m.display_name, em.model_id) as label
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           ORDER BY em.start_ts DESC LIMIT ?"#,
        n
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut events: Vec<TimelineEvent> = model_events
        .into_iter()
        .map(|r| TimelineEvent {
            id: r.id,
            event_type: "model_call".to_string(),
            label: r.label,
            session_id: Some(r.session_id),
            model_id: Some(r.model_id),
            status: r.status,
            latency_ms: Some(r.latency_ms),
            tokens_in: Some(r.tokens_in),
            tokens_out: Some(r.tokens_out),
            confidence_score: None,
            timestamp: r.ts,
        })
        .collect();

    // Swarm branch events
    let swarm_events = sqlx::query!(
        r#"SELECT sb.id, sb.run_id, sb.model_id, sb.model_name, sb.status,
                  COALESCE(sb.latency_ms, 0) as latency_ms,
                  sb.created_at
           FROM swarm_branches sb
           ORDER BY sb.created_at DESC LIMIT ?"#,
        quarter
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for r in swarm_events {
        events.push(TimelineEvent {
            id: r.id.unwrap_or_default(),
            event_type: "swarm_branch".to_string(),
            label: format!("Swarm: {}", r.model_name.unwrap_or_default()),
            session_id: Some(r.run_id),
            model_id: r.model_id,
            status: r.status,
            latency_ms: Some(r.latency_ms),
            tokens_in: None,
            tokens_out: None,
            confidence_score: None,
            timestamp: r.created_at,
        });
    }

    // Pipeline step events
    let pipeline_events = sqlx::query!(
        r#"SELECT prs.id, prs.run_id, prs.step_id, prs.status,
                  prs.created_at
           FROM pipeline_run_steps prs
           ORDER BY prs.created_at DESC LIMIT ?"#,
        quarter
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for r in pipeline_events {
        events.push(TimelineEvent {
            id: r.id.unwrap_or_default(),
            event_type: "pipeline_step".to_string(),
            label: format!("Pipeline step: {}", r.step_id),
            session_id: Some(r.run_id),
            model_id: None,
            status: r.status,
            latency_ms: None,
            tokens_in: None,
            tokens_out: None,
            confidence_score: None,
            timestamp: r.created_at,
        });
    }

    // Agent traces
    let agent_events = sqlx::query!(
        r#"SELECT id, agent_id, session_id, action_type, latency_ms,
                  tokens_in, tokens_out, output_quality_score, created_at
           FROM agent_traces
           ORDER BY created_at DESC LIMIT ?"#,
        quarter
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for r in agent_events {
        events.push(TimelineEvent {
            id: r.id.unwrap_or_default(),
            event_type: "agent_action".to_string(),
            label: format!("{}: {}", r.agent_id, r.action_type),
            session_id: r.session_id,
            model_id: None,
            status: "complete".to_string(),
            latency_ms: r.latency_ms,
            tokens_in: r.tokens_in,
            tokens_out: r.tokens_out,
            confidence_score: r.output_quality_score,
            timestamp: r.created_at,
        });
    }

    // Sort by timestamp descending, take top N
    events.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    events.truncate(n as usize);

    let total_latency: i64 = events.iter().filter_map(|e| e.latency_ms).sum();
    let total_tokens: i64 = events.iter().filter_map(|e| e.tokens_out).sum();
    let error_count: i64 = events
        .iter()
        .filter(|e| e.status == "error" || e.status == "failed")
        .count() as i64;
    let total = events.len();

    Ok(FlightRecorderTimeline {
        events,
        total_events: total,
        total_latency_ms: total_latency,
        total_tokens,
        error_count,
    })
}

/// Record an agent trace entry.
#[tauri::command]
pub async fn record_agent_trace(
    agent_id: String,
    session_id: Option<String>,
    action_type: String,
    latency_ms: Option<i64>,
    tokens_in: Option<i64>,
    tokens_out: Option<i64>,
    quality_score: Option<f64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query!(
        r#"INSERT INTO agent_traces (id, agent_id, session_id, action_type, latency_ms, tokens_in, tokens_out, output_quality_score)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
        id, agent_id, session_id, action_type, latency_ms, tokens_in, tokens_out, quality_score
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(id)
}

/// Export audit package: a JSON dump of last 500 trace events.
#[tauri::command]
pub async fn export_audit_package(state: State<'_, AppState>) -> Result<String, String> {
    let timeline = get_flight_recorder_timeline(Some(500), state).await?;
    serde_json::to_string_pretty(&timeline).map_err(|e| e.to_string())
}

// ─── I0 Wiring: CLI Bus Flight Events ────────────────────────────────────────

/// Record a CLI bus dispatch event into `flight_events`.
/// Called from `cli_send()` immediately after governance passes and the
/// command is logged as "dispatched". Downstream: DNA layer (I1) and
/// topology map (I3) read from this table — not from `cli_commands` directly.
///
/// Uses `sqlx::query()` (not `sqlx::query!`) so compile-time schema
/// verification doesn't block the first run before migration 0255 is applied.
pub async fn record_cli_dispatch(
    command_id: &str,
    session_id: &str,
    source_agent: &str,
    target_agent: &str,
    intent: &str,
    command: &str,
    pool: &sqlx::SqlitePool,
) {
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        r#"INSERT INTO flight_events
               (id, command_id, session_id, source_agent, target_agent,
                intent, command, event_type, status, dispatched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'dispatch', 'dispatched', ?)"#,
    )
    .bind(id)
    .bind(command_id)
    .bind(session_id)
    .bind(source_agent)
    .bind(target_agent)
    .bind(intent)
    .bind(command)
    .bind(now)
    .execute(pool)
    .await;
}

/// Record the completion (or error) of a CLI bus dispatch.
/// Called after `dispatch_internal()` returns. Updates the dispatch row
/// rather than inserting a new one so each command has exactly one flight row.
///
/// Uses `sqlx::query()` (not `sqlx::query!`) — see `record_cli_dispatch` note.
pub async fn record_cli_completion(
    command_id: &str,
    status: &str, // "completed" | "error"
    error_msg: Option<&str>,
    dispatched_at: &str, // original timestamp for latency calculation
    pool: &sqlx::SqlitePool,
) {
    let now = chrono::Utc::now();
    let completed_at = now.to_rfc3339();
    let latency_ms: Option<i64> = chrono::DateTime::parse_from_rfc3339(dispatched_at)
        .ok()
        .map(|d| (now - d.with_timezone(&chrono::Utc)).num_milliseconds());
    let final_status = if status == "completed" {
        "completed"
    } else {
        "error"
    };
    let _ = sqlx::query(
        r#"UPDATE flight_events
           SET event_type   = 'completion',
               status       = ?,
               completed_at = ?,
               latency_ms   = ?,
               error_msg    = ?
           WHERE command_id = ? AND event_type = 'dispatch'"#,
    )
    .bind(final_status)
    .bind(completed_at)
    .bind(latency_ms)
    .bind(error_msg)
    .bind(command_id)
    .execute(pool)
    .await;
}
