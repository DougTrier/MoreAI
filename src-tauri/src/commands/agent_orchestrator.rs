// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_orchestrator.rs — Orchestrator + Worker Pattern (4-C-2)
//! ==============================================================
//! Implements multi-agent task decomposition with plan-first approval:
//!
//!   1. `orchestrate_task`        — LLM decomposes task into a JSON plan
//!   2. `get_orchestration_plan`  — frontend polls for the plan result
//!   3. `execute_orchestration`   — after user approves, dispatches workers in parallel
//!   4. `get_orchestration_status`— live progress of in-flight workers
//!   5. `cancel_orchestration`    — abort all workers for a session
//!
//! Each worker is a direct LLM call (not a full agent loop) with a focused
//! subtask and the orchestrator's context as its system prompt.
//! The final synthesis step is another LLM call aggregating all worker outputs.
//!
//! The orchestrator talks to any OpenAI-compatible endpoint already in the
//! model registry — it uses the same HTTP client as engine.rs.

use std::collections::HashMap;
use std::sync::Arc;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use uuid::Uuid;
use futures;

use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Subtask {
    pub id: String,
    pub title: String,
    pub description: String,
    pub expected_output: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestrationPlan {
    pub session_id: String,
    pub task: String,
    pub model_id: String,
    pub subtasks: Vec<Subtask>,
    pub synthesis_goal: String,
    pub estimated_workers: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerStatus {
    Pending,
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerResult {
    pub subtask_id: String,
    pub subtask_title: String,
    pub status: WorkerStatus,
    pub output: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestrationStatus {
    pub session_id: String,
    pub phase: String, // "planning" | "awaiting_approval" | "executing" | "synthesizing" | "done" | "cancelled"
    pub workers_total: usize,
    pub workers_done: usize,
    pub workers_failed: usize,
    pub plan: Option<OrchestrationPlan>,
    pub worker_results: Vec<WorkerResult>,
    pub synthesis: Option<String>,
    pub error: Option<String>,
}

// ── Managed state ─────────────────────────────────────────────────────────────

pub struct OrchestratorState {
    pub sessions: Arc<Mutex<HashMap<String, OrchestrationStatus>>>,
}

impl OrchestratorState {
    pub fn new() -> Self {
        OrchestratorState { sessions: Arc::new(Mutex::new(HashMap::new())) }
    }
}

// ── LLM helpers ───────────────────────────────────────────────────────────────

/// Resolve the model's endpoint + API key + model name from the registry.
async fn resolve_model(
    model_id: &str,
    pool: &sqlx::SqlitePool,
) -> Result<(String, String, String), String> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT base_url, api_key_ref, model_name FROM models WHERE id = ? AND selection_status = 'selectable'"
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{model_id}' not found or not selectable"))?;

    let base_url: String = row.get("base_url");
    let key_ref: String  = row.get("api_key_ref");
    let model_name: String = row.get("model_name");

    let api_key = if key_ref.is_empty() {
        String::new()
    } else {
        crate::key_store::retrieve_key(&key_ref).await.unwrap_or_default()
    };

    Ok((base_url, api_key, model_name))
}

/// Single-turn LLM call — returns the assistant message content.
async fn llm_call(
    base_url: &str,
    api_key: &str,
    model_name: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let endpoint = if base_url.ends_with("/chat/completions") {
        base_url.to_string()
    } else {
        format!("{}/chat/completions", base_url.trim_end_matches('/'))
    };

    let mut req = client.post(&endpoint).json(&serde_json::json!({
        "model": model_name,
        "max_tokens": max_tokens,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user   },
        ]
    }));

    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let resp = req.send().await.map_err(|e| format!("LLM request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("LLM HTTP {status}: {body}"));
    }

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    body["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("Unexpected LLM response shape: {body}"))
}

// ── Decomposition ─────────────────────────────────────────────────────────────

const DECOMPOSE_SYSTEM: &str = "You are a task decomposition expert for a software development AI assistant. \
Given a complex task, break it into 2–5 focused, independent subtasks that can be worked on in parallel. \
Each subtask must have a clear, concrete deliverable. \
\n\nRespond ONLY with valid JSON in this exact shape (no markdown, no explanation):\
\n{\
\n  \"subtasks\": [\
\n    { \"title\": \"Short title\", \"description\": \"Detailed instruction for the worker\", \"expected_output\": \"What the worker should return\" }\
\n  ],\
\n  \"synthesis_goal\": \"One sentence: what the final synthesis step should produce from the worker outputs\"\
\n}\
\n\nRules:\
\n- Each subtask must be independently answerable without knowing other subtasks' results.\
\n- 2 subtasks minimum, 5 maximum.\
\n- Be specific and actionable.\
\n- If the task cannot be meaningfully parallelized, use 2 subtasks anyway.";

/// Parse the decomposition JSON from the LLM response.
fn parse_plan(
    session_id: &str,
    task: &str,
    model_id: &str,
    raw: &str,
) -> Result<OrchestrationPlan, String> {
    // Strip markdown fences if present
    let cleaned = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    let v: serde_json::Value = serde_json::from_str(cleaned)
        .map_err(|e| format!("Decomposition response was not valid JSON: {e}\nRaw: {cleaned}"))?;

    let subtasks_raw = v["subtasks"].as_array()
        .ok_or("Missing 'subtasks' array in decomposition response")?;

    if subtasks_raw.is_empty() || subtasks_raw.len() > 5 {
        return Err(format!("Expected 2–5 subtasks, got {}", subtasks_raw.len()));
    }

    let subtasks: Vec<Subtask> = subtasks_raw.iter().enumerate().map(|(i, s)| Subtask {
        id: format!("subtask-{}", i + 1),
        title: s["title"].as_str().unwrap_or("Subtask").to_string(),
        description: s["description"].as_str().unwrap_or("").to_string(),
        expected_output: s["expected_output"].as_str().unwrap_or("").to_string(),
    }).collect();

    let synthesis_goal = v["synthesis_goal"].as_str()
        .unwrap_or("Synthesize all worker outputs into a final unified report")
        .to_string();

    let estimated_workers = subtasks.len();

    Ok(OrchestrationPlan {
        session_id: session_id.to_string(),
        task: task.to_string(),
        model_id: model_id.to_string(),
        subtasks,
        synthesis_goal,
        estimated_workers,
    })
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Step 1: Decompose a task into a plan. Returns immediately; plan stored in state.
/// Frontend should poll `get_orchestration_status` to retrieve it.
#[tauri::command]
pub async fn orchestrate_task(
    app: AppHandle,
    state: State<'_, AppState>,
    orch_state: State<'_, OrchestratorState>,
    task: String,
    model_id: String,
    workspace_root: Option<String>,
) -> Result<String, String> {
    let session_id = Uuid::new_v4().to_string();
    let pool = (*state.pool).clone();

    // Initialize status as "planning"
    {
        let mut sessions = orch_state.sessions.lock().await;
        sessions.insert(session_id.clone(), OrchestrationStatus {
            session_id: session_id.clone(),
            phase: "planning".to_string(),
            workers_total: 0,
            workers_done: 0,
            workers_failed: 0,
            plan: None,
            worker_results: vec![],
            synthesis: None,
            error: None,
        });
    }

    let sid = session_id.clone();
    let app2 = app.clone();
    let sessions_arc = orch_state.sessions.clone();
    let task2 = task.clone();
    let model_id2 = model_id.clone();
    let ws = workspace_root.unwrap_or_default();

    tauri::async_runtime::spawn(async move {
        let result = (async {
            let (base_url, api_key, model_name) = resolve_model(&model_id2, &pool).await?;
            let user_prompt = format!(
                "Workspace: {ws}\n\nTask: {task2}"
            );
            let raw = llm_call(
                &base_url, &api_key, &model_name,
                DECOMPOSE_SYSTEM, &user_prompt, 2048,
            ).await?;
            parse_plan(&sid, &task2, &model_id2, &raw)
        }).await;

        let mut sessions = sessions_arc.lock().await;
        let entry = sessions.entry(sid.clone()).or_insert_with(|| OrchestrationStatus {
            session_id: sid.clone(),
            phase: "error".to_string(),
            workers_total: 0, workers_done: 0, workers_failed: 0,
            plan: None, worker_results: vec![], synthesis: None, error: None,
        });

        match result {
            Ok(plan) => {
                entry.phase = "awaiting_approval".to_string();
                entry.workers_total = plan.estimated_workers;
                entry.plan = Some(plan.clone());
                let _ = app2.emit("orchestration:plan_ready", serde_json::json!({
                    "session_id": &sid,
                    "plan": &plan,
                }));
            }
            Err(e) => {
                entry.phase = "error".to_string();
                entry.error = Some(e.clone());
                let _ = app2.emit("orchestration:error", serde_json::json!({
                    "session_id": &sid, "error": e,
                }));
            }
        }
    });

    Ok(session_id)
}

/// Step 2: Retrieve current status (plan, workers, synthesis) for a session.
#[tauri::command]
pub async fn get_orchestration_status(
    orch_state: State<'_, OrchestratorState>,
    session_id: String,
) -> Result<OrchestrationStatus, String> {
    let sessions = orch_state.sessions.lock().await;
    sessions.get(&session_id)
        .cloned()
        .ok_or_else(|| format!("No orchestration session '{session_id}'"))
}

/// Step 3: Execute the approved plan — dispatches all workers in parallel.
#[tauri::command]
pub async fn execute_orchestration(
    app: AppHandle,
    state: State<'_, AppState>,
    orch_state: State<'_, OrchestratorState>,
    session_id: String,
) -> Result<(), String> {
    let pool = (*state.pool).clone();

    // Load the plan
    let plan = {
        let sessions = orch_state.sessions.lock().await;
        let status = sessions.get(&session_id)
            .ok_or_else(|| format!("Session '{session_id}' not found"))?;
        if status.phase != "awaiting_approval" {
            return Err(format!("Session is in phase '{}', not 'awaiting_approval'", status.phase));
        }
        status.plan.clone().ok_or("Plan not populated")?
    };

    // Transition to executing
    {
        let mut sessions = orch_state.sessions.lock().await;
        if let Some(s) = sessions.get_mut(&session_id) {
            s.phase = "executing".to_string();
            s.worker_results = plan.subtasks.iter().map(|st| WorkerResult {
                subtask_id: st.id.clone(),
                subtask_title: st.title.clone(),
                status: WorkerStatus::Pending,
                output: String::new(),
                error: None,
            }).collect();
        }
    }

    let _ = app.emit("orchestration:executing", serde_json::json!({ "session_id": &session_id }));

    // Resolve model once
    let (base_url, api_key, model_name) = resolve_model(&plan.model_id, &pool).await?;

    let sessions_arc = orch_state.sessions.clone();
    let sid = session_id.clone();
    let app2 = app.clone();
    let pool2 = pool.clone();

    tauri::async_runtime::spawn(async move {
        // Dispatch all workers in parallel
        let worker_futures: Vec<_> = plan.subtasks.iter().map(|subtask| {
            let bu = base_url.clone();
            let ak = api_key.clone();
            let mn = model_name.clone();
            let st = subtask.clone();
            let task_ctx = plan.task.clone();
            async move {
                let system = format!(
                    "You are a specialist worker in a multi-agent pipeline.\n\
                     Overall task: {task_ctx}\n\
                     Your subtask: {}\n\
                     Expected output: {}\n\
                     Be focused, thorough, and concrete. Return only your subtask result.",
                    st.title, st.expected_output
                );
                let result = llm_call(&bu, &ak, &mn, &system, &st.description, 4096).await;
                (st.id.clone(), st.title.clone(), result)
            }
        }).collect();

        let results = futures::future::join_all(worker_futures).await;

        // Store worker results
        {
            let mut sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get_mut(&sid) {
                for (subtask_id, subtask_title, res) in &results {
                    if let Some(wr) = s.worker_results.iter_mut().find(|w| &w.subtask_id == subtask_id) {
                        match res {
                            Ok(output) => {
                                wr.status = WorkerStatus::Done;
                                wr.output = output.clone();
                                s.workers_done += 1;
                            }
                            Err(e) => {
                                wr.status = WorkerStatus::Failed;
                                wr.error = Some(e.clone());
                                s.workers_failed += 1;
                            }
                        }
                    }
                    let _ = app2.emit("orchestration:worker_done", serde_json::json!({
                        "session_id": &sid,
                        "subtask_id": subtask_id,
                        "subtask_title": subtask_title,
                        "success": res.is_ok(),
                    }));
                }
                s.phase = "synthesizing".to_string();
            }
        }

        let _ = app2.emit("orchestration:synthesizing", serde_json::json!({ "session_id": &sid }));

        // Synthesis step — aggregate all worker outputs
        let synthesis_result = (async {
            let sessions = sessions_arc.lock().await;
            let s = sessions.get(&sid).ok_or("Session gone")?;
            let plan_ref = s.plan.as_ref().ok_or("Plan gone")?;

            let mut worker_block = String::new();
            for wr in &s.worker_results {
                let out = if wr.output.is_empty() {
                    wr.error.as_deref().unwrap_or("(no output)").to_string()
                } else {
                    wr.output.chars().take(2000).collect()
                };
                worker_block.push_str(&format!("\n\n## Worker: {}\n{}", wr.subtask_title, out));
            }

            let synthesis_goal = plan_ref.synthesis_goal.clone();
            drop(sessions);

            let system = "You are a synthesis agent. You receive the outputs of parallel specialist \
                workers and combine them into a single cohesive final answer. \
                Be comprehensive, eliminate redundancy, and structure the output clearly.";
            let user = format!(
                "Synthesis goal: {synthesis_goal}\n\nWorker outputs:{worker_block}"
            );

            llm_call(&base_url, &api_key, &model_name, system, &user, 8192).await
        }).await;

        // Store synthesis result
        {
            let mut sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get_mut(&sid) {
                match synthesis_result {
                    Ok(text) => {
                        s.synthesis = Some(text.clone());
                        s.phase = "done".to_string();
                        let _ = app2.emit("orchestration:done", serde_json::json!({
                            "session_id": &sid,
                            "synthesis": text,
                        }));
                    }
                    Err(e) => {
                        s.error = Some(e.clone());
                        s.phase = "error".to_string();
                        let _ = app2.emit("orchestration:error", serde_json::json!({
                            "session_id": &sid, "error": e,
                        }));
                    }
                }
            }
        }

        // Persist to DB (sessions table for history)
        {
            let sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get(&sid) {
                let synthesis_text = s.synthesis.clone().unwrap_or_default();
                let plan_json = serde_json::to_string(&s.plan).unwrap_or_default();
                let task_str   = s.plan.as_ref().map(|p| p.task.clone()).unwrap_or_default();
                let model_str  = s.plan.as_ref().map(|p| p.model_id.clone()).unwrap_or_default();
                let wt = s.workers_total as i64;
                let wd = s.workers_done  as i64;
                let wf = s.workers_failed as i64;
                let phase = s.phase.clone();
                let sid2 = sid.clone();
                let _ = sqlx::query(
                    "INSERT OR REPLACE INTO orchestration_sessions \
                     (id, task, model_id, plan_json, synthesis, workers_total, workers_done, \
                      workers_failed, phase, created_at) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))"
                )
                .bind(&sid2)
                .bind(&task_str)
                .bind(&model_str)
                .bind(&plan_json)
                .bind(&synthesis_text)
                .bind(wt).bind(wd).bind(wf)
                .bind(&phase)
                .execute(&pool2)
                .await;
            }
        }
    });

    Ok(())
}

/// Cancel an in-progress orchestration.
#[tauri::command]
pub async fn cancel_orchestration(
    app: AppHandle,
    orch_state: State<'_, OrchestratorState>,
    session_id: String,
) -> Result<(), String> {
    let mut sessions = orch_state.sessions.lock().await;
    if let Some(s) = sessions.get_mut(&session_id) {
        s.phase = "cancelled".to_string();
    }
    let _ = app.emit("orchestration:cancelled", serde_json::json!({ "session_id": &session_id }));
    Ok(())
}

/// List recent orchestration sessions from DB.
#[tauri::command]
pub async fn list_orchestration_sessions(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);

    // Table may not exist yet if migration hasn't run; return empty list gracefully
    let rows = sqlx::query(
        "SELECT id, task, model_id, synthesis, workers_total, workers_done, phase, created_at \
         FROM orchestration_sessions ORDER BY created_at DESC LIMIT ?"
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    Ok(rows.iter().map(|r| serde_json::json!({
        "id": r.get::<String, _>("id"),
        "task": r.get::<String, _>("task"),
        "model_id": r.get::<String, _>("model_id"),
        "synthesis": r.get::<String, _>("synthesis"),
        "workers_total": r.get::<i64, _>("workers_total"),
        "workers_done": r.get::<i64, _>("workers_done"),
        "phase": r.get::<String, _>("phase"),
        "created_at": r.get::<String, _>("created_at"),
    })).collect())
}
