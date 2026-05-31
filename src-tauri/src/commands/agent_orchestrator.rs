// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_orchestrator.rs — Orchestrate (lightweight read-only analysis pipeline)
//! ================================================================================
//! Phase 9.1: Orchestrate is a read-only analysis pipeline, NOT a Conductor.
//! Workers receive real source snippets and produce analysis; they cannot write
//! files, run commands, or call tools. Label this limitation in the UI.
//!
//!   1. `orchestrate_task`        — LLM decomposes task into a JSON plan
//!   2. `execute_orchestration`   — after user approves, dispatches workers in parallel
//!   3. `get_orchestration_status`— live progress of in-flight workers
//!   4. `cancel_orchestration`    — abort all workers for a session
//!
//! Workers use model_completion (Phase 7 central adapter — not a full agent loop).
//! Phase 9.2: workspace scanning is bound to a server-side approved capability.
//! Phase 9.7: cancellation tokens checked before scan, each worker, and synthesis.
//!
//! The orchestrator talks to any OpenAI-compatible endpoint already in the
//! model registry — it uses the same HTTP client as engine.rs.

use futures;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use uuid::Uuid;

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
    #[serde(default)]
    pub workspace_root: String,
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
    /// Phase 9.7: per-session cancellation flags.
    pub cancel_flags: Arc<Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>,
}

