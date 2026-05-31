// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! trace_writer.rs — Execution Trace Engine (Task 1)
//! =========================================================
//! Hooks into model adapter completion, pipeline executor, and swarm coordinator
//! to write trace rows automatically on every run.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct ExecutionTrace {
    pub id: String,
    pub session_id: String,
    pub model_id: String,
    pub task_type: String,
    pub latency_ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cache_hit: bool,
    pub confidence_score: Option<f64>,
    pub retries: i64,
    pub output_accepted: bool,
    pub error_message: Option<String>,
    pub created_at: String,
    pub context_tokens_saved: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct PipelineTrace {
    pub id: String,
    pub pipeline_id: String,
    pub run_id: String,
    pub step_index: i64,
    pub tool: String,
    pub model_id: Option<String>,
    pub latency_ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub status: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct SwarmTrace {
    pub id: String,
    pub swarm_id: String,
    pub branch_id: String,
    pub model_id: String,
    pub latency_ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub confidence_score: Option<f64>,
    pub branch_convergence: bool,
    pub status: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct AgentTrace {
    pub id: String,
    pub agent_id: String,
    pub session_id: String,
    pub action_type: String,
    pub latency_ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub tool_calls_json: String,
    pub output_quality_score: Option<f64>,
    pub created_at: String,
}

// ------------------------------------------------------------------
// Writer Hooks
// ------------------------------------------------------------------

pub async fn write_execution_trace(pool: &SqlitePool, trace: ExecutionTrace) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO execution_traces (id, session_id, model_id, task_type, latency_ms, tokens_in, tokens_out, cache_hit, confidence_score, retries, output_accepted, error_message, created_at, context_tokens_saved)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&trace.id).bind(&trace.session_id).bind(&trace.model_id).bind(&trace.task_type)
    .bind(trace.latency_ms).bind(trace.tokens_in).bind(trace.tokens_out)
    .bind(trace.cache_hit).bind(trace.confidence_score).bind(trace.retries)
    .bind(trace.output_accepted).bind(&trace.error_message).bind(&trace.created_at)
    .bind(trace.context_tokens_saved)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn write_pipeline_trace(pool: &SqlitePool, trace: PipelineTrace) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO pipeline_traces (id, pipeline_id, run_id, step_index, tool, model_id, latency_ms, tokens_in, tokens_out, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&trace.id).bind(&trace.pipeline_id).bind(&trace.run_id).bind(trace.step_index)
    .bind(&trace.tool).bind(&trace.model_id).bind(trace.latency_ms).bind(trace.tokens_in)
    .bind(trace.tokens_out).bind(&trace.status).bind(&trace.created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn write_swarm_trace(pool: &SqlitePool, trace: SwarmTrace) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO swarm_traces (id, swarm_id, branch_id, model_id, latency_ms, tokens_in, tokens_out, confidence_score, branch_convergence, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&trace.id).bind(&trace.swarm_id).bind(&trace.branch_id).bind(&trace.model_id)
    .bind(trace.latency_ms).bind(trace.tokens_in).bind(trace.tokens_out)
    .bind(trace.confidence_score).bind(trace.branch_convergence).bind(&trace.status).bind(&trace.created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn write_agent_trace(pool: &SqlitePool, trace: AgentTrace) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO agent_traces (id, agent_id, session_id, action_type, latency_ms, tokens_in, tokens_out, tool_calls_json, output_quality_score, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&trace.id).bind(&trace.agent_id).bind(&trace.session_id).bind(&trace.action_type)
    .bind(trace.latency_ms).bind(trace.tokens_in).bind(trace.tokens_out)
    .bind(&trace.tool_calls_json).bind(trace.output_quality_score).bind(&trace.created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ------------------------------------------------------------------
// Tauri Commands
// ------------------------------------------------------------------

#[tauri::command]
pub async fn get_execution_traces(
    _filters_json: String,
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<ExecutionTrace>, String> {
    // For simplicity, ignores filters_json right now
    let rows = sqlx::query_as::<_, ExecutionTrace>(
        "SELECT * FROM execution_traces ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_pipeline_traces(
    pipeline_id: String,
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<PipelineTrace>, String> {
    let rows = sqlx::query_as::<_, PipelineTrace>(
        "SELECT * FROM pipeline_traces WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .bind(pipeline_id)
    .bind(limit)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_swarm_traces(
    swarm_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<SwarmTrace>, String> {
    let rows = sqlx::query_as::<_, SwarmTrace>(
        "SELECT * FROM swarm_traces WHERE swarm_id = ? ORDER BY created_at DESC",
    )
    .bind(swarm_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_agent_traces(
    agent_id: String,
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<AgentTrace>, String> {
    let rows = sqlx::query_as::<_, AgentTrace>(
        "SELECT * FROM agent_traces WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .bind(agent_id)
    .bind(limit)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn replay_execution(
    trace_id: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // Reconstruct and re-run a captured execution from its trace record
    let trace = sqlx::query_as::<_, ExecutionTrace>("SELECT * FROM execution_traces WHERE id = ?")
        .bind(&trace_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|_| "Execution trace not found".to_string())?;

    // In a full implementation, we would extract the session logic, original prompt,
    // constraints, etc., and trigger the adapter. For now, simulate replay trigger.
    let replay_id = Uuid::new_v4().to_string();

    // Create new trace row manually for the replay
    let new_trace = ExecutionTrace {
        id: replay_id.clone(),
        session_id: format!("{}_replay", trace.session_id),
        model_id: trace.model_id.clone(),
        task_type: trace.task_type.clone(),
        latency_ms: trace.latency_ms,
        tokens_in: trace.tokens_in,
        tokens_out: trace.tokens_out,
        cache_hit: true, // Typically cache hits on replay
        confidence_score: trace.confidence_score,
        retries: 0,
        output_accepted: false,
        error_message: None,
        created_at: Utc::now().to_rfc3339(),
        context_tokens_saved: trace.context_tokens_saved,
    };

    write_execution_trace(&*state.pool, new_trace).await?;

    Ok(replay_id)
}