impl OrchestratorState {
    pub fn new() -> Self {
        OrchestratorState {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

// ── LLM helpers ───────────────────────────────────────────────────────────────

/// Resolve the model's endpoint + API key + model name from the registry.
#[allow(dead_code)]
async fn resolve_model(
    model_id: &str,
    pool: &sqlx::SqlitePool,
) -> Result<(String, String, String), String> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT endpoint_url, api_key_ref, model_name FROM models WHERE id = ? AND enabled = 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{model_id}' not found or not selectable"))?;

    let base_url: String = row.get("endpoint_url");
    let key_ref: String = row.get("api_key_ref");
    let model_name: String = row.get("model_name");

    let api_key = if key_ref.is_empty() {
        String::new()
    } else {
        crate::key_store::retrieve_key(&key_ref)
            .await
            .unwrap_or_default()
    };

    // Pre-flight: verify Ollama is reachable for local models.
    let is_local = base_url.contains("localhost") || base_url.contains("127.0.0.1");
    if is_local {
        let b = base_url.trim_end_matches('/');
        let root = if let Some(idx) = b.rfind("/v1") {
            &b[..idx]
        } else {
            b
        };
        let check_url = format!("{root}/api/tags");
        let reachable = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .build()
            .map_err(|e| e.to_string())?
            .get(&check_url)
            .send()
            .await
            .is_ok();
        if !reachable {
            return Err(format!(
                "Ollama is not running at {base_url}. Start it with `ollama serve` in a terminal, then try again."
            ));
        }
    }

    Ok((base_url, api_key, model_name))
}

/// Single-turn LLM call (superseded by model_completion::complete).
#[allow(dead_code)]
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

    let b = base_url.trim_end_matches('/');
    let endpoint = if b.ends_with("/chat/completions") {
        b.to_string()
    } else if b.ends_with("/v1") || b.contains("/v1/") {
        format!("{b}/chat/completions")
    } else {
        format!("{b}/v1/chat/completions")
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

    let resp = req
        .send()
        .await
        .map_err(|e| format!("LLM request failed: {e}"))?;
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
// Directories that are never useful to read for an audit.
const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    "dist",
    "build",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    "vendor",
];
// File extensions worth reading for code audits.
const READABLE_EXTS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "py", "toml", "json", "md", "sql", "html", "css", "yaml",
    "yml", "sh", "ps1",
];

/// Walk the workspace and gather real file content for a worker.
#[allow(dead_code)]
async fn gather_worker_context(
    workspace: &str,
    subtask_keywords: &str,
    char_budget: usize,
) -> String {
    // Canonicalize and validate the workspace root before scanning to prevent
    // path traversal or symlink tricks from leaking files outside the approved root.
    let canonical_ws = match std::fs::canonicalize(workspace) {
        Ok(p) => p,
        Err(e) => return format!("(Cannot resolve workspace '{workspace}': {e})"),
    };
    let workspace = canonical_ws.to_string_lossy().to_string();
    let keywords: Vec<String> = subtask_keywords
        .split_whitespace()
        .map(|w| w.to_lowercase())
        .collect();

    tokio::task::spawn_blocking(move || {
        let ws_root = Path::new(&workspace);
        let mut scored: Vec<(i32, String, String)> = Vec::new(); // (score, path, content)

        fn walk(
            dir: &Path,
            ws_root: &Path,
            scored: &mut Vec<(i32, String, String)>,
            keywords: &[String],
        ) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                // Canonicalize each entry to resolve symlinks before boundary check.
                let canonical = match std::fs::canonicalize(&path) {
                    Ok(p) => p,
                    Err(_) => continue,
                };
                // Boundary check: reject anything that escapes the workspace root.
                if !canonical.starts_with(ws_root) {
                    continue;
                }
                let name = canonical
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase();
                if name.starts_with('.') {
                    continue;
                }
                if canonical.is_dir() {
                    if SKIP_DIRS.iter().any(|s| name == *s) {
                        continue;
                    }
                    walk(&canonical, ws_root, scored, keywords);
                } else {
                    let ext = canonical
                        .extension()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_lowercase();
                    if !READABLE_EXTS.iter().any(|e| *e == ext.as_str()) {
                        continue;
                    }
                    let Ok(content) = std::fs::read_to_string(&canonical) else {
                        continue;
                    };
                    if content.len() > 200_000 {
                        continue;
                    }
                    let path_str = canonical.to_string_lossy().to_string();
                    let score: i32 = keywords
                        .iter()
                        .map(|kw| {
                            if path_str.to_lowercase().contains(kw.as_str()) {
                                3
                            } else {
                                0
                            }
                        })
                        .sum();
                    scored.push((score, path_str, content));
                }
            }
        }

        walk(ws_root, ws_root, &mut scored, &keywords);
        // Sort: higher score first, then smaller files first (more files in budget)
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.2.len().cmp(&b.2.len())));

        let mut out = String::new();
        let mut budget_left = 200_000usize; // read up to 200K chars, then trim later
        for (_, path, content) in scored {
            if budget_left == 0 {
                break;
            }
            let trimmed = crate::text_utils::truncate_bytes(&content, budget_left);
            // Relative path for display
            let rel = path
                .trim_start_matches(&workspace)
                .trim_start_matches(['/', '\\']);
            out.push_str(&format!("\n\n### File: {rel}\n```\n{trimmed}\n```"));
            budget_left = budget_left.saturating_sub(trimmed.len());
        }
        if out.is_empty() {
            out = "(no readable source files found in workspace)".to_string();
        }
        // Final trim to char_budget — use byte-safe truncation.
        if out.len() > char_budget {
            let safe = crate::text_utils::truncate_bytes_owned(&out, char_budget);
            out = safe;
            out.push_str("\n\n[...truncated for context budget...]");
        }
        out
    })
    .await
    .unwrap_or_default()
}

/// Extract the first complete `{...}` object from a string, ignoring trailing garbage.
fn extract_json_object(s: &str) -> Option<&str> {
    let start = s.find('{')?;
    let bytes = s.as_bytes();
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escape = false;
    for (i, &b) in bytes[start..].iter().enumerate() {
        if escape {
            escape = false;
            continue;
        }
        if b == b'\\' && in_string {
            escape = true;
            continue;
        }
        if b == b'"' {
            in_string = !in_string;
            continue;
        }
        if in_string {
            continue;
        }
        if b == b'{' {
            depth += 1;
        }
        if b == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(&s[start..start + i + 1]);
            }
        }
    }
    None
}

fn parse_plan(
    session_id: &str,
    task: &str,
    workspace_root: &str,
    model_id: &str,
    raw: &str,
) -> Result<OrchestrationPlan, String> {
    // Strip markdown fences if present
    let stripped = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    // Extract the outermost JSON object, ignoring any trailing garbage the model emitted.
    let cleaned = extract_json_object(stripped).unwrap_or(stripped);

    let v: serde_json::Value = serde_json::from_str(cleaned)
        .map_err(|e| format!("Decomposition response was not valid JSON: {e}\nRaw: {stripped}"))?;

    let subtasks_raw = v["subtasks"]
        .as_array()
        .ok_or("Missing 'subtasks' array in decomposition response")?;

    if subtasks_raw.is_empty() || subtasks_raw.len() > 8 {
        return Err(format!("Expected 1–8 subtasks, got {}", subtasks_raw.len()));
    }

    let subtasks: Vec<Subtask> = subtasks_raw
        .iter()
        .enumerate()
        .map(|(i, s)| Subtask {
            id: format!("subtask-{}", i + 1),
            title: s["title"].as_str().unwrap_or("Subtask").to_string(),
            description: s["description"].as_str().unwrap_or("").to_string(),
            expected_output: s["expected_output"].as_str().unwrap_or("").to_string(),
        })
        .collect();

    let synthesis_goal = v["synthesis_goal"]
        .as_str()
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
        workspace_root: workspace_root.to_string(),
    })
}

// ── Phase 9.2: Approved workspace capability ─────────────────────────────────

/// Store the user's currently-open workspace as the server-side approved root.
/// Called when the user opens a folder in the IDE. Returns an opaque capability ID.
#[tauri::command]
pub async fn set_approved_orchestrate_workspace(
    state: State<'_, crate::AppState>,
    workspace_path: String,
) -> Result<String, String> {
    let canonical = std::fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Cannot resolve workspace path: {e}"))?;
    let canonical_str = canonical.to_string_lossy().to_string();
    let capability_id = format!("orch-ws-{}", uuid::Uuid::new_v4());

    sqlx::query(
        "INSERT OR REPLACE INTO app_config (key, value) VALUES ('orchestrate_approved_root', ?)",
    )
    .bind(&canonical_str)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT OR REPLACE INTO app_config (key, value) VALUES ('orchestrate_capability_id', ?)",
    )
    .bind(&capability_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(capability_id)
}

/// Resolve the approved workspace root from app_config.
async fn load_approved_workspace(pool: &sqlx::SqlitePool) -> Result<String, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM app_config WHERE key = 'orchestrate_approved_root' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "No approved workspace. Open a folder in the IDE first.".to_string())
}

/// Validate an opaque capability ID and return the approved workspace root.
/// The frontend sends only the capability UUID — the path never leaves the server.
async fn resolve_capability(pool: &sqlx::SqlitePool, capability_id: &str) -> Result<String, String> {
    let stored_id: Option<String> = sqlx::query_scalar(
        "SELECT value FROM app_config WHERE key = 'orchestrate_capability_id' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    match stored_id {
        Some(id) if id == capability_id => load_approved_workspace(pool).await,
        Some(_) => Err("Capability ID does not match the approved workspace token. Open the folder again.".to_string()),
        None => Err("No workspace capability token. Open a folder in the IDE first.".to_string()),
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Step 1: Decompose a task into a plan. Returns immediately; plan stored in state.
/// Accepts an opaque capability_id (preferred) returned by set_approved_orchestrate_workspace,
/// OR a legacy workspace_root for backward compat. Frontend should send capability_id.
#[tauri::command]
pub async fn orchestrate_task(
    app: AppHandle,
    state: State<'_, AppState>,
    orch_state: State<'_, OrchestratorState>,
    task: String,
    model_id: String,
    capability_id: Option<String>,
    workspace_root: Option<String>, // deprecated — validated against stored root
) -> Result<String, String> {
    let pool = (*state.pool).clone();

    // Resolve workspace from opaque capability_id (preferred) or legacy path.
    let ws = if let Some(cap_id) = capability_id {
        resolve_capability(&pool, &cap_id).await?
    } else {
        let approved = load_approved_workspace(&pool).await.unwrap_or_default();
        if let Some(caller_root) = workspace_root {
            let canonical_caller = std::fs::canonicalize(&caller_root)
                .map_err(|e| format!("Cannot resolve workspace_root: {e}"))?;
            let canonical_approved = if approved.is_empty() {
                canonical_caller.clone()
            } else {
                std::fs::canonicalize(&approved).unwrap_or_else(|_| canonical_caller.clone())
            };
            if !approved.is_empty() && canonical_caller != canonical_approved {
                return Err(
                    "Security: workspace_root does not match the approved workspace. \
                     Open the folder in the IDE first."
                        .to_string(),
                );
            }
            canonical_caller.to_string_lossy().to_string()
        } else {
            approved
        }
    };

    let session_id = Uuid::new_v4().to_string();

    // Phase 9.7: register cancellation flag for this session.
    let cancel_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut flags = orch_state.cancel_flags.lock().await;
        flags.insert(session_id.clone(), Arc::clone(&cancel_flag));
    }

    // Initialize status as "planning"
    {
        let mut sessions = orch_state.sessions.lock().await;
        sessions.insert(
            session_id.clone(),
            OrchestrationStatus {
                session_id: session_id.clone(),
                phase: "planning".to_string(),
                workers_total: 0,
                workers_done: 0,
                workers_failed: 0,
                plan: None,
                worker_results: vec![],
                synthesis: None,
                error: None,
            },
        );
    }

    let sid = session_id.clone();
    let app2 = app.clone();
    let sessions_arc = orch_state.sessions.clone();
    let task2 = task.clone();
    let model_id2 = model_id.clone();

    tauri::async_runtime::spawn(async move {
        let result = (async {
            // Phase 9.7: check cancellation before planning.
            if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
                return Err("Cancelled before planning.".to_string());
            }
            // Phase 9.4: use model_completion adapter instead of raw llm_call.
            let plan_result = crate::commands::model_completion::complete(
                &pool,
                crate::commands::model_completion::CompletionRequest {
                    model_id: model_id2.clone(),
                    system: DECOMPOSE_SYSTEM.to_string(),
                    user: format!("Workspace: {ws}\n\nTask: {task2}"),
                    max_tokens: Some(2048),
                },
            )
            .await
            .map_err(|e| format!("Planning call failed: {e}"))?;
            let raw = plan_result.text;
            parse_plan(&sid, &task2, &ws, &model_id2, &raw)
        })
        .await;

        let mut sessions = sessions_arc.lock().await;
        let entry = sessions
            .entry(sid.clone())
            .or_insert_with(|| OrchestrationStatus {
                session_id: sid.clone(),
                phase: "error".to_string(),
                workers_total: 0,
                workers_done: 0,
                workers_failed: 0,
                plan: None,
                worker_results: vec![],
                synthesis: None,
                error: None,
            });

        match result {
            Ok(plan) => {
                entry.phase = "awaiting_approval".to_string();
                entry.workers_total = plan.estimated_workers;
                entry.plan = Some(plan.clone());
                let _ = app2.emit(
                    "orchestration:plan_ready",
                    serde_json::json!({
                        "session_id": &sid,
                        "plan": &plan,
                    }),
                );
            }
            Err(e) => {
                entry.phase = "error".to_string();
                entry.error = Some(e.clone());
                let _ = app2.emit(
                    "orchestration:error",
                    serde_json::json!({
                        "session_id": &sid, "error": e,
                    }),
                );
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
    sessions
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("No orchestration session '{session_id}'"))
}

/// Step 3: Execute the approved plan — dispatches all workers in parallel.
/// Phase 9: cloud-send consent, cancellation tokens, parallel context gather,
///          model_completion adapter, line numbers in snippets, DB error propagation.
#[tauri::command]
pub async fn execute_orchestration(
    app: AppHandle,
    state: State<'_, AppState>,
    orch_state: State<'_, OrchestratorState>,
    session_id: String,
    // Phase 9.3: must be true when the selected model sends to a cloud provider.
    cloud_consent: Option<bool>,
    // Phase 9.5: optional per-worker model IDs. If absent, all workers use the plan model.
    worker_model_ids: Option<Vec<String>>,
) -> Result<(), String> {
    let pool = (*state.pool).clone();

    // Load the plan
    let plan = {
        let sessions = orch_state.sessions.lock().await;
        let status = sessions
            .get(&session_id)
            .ok_or_else(|| format!("Session '{session_id}' not found"))?;
        if status.phase != "awaiting_approval" {
            return Err(format!(
                "Session is in phase '{}', not 'awaiting_approval'",
                status.phase
            ));
        }
        status.plan.clone().ok_or("Plan not populated")?
    };

    // Phase 9.3: require cloud consent before sending snippets to cloud providers.
    {
        let is_cloud = is_cloud_model(&plan.model_id, &pool).await;
        if is_cloud && !cloud_consent.unwrap_or(false) {
            return Err(
                "cloud_consent required: this model sends source snippets to a cloud provider. \
                 Set cloud_consent=true after reviewing the preview in the UI."
                    .to_string(),
            );
        }
    }

    // Load / register cancellation flag.
    let cancel_flag = {
        let flags = orch_state.cancel_flags.lock().await;
        flags
            .get(&session_id)
            .cloned()
            .unwrap_or_else(|| Arc::new(std::sync::atomic::AtomicBool::new(false)))
    };

    // Transition to executing
    {
        let mut sessions = orch_state.sessions.lock().await;
        if let Some(s) = sessions.get_mut(&session_id) {
            s.phase = "executing".to_string();
            s.workers_total = plan.subtasks.len();
            s.worker_results = plan
                .subtasks
                .iter()
                .map(|st| WorkerResult {
                    subtask_id: st.id.clone(),
                    subtask_title: st.title.clone(),
                    status: WorkerStatus::Pending,
                    output: String::new(),
                    error: None,
                })
                .collect();
        }
    }

    let _ = app.emit(
        "orchestration:executing",
        serde_json::json!({ "session_id": &session_id }),
    );

    let sessions_arc = orch_state.sessions.clone();
    let sid = session_id.clone();
    let app2 = app.clone();
    let pool2 = pool.clone();
    let w_model_ids = worker_model_ids.unwrap_or_default();

    tauri::async_runtime::spawn(async move {
        let ws = plan.workspace_root.clone();

        // Phase 9.7: check cancellation before context gathering.
        if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
            set_cancelled(&sessions_arc, &sid, &app2).await;
            return;
        }

        // Phase 9.8: gather worker contexts in parallel (bounded).
        // Each worker gets up to 12K chars of source with line numbers (Phase 9.6).
        let context_futures: Vec<_> = plan
            .subtasks
            .iter()
            .enumerate()
            .map(|(i, subtask)| {
                let keywords = format!("{} {}", subtask.title, subtask.description);
                let ws2 = ws.clone();
                let model_id = w_model_ids
                    .get(i)
                    .cloned()
                    .unwrap_or_else(|| plan.model_id.clone());
                async move {
                    let ctx = if ws2.is_empty() {
                        "(No workspace path — open a folder in the IDE first.)".to_string()
                    } else {
                        let raw = gather_worker_context_with_lines(&ws2, &keywords, 12_000).await;
                        format!("Workspace: {ws2}\n\nSource files:{raw}")
                    };
                    (model_id, ctx)
                }
            })
            .collect();

        let contexts: Vec<(String, String)> = futures::future::join_all(context_futures).await;

        // Phase 9.7: check cancellation after context gather.
        if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
            set_cancelled(&sessions_arc, &sid, &app2).await;
            return;
        }

        // Phase 9.4 + 9.5: dispatch each worker through model_completion with their assigned model.
        let worker_futures: Vec<_> = plan.subtasks.iter().zip(contexts.into_iter())
            .map(|(subtask, (worker_model_id, file_ctx))| {
                let pool3 = pool2.clone();
                let st = subtask.clone();
                let task_ctx = plan.task.clone();
                let cf = Arc::clone(&cancel_flag);
                async move {
                    // Phase 9.7: check per-worker cancellation.
                    if cf.load(std::sync::atomic::Ordering::Relaxed) {
                        return (st.id.clone(), st.title.clone(), Err("Cancelled.".to_string()));
                    }
                    let system = format!(
                        "You are a specialist worker in a read-only analysis pipeline.\n\
                         Overall task: {task_ctx}\n\
                         Your subtask: {title}\n\
                         Expected output: {expected}\n\n\
                         {file_ctx}\n\n\
                         Analyse the ACTUAL code shown above. Do not guess or hallucinate. \
                         If you cannot determine something from the files shown, say so explicitly. \
                         Reference real file names and line numbers from the code above.",
                        title = st.title, expected = st.expected_output
                    );
                    let result = crate::commands::model_completion::complete(&pool3,
                        crate::commands::model_completion::CompletionRequest {
                            model_id: worker_model_id,
                            system,
                            user: st.description.clone(),
                            max_tokens: Some(4096),
                        }
                    ).await.map(|r| r.text).map_err(|e| e);
                    (st.id.clone(), st.title.clone(), result)
                }
            }).collect();

        let results = futures::future::join_all(worker_futures).await;

        // Phase 9.7: check cancellation after workers.
        if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
            set_cancelled(&sessions_arc, &sid, &app2).await;
            return;
        }

        // Store worker results
        {
            let mut sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get_mut(&sid) {
                for (subtask_id, subtask_title, res) in &results {
                    if let Some(wr) = s
                        .worker_results
                        .iter_mut()
                        .find(|w| &w.subtask_id == subtask_id)
                    {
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
                    let _ = app2.emit(
                        "orchestration:worker_done",
                        serde_json::json!({
                            "session_id": &sid, "subtask_id": subtask_id,
                            "subtask_title": subtask_title, "success": res.is_ok(),
                        }),
                    );
                }
                s.phase = "synthesizing".to_string();
            }
        }

        let _ = app2.emit(
            "orchestration:synthesizing",
            serde_json::json!({ "session_id": &sid }),
        );

        // Phase 9.7: check before synthesis.
        if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
            set_cancelled(&sessions_arc, &sid, &app2).await;
            return;
        }

        // Synthesis
        let synthesis_result = (async {
            let sessions = sessions_arc.lock().await;
            let s = sessions.get(&sid).ok_or("Session gone")?;
            let plan_ref = s.plan.as_ref().ok_or("Plan gone")?;
            let synthesis_goal = plan_ref.synthesis_goal.clone();
            let conductor_model = plan_ref.model_id.clone();
            let worker_block: String = s
                .worker_results
                .iter()
                .map(|wr| {
                    let out = crate::text_utils::truncate_chars(
                        if wr.output.is_empty() {
                            wr.error.as_deref().unwrap_or("(no output)")
                        } else {
                            &wr.output
                        },
                        2000,
                    )
                    .to_string();
                    format!("\n\n## Worker: {}\n{}", wr.subtask_title, out)
                })
                .collect();
            drop(sessions);

            crate::commands::model_completion::complete(
                &pool2,
                crate::commands::model_completion::CompletionRequest {
                    model_id: conductor_model,
                    system: "You are a synthesis agent. Combine worker outputs into a single \
                              cohesive final answer. Be comprehensive, eliminate redundancy, \
                              structure clearly."
                        .to_string(),
                    user: format!(
                        "Synthesis goal: {synthesis_goal}\n\nWorker outputs:{worker_block}"
                    ),
                    max_tokens: Some(8192),
                },
            )
            .await
            .map(|r| r.text)
        })
        .await;

        // Store synthesis
        {
            let mut sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get_mut(&sid) {
                match synthesis_result {
                    Ok(text) => {
                        s.synthesis = Some(text.clone());
                        s.phase = "done".to_string();
                        let _ = app2.emit(
                            "orchestration:done",
                            serde_json::json!({"session_id": &sid, "synthesis": text}),
                        );
                    }
                    Err(e) => {
                        s.error = Some(e.clone());
                        s.phase = "error".to_string();
                        let _ = app2.emit(
                            "orchestration:error",
                            serde_json::json!({"session_id": &sid, "error": e}),
                        );
                    }
                }
            }
        }

        // Phase 9.9: persist to DB — propagate errors instead of silently ignoring them.
        {
            let sessions = sessions_arc.lock().await;
            if let Some(s) = sessions.get(&sid) {
                let synthesis_text = s.synthesis.clone().unwrap_or_default();
                let plan_json = serde_json::to_string(&s.plan).unwrap_or_default();
                let task_str = s.plan.as_ref().map(|p| p.task.clone()).unwrap_or_default();
                let model_str = s
                    .plan
                    .as_ref()
                    .map(|p| p.model_id.clone())
                    .unwrap_or_default();
                let wt = s.workers_total as i64;
                let wd = s.workers_done as i64;
                let wf = s.workers_failed as i64;
                let phase = s.phase.clone();
                if let Err(e) = sqlx::query(
                    "INSERT OR REPLACE INTO orchestration_sessions \
                     (id, task, model_id, plan_json, synthesis, workers_total, workers_done, \
                      workers_failed, phase, created_at) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))",
                )
                .bind(&sid)
                .bind(&task_str)
                .bind(&model_str)
                .bind(&plan_json)
                .bind(&synthesis_text)
                .bind(wt)
                .bind(wd)
                .bind(wf)
                .bind(&phase)
                .execute(&pool2)
                .await
                {
                    eprintln!("[orchestrator] DB persist failed for {sid}: {e}");
                    let _ = app2.emit(
                        "orchestration:persist_error",
                        serde_json::json!({"session_id": &sid, "error": e.to_string()}),
                    );
                }
            }
        }
    });

    Ok(())
}

// ── Phase 9 helpers ───────────────────────────────────────────────────────────

async fn is_cloud_model(model_id: &str, pool: &sqlx::SqlitePool) -> bool {
    let pt: Option<String> =
        sqlx::query_scalar("SELECT provider_type FROM models WHERE id = ? LIMIT 1")
            .bind(model_id)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

    !matches!(
        pt.as_deref(),
        Some("ollama" | "llama_cpp" | "lm_studio" | "vllm" | "bitnet" | "bridge") | None
    )
}

async fn set_cancelled(
    sessions_arc: &Arc<Mutex<HashMap<String, OrchestrationStatus>>>,
    sid: &str,
    app: &tauri::AppHandle,
) {
    let mut sessions = sessions_arc.lock().await;
    if let Some(s) = sessions.get_mut(sid) {
        if s.phase != "done" && s.phase != "error" {
            s.phase = "cancelled".to_string();
        }
    }
    let _ = app.emit(
        "orchestration:cancelled",
        serde_json::json!({"session_id": sid}),
    );
}

/// Like `gather_worker_context` but prepends line numbers to each file's content (Phase 9.6).
pub async fn gather_worker_context_with_lines(
    workspace: &str,
    subtask_keywords: &str,
    char_budget: usize,
) -> String {
    let workspace = workspace.to_string();
    let keywords: Vec<String> = subtask_keywords
        .split_whitespace()
        .map(|w| w.to_lowercase())
        .collect();

    let canonical_ws = match std::fs::canonicalize(&workspace) {
        Ok(p) => p,
        Err(e) => return format!("(Cannot resolve workspace '{workspace}': {e})"),
    };
    let workspace = canonical_ws.to_string_lossy().to_string();

    tokio::task::spawn_blocking(move || {
        let ws_root = Path::new(&workspace);
        let mut scored: Vec<(i32, String, String)> = Vec::new();

        fn walk(
            dir: &Path,
            ws_root: &Path,
            scored: &mut Vec<(i32, String, String)>,
            keywords: &[String],
        ) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let canonical = match std::fs::canonicalize(&path) {
                    Ok(p) => p,
                    Err(_) => continue,
                };
                if !canonical.starts_with(ws_root) {
                    continue;
                }
                let name = canonical
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase();
                if name.starts_with('.') {
                    continue;
                }
                if canonical.is_dir() {
                    if SKIP_DIRS.iter().any(|s| name == *s) {
                        continue;
                    }
                    walk(&canonical, ws_root, scored, keywords);
                } else {
                    let ext = canonical
                        .extension()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_lowercase();
                    if !READABLE_EXTS.iter().any(|e| *e == ext.as_str()) {
                        continue;
                    }
                    let Ok(content) = std::fs::read_to_string(&canonical) else {
                        continue;
                    };
                    if content.len() > 200_000 {
                        continue;
                    }
                    let path_str = canonical.to_string_lossy().to_string();
                    let score: i32 = keywords
                        .iter()
                        .map(|kw| {
                            if path_str.to_lowercase().contains(kw.as_str()) {
                                3
                            } else {
                                0
                            }
                        })
                        .sum();
                    // Phase 9.6: prepend line numbers.
                    let numbered: String = content
                        .lines()
                        .enumerate()
                        .map(|(i, line)| format!("{:4}: {}", i + 1, line))
                        .collect::<Vec<_>>()
                        .join("\n");
                    scored.push((score, path_str, numbered));
                }
            }
        }

        walk(ws_root, ws_root, &mut scored, &keywords);
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.2.len().cmp(&b.2.len())));

        let mut out = String::new();
        let mut budget_left = 200_000usize;
        for (_, path, content) in scored {
            if budget_left == 0 {
                break;
            }
            let trimmed = crate::text_utils::truncate_bytes(&content, budget_left);
            let rel = path
                .trim_start_matches(&workspace)
                .trim_start_matches(['/', '\\']);
            out.push_str(&format!("\n\n### File: {rel}\n```\n{trimmed}\n```"));
            budget_left = budget_left.saturating_sub(trimmed.len());
        }
        if out.is_empty() {
            out = "(no readable source files found)".to_string();
        }
        if out.len() > char_budget {
            let safe = crate::text_utils::truncate_bytes_owned(&out, char_budget);
            out = safe;
            out.push_str("\n\n[...truncated for context budget...]");
        }
        out
    })
    .await
    .unwrap_or_default()
}

/// Cancel an in-progress orchestration.
/// Phase 9.7: sets the cancellation flag so the spawned task stops at the next checkpoint.
#[tauri::command]
pub async fn cancel_orchestration(
    app: AppHandle,
    orch_state: State<'_, OrchestratorState>,
    session_id: String,
) -> Result<(), String> {
    // Set cancellation flag — the spawned execution task checks this at each checkpoint.
    {
        let flags = orch_state.cancel_flags.lock().await;
        if let Some(flag) = flags.get(&session_id) {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }
    // Optimistically mark cancelled in the in-memory state so the poller sees it immediately.
    {
        let mut sessions = orch_state.sessions.lock().await;
        if let Some(s) = sessions.get_mut(&session_id) {
            if s.phase != "done" && s.phase != "error" {
                s.phase = "cancelled".to_string();
            }
        }
    }
    let _ = app.emit(
        "orchestration:cancelled",
        serde_json::json!({ "session_id": &session_id }),
    );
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
         FROM orchestration_sessions ORDER BY created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<String, _>("id"),
                "task": r.get::<String, _>("task"),
                "model_id": r.get::<String, _>("model_id"),
                "synthesis": r.get::<String, _>("synthesis"),
                "workers_total": r.get::<i64, _>("workers_total"),
                "workers_done": r.get::<i64, _>("workers_done"),
                "phase": r.get::<String, _>("phase"),
                "created_at": r.get::<String, _>("created_at"),
            })
        })
        .collect())
}
