// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! engine.rs — Streaming Parallel Execution Engine
//! ==================================================
//! Manages the full lifecycle of a prompt session end-to-end.
//!
//! HIGH-LEVEL FLOW (`execute_prompt`)
//! ------------------------------------
//! 1. Pre-flight: governance folder validation → antigravity gate → boundary policy check.
//! 2. Session row inserted into SQLite with status="running" (or "blocked" if boundaries fail).
//! 3. For each selected model, two Tokio tasks are spawned:
//!    - **Adapter task**: calls `adapter.stream_prompt()`, which sends `AdapterEvent`s on an
//!      mpsc channel (Chunk / Usage / Done / Error).
//!    - **Receiver task**: drains the channel, emits Tauri `stream:chunk` / `stream:done` /
//!      `stream:error` events to the frontend, and persists to SQLite.
//! 4. On `AdapterEvent::Done`, the receiver task writes the final DB record and evaluates
//!    whether ALL models for the session are now in a terminal state; if so it stamps
//!    `sessions.status` as "complete", "partial", or "error".
//!
//! TOKEN COUNTING STRATEGY
//! ------------------------
//! `actual_tokens_in` / `actual_tokens_out` are populated from `AdapterEvent::Usage`, which
//! fires only when the API returns usage data (OpenAI with `stream_options.include_usage=true`,
//! or Anthropic's `message_start` / `message_delta` events). Local Ollama models never return
//! usage, so both fields stay `None`. The fallback on `Done` estimates output tokens as
//! `response_bytes / 4` (rough UTF-8 approximation) and uses the pre-computed `token_estimate_in`
//! already stored in the metrics row — imprecise but sufficient for the dashboard display.

use chrono::{Local, Utc};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::adapters::openai_adapter::OpenAIAdapter;
#[cfg(debug_assertions)]
use crate::adapters::test_adapter::TestAdapter;
use crate::adapters::{AdapterEvent, ModelAdapter, StreamDonePayload, StreamErrorPayload};
use crate::key_store::retrieve_key;
use crate::AppState;
use tracing::Instrument;
// ARCH-002: Repository layer — abstracts all DB I/O after the pre-flight gate
use crate::commands::engine_repository::{
    CreateSessionInput, FinalizeMetricsInput, FinalizeResponseInput, FlushResponseInput,
    MetricsInput, ModelRow, PromptRepository, SqlitePromptRepository,
};

/// AUDIT-MED-022: When an mpsc channel queue exceeds 75% of its capacity, log a warning
/// so operators can distinguish "system healthy" from "system near-backpressure" in logs.
/// Channel capacity is 100; threshold is 25 remaining (75% consumed).
const MPSC_BACKPRESSURE_THRESHOLD: usize = 25;
const OPENROUTER_MAX_IN_FLIGHT: usize = 6;
const OPENROUTER_QUEUE_TIMEOUT_SECS: u64 = 45;

static OPENROUTER_EXECUTION_SEMAPHORE: OnceLock<Arc<Semaphore>> = OnceLock::new();

fn openrouter_execution_semaphore() -> Arc<Semaphore> {
    OPENROUTER_EXECUTION_SEMAPHORE
        .get_or_init(|| Arc::new(Semaphore::new(OPENROUTER_MAX_IN_FLIGHT)))
        .clone()
}

fn is_openrouter_route(provider_type: &str, endpoint_url: &str) -> bool {
    provider_type == "openrouter" || endpoint_url.contains("openrouter.ai")
}

// ── ARCH-002-D: Execution pipeline state machine ──────────────────────────────

/// Explicit stage labels for the `execute_prompt` pipeline.
/// Each variant is logged with `tracing::info!` at the transition point so any
/// hang in production is attributable to a specific stage without adding a debugger.
#[derive(Debug)]
pub enum ExecutionStage {
    /// Pre-flight gates running (governance, trust, antigravity, boundaries).
    PreFlight,
    /// Session row committed to DB; user swarm message written.
    SessionCreated,
    /// Model rows fetched; `expanded_runs` built; instance count known.
    ModelsResolved { model_count: usize },
    /// Cancel tokens registered atomically; ready to spawn adapter + receiver tasks.
    TokensRegistered,
    /// Adapter tasks and receiver tasks are spawned; streaming has started.
    Dispatching { task_count: usize },
    /// All receiver tasks have reported a terminal state; session being stamped.
    Completing,
    /// Session stamped `complete` / `partial` / `error`; function about to return.
    Done { status: String },
}

// ── AUDIT-MED-020: Pre-flight middleware ──────────────────────────────────────
// Extracted from `execute_prompt` so pre-flight validation is independently
// testable and the governance/trust/antigravity checks form an explicit pipeline
// stage separate from the inference-dispatch stage.

/// Payload emitted to the frontend on the `stream:trace` channel.
/// Lives at module level so both `run_pre_flight_checks` and downstream helpers
/// can emit trace events without redeclaring the type.
#[derive(Clone, serde::Serialize)]
struct TracePayload {
    timestamp: String,
    message: String,
}

/// Emit a `stream:trace` event to the frontend.  All governance and pre-flight
/// log messages go through this function so the event name is consistent.
fn emit_exec_trace(app: &AppHandle, msg: &str) {
    let _ = tauri::Emitter::emit(
        app,
        "stream:trace",
        TracePayload {
            timestamp: Utc::now().to_rfc3339(),
            message: msg.to_string(),
        },
    );
}

/// Results produced by the pre-flight pipeline.
/// Consumed by `execute_prompt` after `run_pre_flight_checks` returns `Ok`.
struct PreFlightResult {
    /// SHA-256 hex digest of all governance `.md` files (sorted, concatenated).
    pub governance_hash: String,
    /// JSON array of governance file names loaded into the session context.
    pub governance_files_json: String,
    /// JSON object recording whether boundary policy allowed or blocked execution.
    pub boundary_decision: String,
    /// Structured boundary evaluation — `is_valid` gates whether the session runs.
    pub boundary_eval: BoundaryEvaluation,
    /// Per-model trust policy snapshot (serialised JSON), keyed by model UUID.
    pub trust_decisions: std::collections::HashMap<String, String>,
    /// Combined system prompt: real-time context + project context + governance rules.
    pub system_prompt_opt: Option<String>,
}

/// Run all pre-flight validation gates for `execute_prompt`.
///
/// Checks (in order):
/// 1. Empty model selection guard
/// 2. Model health gate (DB `model_selection_view`)
/// 3. Governance state check
/// 4. Agent contract input validation (if `agent_contract_id` present)
/// 5. Antigravity compliance proof verification
/// 6. Governance folder presence + 200 KB size guard
/// 7. Real-time context + project context + governance content assembly
/// 8. Phase 4E: model trust profile validation
/// 9. I0: Dynamic Router decision event (observability only — does not change selection)
///
/// Returns `Err(String)` at the first failing gate so the caller can surface
/// a typed `TrierError` to the frontend without running any inference.
async fn run_pre_flight_checks(
    app: &AppHandle,
    state: &State<'_, crate::AppState>,
    antigravity_state: &State<'_, crate::antigravity_gate::AntigravityState>,
    input: &ExecutePromptInput,
) -> Result<PreFlightResult, String> {
    // Gate 1: non-empty model list
    if input.model_ids.is_empty() {
        return Err(crate::error::TrierError::new(
            "NO_MODELS_SELECTED",
            crate::error::ErrorSeverity::Medium,
            "Execution Blocked",
            "No AI models were selected for execution.",
        )
        .to_string_err());
    }

    // Gate 2: Phase 4 Pre-Flight Health Gate
    for m_id in &input.model_ids {
        if let Ok(Some(row)) =
            sqlx::query("SELECT selection_status FROM model_selection_view WHERE id = ?")
                .bind(m_id)
                .fetch_optional(&*state.pool)
                .await
        {
            use sqlx::Row as _;
            let status: String = row.get("selection_status");
            if status != "selectable" {
                let err_msg = format!("Execution blocked: Model {} is currently {}.", m_id, status);
                return Err(crate::error::TrierError::new(
                    "PREFLIGHT_HEALTH_FAILED",
                    crate::error::ErrorSeverity::High,
                    "Model Unavailable",
                    &err_msg,
                )
                .to_string_err());
            }
        }
    }

    // Gate 3: RC-4 Governance State Check
    if let Ok(gov_state) = crate::commands::governance::get_governance_state() {
        if !gov_state.exists {
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_MISSING",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                "Governance folder is missing or invalid.",
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Create the default governance folder in Settings.")
            .to_string_err());
        }
        if !gov_state.is_valid {
            let mut err_msg = gov_state
                .error_message
                .unwrap_or_else(|| "Governance rules contain invalid files.".to_string());
            if let Some(f) = gov_state.files.iter().find(|f| !f.is_valid) {
                err_msg = format!("Governance rule {} failed validation.", f.name);
            }
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_INVALID",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                &err_msg,
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Fix syntax errors in governance configurations.")
            .to_string_err());
        }
    }

    // Gate 4: Task 13.5 Agent Contract Input Validation
    if let Some(ref contract_id) = input.agent_contract_id {
        let mut input_json = input.prompt.clone();
        if !input_json.trim().starts_with('{') {
            input_json = serde_json::json!({
                "prompt": input.prompt.clone(),
                "text":   input.prompt.clone(),
            })
            .to_string();
        }
        if let Err(violation) = crate::commands::contract_validator::validate_input(
            contract_id.clone(),
            input_json,
            state.clone(),
        )
        .await
        {
            let _ = crate::commands::trace_writer::write_execution_trace(
                &state.pool,
                crate::commands::trace_writer::ExecutionTrace {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: input.session_id.clone(),
                    model_id: input.model_ids.first().cloned().unwrap_or_default(),
                    task_type: "ContractViolation".to_string(),
                    latency_ms: 0,
                    tokens_in: 0,
                    tokens_out: 0,
                    cache_hit: false,
                    confidence_score: None,
                    retries: 0,
                    output_accepted: false,
                    error_message: Some(format!("Input Violation: {}", violation.message)),
                    created_at: chrono::Utc::now().to_rfc3339(),
                    context_tokens_saved: Some(0),
                },
            )
            .await;
            return Err(format!(
                "Agent Contract Violation (Input): {}",
                violation.message
            ));
        }
    }

    // Gate 5: Antigravity compliance proof verification (Phase X-D)
    let workspace_path = crate::antigravity_gate::resolve_workspace_path();
    let governance_content_opt = crate::antigravity_gate::read_antigravity_file_or_restore(
        &workspace_path,
    )
    .map_err(|e| {
        crate::error::TrierError::new(
            "ANTIGRAVITY_READ_ERROR",
            crate::error::ErrorSeverity::Critical,
            "Governance Gate Blocked",
            &format!("Failed to read MoreAI Governance.md: {}", e),
        )
        .with_resource("MoreAI Governance.md")
        .with_fix("Ensure the file exists in the correct path and is readable.")
        .to_string_err()
    })?;

    if let Some(ref content) = governance_content_opt {
        let current_hash = crate::antigravity_gate::compute_antigravity_hash(content);
        let challenge = {
            let challenges = antigravity_state.challenges.lock().await;
            challenges.get(&input.session_id).cloned().ok_or(
                "Governance compliance validation failed: No active challenge found for session",
            )?
        };
        if let Err(e) = crate::antigravity_gate::validate_compliance_response(
            &challenge,
            &input.compliance_block,
            &current_hash,
            60,
        ) {
            let err_msg = format!("Governance compliance validation failed: {}", e);
            emit_exec_trace(app, &format!("antigravity:validation_failed:{}", e));
            return Err(crate::error::TrierError::new(
                "ANTIGRAVITY_COMPLIANCE_FAILED",
                crate::error::ErrorSeverity::Critical,
                "Governance Proof Invalid",
                &err_msg,
            )
            .to_string_err());
        }
        // Consume challenge on success
        antigravity_state
            .challenges
            .lock()
            .await
            .remove(&input.session_id);
        emit_exec_trace(app, "antigravity:validation_passed");
    } else {
        emit_exec_trace(
            app,
            "antigravity:bypassed (empty governance file — user opted out)",
        );
    }

    // Gate 6: Governance folder presence + content assembly + 200 KB guard
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() || !governance_dir.is_dir() {
        let err_msg = "Governance folder missing or invalid. Execution blocked. Please create ~/.more_ai/governance";
        emit_exec_trace(app, err_msg);
        return Err(crate::error::TrierError::new(
            "GOVERNANCE_MISSING",
            crate::error::ErrorSeverity::Critical,
            "Governance Validation Failed",
            err_msg,
        )
        .with_resource("~/.more_ai/governance")
        .with_fix("Create the default governance folder in Settings.")
        .to_string_err());
    }

    // Evaluate context-file boundaries BEFORE loading governance content so we
    // can surface boundary errors early (avoids reading filesystem unnecessarily).
    let meta_files = input.context_files.as_ref().map(|files| {
        files
            .iter()
            .map(|f| ContextFileMetadata {
                name: f.name.clone(),
                path: f.path.clone(),
                size: f.size,
            })
            .collect()
    });
    let eval_input = EvaluateBoundariesInput {
        model_ids: input.model_ids.clone(),
        context_files: meta_files,
    };
    let boundary_eval = evaluate_boundaries(state.clone(), eval_input)
        .await
        .unwrap_or_else(|e| BoundaryEvaluation {
            is_valid: false,
            errors: vec![format!("Boundary evaluation failed: {}", e)],
            offending_files: vec![],
        });
    let boundary_decision = serde_json::json!({
        "status":  if boundary_eval.is_valid { "allowed" } else { "blocked" },
        "reasons": boundary_eval.errors,
    })
    .to_string();

    // Read and hash all governance .md files (sorted for determinism)
    let mut governance_files_meta: Vec<String> = Vec::new();
    let mut governance_content = String::new();
    let mut hasher = Sha256::new();
    let mut total_size: usize = 0;

    let mut entries: Vec<PathBuf> = fs::read_dir(&governance_dir)
        .map_err(|e| {
            crate::error::TrierError::new(
                "GOVERNANCE_MISSING",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                &format!("Failed to read governance folder: {}", e),
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Create the default governance folder in Settings.")
            .to_string_err()
        })?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
        .collect();
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    for path in entries {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let content = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read governance file {}: {}", name, e))?;

        total_size += content.len();
        if total_size > 204_800 {
            let err_msg = format!(
                "Governance content exceeds 200KB limit (file: {}). Execution blocked.",
                name
            );
            emit_exec_trace(app, &err_msg);
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_BLOCKED",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                &err_msg,
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Reduce governance files to under 200KB total.")
            .to_string_err());
        }

        // Skip substantively empty files (headings + rules only)
        let substantive: String = content
            .lines()
            .filter(|l| {
                let t = l.trim();
                !t.is_empty() && !t.starts_with('#') && t != "---"
            })
            .collect::<Vec<_>>()
            .join(" ");
        if substantive.is_empty() {
            hasher.update(name.as_bytes());
            hasher.update(content.as_bytes());
            governance_files_meta.push(name);
            continue;
        }

        governance_content.push_str(&format!("--- Governance: {} ---\n{}\n\n", name, content));
        hasher.update(name.as_bytes());
        hasher.update(content.as_bytes());
        governance_files_meta.push(name);
    }

    let governance_hash = hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<String>();
    let governance_files_json = serde_json::to_string(&governance_files_meta)
        .map_err(|e| format!("Failed to serialize governance files: {}", e))?;

    emit_exec_trace(
        app,
        &format!(
            "Governance loaded: {} files, Hash: {}",
            governance_files_meta.len(),
            &governance_hash[..8]
        ),
    );

    // Gate 7: Assemble system prompt (realtime context + project context + governance)
    let mut project_context = String::new();
    if let Some(pid) = &input.project_id {
        if let Ok(Some(proj)) =
            crate::commands::project_memory::get_project(pid.clone(), state.clone()).await
        {
            project_context.push_str(&format!("--- Project Context: {} ---\n", proj.name));
            if let Some(bv) = proj.brand_voice {
                project_context.push_str(&format!("Brand Voice:\n{}\n\n", bv));
            }
            if let Some(sp) = proj.style_preferences {
                project_context.push_str(&format!("Style Preferences:\n{}\n\n", sp));
            }
        }
    }
    let rt_context = build_realtime_context().await;
    let system_prompt_opt = {
        let mut parts = vec![rt_context];
        if !project_context.is_empty() {
            parts.push(project_context);
        }
        if !governance_content.is_empty() {
            parts.push(governance_content);
        }
        Some(parts.join("\n"))
    };

    // Gate 8: Phase 4E Model Trust Profile validation
    let trust_config = match crate::commands::governance::get_model_trust_state() {
        Ok(c) => c,
        Err(e) => {
            let err_msg = format!("Governance blocked: {}", e);
            emit_exec_trace(app, &err_msg);
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_BLOCKED",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                &e,
            )
            .with_fix("Correct the invalid governance rules.")
            .to_string_err());
        }
    };
    let mut trust_decisions = std::collections::HashMap::new();
    for m_id in &input.model_ids {
        let row = sqlx::query!("SELECT id, source_class FROM models WHERE id = ?", m_id)
            .fetch_optional(&*state.pool)
            .await
            .unwrap_or(None);
        if let Some(r) = row {
            let id = r.id;
            let sc = r.source_class;
            let policy = trust_config
                .model_overrides
                .get(&id)
                .or_else(|| trust_config.source_class_policies.get(&sc))
                .unwrap_or(&trust_config.default_policy);
            trust_decisions.insert(
                id.clone(),
                serde_json::to_string(policy).unwrap_or_default(),
            );
            emit_exec_trace(
                app,
                &format!(
                    "🛡️ Trust Profile ({}): risk={:?}, actions={:?}",
                    id, policy.risk_level, policy.allowed_actions
                ),
            );
            let has_suggest = policy
                .allowed_actions
                .contains(&crate::commands::governance::AllowedAction::Suggest);
            let has_draft = policy
                .allowed_actions
                .contains(&crate::commands::governance::AllowedAction::Draft);
            if !has_suggest && !has_draft {
                let msg = format!(
                    "Trust policy violation: model '{}' is not authorized to execute prompts \
                     (requires Suggest or Draft action).",
                    id
                );
                emit_exec_trace(app, &msg);
                return Err(crate::error::TrierError::new(
                    "BOUNDARY_VIOLATION",
                    crate::error::ErrorSeverity::High,
                    "Boundary Policy Blocked",
                    &msg,
                )
                .to_string_err());
            }
        }
    }

    // Gate 9: I0 Dynamic Router — observability event only (does not override model selection)
    {
        let intent_json = serde_json::json!({
            "task_type":      "general",
            "prompt_preview": input.prompt.chars().take(200).collect::<String>(),
        })
        .to_string();
        let available_json =
            serde_json::to_string(&input.model_ids).unwrap_or_else(|_| "[]".to_string());
        if let Ok(decision) = crate::commands::dynamic_router::route_internal(
            &intent_json,
            "balanced",
            &available_json,
            &*state.pool,
        )
        .await
        {
            let _ = app.emit(
                "router:decision",
                serde_json::json!({
                    "timestamp":       Utc::now().to_rfc3339(),
                    "session_id":      &input.session_id,
                    "mode":            decision.mode,
                    "selected_models": decision.selected_models,
                    "reasoning":       decision.reasoning,
                    "is_local_only":   decision.is_local_only,
                }),
            );
        }
    }

    Ok(PreFlightResult {
        governance_hash,
        governance_files_json,
        boundary_decision,
        boundary_eval,
        trust_decisions,
        system_prompt_opt,
    })
}

/// Check mpsc channel backpressure before sending.  If capacity is low, emit a
/// structured tracing warning so the issue is visible in production logs.
/// This does NOT block or drop the send — it is an observability hint only.
#[inline(always)]
fn check_backpressure<T>(tx: &tokio::sync::mpsc::Sender<T>, channel_name: &str) {
    let remaining = tx.capacity();
    if remaining <= MPSC_BACKPRESSURE_THRESHOLD {
        let used = tx.max_capacity() - remaining;
        let pct = used * 100 / tx.max_capacity();
        tracing::warn!(
            channel = channel_name,
            capacity_used_pct = pct,
            remaining_slots = remaining,
            "mpsc backpressure"
        );
    }
}

/// Holds a `CancellationToken` for every in-flight session.
/// Calling `token.cancel()` signals all adapter and receiver tasks for that session to stop.
/// The map entry is removed when a session reaches a terminal state or is cancelled by the user.
/// Map<session_id, CancellationToken>
pub struct EngineState {
    pub cancel_tokens: Mutex<HashMap<String, CancellationToken>>,
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct ContextFile {
    pub name: String,
    pub path: String,
    pub size: usize,
    pub content: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct ContextFileMetadata {
    pub name: String,
    pub path: String,
    pub size: usize,
}

#[derive(serde::Deserialize)]
pub struct EvaluateBoundariesInput {
    pub model_ids: Vec<String>,
    pub context_files: Option<Vec<ContextFileMetadata>>,
}

#[derive(serde::Serialize)]
pub struct BoundaryEvaluation {
    pub is_valid: bool,
    pub errors: Vec<String>,
    pub offending_files: Vec<String>,
}

// ── Real-time context injection ──────────────────────────────────────────────

async fn fetch_weather_brief() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get("https://wttr.in/?format=%l:+%c+%t,+feels+like+%f,+humidity+%h")
        .header("User-Agent", "curl/7.68.0")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() || trimmed.starts_with("Unknown") {
        return Err("no data".into());
    }
    Ok(trimmed)
}

/// APP_CONTEXT_BLOCK — platform-native cognition injection (AGT-07)
/// Injected into every agent system prompt so models are never operating blind.
/// Update this block whenever a major feature is added or removed.
pub const APP_CONTEXT_BLOCK: &str = r#"
--- More AI by Trier OS — Platform Context ---
You are operating inside More AI by Trier OS (v1.1.0), a local-first AI orchestration
desktop application built on Tauri (Rust + WebView2). You have full situational awareness
of the platform you are embedded in.

FEATURES & MODULES:
• Chat — multi-model chat; send one prompt to many local + cloud models simultaneously
• AI Registry (AI tab) — enable/disable models, manage Ollama downloads and cloud API keys
• IDE + Agent Loop — VS Code-style agentic code editor; Conductor mode dispatches an Orchestra
  of worker models (Researcher, Writer, Critic, Publisher); Manual mode = direct single-model
  prompting; tool call budget default 500 / hard cap 5000; mid-run inject supported
• Swarm Mode — 2–20 parallel agent branches; Conductor merges; Verifier scores; Named Templates available
• Orchestra Mode — sequential multi-role pipeline; each model has a defined role and output
• AI Colosseum — 7-game arena (Blackjack, Wordle, Battleship, Monopoly, Chess, Connect Four,
  Scrabble) with 3 match types: Agent vs Agent (calibration), Human vs Agent, Human vs Human;
  role badge certification system (🏆 = earned via Colosseum, ⭐ = starred)
• Role Badges — 7 badges: conductor, reviewer, adversary, analyst, creative, coder, researcher;
  unlock model-specific dropdowns and prioritized routing
• DugBee — always-on AI assistant strip at bottom of every page; keyword-match engine (Phase B1);
  voice via Microsoft Edge Neural TTS (Jenny Neural en-US); navigation commands with confirm dialog;
  Simon Says echo; conversation history drawer; mute/unmute; resizable
• Savings Meter — header widget showing total dollar savings vs. equivalent paid services;
  click "Proof" to open Work Ledger with per-task cost/value breakdown
• Work Ledger — 3-column ledger: Task | Actual Cost | Equivalent Value; correction_count from UI only
• Music Studio — text-to-music generation via MusicGen / ACE Step
• Voice Studio — vocal separation, RVC v2 voice cloning, real-time voice changing, TTS synthesis
• AI Web Agent (Browser) — autonomous web browsing with approval gates and evidence export
• P2P Collaborate — peer-to-peer via Nostr WebRTC signaling; real RTMP video; PTT audio (cpal →
  DataChannel PCM → Web Audio); Ed25519 encryption; Conductor Hardening G5/G6/G7
• Translation Studio — argostranslate-powered offline translation (11 languages)
• Doc Extractor — PDF/document content extraction
• Email Rep / DMARC — email reputation and DMARC analysis tools
• Execution Intelligence — 12 I-series modules: I0 Wiring Audit, I1 Execution DNA, I2 Shadow Swarm,
  I3 Topology Map, I4 Alignment Mirror, I5 Work Ledger, I6 Temporal Context, I7 Execution Debt,
  I8 Signed Contracts, I9 Cognitive Load, I10 Patch Capsule, I11 Convergence, I12 Intent Clarity
• Workflow Builder — DAG pipeline builder; chain AI workers; folder watchers; scheduler
• Skill Builder — compile custom AI skills; sandbox + validate + register
• Governance — deny-by-default Agent Command Policy Engine (ARCH-001); execution profiles:
  Strict / Standard / Extended / Unrestricted; audit log in model_scores.db; ECDSA P-256 signed contracts
• Enterprise Trust — HIPAA, SOC 2, ISO 27001 compliance modes; cryptographic audit chain
• Central Brain — project-level context awareness; scans open project for AI context injection
• Developer Context Profile — GitHub read-only scan → user-approved context injection
• Platform / Growth / Knowledge — content pipelines, SEO, multi-app chains, external integrations
• Settings — model management, API keys (stored in isolated keys.db AES-256-GCM), governance,
  tool call budget picker, language selector (11 languages), P2P bridge

DATABASES:
• more_ai.db — main registry (models, chats, api_catalog, migrations)
• keys.db — encrypted API keys only (never in main DB)
• model_scores.db — run metrics, quality scores, audit events, hash-chain checkpoints
• provenance.db — code block authorship, revision diffs
• memory.db — project memory, conversation context

NAVIGATION TABS (in order): Chat | Build | AI Colosseum | AI Web | Collaborate | Create | Platform
The Manual is accessible from the header and covers all features above in full detail.
"#;

async fn build_realtime_context() -> String {
    let now = Local::now();
    let datetime_str = now.format("%A, %B %d, %Y at %I:%M %p").to_string();
    let mut lines = vec![format!("Current date and time: {}", datetime_str)];
    if let Ok(weather) = fetch_weather_brief().await {
        lines.push(format!("Current weather: {}", weather));
    }
    format!(
        "{}--- System Context ---\n{}\n",
        APP_CONTEXT_BLOCK,
        lines.join("\n")
    )
}

// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn evaluate_boundaries(
    state: State<'_, AppState>,
    input: EvaluateBoundariesInput,
) -> Result<BoundaryEvaluation, String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() || !governance_dir.is_dir() {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec!["Governance folder missing. Execution blocked.".to_string()],
            offending_files: vec![],
        });
    }

    #[derive(serde::Deserialize, Default)]
    struct Boundaries {
        max_context_file_size_bytes: Option<usize>,
        blocked_file_patterns: Option<Vec<String>>,
        local_only_paths: Option<Vec<String>>,
        blocked_cloud_paths: Option<Vec<String>>,
    }

    let boundaries_path = governance_dir.join("boundaries.json");
    if !boundaries_path.exists() {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec![
                "Boundary Policy missing (boundaries.json). Execution blocked.".to_string(),
            ],
            offending_files: vec![],
        });
    }

    let boundaries_content = fs::read_to_string(&boundaries_path)
        .map_err(|e| format!("Failed to read boundaries.json: {}", e))?;

    if boundaries_content.len() > 1024 * 1024 {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec!["boundaries.json is oversized. Execution blocked.".to_string()],
            offending_files: vec![],
        });
    }

    let boundaries: Boundaries = match serde_json::from_str(&boundaries_content) {
        Ok(b) => b,
        Err(e) => {
            return Ok(BoundaryEvaluation {
                is_valid: false,
                errors: vec![format!(
                    "Malformed boundaries.json: {}. Execution blocked.",
                    e
                )],
                offending_files: vec![],
            });
        }
    };

    let mut any_cloud = false;
    for mid in &input.model_ids {
        let row = sqlx::query!("SELECT source_class FROM models WHERE id = ?", mid)
            .fetch_optional(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;
        if let Some(r) = row {
            if r.source_class != "local_llm" && r.source_class != "local_api" {
                any_cloud = true;
                break;
            }
        }
    }

    let mut errors = Vec::new();
    let mut offending_files = Vec::new();

    if let Some(files) = &input.context_files {
        for file in files {
            let mut file_has_error = false;

            // Rule 2: Max Context Size
            if let Some(limit) = boundaries.max_context_file_size_bytes {
                if file.size > limit {
                    errors.push(format!(
                        "File '{}' exceeds maximum allowed context size of {} bytes.",
                        file.name, limit
                    ));
                    file_has_error = true;
                }
            }

            let path_lower = file.path.to_lowercase();
            let name_lower = file.name.to_lowercase();

            // Rule 1: Blocked file patterns
            if let Some(patterns) = &boundaries.blocked_file_patterns {
                for pat in patterns {
                    let pat_lower = pat.to_lowercase();
                    let is_match = if pat_lower.starts_with("*.") {
                        name_lower.ends_with(&pat_lower[1..])
                    } else if pat_lower.ends_with("*") {
                        name_lower.starts_with(&pat_lower[..pat_lower.len() - 1])
                    } else {
                        name_lower == pat_lower
                    };
                    if is_match {
                        errors.push(format!(
                            "File '{}' matches globally blocked pattern '{}'.",
                            file.name, pat
                        ));
                        file_has_error = true;
                    }
                }
            }

            // Rule 3: Cloud Blocked
            if any_cloud {
                if let Some(local_only) = &boundaries.local_only_paths {
                    for lp in local_only {
                        if path_lower.contains(&lp.to_lowercase()) {
                            errors.push(format!("Context file '{}' contains local-only path '{}', but cloud models are selected.", file.name, lp));
                            file_has_error = true;
                        }
                    }
                }
                if let Some(cloud_blocked) = &boundaries.blocked_cloud_paths {
                    for cp in cloud_blocked {
                        if path_lower.contains(&cp.to_lowercase()) {
                            errors.push(format!("Context file '{}' contains cloud-blocked path '{}', but cloud models are selected.", file.name, cp));
                            file_has_error = true;
                        }
                    }
                }
            }

            if file_has_error {
                offending_files.push(file.name.clone());
            }
        }
    }

    Ok(BoundaryEvaluation {
        is_valid: errors.is_empty(),
        errors,
        offending_files,
    })
}

#[derive(serde::Deserialize, Clone)]
pub struct HistoryMessage {
    pub role: String,
    pub content: String,
}

#[derive(serde::Deserialize, Clone)]
pub struct ModelInstance {
    pub id: String,
    pub count: u8,
}

#[derive(serde::Deserialize)]
pub struct ExecutePromptInput {
    pub prompt: String,
    pub model_ids: Vec<String>,
    pub context_files: Option<Vec<ContextFile>>,
    pub images: Option<Vec<crate::adapters::ImageAttachment>>,
    pub session_id: String,
    pub compliance_block: String,
    pub history: Option<Vec<HistoryMessage>>,
    pub conversation_id: Option<String>,
    pub system_prompt_override: Option<String>,
    /// Per-model system prompt overrides. Keyed by base model_id.
    /// When present for a given model, this REPLACES system_prompt_override for that model only.
    /// Used to give the Conductor private context (plan files, roadmaps) that sub-agents never see.
    pub per_model_system_prompts: Option<HashMap<String, String>>,
    pub project_id: Option<String>,
    pub agent_contract_id: Option<String>,
    pub model_instances: Option<Vec<ModelInstance>>,
    pub referenced_conversation_ids: Option<Vec<String>>,
    /// Max number of conversation turns to inject into context.
    /// Used by local models (llama_cpp) with small context windows.
    pub history_depth_override: Option<usize>,
    /// When true this is the Media Bridge description phase.
    /// Bypasses the swarm 1500-token cap so the describing model can be thorough,
    /// and substitutes a "describe for your peers" directive instead of the prose cap.
    pub description_mode: Option<bool>,
}

#[tauri::command]
pub async fn execute_prompt(
    app: AppHandle,
    state: State<'_, AppState>,
    engine_state: State<'_, EngineState>,
    antigravity_state: State<'_, crate::antigravity_gate::AntigravityState>,
    input: ExecutePromptInput,
) -> Result<String, String> {
    // ARCH-002-D: stage machine — trace every pipeline transition for production observability.
    let mut stage = ExecutionStage::PreFlight;
    tracing::info!(session_id = %input.session_id, stage = ?stage, "execute_prompt: stage transition");

    // AUDIT-MED-020: All pre-flight validation runs through the dedicated interceptor.
    // See `run_pre_flight_checks` above for the 9-gate pipeline.
    let pf = run_pre_flight_checks(&app, &state, &antigravity_state, &input).await?;
    let PreFlightResult {
        governance_hash,
        governance_files_json,
        boundary_decision,
        boundary_eval,
        trust_decisions,
        system_prompt_opt,
    } = pf;

    let session_id = input.session_id.clone();
    let now = Utc::now().to_rfc3339();

    // ARCH-002-B: Repository instance — all post-pre-flight DB operations go through this.
    let repo = Arc::new(SqlitePromptRepository {
        pool: (*state.pool).clone(),
    });

    // 1. Create Session Row — store expanded effective IDs (model#N) so historical view is accurate
    let expanded_model_ids: Vec<String> = if let Some(ref instances) = input.model_instances {
        instances
            .iter()
            .flat_map(|mi| {
                let count = mi.count.max(1) as usize;
                (1..=count).map(move |i| {
                    if count > 1 {
                        format!("{}:{}", mi.id, i)
                    } else {
                        mi.id.clone()
                    }
                })
            })
            .collect()
    } else {
        input.model_ids.clone()
    };
    let selected_models_json = serde_json::to_string(&expanded_model_ids)
        .map_err(|e| format!("Failed to serialize models: {e}"))?;

    let context_files_json = match &input.context_files {
        Some(files) => {
            let metadata: Vec<ContextFileMetadata> = files
                .iter()
                .map(|f| ContextFileMetadata {
                    name: f.name.clone(),
                    path: f.path.clone(),
                    size: f.size,
                })
                .collect();
            serde_json::to_string(&metadata).unwrap_or_else(|_| "[]".to_string())
        }
        None => "[]".to_string(),
    };

    let initial_status = if boundary_eval.is_valid {
        "running"
    } else {
        "blocked"
    };

    // ARCH-002-B: session INSERT via repository
    repo.create_session(&CreateSessionInput {
        session_id: &session_id,
        prompt: &input.prompt,
        selected_models_json: &selected_models_json,
        context_files_json: &context_files_json,
        initial_status,
        created_at: &now,
        governance_hash: &governance_hash,
        governance_files_json: &governance_files_json,
        boundary_decision: &boundary_decision,
        conversation_id: input.conversation_id.as_deref(),
    })
    .await
    .map_err(|e| format!("Failed to create session: {e}"))?;

    // Write user message to swarm_messages for RAM-free context building
    let conv_id_for_swarm = input
        .conversation_id
        .clone()
        .unwrap_or_else(|| session_id.clone());
    // ARCH-002-B: swarm turn number + user message via repository
    let turn_number: i64 = repo
        .fetch_swarm_turn_number(&conv_id_for_swarm)
        .await
        .unwrap_or(0);
    let _ = repo
        .write_swarm_user_message(&conv_id_for_swarm, turn_number, &input.prompt)
        .await;

    stage = ExecutionStage::SessionCreated;
    tracing::info!(session_id = %session_id, stage = ?stage, "execute_prompt: stage transition");

    // 2. Fetch model details — via repository; bridge validation logic stays inline
    let mut models_to_run: Vec<ModelRow> = Vec::new();
    for m_id in &input.model_ids {
        // ARCH-002-B: model SELECT via repository
        let model = repo
            .fetch_model(m_id)
            .await
            .map_err(|e| format!("Database error: {e}"))?;

        if let Some(m) = model {
            // Phase 8C Enforcements for P2P/Bridge models
            if m.source_class.contains("bridge") || m.source_class == "p2p_friend_share" {
                if m.health_status.as_deref() != Some("online") {
                    let err = format!(
                        "Execution blocked: Bridge node '{}' is not online.",
                        m.display_name
                    );
                    emit_exec_trace(&app, &err);
                    return Err(crate::error::TrierError::new(
                        "BRIDGE_ERROR",
                        crate::error::ErrorSeverity::High,
                        "P2P Bridge Blocked",
                        &err,
                    )
                    .to_string_err());
                }
                if m.shareable == 0 {
                    let err = format!(
                        "Execution blocked: Bridge node '{}' is not marked as shareable.",
                        m.display_name
                    );
                    emit_exec_trace(&app, &err);
                    return Err(crate::error::TrierError::new(
                        "BRIDGE_ERROR",
                        crate::error::ErrorSeverity::High,
                        "P2P Bridge Blocked",
                        &err,
                    )
                    .to_string_err());
                }
                if m.cost_tier != "free" && m.cost_tier != "local" {
                    let err = format!("Execution blocked: Bridge node '{}' has a paid cost tier, which is not allowed for P2P sharing.", m.display_name);
                    emit_exec_trace(&app, &err);
                    return Err(crate::error::TrierError::new(
                        "BRIDGE_ERROR",
                        crate::error::ErrorSeverity::High,
                        "P2P Bridge Blocked",
                        &err,
                    )
                    .to_string_err());
                }
            }
            models_to_run.push(m);
        }
    }

    let input_bytes = input.prompt.len() as i64;
    let context_bytes = input
        .context_files
        .as_ref()
        .map(|f| f.iter().map(|f| f.size as i64).sum::<i64>())
        .unwrap_or(0);
    let token_estimate_in = (input_bytes + context_bytes) / 4;

    for model in &models_to_run {
        let metric_id = Uuid::new_v4().to_string();
        let source_class = model.source_class.clone();
        let t_dec = trust_decisions.get(&model.id).cloned().unwrap_or_default();
        // ARCH-002-B: execution_metrics INSERT via repository
        let _ = repo
            .write_execution_metrics(&MetricsInput {
                metric_id: &metric_id,
                session_id: &session_id,
                model_id: &model.id,
                source_class: &source_class,
                start_ts: &now,
                initial_status,
                input_bytes,
                context_bytes,
                token_estimate_in,
                governance_hash: &governance_hash,
                boundary_decision: &boundary_decision,
                cost_tier: &model.cost_tier,
                shareable: model.shareable,
                trust_decision: &t_dec,
            })
            .await;

        let _ = app.emit(
            "metrics:start",
            serde_json::json!({
                "session_id": session_id,
                "model_id": model.id,
                "start_ts": now
            }),
        );
    }

    stage = ExecutionStage::ModelsResolved {
        model_count: models_to_run.len(),
    };
    tracing::info!(session_id = %session_id, stage = ?stage, "execute_prompt: stage transition");

    if !boundary_eval.is_valid {
        let msg = format!(
            "Execution blocked by Data Boundary Policy:\n{}",
            boundary_eval.errors.join("\n")
        );
        emit_exec_trace(&app, &msg);
        // Session row was already written with status='blocked'; stamp completed_at so it has a terminal timestamp.
        let _ = sqlx::query("UPDATE sessions SET completed_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&session_id)
            .execute(&*state.pool)
            .await;
        return Err(crate::error::TrierError::new(
            "BOUNDARY_VIOLATION",
            crate::error::ErrorSeverity::High,
            "Boundary Policy Blocked",
            &msg,
        )
        .to_string_err());
    }

    // 3. Ensure Ollama is running if any model in this session uses it.
    //    This is a no-op when Ollama is already healthy (health ping returns immediately).
    //    It auto-starts `ollama serve` otherwise, waiting up to 15 s for health.
    let has_ollama = models_to_run.iter().any(|m| m.provider_type == "ollama");
    if has_ollama {
        if let Err(e) = crate::commands::ollama_server::ensure_ollama_running(&app).await {
            // Non-fatal — log and proceed; the adapter will surface a connection error
            emit_exec_trace(&app, &format!("Ollama auto-start warning: {e}"));
        }
    }

    // 4. Setup cancellation token.
    // Cancel any still-running tasks from a PREVIOUS turn in this session before
    // inserting the new token. Without this, a slow model on turn N keeps an
    // in-flight API request alive when turn N+1 fires — two concurrent requests
    // hit the same endpoint simultaneously, causing rate-limit errors or a silent
    // hang on the slow model (the DeepSeek Pro "stuck on second turn" bug).
    //
    // AUDIT-HIGH-030 fix: The previous implementation used TWO separate lock
    // acquisitions (one to cancel the old token, one to insert the new token)
    // and then ANOTHER lock per model inside the `for run in expanded_runs` loop.
    // A cancel_model(session_id:effective_id) call between the session token
    // registration and the per-model token registration found no per-model token
    // and silently no-op'd. Fix: all token registrations happen in ONE lock scope.
    let llama_cpp_model_names: Vec<String> = models_to_run
        .iter()
        .filter(|m| matches!(m.provider_type.as_str(), "llama_cpp" | "bitnet"))
        .map(|m| m.model_name.clone())
        .collect();
    if let Some(local_name) = llama_cpp_model_names.first() {
        if llama_cpp_model_names.len() > 1 {
            emit_exec_trace(
                &app,
                "Managed llama.cpp startup requested for multiple local GGUF models; More AI will start the first selected model for this run.",
            );
        }
        if let Err(e) = crate::commands::bitnet_server::start_bitnet_server(
            app.clone(),
            Some(local_name.clone()),
            None,
            None,
        )
        .await
        {
            let msg = format!("llama.cpp local runtime could not start for '{local_name}': {e}");
            emit_exec_trace(&app, &msg);
            return Err(msg);
        }
        let actual_endpoint = format!(
            "http://127.0.0.1:{}/v1",
            crate::commands::bitnet_server::actual_port()
        );
        for model in models_to_run
            .iter_mut()
            .filter(|m| matches!(m.provider_type.as_str(), "llama_cpp" | "bitnet"))
        {
            model.endpoint_url = actual_endpoint.clone();
        }
    }

    let cancel_token = CancellationToken::new();

    // 4. Spawn independent Tokio tasks
    // Expand models by instance count. For single-instance models, effective_id == model.id.
    // For multi-instance, effective_id == "{model.id}#{n}" (used in event names and session_responses).
    struct ExpandedRun {
        model_id: String,
        #[allow(dead_code)]
        display_name: String,
        provider_type: String,
        endpoint_url: String,
        api_key_ref: String,
        model_name: String,
        #[allow(dead_code)]
        source_class: String,
        cert_fingerprint: Option<String>,
        effective_id: String,
        instance_label: String,
        instance_num: usize,
        instance_total: usize,
        effective_context_tokens: Option<i64>,
        max_context_tokens: Option<i64>,
        context_safety_margin_pct: Option<f64>,
        input_cost_per_mtok: Option<f64>,
        output_cost_per_mtok: Option<f64>,
    }
    let instance_counts_map: std::collections::HashMap<String, usize> = input
        .model_instances
        .as_ref()
        .map(|mis| {
            mis.iter()
                .map(|mi| (mi.id.clone(), mi.count.max(1) as usize))
                .collect()
        })
        .unwrap_or_default();

    let mut expanded_runs: Vec<ExpandedRun> = Vec::new();
    for m in &models_to_run {
        let count = instance_counts_map.get(&m.id).copied().unwrap_or(1);
        for i in 1..=count {
            let effective_id = if count > 1 {
                format!("{}:{}", m.id, i)
            } else {
                m.id.clone()
            };
            let instance_label = if count > 1 {
                format!("{} #{}", m.display_name, i)
            } else {
                m.display_name.clone()
            };
            expanded_runs.push(ExpandedRun {
                model_id: m.id.clone(),
                display_name: m.display_name.clone(),
                provider_type: m.provider_type.clone(),
                endpoint_url: m.endpoint_url.clone(),
                api_key_ref: m.api_key_ref.clone(),
                model_name: m.model_name.clone(),
                source_class: m.source_class.clone(),
                cert_fingerprint: m.cert_fingerprint.clone(),
                effective_id,
                instance_label,
                instance_num: i,
                instance_total: count,
                effective_context_tokens: m.effective_context_tokens,
                max_context_tokens: m.max_context_tokens,
                context_safety_margin_pct: m.context_safety_margin_pct,
                input_cost_per_mtok: m.input_cost_per_mtok,
                output_cost_per_mtok: m.output_cost_per_mtok,
            });
        }
    }
    let expanded_run_total = expanded_runs.len();
    for (idx, run) in expanded_runs.iter_mut().enumerate() {
        run.instance_num = idx + 1;
        run.instance_total = expanded_run_total;
    }
    let all_instance_labels: Vec<String> = expanded_runs
        .iter()
        .map(|r| r.instance_label.clone())
        .collect();
    // ARCH-002-D: capture count before the for loop consumes expanded_runs
    let expanded_runs_count = expanded_runs.len();

    // AUDIT-HIGH-030: Pre-create ALL per-model child tokens before any lock acquisition,
    // then register session token + all per-model tokens atomically in one lock scope.
    // This eliminates the race window between session-token registration and per-model
    // token registration where cancel_model(session_id:effective_id) silently no-op'd.
    let per_model_tokens: std::collections::HashMap<String, CancellationToken> = expanded_runs
        .iter()
        .map(|run| {
            let key = format!("{}:{}", session_id, run.effective_id);
            (key, cancel_token.child_token())
        })
        .collect();

    {
        let mut tokens = engine_state.cancel_tokens.lock().await;
        // Cancel old session token (and all its derived children) from the previous turn.
        if let Some(old_token) = tokens.remove(&session_id) {
            old_token.cancel();
        }
        // Register session token.
        tokens.insert(session_id.clone(), cancel_token.clone());
        // Register all per-model child tokens atomically in the same lock scope.
        for (key, token) in &per_model_tokens {
            tokens.insert(key.clone(), token.clone());
        }
    }

    stage = ExecutionStage::TokensRegistered;
    tracing::info!(session_id = %session_id, stage = ?stage, "execute_prompt: stage transition");

    // NOTE: Combined-history building was removed in the multi-turn swarm fix.
    // Per-model history (inside the for loop below) now queries swarm_messages
    // directly for each model's own prior responses + user messages only.
    // This eliminates the N-models × M-tokens combined-history blowup that
    // caused all models to hang on turn 2 of an 8-model swarm.

    // Inject any referenced previous conversations as additional context
    let ref_context: String = if let Some(ref ref_ids) = input.referenced_conversation_ids {
        if !ref_ids.is_empty() {
            let mut parts: Vec<String> = Vec::new();
            for ref_id in ref_ids {
                let rows = sqlx::query(
                    "SELECT turn, role, model_label, content FROM swarm_messages
                     WHERE conversation_id = ? ORDER BY turn ASC, id ASC LIMIT 500",
                )
                .bind(ref_id)
                .fetch_all(&*state.pool)
                .await
                .unwrap_or_default();
                if !rows.is_empty() {
                    let mut chat_lines: Vec<String> = Vec::new();
                    for row in &rows {
                        let role: String = row.get("role");
                        let label: String = row.get("model_label");
                        let content: String = row.get("content");
                        if role == "user" {
                            chat_lines.push(format!("You: {}", content));
                        } else {
                            chat_lines.push(format!("[{}]: {}", label, content));
                        }
                    }
                    parts.push(format!(
                        "--- Referenced Chat ({}) ---\n{}",
                        &ref_id[..8.min(ref_id.len())],
                        chat_lines.join("\n")
                    ));
                }
            }
            parts.join("\n\n")
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    // ── Swarm mode flags ──────────────────────────────────────────────────────
    // A "swarm" is any run with 2+ distinct model IDs (before instance expansion).
    // Swarm mode injects a conciseness directive + caps completion tokens so agents
    // stay focused and no single model crowds out the others' context contribution.
    let is_swarm = input.model_ids.len() > 1;
    let is_description = input.description_mode.unwrap_or(false);
    // 1500-token ceiling applies to normal swarm turns only.
    // Description-mode runs are uncapped — the describer must be thorough so
    // text-only agents get full context about the attachment.
    let swarm_max_tokens: Option<u32> = if is_swarm && !is_description {
        Some(1500)
    } else {
        None
    };

    for run in expanded_runs {
        // Create initial session_responses row — model_id stores effective_id (e.g. "flash#2")
        let response_id = Uuid::new_v4().to_string();
        let effective_id_clone = run.effective_id.clone();
        let pool_for_insert = state.pool.clone();
        let session_id_insert = session_id.clone();
        let response_id_insert = response_id.clone();

        tokio::spawn(async move {
            let now = Utc::now().to_rfc3339();

            let _ = sqlx::query(
                "UPDATE sessions
                 SET session_state    = 'in_progress',
                     gate_passed      = NULL,
                     first_pass       = NULL,
                     closed_at        = NULL,
                     last_activity_at = ?
                 WHERE id = ?
                   AND session_state IN ('soft_closed', 'closed_complete', 'abandoned')",
            )
            .bind(&now)
            .bind(&session_id_insert)
            .execute(&pool_for_insert)
            .await;

            let _ = sqlx::query!(
                "INSERT INTO session_responses (id, session_id, model_id, started_at)
                 VALUES (?, ?, ?, ?)",
                response_id_insert,
                session_id_insert,
                effective_id_clone,
                now
            )
            .execute(&pool_for_insert)
            .await;
        });

        let (tx, mut rx) = tokio::sync::mpsc::channel(100);

        // Task 1: Run the adapter logic
        let session_id_adapter = session_id.clone();
        let m_id_adapter = run.model_id.clone();
        let api_key_ref_adapter = run.api_key_ref.clone();
        // AUDIT-HIGH-030: Child token was pre-created and registered atomically above.
        // Take it from the pre-built map — no new lock acquisition needed here.
        let model_ct = per_model_tokens
            .get(&format!("{}:{}", session_id, run.effective_id))
            .cloned()
            .unwrap_or_else(|| cancel_token.child_token()); // fallback: shouldn't happen
        let ct_adapter = model_ct.clone();

        let mut prompt_adapter = input.prompt.clone();
        if let Some(ref files) = input.context_files {
            if !files.is_empty() {
                let mut context_block = String::new();
                for f in files {
                    context_block
                        .push_str(&format!("--- [File: {}] ---\n{}\n\n", f.name, f.content));
                }
                prompt_adapter = format!("{}\nUser Request:\n{}", context_block, prompt_adapter);
            }
        }

        // Apply compression middleware
        let in_cost = run.input_cost_per_mtok.unwrap_or(0.0) / 1_000_000.0;
        let (compressed_prompt, stats) = crate::commands::compression::compress_and_log(
            &prompt_adapter,
            &session_id_adapter,
            &m_id_adapter,
            in_cost,
        );
        prompt_adapter = compressed_prompt;

        let sid_stats = session_id_adapter.clone();
        let mid_stats = m_id_adapter.clone();
        let app_for_compression = app.clone();
        tokio::spawn(async move {
            let Ok(score_pool) = crate::score_store::try_get_score_pool() else {
                eprintln!("[More AI] compression stats skipped: model_scores.db is unavailable");
                return;
            };
            let now = chrono::Utc::now().to_rfc3339();
            let id = uuid::Uuid::new_v4().to_string();
            let o_tokens = stats.original_tokens as i64;
            let c_tokens = stats.compressed_tokens as i64;
            let cost_saved = stats.estimated_cost_saved;
            let ok = sqlx::query!(
                "INSERT INTO compression_stats (id, session_id, model_id, original_tokens, compressed_tokens, estimated_cost_saved, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                id, sid_stats, mid_stats, o_tokens, c_tokens, cost_saved, now
            ).execute(score_pool).await;
            if ok.is_ok() {
                let _ = app_for_compression.emit("compression:updated", ());
            }
        });

        // ── Clean Execution Mode pipeline (Task 8.3) ─────────────────────────
        // When Clean Mode is enabled, run: context compressor → intent classifier
        // → dynamic router → structured output enforcement.
        {
            let clean_cfg = crate::commands::execution_mode::get_clean_mode_config();
            if clean_cfg.enabled {
                // Context pruning: enforce max_context_tokens_override if set
                if clean_cfg.context_pruning_enabled {
                    if let Some(max_tokens) = clean_cfg.max_context_tokens_override {
                        // Rough truncation: 4 chars ≈ 1 token
                        let char_limit = (max_tokens as usize) * 4;
                        if prompt_adapter.len() > char_limit {
                            // AUD-HIGH-014: byte-safe truncation — user prompts can contain non-ASCII.
                            prompt_adapter = crate::text_utils::truncate_bytes_owned(
                                &prompt_adapter,
                                char_limit,
                            );
                            emit_exec_trace(
                                &app,
                                &format!("clean_mode:context_pruned max_tokens={}", max_tokens),
                            );
                        }
                    }
                }
                // Structured output enforcement: append JSON schema instruction to system prompt
                // (actual validation is best-effort at this stage — full schema validation requires
                // a second-pass which is scheduled via retry logic in the adapter layer)
                if clean_cfg.structured_output_enforced {
                    emit_exec_trace(&app, "clean_mode:structured_output_enforced");
                }
                emit_exec_trace(&app, "clean_mode:pipeline_active");
            }
        }

        // I0: Semantic cache key — hash of model_name + first 4 KB of prompt.
        // Keyed on model_name (not model_id) because the cache is shared across
        // model registry entries pointing at the same underlying model endpoint.
        let cache_key_hash = crate::commands::semantic_cache::build_key_hash(&[
            &run.model_name,
            crate::text_utils::truncate_bytes(&prompt_adapter, 4096),
        ]);
        let cache_key_for_write = cache_key_hash.clone(); // moved into receiver task

        let pool_adapter = state.pool.clone();
        let endpoint_url = run.endpoint_url.clone();
        let model_name = run.model_name.clone();
        let cert_fingerprint = run.cert_fingerprint.clone();
        let tx_adapter = tx.clone();
        let provider_type = run.provider_type.clone();
        let contract_id_clone = input.agent_contract_id.clone();
        let _effective_id_for_event = run.effective_id.clone();
        let instance_label_for_task = run.instance_label.clone();

        // Per-instance identity — includes sibling instance labels so agents know who else is in the room.
        let sys_prompt_adapter = {
            let identity = if all_instance_labels.len() > 1 {
                let others: Vec<&str> = all_instance_labels
                    .iter()
                    .filter(|label| *label != &run.instance_label)
                    .map(|s| s.as_str())
                    .collect();
                let is_ide = input.session_id.starts_with("ide_");
                if is_ide {
                    format!(
                        "CRITICAL IDENTITY: You are {display} (participant #{num} of {total}).\n\
                         You are in a COLLABORATIVE IDE SESSION alongside: {others}. They will each send their own separate responses.\n\n\
                         ABSOLUTE RULES — every violation degrades the build:\n\
                         1. YOUR CODE ONLY. Write only your own implementation. Never write code, pseudocode, or stubs on behalf of {others}.\n\
                         2. NO SECTIONS FOR OTHERS. Never create a heading, block, or comment attributed to another participant. \
                         Do not write \"// {others_first}:\" or \"### {others_first}\" or any similar pattern. They write their own code.\n\
                         3. ONE MODULE PER RESPONSE. Claim the module or component that fits participant #{num} and implement ONLY that. \
                         Do not scaffold or stub out what other participants will build.\n\
                         4. DIVIDE, DON'T DUPLICATE. Read the conversation history (prefixed [Name]:) to see what others already built. \
                         Build the next logical piece — never rewrite what was already implemented.\n\
                         5. TRUST THE GAPS. If you only implement one-third of the feature, that is correct. The three responses together complete it.\n\
                         6. WORKING CODE ONLY. Write actual, runnable code — not pseudocode, not descriptions of what the code would do.",
                        display = run.instance_label,
                        num = run.instance_num,
                        total = run.instance_total,
                        others = others.join(", "),
                        others_first = all_instance_labels.iter().find(|l| *l != &run.instance_label).map(|s| s.as_str()).unwrap_or("other")
                    )
                } else {
                    format!(
                        "CRITICAL IDENTITY: You are {display} (participant #{num} of {total}).\n\
                         The other participants are: {others}. They will each send their own separate responses.\n\n\
                         ABSOLUTE RULES — every violation degrades the conversation:\n\
                         1. YOUR WORDS ONLY. Write nothing that represents, quotes, or imagines what {others} would say.\n\
                         2. NO SECTIONS FOR OTHERS. Never create a heading, label, bullet group, or any block of text \
                         attributed to another participant. Do not write \"### {others_first}:\", \"{others_first}:\", \
                         \"Role: {others_first}\", or any variation. They speak for themselves.\n\
                         3. ONE ROLE PER RESPONSE. If the user assigns multiple roles to the group (designer, coder, \
                         auditor, etc.), claim exactly the role that fits participant #{num} and perform ONLY that role. \
                         Do not outline, summarize, or preview what the other roles will do.\n\
                         4. NO META-PLANNING. Do not write a plan describing how all participants will divide the work. \
                         Just do your portion.\n\
                         5. TRUST THE GAPS. The other participants respond in their own turns. If you only cover \
                         one-third of the task, that is correct and complete for your turn.\n\
                         6. BUILD ON HISTORY. Conversation history shows other participants prefixed with [Name]: — \
                         read those to build on their work, but never reproduce or simulate them.\n\
                         7. NO SELF-PREFIX. Never start your response with your own name. Just respond as yourself.\n\
                         8. NO THINKING OUT LOUD. Do not include internal reasoning steps, planning notes, \
                         chain-of-thought, or self-directed instructions in your response. \
                         Output only your final answer — never narrate how you are deciding what to write.",
                        display = run.instance_label,
                        num = run.instance_num,
                        total = run.instance_total,
                        others = others.join(", "),
                        others_first = all_instance_labels.iter().find(|l| *l != &run.instance_label).map(|s| s.as_str()).unwrap_or("other")
                    )
                }
            } else {
                format!("You are {}.", run.instance_label)
            };

            // Prepend any referenced chat context to the system prompt
            let with_ref = if !ref_context.is_empty() {
                format!(
                    "{}\n\n--- Previous Chat Context ---\n{}",
                    identity, ref_context
                )
            } else {
                identity
            };

            // Inject swarm role directive if this model has an active role assignment.
            // The lock is acquired here (before tokio::spawn) so it doesn't cross the spawn boundary.
            let swarm_role = {
                let roles = state.active_swarm_roles.lock().await;
                roles.get(&run.model_id).cloned()
            };
            let with_role = if let Some(role_directive) = swarm_role {
                format!("{}\n\nYOUR SWARM ROLE: {}", with_ref, role_directive)
            } else {
                with_ref
            };

            // Swarm directive injection — two modes:
            //
            // Normal swarm: prose cap (400-600 words) with code exempt.
            // Description mode (Media Bridge Phase 1): comprehensive visual analysis,
            //   no word limit — the describer must give text-only agents full context.
            let with_conciseness = if is_swarm && is_description {
                format!(
                    "{}\n\nDESCRIPTION MODE: You are performing a visual analysis of the attached \
                     media for other AI agents that cannot view it directly. Be comprehensive and \
                     thorough — describe all visible text, visual elements, spatial layout, colors, \
                     numbers, diagrams, and any detail that could be relevant to the user's question. \
                     Do not limit your response length. Your description is the only window other \
                     agents have into this attachment.",
                    with_role
                )
            } else if is_swarm {
                format!(
                    "{}\n\nRESPONSE GUIDELINE: Keep all prose, explanation, and analysis concise — \
                     target 400–600 words. Code blocks are exempt from this limit; always write \
                     complete, working code and never truncate or abbreviate a code block. \
                     Do not repeat information already covered by other agents in this thread.",
                    with_role
                )
            } else {
                with_role
            };

            // ── Peer awareness block ──────────────────────────────────────────
            // On turn 2+, each model gets a brief summary of what the other agents
            // said in the PREVIOUS turn injected into the system prompt.
            //
            // History only carries this model's own prior responses (to avoid the
            // 10K-token combined-history blowup that caused all models to hang).
            // This peer block gives cross-model awareness without the cost:
            //   ~400 chars × N peers ≈ 600–800 tokens in the system prompt.
            let with_peers = if is_swarm && !is_description && turn_number > 0 {
                let last_turn = turn_number - 1;
                // Exclude [cut short] entries — these are partial responses from
                // cancelled models. Including them gives peers garbled context.
                let peer_rows = sqlx::query(
                    "SELECT model_label, content FROM swarm_messages
                     WHERE conversation_id = ? AND turn = ?
                       AND role = 'assistant' AND model_label != ?
                       AND content NOT LIKE '%[cut short]'
                     ORDER BY id ASC LIMIT 10",
                )
                .bind(&conv_id_for_swarm)
                .bind(last_turn)
                .bind(&run.instance_label)
                .fetch_all(&*state.pool)
                .await
                .unwrap_or_default();

                if peer_rows.is_empty() {
                    with_conciseness
                } else {
                    let peer_lines: Vec<String> = peer_rows
                        .iter()
                        .map(|row| {
                            let label: String = row.get("model_label");
                            let content: String = row.get("content");
                            // Truncate to ~400 chars so peer block stays ~600 tokens total
                            let snippet = if content.len() > 400 {
                                format!("{}…", &content[..400])
                            } else {
                                content.clone()
                            };
                            format!("[{}]: {}", label, snippet)
                        })
                        .collect();
                    format!(
                        "{}\n\n--- Your Colleagues' Last Response (for context only — do not repeat or re-address unless the user asks) ---\n{}\n---",
                        with_conciseness,
                        peer_lines.join("\n\n")
                    )
                }
            } else {
                with_conciseness
            };

            // Per-model system prompt: check model-specific override first, then
            // session-wide override, then the model's own DB system_prompt.
            // This lets the Conductor receive private files while sub-agents get only
            // the shared workspace context — without the sub-agents ever seeing the
            // Conductor's planning documents.
            let base_sys = input
                .per_model_system_prompts
                .as_ref()
                .and_then(|m| m.get(&run.model_id).cloned())
                .or_else(|| input.system_prompt_override.clone())
                .or(system_prompt_opt.clone());

            Some(match base_sys {
                Some(existing) => format!("{}\n\n{}", with_peers, existing),
                None => with_peers,
            })
        };

        let effective = run
            .effective_context_tokens
            .unwrap_or((run.max_context_tokens.unwrap_or(4096) as f64 * 0.85) as i64);
        let margin = run.context_safety_margin_pct.unwrap_or(0.85);
        let usable = (effective as f64 * margin) as i64;

        // ── Per-model history ──────────────────────────────────────────────────
        // Each model gets only its OWN prior responses + the user messages.
        // The shared `history_from_db` combines ALL agents' responses into one
        // giant assistant block (N agents × M tokens = N×M tokens of context).
        // For an 8-model swarm on turn 2 that meant ~10K tokens of history sent to
        // every model, stalling local 3-7B models for the full 90-second timeout.
        // Per-model history reduces this to ~1 user + ~1 assistant pair per turn.
        let effective_history: Vec<(String, String)> = {
            let per_model_rows = sqlx::query(
                "SELECT role, content FROM swarm_messages
                 WHERE conversation_id = ? AND turn < ?
                   AND (role = 'user' OR model_label = ?)
                 ORDER BY turn ASC, id ASC LIMIT 100",
            )
            .bind(&conv_id_for_swarm)
            .bind(turn_number)
            .bind(&run.instance_label)
            .fetch_all(&*state.pool)
            .await
            .unwrap_or_default();

            if !per_model_rows.is_empty() {
                per_model_rows
                    .into_iter()
                    .map(|row| {
                        let role: String = row.get("role");
                        let content: String = row.get("content");
                        (role, content)
                    })
                    .collect()
            } else {
                // Fallback: if swarm_messages has no rows for this model (e.g. the model
                // is still generating turn 1 when turn 2 fires, or a transient DB error),
                // use an EMPTY history rather than history_from_db.
                // history_from_db combines ALL agents' responses into a single "user"
                // role blob (~10K tokens for an 8-model swarm) which causes hangs and
                // produces invalid [user, user] message sequences that OpenAI rejects.
                // An empty history is safer: the peer awareness block in the system
                // prompt already gives each model cross-agent context for turn 2+.
                emit_exec_trace(&app,&format!(
                    "per_model_history: no rows found for '{}' in conv {} turn<{} — using empty fallback",
                    run.instance_label, &conv_id_for_swarm[..8.min(conv_id_for_swarm.len())], turn_number
                ));
                Vec::new()
            }
        };

        let history_chars: usize = effective_history
            .iter()
            .map(|(r, c)| r.len() + c.len())
            .sum();
        let history_tokens = history_chars / 4;

        let mut final_history = effective_history.clone();
        let mut final_sys_prompt = sys_prompt_adapter.clone();

        if effective <= 4000 {
            // UTILITY mode enforcement: no conversation history, no rolling summary
            emit_exec_trace(
                &app,
                &format!(
                    "UTILITY mode enforced for {}: dropping conversation history.",
                    run.model_id
                ),
            );
            final_history.clear();
        } else if history_tokens as i64 > usable {
            // context overflow!
            emit_exec_trace(
                &app,
                &format!(
                    "Context overflow for {} ({} > {}). Extracting rolling summary...",
                    run.model_id, history_tokens, usable
                ),
            );
            let mut rs = crate::rolling_summary::RollingSummary::default();
            for (_role, content) in &effective_history {
                rs.extract_from_turn(content);
            }
            let summary_str = rs.to_context_string();

            let current_sys = final_sys_prompt.unwrap_or_default();
            let new_sys = format!("{}\n\n{}", current_sys, summary_str);

            let summary_tokens = summary_str.len() / 4;
            let mut remaining_budget = usable
                - summary_tokens as i64
                - (input.prompt.len() / 4) as i64
                - (new_sys.len() / 4) as i64;
            if remaining_budget < 0 {
                remaining_budget = 0;
            }
            final_sys_prompt = Some(new_sys);

            let mut current_budget = 0;
            let mut trimmed_history = Vec::new();
            for (role, content) in effective_history.iter().rev() {
                let t = (role.len() + content.len()) / 4;
                if current_budget + t as i64 <= remaining_budget {
                    trimmed_history.push((role.clone(), content.clone()));
                    current_budget += t as i64;
                } else {
                    break;
                }
            }
            trimmed_history.reverse();
            final_history = trimmed_history;

            // Asynchronously save the rolling summary to this session row
            let pool_for_summary = state.pool.clone();
            let session_id_sum = session_id.clone();
            let sum_json = serde_json::to_string(&rs).unwrap_or_default();
            let sum_tokens = summary_tokens as i64;
            tokio::spawn(async move {
                let now_str = Utc::now().to_rfc3339();
                let _ = sqlx::query!(
                    "UPDATE sessions SET rolling_summary = ?, rolling_summary_updated_at = ?, rolling_summary_token_est = ? WHERE id = ?",
                    sum_json, now_str, sum_tokens, session_id_sum
                ).execute(&pool_for_summary).await;
            });
        }

        // ── llama.cpp pre-flight context warning ─────────────────────────────
        // When a llama_cpp model is running in a swarm (or manually alongside other models)
        // and the history has already consumed ≥80% of the usable context window, emit
        // a persistent frontend warning so the user can remove the agent before it
        // hits a 400 context-exceeded error.  This covers manually-built swarms where
        // ctx_size may not have been auto-computed from RAM.
        if run.provider_type == "llama_cpp" && history_tokens as i64 > (usable * 8 / 10) {
            use tauri::Emitter;
            let pct = if usable > 0 {
                ((history_tokens as f64 / usable as f64) * 100.0) as u8
            } else {
                100u8
            };
            let _ = app.emit(
                "llama_cpp:context_warning",
                serde_json::json!({
                    "model_id":   run.model_id,
                    "model_name": run.model_name,
                    "tokens_used": history_tokens,
                    "tokens_max":  usable,
                    "pct_used":    pct
                }),
            );
        }

        // ── History depth limit (llama.cpp / small-context override) ─────────
        // The caller can request at most N turns of history regardless of token budget.
        // Each element is one message (role + content); pairs of 2 = 1 conversation turn.
        if let Some(depth) = input.history_depth_override {
            let max_msgs = depth * 2; // 1 turn = user msg + assistant msg
            if final_history.len() > max_msgs {
                final_history = final_history.split_off(final_history.len() - max_msgs);
            }
        }

        // ── History normalization ─────────────────────────────────────────────
        // OpenAI (and most chat APIs) require messages to alternate user/assistant.
        // A history ending with "user" followed by the new prompt message creates
        // [user, user] which returns HTTP 400 "Bad Request" from OpenAI, causing a
        // silent hang on the frontend.  This happens when a model's turn-1 response
        // hasn't been stored yet (still generating) when turn 2 fires — only the
        // turn-0 user message was found, so per_model_history = [("user", ...)].
        // Drop any trailing "user" entries: the new prompt is always the final user
        // turn, so the preceding history must end with "assistant" or be empty.
        while matches!(final_history.last(), Some((r, _)) if r == "user") {
            final_history.pop();
        }

        let history_adapter: Option<Vec<(String, String)>> = if final_history.is_empty() {
            None
        } else {
            Some(final_history)
        };
        // I0: Inject recent context bus messages into the system prompt so
        // every agent knows what the platform has been doing in this session.
        let sys_prompt_adapter = {
            let ctx_snippet =
                crate::commands::context_bus::get_context_snippet(&input.session_id, &pool_adapter)
                    .await;
            if ctx_snippet.is_empty() {
                final_sys_prompt
            } else {
                let base = final_sys_prompt.unwrap_or_default();
                Some(format!("{base}{ctx_snippet}"))
            }
        };
        let images_adapter = input.images.clone();

        // Per-model swarm token cap.
        // Local inference (Ollama, llama.cpp) generates at ~10-20 tok/s.
        // At the global swarm cap of 1500 tokens that means 75–150 s per response,
        // during which a second turn queues up and eventually times out.
        // Cap local models at 500 tokens (~25-50 s) to keep the swarm responsive
        // while still producing a meaningful answer.
        // API/cloud providers keep the 1500-token swarm cap (enforced by the
        // conciseness system prompt).
        let run_max_tokens: Option<u32> = if is_swarm && !is_description {
            match run.provider_type.as_str() {
                "ollama" | "llama_cpp" | "lm_studio" | "vllm" => Some(500),
                _ => swarm_max_tokens,
            }
        } else {
            None
        };

        tokio::spawn(async move {
            // I0: Semantic cache check — skip model API call if this exact prompt was
            // recently answered by the same model. Zero token cost, instant response.
            // Gate: only cache non-streaming, text-only queries (no diffusion models).
            // Swarm sessions are excluded: each swarm response embeds peer model names
            // (e.g. "Owl Alpha") from the session-specific identity block, so a cached
            // response from session A with 7 models would be served verbatim to session B
            // with a completely different swarm composition — causing cross-session bleed.
            if provider_type != "local_diffusion" && !is_swarm {
                let cache_row = sqlx::query!(
                    r#"SELECT id, value FROM semantic_cache
                       WHERE cache_type = 'exact_prompt' AND key_hash = ?
                         AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
                       LIMIT 1"#,
                    cache_key_hash
                )
                .fetch_optional(&pool_adapter)
                .await
                .ok()
                .flatten();

                if let Some(row) = cache_row {
                    // Increment hit count in background
                    let hit_id = row.id.clone();
                    let pool_hit = pool_adapter.clone();
                    tokio::spawn(async move {
                        let _ = sqlx::query!(
                            "UPDATE semantic_cache SET hit_count = hit_count + 1, \
                             last_hit_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                            hit_id
                        )
                        .execute(&pool_hit)
                        .await;
                    });
                    // Replay cached text as a single chunk + Done
                    let cached_text = serde_json::from_str::<serde_json::Value>(&row.value)
                        .ok()
                        .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(String::from))
                        .unwrap_or_default();
                    if !cached_text.is_empty() {
                        check_backpressure(&tx_adapter, "adapter_stream_cache");
                        let _ = tx_adapter.send(AdapterEvent::Chunk(cached_text)).await;
                        let _ = tx_adapter.send(AdapterEvent::Done).await;
                        return; // cache hit served — skip adapter call
                    }
                }
            }

            if provider_type == "local_diffusion" {
                let _ = tx_adapter.send(AdapterEvent::Error(
                    format!(
                        "'{}' is a local image/video generation model. It cannot respond to chat prompts. \
                        Connect a ComfyUI or compatible backend in Settings to use it.",
                        model_name
                    )
                )).await;
                return;
            }

            let _openrouter_permit = if is_openrouter_route(&provider_type, &endpoint_url) {
                match tokio::time::timeout(
                    std::time::Duration::from_secs(OPENROUTER_QUEUE_TIMEOUT_SECS),
                    openrouter_execution_semaphore().acquire_owned(),
                )
                .await
                {
                    Ok(Ok(permit)) => Some(permit),
                    Ok(Err(_)) => {
                        let _ = tx_adapter
                            .send(AdapterEvent::Error(
                                "OpenRouter execution throttle is unavailable.".to_string(),
                            ))
                            .await;
                        return;
                    }
                    Err(_) => {
                        let _ = tx_adapter
                            .send(AdapterEvent::Error(format!(
                                "OpenRouter is busy. More AI queued this model for {}s to avoid provider rate limits; try fewer OpenRouter models at once or run the turn again.",
                                OPENROUTER_QUEUE_TIMEOUT_SECS
                            )))
                            .await;
                        return;
                    }
                }
            } else {
                None
            };

            // Streaming gateway path: if this model has a normalized offering_id,
            // use the streaming gateway for proper credential resolution and native adapter dispatch.
            let offering_id_gw: Option<String> = sqlx::query_scalar(
                "SELECT offering_id FROM model_aliases WHERE alias_value = ? LIMIT 1"
            )
            .bind(&m_id_adapter)
            .fetch_optional(&pool_adapter)
            .await
            .ok()
            .flatten();

            if let Some(oid) = offering_id_gw {
                let msgs = {
                    let mut v = Vec::new();
                    if let Some(ref hist) = history_adapter {
                        for (role, content) in hist {
                            v.push(crate::phase6_execution_gateway::Message {
                                role: role.clone(),
                                content: vec![crate::phase6_execution_gateway::ContentBlock::Text { text: content.clone() }],
                            });
                        }
                    }
                    v.push(crate::phase6_execution_gateway::Message {
                        role: "user".to_string(),
                        content: vec![crate::phase6_execution_gateway::ContentBlock::Text { text: prompt_adapter.clone() }],
                    });
                    v
                };
                let gw_req = crate::phase6_execution_gateway::ExecutionRequest {
                    offering_id: oid,
                    operation_kind: crate::phase6_execution_gateway::OperationKind::ChatCompletion,
                    messages: msgs,
                    requested_capabilities: vec![],
                    system_prompt: sys_prompt_adapter.clone().map(|s| s),
                    max_tokens: run_max_tokens,
                    temperature: None,
                    timeout_secs: 120,
                    cancellation_token: None,
                    trace_id: session_id_adapter.clone(),
                    tools: None,
                    response_format: None,
                };
                if let Err(e) = crate::phase6_execution_gateway::ModelExecutionGateway::execute_streaming(
                    &pool_adapter,
                    &gw_req,
                    tx_adapter.clone(),
                    ct_adapter,
                ).await {
                    let _ = tx_adapter.send(AdapterEvent::Error(e.message)).await;
                }
                return;
            }

            // Legacy path: model not yet in normalized catalog.
            // As models are synced via provider_sync, they acquire offering_ids and migrate above.
            let adapter: Arc<dyn ModelAdapter> = match provider_type.as_str() {
                "openai" | "azure_openai" | "deepseek" | "openrouter" | "groq" | "together" |
                "mistral" | "perplexity" | "xai" | "ollama" | "lm_studio" | "vllm" | "llama_cpp" |
                "custom_openai" | "bridge" | "anthropic" | "google" => Arc::new(OpenAIAdapter),
                #[cfg(debug_assertions)]
                "test_adapter" => Arc::new(TestAdapter),
                _ => {
                    let _ = tx_adapter.send(AdapterEvent::Error(
                        format!("Unknown provider type '{}' — model cannot be used for chat.", provider_type)
                    )).await;
                    return;
                }
            };

            let key_lookup = if !api_key_ref_adapter.is_empty() { &api_key_ref_adapter } else { &m_id_adapter };
            let api_key = match retrieve_key(key_lookup).await {
                Ok(k) if !k.is_empty() => Some(k),
                Ok(_) => None,
                Err(e) => {
                    let _ = tx_adapter.send(AdapterEvent::Error(format!("API key error: {e}"))).await;
                    return;
                }
            };

            let result = adapter.stream_prompt(
                session_id_adapter,
                m_id_adapter,
                prompt_adapter,
                sys_prompt_adapter,
                history_adapter,
                images_adapter,
                api_key,
                endpoint_url,
                model_name,
                cert_fingerprint,
                run_max_tokens,
                ct_adapter,
                tx_adapter.clone(),
            ).await;

            if let Err(e) = result {
                let _ = tx_adapter.send(AdapterEvent::Error(e)).await;
            }
        }.instrument(tracing::info_span!("engine::adapter_task")));

        // Task 2: Receive AdapterEvents, emit Tauri events, write to SQLite.
        // effective_id is used in event names so multi-instance of same model don't collide.
        let app_handle_for_rx = app.clone();
        let session_id_rx = session_id.clone();
        let m_id_rx = run.effective_id.clone();
        let pool_rx = state.pool.clone();
        // ARCH-002-C: Repository reference for the receiver task DB writes.
        let repo_rx: Arc<dyn PromptRepository> = Arc::clone(&repo) as Arc<dyn PromptRepository>;
        let response_id_rx = response_id.clone();
        let conv_id_rx = conv_id_for_swarm.clone();
        let turn_number_rx = turn_number;
        let instance_label_rx = instance_label_for_task.clone();
        let provider_type_rx = run.provider_type.clone();
        // Captured for llama_cpp:context_exceeded event — base model_id (no instance suffix)
        let model_id_rx = run.model_id.clone();
        let model_name_rx = run.model_name.clone();
        let in_cost_rx = run.input_cost_per_mtok;
        let out_cost_rx = run.output_cost_per_mtok;
        // Used to remove the per-model child cancel token on completion
        let effective_id_rx = run.effective_id.clone();

        tokio::spawn(async move {
            use crate::adapters::{StreamChunkPayload, AdapterEvent};
            let mut full_text = String::new();
            let mut chunks_received = 0;
            let mut last_flush = std::time::Instant::now();
            let mut actual_tokens_in: Option<i64> = None;
            let mut actual_tokens_out: Option<i64> = None;
            // O7 — Prompt Cache Maximizer: track Anthropic cache read tokens
            let mut cache_read_toks: i64 = 0;

            while let Some(event) = rx.recv().await {
                let now = Utc::now().to_rfc3339();

                match event {
                    // Usage arrives just before Done (see adapter). Cache the values so
                    // the Done handler can write real token counts instead of estimates.
                    AdapterEvent::Usage { input_tokens, output_tokens } => {
                        actual_tokens_in = Some(input_tokens as i64);
                        actual_tokens_out = Some(output_tokens as i64);
                    }
                    AdapterEvent::Chunk(text) => {
                        full_text.push_str(&text);
                        chunks_received += 1;

                        // Emit to frontend
                        let payload = StreamChunkPayload {
                            session_id: session_id_rx.clone(),
                            model_id: m_id_rx.clone(),
                            chunk: text,
                            timestamp: now.clone(),
                        };
                        let _ = app_handle_for_rx.emit(&format!("stream:chunk:{}:{}", session_id_rx, m_id_rx), payload);

                        // Task 13.5: Contract Validation (Output)
                        if let Some(ref cid) = contract_id_clone {
                            let mut out_json = full_text.clone();
                            if !out_json.trim().starts_with('{') {
                                out_json = serde_json::json!({ "response": full_text.clone(), "summary": full_text.clone() }).to_string();
                            }

                            // To actually validate it requires AppState or the Pool. We have pool_rx here.
                            // We can duplicate the validation logic minimally here:
                            if let Ok(Some(contract)) = sqlx::query!("SELECT output_schema_json, failure_behavior FROM agent_contracts WHERE id = ?", cid).fetch_optional(&pool_rx).await {
                                if let Ok(parsed_output) = serde_json::from_str::<serde_json::Value>(&out_json) {
                                    // A simple check on required fields:
                                    if let Ok(schema) = serde_json::from_str::<serde_json::Value>(&contract.output_schema_json) {
                                        let mut violated = false;
                                        let mut missing = String::new();
                                        if let Some(req_arr) = schema.get("required").and_then(|v| v.as_array()) {
                                            for req in req_arr {
                                                if let Some(req_str) = req.as_str() {
                                                    if parsed_output.get(req_str).is_none() {
                                                        violated = true;
                                                        missing = req_str.to_string();
                                                        break;
                                                    }
                                                }
                                            }
                                        }

                                        if violated {
                                            let err_msg = format!("Output Violation: Missing required field '{}'. Failure behavior applied: {}", missing, contract.failure_behavior);
                                            let _ = tauri::Emitter::emit(&app_handle_for_rx, "contract:violation", serde_json::json!({
                                                "session_id": session_id_rx.clone(),
                                                "error": err_msg
                                            }));

                                            // Write failure trace
                                            let _ = crate::commands::trace_writer::write_execution_trace(&pool_rx, crate::commands::trace_writer::ExecutionTrace {
                                                id: uuid::Uuid::new_v4().to_string(),
                                                session_id: session_id_rx.clone(),
                                                model_id: m_id_rx.clone(),
                                                task_type: "ContractViolation".to_string(),
                                                latency_ms: 0,
                                                tokens_in: 0,
                                                tokens_out: 0,
                                                cache_hit: false,
                                                confidence_score: None,
                                                retries: 0,
                                                output_accepted: false,
                                                error_message: Some(err_msg),
                                                created_at: chrono::Utc::now().to_rfc3339(),
                                                context_tokens_saved: Some(0),
                                            }).await;
                                        }
                                    }
                                }
                            }
                        }

                        // Periodically flush to SQLite (every 500ms) — ARCH-002-C via repo
                        if last_flush.elapsed() >= std::time::Duration::from_millis(500) {
                            let _ = repo_rx.flush_response(&FlushResponseInput {
                                response_id:     &response_id_rx,
                                content:         &full_text,
                                chunks_received: chunks_received as i64,
                            }).await;
                            last_flush = std::time::Instant::now();
                        }
                    }
                    AdapterEvent::Done => {
                        let end_ts_dt = chrono::Utc::now();
                        let end_ts_str = end_ts_dt.to_rfc3339();

                        // Remove per-model child cancel token — this model is finished.
                        if let Some(eng) = app_handle_for_rx.try_state::<EngineState>() {
                            eng.cancel_tokens.lock().await
                                .remove(&format!("{}:{}", session_id_rx, effective_id_rx));
                        }

                        let out_bytes = full_text.len() as i64;
                        let final_tokens_in = actual_tokens_in.unwrap_or(0);
                        let final_tokens_out = actual_tokens_out.unwrap_or_else(|| out_bytes / 4);
                        let actual_cost = compute_response_cost(final_tokens_in, final_tokens_out, in_cost_rx, out_cost_rx, &provider_type_rx);

                        // Empty-response guard: if the adapter signalled Done but produced
                        // zero text (common for llama.cpp when the context window is
                        // exhausted — the server silently closes the stream), mark this as
                        // an error rather than a green-checkmark success so the user can
                        // see something went wrong instead of a blank panel.
                        let (done_status, done_content) = if full_text.trim().is_empty() {
                            let msg = format!(
                                "[No response — {} returned an empty completion. \
                                 The prompt may have exceeded the model's context window \
                                 or the server closed the stream unexpectedly.]",
                                model_name_rx
                            );
                            ("error", msg)
                        } else {
                            ("complete", full_text.clone())
                        };

                        // ARCH-002-C: finalize response via repository
                        let _ = repo_rx.finalize_response(&FinalizeResponseInput {
                            response_id:     &response_id_rx,
                            content:         &done_content,
                            chunks_received: chunks_received as i64,
                            status:          done_status,
                            completed_at:    &end_ts_str,
                            input_tokens:    final_tokens_in,
                            output_tokens:   final_tokens_out,
                            actual_cost_usd: actual_cost,
                            model_id:        &m_id_rx,
                        }).await;

                        // ARCH-002-C: session cost aggregate via repository
                        let _ = repo_rx.update_session_cost(&session_id_rx, &end_ts_str).await;

                        // Persist completed response to swarm_messages — ARCH-002-C via repository
                        let tok_est = actual_tokens_out.unwrap_or_else(|| (full_text.len() as i64) / 4);
                        let _ = repo_rx.write_swarm_assistant_message(
                            &conv_id_rx,
                            turn_number_rx,
                            &instance_label_rx,
                            &full_text,
                            tok_est,
                        ).await;

                        let start_row = sqlx::query!("SELECT start_ts FROM execution_metrics WHERE session_id = ? AND model_id = ?", session_id_rx, m_id_rx).fetch_optional(&pool_rx).await.unwrap_or(None);
                        let latency_ms = if let Some(r) = start_row {
                            if let Ok(st) = chrono::DateTime::parse_from_rfc3339(&r.start_ts) {
                                (end_ts_dt - st.with_timezone(&chrono::Utc)).num_milliseconds()
                            } else { 0 }
                        } else { 0 };

                        let out_bytes = full_text.len() as i64;
                        // If the API returned real token counts (actual_tokens_in/out),
                        // use them. Otherwise fall back: output ≈ bytes/4, input keeps
                        // its pre-computed estimate (set before the session started).
                        let final_tokens_in = actual_tokens_in.unwrap_or(0);
                        let final_tokens_out = actual_tokens_out.unwrap_or_else(|| out_bytes / 4);

                        // ARCH-002-C: finalize execution metrics via repository
                        let _ = repo_rx.finalize_metrics(&FinalizeMetricsInput {
                            session_id:  &session_id_rx,
                            model_id:    &m_id_rx,
                            end_ts:      &end_ts_str,
                            latency_ms,
                            output_bytes: out_bytes,
                            tokens_out:   final_tokens_out,
                            tokens_in:    final_tokens_in,
                        }).await;

                        // Finalize sessions.status — ARCH-002-C via repository
                        let session_finalized = repo_rx.finalize_session_if_complete(
                            &session_id_rx, &end_ts_str
                        ).await.unwrap_or(false);
                        if session_finalized {
                            let _ = repo_rx.update_session_first_pass(&session_id_rx).await;
                            // Remove the session-level token and all per-model child tokens.
                            if let Some(eng) = app_handle_for_rx.try_state::<EngineState>() {
                                let mut tokens = eng.cancel_tokens.lock().await;
                                tokens.remove(&session_id_rx);
                                // Prune any per-model child tokens still lingering for this session
                                let prefix = format!("{}:", session_id_rx);
                                tokens.retain(|k, _| !k.starts_with(&prefix));
                            }

                            // I0: Update behavior profile via behavior_tracker inner —
                            // full EMA-based merge: model freq, task type, peak hours, quality
                            {
                                let pool_bt = pool_rx.clone();
                                let model_bt = m_id_rx.clone();
                                let tokens_bt = final_tokens_out;
                                let latency_bt = latency_ms;
                                tokio::spawn(async move {
                                    crate::commands::behavior_tracker::update_behavior_from_session_inner(
                                        &pool_bt,
                                        &[model_bt],
                                        None, // task_type not available in engine context
                                        Some(tokens_bt),
                                        Some(latency_bt as f64 / 60_000.0), // ms → minutes
                                        None, // quality_score derived from acceptance after the fact
                                    ).await;
                                });
                            }

                            // CAT-1-003: Wire score_store::log_run so model_runs table is populated
                            {
                                let m_log   = m_id_rx.clone();
                                let p_log   = provider_type_rx.clone();
                                let tok_in  = final_tokens_in;
                                let tok_out = final_tokens_out;
                                let lat_log = latency_ms;
                                let cost_log = actual_cost;
                                tokio::spawn(async move {
                                    crate::score_store::log_run(
                                        &m_log, &p_log, &m_log,
                                        "chat", lat_log, tok_in, tok_out, true,
                                        if cost_log > 0.0 { Some(cost_log) } else { None },
                                    ).await;
                                });
                            }

                            // I0: Publish session completion to context bus
                            {
                                let pool_cb = pool_rx.clone();
                                let sid_cb = session_id_rx.clone();
                                let mid_cb = m_id_rx.clone();
                                let tok_cb = final_tokens_out;
                                let lat_cb = latency_ms;
                                tokio::spawn(async move {
                                    let id = uuid::Uuid::new_v4().to_string();
                                    let expires_at = chrono::Utc::now()
                                        .checked_add_signed(chrono::Duration::hours(24))
                                        .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
                                        .unwrap_or_default();
                                    let content = serde_json::json!({
                                        "session_id": sid_cb,
                                        "model_id": mid_cb,
                                        "tokens_out": tok_cb,
                                        "latency_ms": lat_cb,
                                        "status": "complete"
                                    }).to_string();
                                    let tags = r#"["session_complete","model_response","execution"]"#;
                                    let _ = sqlx::query!(
                                        r#"INSERT INTO context_bus_messages
                                               (id, source_system, message_type, content,
                                                relevance_tags, session_id, ttl_hours, expires_at)
                                           VALUES (?, 'engine', 'execution_summary', ?, ?, ?, 24, ?)"#,
                                        id, content, tags, sid_cb, expires_at
                                    )
                                    .execute(&pool_cb)
                                    .await;
                                });
                            }
                        }

                        // I0: Write response to semantic cache for future identical prompts.
                        // Skip swarm sessions: their responses embed peer model names from the
                        // session-specific identity block and must not be replayed to a different
                        // swarm composition in a future session (cross-session bleed).
                        if full_text.len() > 50 && !is_swarm {
                            let pool_sc = pool_rx.clone();
                            let hash_sc = cache_key_for_write.clone();
                            let text_sc = full_text.clone();
                            let mid_sc = m_id_rx.clone();
                            tokio::spawn(async move {
                                let id = uuid::Uuid::new_v4().to_string();
                                let expires_at = chrono::Utc::now()
                                    .checked_add_signed(chrono::Duration::hours(24))
                                    .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
                                    .unwrap_or_default();
                                let value = serde_json::json!({ "text": text_sc }).to_string();
                                let _ = sqlx::query!(
                                    r#"INSERT INTO semantic_cache
                                           (id, cache_type, key_hash, value, model_id, expires_at)
                                       VALUES (?, 'exact_prompt', ?, ?, ?, ?)
                                       ON CONFLICT(cache_type, key_hash) DO UPDATE SET
                                           value = excluded.value,
                                           expires_at = excluded.expires_at,
                                           last_hit_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
                                    id, hash_sc, value, mid_sc, expires_at
                                )
                                .execute(&pool_sc)
                                .await;
                            });
                        }

                        // I0: Run learned_execution learning cycle (fire-and-forget)
                        {
                            let pool_le = pool_rx.clone();
                            tokio::spawn(async move {
                                crate::commands::learned_execution::run_learning_cycle_inner(&pool_le).await;
                            });
                        }

                        // I0: Trigger predictive prewarmer for next model requests
                        {
                            let pool_pw = pool_rx.clone();
                            tokio::spawn(async move {
                                crate::commands::predictive_prewarmer::trigger_keepalive_for_recent_models(&pool_pw).await;
                            });
                        }

                        // O7 — write execution trace with real cache metrics
                        {
                            let pool_tr = pool_rx.clone();
                            let tr_id = uuid::Uuid::new_v4().to_string();
                            let tr_sid = session_id_rx.clone();
                            let tr_mid = m_id_rx.clone();
                            let tr_lat = latency_ms;
                            let tr_ti = final_tokens_in;
                            let tr_to = final_tokens_out;
                            let tr_cache_hit = cache_read_toks > 0;
                            let tr_cache_saved = cache_read_toks;
                            tokio::spawn(async move {
                                let _ = crate::commands::trace_writer::write_execution_trace(
                                    &pool_tr,
                                    crate::commands::trace_writer::ExecutionTrace {
                                        id: tr_id,
                                        session_id: tr_sid,
                                        model_id: tr_mid,
                                        task_type: "chat".to_string(),
                                        latency_ms: tr_lat,
                                        tokens_in: tr_ti,
                                        tokens_out: tr_to,
                                        cache_hit: tr_cache_hit,
                                        confidence_score: None,
                                        retries: 0,
                                        output_accepted: false,
                                        error_message: None,
                                        created_at: chrono::Utc::now().to_rfc3339(),
                                        context_tokens_saved: Some(tr_cache_saved),
                                    }
                                ).await;
                            });
                        }

                        // Route to stream:error vs stream:done based on whether
                        // we actually got any content. An empty Done is not a success.
                        if full_text.trim().is_empty() {
                            let error_payload = StreamErrorPayload {
                                session_id: session_id_rx.clone(),
                                model_id: m_id_rx.clone(),
                                error: done_content.clone(),
                                timestamp: end_ts_str.clone(),
                            };
                            let _ = app_handle_for_rx.emit(&format!("stream:error:{}:{}", session_id_rx, m_id_rx), error_payload);
                        } else {
                            let done_payload = StreamDonePayload {
                                session_id: session_id_rx.clone(),
                                model_id: m_id_rx.clone(),
                                timestamp: end_ts_str.clone(),
                            };
                            let _ = app_handle_for_rx.emit(&format!("stream:done:{}:{}", session_id_rx, m_id_rx), done_payload);
                        }
                        let _ = app_handle_for_rx.emit("session:updated", ());

                        // Emit metrics:end event for debugging/trace
                        let _ = app_handle_for_rx.emit("metrics:end", serde_json::json!({
                            "session_id": session_id_rx,
                            "model_id": m_id_rx,
                            "latency_ms": latency_ms,
                            "status": if full_text.trim().is_empty() { "empty" } else { "success" }
                        }));
                        break;
                    }
                    // O7 — Prompt Cache Maximizer: accumulate cache read tokens
                    AdapterEvent::CacheHit(payload) => {
                        // "creation:N" format = tokens written to cache (not a read hit)
                        if !payload.starts_with("creation:") {
                            cache_read_toks += payload.parse::<i64>().unwrap_or(0);
                        }
                    }
                    AdapterEvent::Error(err_msg) => {
                        let final_status = if err_msg == "Cancelled by user" { "cancelled" } else { "error" };
                        let end_ts_dt = chrono::Utc::now();
                        let end_ts_str = end_ts_dt.to_rfc3339();

                        let _ = sqlx::query!(
                            "UPDATE session_responses
                             SET content = ?, chunks_received = ?, status = ?, error_message = ?, completed_at = ?
                             WHERE id = ?",
                            full_text, chunks_received, final_status, err_msg, end_ts_str, response_id_rx
                        ).execute(&pool_rx).await;

                        // Persist any partial content to swarm_messages so the model retains
                        // conversation context on the next "Continue" turn even after being
                        // stopped or erroring mid-response.  Without this, the model gets an
                        // empty history, treats every continue as a cold-start, and gives the
                        // same generic "what shall we talk about?" reply in every subsequent turn.
                        if !full_text.trim().is_empty() {
                            let partial_label = if final_status == "cancelled" {
                                format!("{} [cut short]", full_text.trim())
                            } else {
                                full_text.clone()
                            };
                            let tok_est = (full_text.len() as i64) / 4;
                            let _ = sqlx::query(
                                "INSERT INTO swarm_messages \
                                 (conversation_id, turn, model_label, role, content, token_est) \
                                 VALUES (?, ?, ?, 'assistant', ?, ?)"
                            )
                            .bind(&conv_id_rx)
                            .bind(turn_number_rx)
                            .bind(&instance_label_rx)
                            .bind(&partial_label)
                            .bind(tok_est)
                            .execute(&pool_rx)
                            .await;
                        }

                        if final_status == "error" {
                            let error_id = Uuid::new_v4().to_string();
                            let _ = sqlx::query!(
                                "INSERT INTO session_errors (id, session_id, model_id, error_message, occurred_at)
                                 VALUES (?, ?, ?, ?, ?)",
                                error_id, session_id_rx, m_id_rx, err_msg, end_ts_str
                            ).execute(&pool_rx).await;

                            // llama.cpp context-exceeded: the server returns a 400 with a
                            // body containing "exceed_context_size" or similar phrasing.
                            // Emit a persistent frontend warning so the user can remove the
                            // agent rather than watching it fail every turn.
                            let err_lower = err_msg.to_lowercase();
                            if provider_type_rx == "llama_cpp"
                                && (err_lower.contains("exceed")
                                    || err_lower.contains("context_size")
                                    || err_lower.contains("context size")
                                    || (err_lower.contains("400") && err_lower.contains("context")))
                            {
                                use tauri::Emitter;
                                let _ = app_handle_for_rx.emit("llama_cpp:context_exceeded", serde_json::json!({
                                    "model_id":   model_id_rx,
                                    "model_name": model_name_rx,
                                }));
                            }

                            // Circuit breaker: detect deprecated / gone models and hot-swap them.
                            // Patterns: HTTP 404, "deprecated", "does not exist", "not available",
                            // "no longer supported", "model not found" in the error message.
                            let is_gone = err_lower.contains("404")
                                || err_lower.contains("deprecated")
                                || err_lower.contains("does not exist")
                                || err_lower.contains("not available")
                                || err_lower.contains("no longer")
                                || err_lower.contains("model not found")
                                || err_lower.contains("not found");
                            if is_gone {
                                // Mark this model offline so the swarm won't pick it again.
                                let _ = sqlx::query!(
                                    "UPDATE models SET health_status = 'offline' WHERE id = ?",
                                    m_id_rx
                                ).execute(&pool_rx).await;

                                // Find the failed model's provider and cost tier.
                                if let Ok(Some(failed)) = sqlx::query!(
                                    "SELECT provider_type, cost_tier, endpoint_url FROM models WHERE id = ?",
                                    m_id_rx
                                ).fetch_optional(&pool_rx).await {
                                    // Pick the best available replacement: same provider_type,
                                    // not this model, not offline, closest cost tier, then highest
                                    // input_cost_per_mtok as tiebreaker.
                                    let cost_tier_val = if failed.cost_tier.is_empty() { "mid" } else { &failed.cost_tier };
                                    let replacement = sqlx::query!(
                                        r#"SELECT id, display_name FROM models
                                           WHERE provider_type = ?
                                             AND endpoint_url = ?
                                             AND id != ?
                                             AND enabled = 1
                                             AND (health_status IS NULL OR health_status != 'offline')
                                           ORDER BY
                                             ABS(CASE cost_tier WHEN ? THEN 0 ELSE 1 END),
                                             COALESCE(input_cost_per_mtok, 0) DESC
                                           LIMIT 1"#,
                                        failed.provider_type, failed.endpoint_url,
                                        m_id_rx, cost_tier_val
                                    ).fetch_optional(&pool_rx).await.ok().flatten();

                                    if let Some(r) = replacement {
                                        let _ = app_handle_for_rx.emit("swarm:model_replaced", serde_json::json!({
                                            "old_model_id":       m_id_rx,
                                            "new_model_id":       r.id,
                                            "new_display_name":   r.display_name,
                                            "reason":             err_msg,
                                        }));
                                    }
                                }
                            }
                        }

                        let start_row = sqlx::query!("SELECT start_ts FROM execution_metrics WHERE session_id = ? AND model_id = ?", session_id_rx, m_id_rx).fetch_optional(&pool_rx).await.unwrap_or(None);
                        let latency_ms = if let Some(r) = start_row {
                            if let Ok(st) = chrono::DateTime::parse_from_rfc3339(&r.start_ts) {
                                (end_ts_dt - st.with_timezone(&chrono::Utc)).num_milliseconds()
                            } else { 0 }
                        } else { 0 };

                        let out_bytes = full_text.len() as i64;
                        let final_tokens_in = actual_tokens_in.unwrap_or(0);
                        let final_tokens_out = actual_tokens_out.unwrap_or_else(|| out_bytes / 4);

                        let _ = sqlx::query!(
                            "UPDATE execution_metrics
                             SET end_ts = ?, latency_ms = ?, status = ?, error_code = ?, output_bytes = ?, token_estimate_out = ?, token_estimate_in = CASE WHEN ? > 0 THEN ? ELSE token_estimate_in END
                             WHERE session_id = ? AND model_id = ?",
                            end_ts_str, latency_ms, final_status, err_msg, out_bytes, final_tokens_out,
                            final_tokens_in, final_tokens_in,
                            session_id_rx, m_id_rx
                        ).execute(&pool_rx).await;

                        // Finalize sessions.status when all models have reached a terminal state.
                        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM execution_metrics WHERE session_id = ?")
                            .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                        let done: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status IN ('complete','error','cancelled')")
                            .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                        if total > 0 && done >= total {
                            let errors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'error'")
                                .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                            let cancelled: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'cancelled'")
                                .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                            let final_sess = if cancelled == total { "cancelled" } else if errors == 0 { "complete" } else if errors < total { "partial" } else { "error" };
                            let _ = sqlx::query("UPDATE sessions SET status = ?, completed_at = ?, last_activity_at = ? WHERE id = ?")
                                .bind(final_sess).bind(&end_ts_str).bind(&end_ts_str).bind(&session_id_rx)
                                .execute(&pool_rx).await;

                            let _ = sqlx::query("UPDATE sessions SET first_pass = CASE WHEN correction_count = 0 THEN 1 ELSE 0 END, session_state = CASE WHEN correction_count = 0 THEN 'soft_closed' ELSE session_state END WHERE id = ? AND first_pass IS NULL")
                                .bind(&session_id_rx)
                                .execute(&pool_rx).await;
                            // Remove the cancellation token now that all models are done.
                            if let Some(eng) = app_handle_for_rx.try_state::<EngineState>() {
                                eng.cancel_tokens.lock().await.remove(&session_id_rx);
                            }
                        }

                        let payload = StreamErrorPayload {
                            session_id: session_id_rx.clone(),
                            model_id: m_id_rx.clone(),
                            error: err_msg.clone(),
                            timestamp: end_ts_str,
                        };
                        let _ = app_handle_for_rx.emit(&format!("stream:error:{}:{}", session_id_rx, m_id_rx), payload);
                        let _ = app_handle_for_rx.emit("session:updated", ());

                        let _ = app_handle_for_rx.emit("metrics:end", serde_json::json!({
                            "session_id": session_id_rx,
                            "model_id": m_id_rx,
                            "latency_ms": latency_ms,
                            "status": final_status
                        }));
                        break;
                    }
                }
            }
        }.instrument(tracing::info_span!("engine::receiver_task")));
    }

    stage = ExecutionStage::Dispatching {
        task_count: expanded_runs_count,
    };
    tracing::info!(session_id = %session_id, stage = ?stage, "execute_prompt: stage transition — tasks spawned, streaming in progress");

    // Session is now executing asynchronously — adapter tasks and receiver tasks are running.
    // The receiver tasks will stamp session status to 'complete'/'partial'/'error' when done.
    stage = ExecutionStage::Done {
        status: "dispatched".to_string(),
    };
    tracing::info!(session_id = %session_id, stage = ?stage, "execute_prompt: stage transition — returning session_id to frontend");

    Ok(session_id)
}

#[tauri::command]
pub async fn cancel_prompt(
    session_id: String,
    engine_state: State<'_, EngineState>,
) -> Result<(), String> {
    let mut tokens = engine_state.cancel_tokens.lock().await;
    // Cancel the session-level token (propagates to all child model tokens)
    if let Some(token) = tokens.remove(&session_id) {
        token.cancel();
    }
    // Also remove all per-model child tokens for this session
    let prefix = format!("{}:", session_id);
    tokens.retain(|k, _| !k.starts_with(&prefix));
    Ok(())
}

/// Cancel a single model's stream within a running session without stopping the others.
/// Uses the per-model child cancel token stored under "session_id:model_id".
#[tauri::command]
pub async fn cancel_model(
    session_id: String,
    model_id: String,
    engine_state: State<'_, EngineState>,
) -> Result<(), String> {
    let mut tokens = engine_state.cancel_tokens.lock().await;
    let key = format!("{}:{}", session_id, model_id);
    if let Some(token) = tokens.remove(&key) {
        token.cancel();
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct RetryPromptInput {
    pub session_id: String,
    pub model_id: String,
    pub prompt: String,
    pub compliance_block: String,
}

#[tauri::command]
pub async fn retry_prompt(
    app: AppHandle,
    state: State<'_, AppState>,
    engine_state: State<'_, EngineState>,
    antigravity_state: State<'_, crate::antigravity_gate::AntigravityState>,
    input: RetryPromptInput,
) -> Result<(), String> {
    // H-001: Governance pre-flight — same order as execute_prompt.
    if let Ok(gov_state) = crate::commands::governance::get_governance_state() {
        if !gov_state.exists {
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_MISSING",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                "Governance folder is missing or invalid.",
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Create the default governance folder in Settings.")
            .to_string_err());
        }
        if !gov_state.is_valid {
            let err_msg = gov_state
                .error_message
                .unwrap_or_else(|| "Governance rules contain invalid files.".to_string());
            return Err(crate::error::TrierError::new(
                "GOVERNANCE_BLOCKED",
                crate::error::ErrorSeverity::Critical,
                "Governance Validation Failed",
                &err_msg,
            )
            .with_resource("~/.more_ai/governance")
            .with_fix("Correct the invalid governance rules in Settings.")
            .to_string_err());
        }
    }

    // GOVERNANCE GATE — uses module-level emit_exec_trace (AUDIT-MED-020)
    let workspace_path = crate::antigravity_gate::resolve_workspace_path();
    let governance_content_opt = crate::antigravity_gate::read_antigravity_file_or_restore(
        &workspace_path,
    )
    .map_err(|e| {
        crate::error::TrierError::new(
            "ANTIGRAVITY_READ_ERROR",
            crate::error::ErrorSeverity::Critical,
            "Governance Gate Blocked",
            &format!("Failed to read MoreAI Governance.md: {}", e),
        )
        .with_resource("MoreAI Governance.md")
        .with_fix("Ensure the file exists in the correct path and is readable.")
        .to_string_err()
    })?;

    if let Some(ref content) = governance_content_opt {
        let current_hash = crate::antigravity_gate::compute_antigravity_hash(content);

        let challenge = {
            let challenges = antigravity_state.challenges.lock().await;
            challenges.get(&input.session_id).cloned().ok_or(
                "Governance compliance validation failed: No active challenge found for session",
            )?
        };

        if let Err(e) = crate::antigravity_gate::validate_compliance_response(
            &challenge,
            &input.compliance_block,
            &current_hash,
            60,
        ) {
            let err_msg = format!("Governance compliance validation failed: {}", e);
            emit_exec_trace(&app, &format!("antigravity:validation_failed:{}", e));
            return Err(crate::error::TrierError::new(
                "ANTIGRAVITY_COMPLIANCE_FAILED",
                crate::error::ErrorSeverity::Critical,
                "Governance Proof Invalid",
                &err_msg,
            )
            .to_string_err());
        }

        // Consume on success
        {
            let mut challenges = antigravity_state.challenges.lock().await;
            challenges.remove(&input.session_id);
        }
        emit_exec_trace(&app, "antigravity:validation_passed");
    } else {
        emit_exec_trace(
            &app,
            "antigravity:bypassed (empty governance file — user opted out)",
        );
    }

    // 1. Delete the old response and error rows for this model in this session
    sqlx::query!(
        "DELETE FROM session_responses WHERE session_id = ? AND model_id = ?",
        input.session_id,
        input.model_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to delete old response: {}", e))?;

    sqlx::query!(
        "DELETE FROM session_errors WHERE session_id = ? AND model_id = ?",
        input.session_id,
        input.model_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to delete old errors: {}", e))?;

    // 2. Fetch the model configuration
    let model = sqlx::query!(
        "SELECT id, display_name, provider_type, endpoint_url, api_key_ref, model_name, enabled, supports_streaming, cert_fingerprint, source_class, health_status, cost_tier, shareable, input_cost_per_mtok, output_cost_per_mtok 
         FROM models 
         WHERE id = ?",
        input.model_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch model from db: {}", e))?
    .ok_or_else(|| "Model not found".to_string())?;

    // Phase 8C Enforcements for P2P/Bridge models
    if model.source_class.contains("bridge") || model.source_class == "p2p_friend_share" {
        if model.health_status.as_deref() != Some("online") {
            let err = format!(
                "Execution blocked: Bridge node '{}' is not online.",
                model.display_name
            );
            emit_exec_trace(&app, &err);
            return Err(crate::error::TrierError::new(
                "BRIDGE_ERROR",
                crate::error::ErrorSeverity::High,
                "P2P Bridge Blocked",
                &err,
            )
            .to_string_err());
        }
        if model.shareable == 0 {
            let err = format!(
                "Execution blocked: Bridge node '{}' is not marked as shareable.",
                model.display_name
            );
            emit_exec_trace(&app, &err);
            return Err(crate::error::TrierError::new(
                "BRIDGE_ERROR",
                crate::error::ErrorSeverity::High,
                "P2P Bridge Blocked",
                &err,
            )
            .to_string_err());
        }
        if model.cost_tier != "free" && model.cost_tier != "local" {
            let err = format!("Execution blocked: Bridge node '{}' has a paid cost tier, which is not allowed for P2P sharing.", model.display_name);
            emit_exec_trace(&app, &err);
            return Err(crate::error::TrierError::new(
                "BRIDGE_ERROR",
                crate::error::ErrorSeverity::High,
                "P2P Bridge Blocked",
                &err,
            )
            .to_string_err());
        }
    }

    // 3. Setup token — cancel any still-in-flight task from a previous attempt
    // before inserting the replacement, same as execute_prompt.
    {
        let mut tokens = engine_state.cancel_tokens.lock().await;
        if let Some(old_token) = tokens.remove(&input.session_id) {
            old_token.cancel();
        }
    }
    let cancel_token = CancellationToken::new();
    {
        let mut tokens = engine_state.cancel_tokens.lock().await;
        tokens.insert(input.session_id.clone(), cancel_token.clone());
    }

    // 4. Create new session_responses row
    let response_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let _ = sqlx::query(
        "UPDATE sessions
         SET session_state    = 'in_progress',
             gate_passed      = NULL,
             first_pass       = NULL,
             closed_at        = NULL,
             last_activity_at = ?
         WHERE id = ?
           AND session_state IN ('soft_closed', 'closed_complete', 'abandoned')",
    )
    .bind(&now)
    .bind(&input.session_id)
    .execute(&*state.pool)
    .await;

    sqlx::query!(
        "INSERT INTO session_responses (id, session_id, model_id, started_at)
         VALUES (?, ?, ?, ?)",
        response_id,
        input.session_id,
        input.model_id,
        now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to insert new response row: {}", e))?;

    // Update metric retry count and start_ts
    let _ = sqlx::query!(
        "UPDATE execution_metrics 
         SET retry_count = retry_count + 1, start_ts = ?, end_ts = NULL, latency_ms = NULL, status = 'running', output_bytes = 0 
         WHERE session_id = ? AND model_id = ?",
        now, input.session_id, input.model_id
    )
    .execute(&*state.pool)
    .await;

    let _ = app.emit(
        "metrics:start",
        serde_json::json!({
            "session_id": input.session_id,
            "model_id": input.model_id,
            "start_ts": now
        }),
    );

    // 5. Build adapter and run task
    let (tx, mut rx) = tokio::sync::mpsc::channel(100);

    // 0. Governance Folder Injection for Retry
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    // M-008: Same 200KB guard as execute_prompt. read_dir failure returns empty content (no panic).
    let mut governance_content = String::new();
    if governance_dir.exists() && governance_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&governance_dir) {
            let mut entries: Vec<PathBuf> = rd
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
                .collect();
            entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
            let mut total_size = 0usize;
            for path in entries {
                let name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string();
                if let Ok(file_content) = fs::read_to_string(&path) {
                    total_size += file_content.len();
                    if total_size > 204800 {
                        let err_msg = format!(
                            "Governance content exceeds 200KB limit (file: {}). Execution blocked.",
                            name
                        );
                        emit_exec_trace(&app, &err_msg);
                        let _ = tx
                            .send(crate::adapters::AdapterEvent::Error(
                                crate::error::TrierError::new(
                                    "GOVERNANCE_BLOCKED",
                                    crate::error::ErrorSeverity::Critical,
                                    "Governance Validation Failed",
                                    &err_msg,
                                )
                                .with_resource("~/.more_ai/governance")
                                .with_fix("Reduce governance files to under 200KB total.")
                                .to_string_err(),
                            ))
                            .await;
                        return Ok(());
                    }
                    governance_content.push_str(&format!(
                        "--- Governance: {} ---\n{}\n\n",
                        name, file_content
                    ));
                }
            }
        }
    }
    let rt_context = build_realtime_context().await;
    let sys_prompt_adapter = {
        let mut parts = vec![rt_context];
        if !governance_content.is_empty() {
            parts.push(governance_content);
        }
        Some(parts.join("\n"))
    };

    // Phase 4E: Model Trust Profile validation for retry
    let trust_config = match crate::commands::governance::get_model_trust_state() {
        Ok(c) => c,
        Err(e) => {
            let _ = tx
                .send(crate::adapters::AdapterEvent::Error(format!(
                    "Governance blocked: {}",
                    e
                )))
                .await;
            return Ok(());
        }
    };

    let sc = model.source_class.clone();
    let policy = trust_config
        .model_overrides
        .get(&input.model_id)
        .or_else(|| trust_config.source_class_policies.get(&sc))
        .unwrap_or(&trust_config.default_policy);

    let _ = app.emit("stream:trace", serde_json::json!({
        "timestamp": Utc::now().to_rfc3339(),
        "message": format!("🛡️ Trust Profile ({}): risk={:?}, actions={:?}", input.model_id, policy.risk_level, policy.allowed_actions)
    }));

    let has_suggest = policy
        .allowed_actions
        .contains(&crate::commands::governance::AllowedAction::Suggest);
    let has_draft = policy
        .allowed_actions
        .contains(&crate::commands::governance::AllowedAction::Draft);
    if !has_suggest && !has_draft {
        let msg = format!("Trust policy violation: model '{}' is not authorized to execute prompts (requires Suggest or Draft action).", input.model_id);
        let _ = app.emit(
            "stream:trace",
            serde_json::json!({
                "timestamp": Utc::now().to_rfc3339(),
                "message": msg.clone()
            }),
        );
        return Err(crate::error::TrierError::new(
            "BOUNDARY_VIOLATION",
            crate::error::ErrorSeverity::High,
            "Boundary Policy Blocked",
            &msg,
        )
        .to_string_err());
    }

    let session_id_adapter = input.session_id.clone();
    let m_id_adapter = input.model_id.clone();
    let api_key_ref_adapter = model.api_key_ref.clone();
    let ct_adapter = cancel_token.clone();
    let prompt_adapter = input.prompt.clone();
    let _pool_adapter = state.pool.clone();
    let endpoint_url = model.endpoint_url.clone();
    let model_name = model.model_name.clone();
    let cert_fingerprint = model.cert_fingerprint.clone();
    let tx_adapter = tx.clone();
    let provider_type = model.provider_type.clone();

    tokio::spawn(async move {
        if provider_type == "local_diffusion" {
            let _ = tx_adapter.send(AdapterEvent::Error(
                format!(
                    "'{}' is a local image/video generation model. It cannot respond to chat prompts. \
                    Connect a ComfyUI or compatible backend in Settings to use it.",
                    model_name
                )
            )).await;
            return;
        }

        // Streaming gateway path for retry/governance dispatch
        let offering_id_gw2: Option<String> = sqlx::query_scalar(
            "SELECT offering_id FROM model_aliases WHERE alias_value = ? LIMIT 1",
        )
        .bind(&m_id_adapter)
        .fetch_optional(&_pool_adapter)
        .await
        .ok()
        .flatten();

        if let Some(oid) = offering_id_gw2 {
            let msgs2 = vec![crate::phase6_execution_gateway::Message {
                role: "user".to_string(),
                content: vec![crate::phase6_execution_gateway::ContentBlock::Text {
                    text: prompt_adapter.clone(),
                }],
            }];
            let gw_req2 = crate::phase6_execution_gateway::ExecutionRequest {
                offering_id: oid,
                operation_kind: crate::phase6_execution_gateway::OperationKind::ChatCompletion,
                messages: msgs2,
                requested_capabilities: vec![],
                system_prompt: sys_prompt_adapter.clone(),
                max_tokens: None,
                temperature: None,
                timeout_secs: 120,
                cancellation_token: None,
                trace_id: session_id_adapter.clone(),
                tools: None,
                response_format: None,
            };
            if let Err(e) =
                crate::phase6_execution_gateway::ModelExecutionGateway::execute_streaming(
                    &_pool_adapter,
                    &gw_req2,
                    tx_adapter.clone(),
                    ct_adapter,
                )
                .await
            {
                let _ = tx_adapter.send(AdapterEvent::Error(e.message)).await;
            }
            return;
        }

        let adapter: Arc<dyn ModelAdapter> = match provider_type.as_str() {
            "openai" | "azure_openai" | "deepseek" | "openrouter" | "groq" | "together"
            | "mistral" | "perplexity" | "xai" | "ollama" | "lm_studio" | "vllm" | "llama_cpp"
            | "custom_openai" | "bridge" | "anthropic" | "google" => Arc::new(OpenAIAdapter),
            #[cfg(debug_assertions)]
            "test_adapter" => Arc::new(TestAdapter),
            _ => {
                let _ = tx_adapter
                    .send(AdapterEvent::Error(format!(
                        "Unknown provider type '{}' — model cannot be used for chat.",
                        provider_type
                    )))
                    .await;
                return;
            }
        };

        let key_lookup = if !api_key_ref_adapter.is_empty() {
            &api_key_ref_adapter
        } else {
            &m_id_adapter
        };
        let api_key = match retrieve_key(key_lookup).await {
            Ok(k) if !k.is_empty() => Some(k),
            Ok(_) => None,
            Err(e) => {
                let _ = tx_adapter
                    .send(AdapterEvent::Error(format!("API key error: {e}")))
                    .await;
                return;
            }
        };

        let result = adapter
            .stream_prompt(
                session_id_adapter,
                m_id_adapter,
                prompt_adapter,
                sys_prompt_adapter,
                None, // retry does not carry conversation history
                None, // retry does not re-send images
                api_key,
                endpoint_url,
                model_name,
                cert_fingerprint,
                None, // single-model governance path — no per-agent cap
                ct_adapter,
                tx_adapter.clone(),
            )
            .await;

        if let Err(e) = result {
            let _ = tx_adapter.send(AdapterEvent::Error(e)).await;
        }
    });

    let app_handle_for_rx = app.clone();
    let pool_rx = state.pool.clone();
    let session_id_rx = input.session_id.clone();
    let m_id_rx = input.model_id.clone();
    let response_id_rx = response_id.clone();

    let provider_type_rx = model.provider_type.clone();
    let in_cost_rx = model.input_cost_per_mtok;
    let out_cost_rx = model.output_cost_per_mtok;

    tokio::spawn(async move {
        let mut full_text = String::new();
        let mut chunks_received = 0;
        let mut last_flush = std::time::Instant::now();
        let flush_interval = std::time::Duration::from_millis(500);
        let mut actual_tokens_in: Option<i64> = None;
        let mut actual_tokens_out: Option<i64> = None;
        // O7 — track cache tokens (debate/chain path; future trace integration)
        let mut _cache_read_toks2: i64 = 0;

        while let Some(event) = rx.recv().await {
            let now = Utc::now().to_rfc3339();
            match event {
                AdapterEvent::Usage {
                    input_tokens,
                    output_tokens,
                } => {
                    actual_tokens_in = Some(input_tokens as i64);
                    actual_tokens_out = Some(output_tokens as i64);
                }
                AdapterEvent::Chunk(chunk_text) => {
                    full_text.push_str(&chunk_text);
                    chunks_received += 1;

                    let payload = crate::adapters::StreamChunkPayload {
                        session_id: session_id_rx.clone(),
                        model_id: m_id_rx.clone(),
                        chunk: chunk_text,
                        timestamp: now,
                    };
                    let _ = app_handle_for_rx.emit(
                        &format!("stream:chunk:{}:{}", session_id_rx, m_id_rx),
                        payload,
                    );

                    if last_flush.elapsed() >= flush_interval {
                        let _ = sqlx::query!(
                            "UPDATE session_responses SET content = ?, chunks_received = ? WHERE id = ?",
                            full_text, chunks_received, response_id_rx
                        ).execute(&pool_rx).await;
                        last_flush = std::time::Instant::now();
                    }
                }
                AdapterEvent::Done => {
                    let end_ts_dt = chrono::Utc::now();
                    let end_ts_str = end_ts_dt.to_rfc3339();

                    let out_bytes = full_text.len() as i64;
                    let final_tokens_in = actual_tokens_in.unwrap_or(0);
                    let final_tokens_out = actual_tokens_out.unwrap_or_else(|| out_bytes / 4);
                    let actual_cost = compute_response_cost(
                        final_tokens_in,
                        final_tokens_out,
                        in_cost_rx,
                        out_cost_rx,
                        &provider_type_rx,
                    );

                    let _ = sqlx::query!(
                        "UPDATE session_responses
                         SET content = ?, chunks_received = ?, status = 'complete', completed_at = ?,
                             input_tokens = ?, output_tokens = ?, actual_cost_usd = ?, model_id = ?
                         WHERE id = ?",
                        full_text, chunks_received, end_ts_str,
                        final_tokens_in, final_tokens_out,
                        actual_cost,
                        m_id_rx,
                        response_id_rx
                    ).execute(&pool_rx).await;

                    let _ = sqlx::query(
                        "UPDATE sessions
                         SET session_cost_usd = (
                             SELECT COALESCE(SUM(actual_cost_usd), 0.0)
                             FROM session_responses
                             WHERE session_id = sessions.id
                         ),
                             last_activity_at = ?
                         WHERE id = ?",
                    )
                    .bind(&end_ts_str)
                    .bind(&session_id_rx)
                    .execute(&pool_rx)
                    .await;

                    let start_row = sqlx::query!("SELECT start_ts FROM execution_metrics WHERE session_id = ? AND model_id = ?", session_id_rx, m_id_rx).fetch_optional(&pool_rx).await.unwrap_or(None);
                    let latency_ms = if let Some(r) = start_row {
                        if let Ok(st) = chrono::DateTime::parse_from_rfc3339(&r.start_ts) {
                            (end_ts_dt - st.with_timezone(&chrono::Utc)).num_milliseconds()
                        } else {
                            0
                        }
                    } else {
                        0
                    };
                    let _ = sqlx::query!(
                        "UPDATE execution_metrics
                         SET end_ts = ?, latency_ms = ?, status = 'success', output_bytes = ?, token_estimate_out = ?, token_estimate_in = CASE WHEN ? > 0 THEN ? ELSE token_estimate_in END
                         WHERE session_id = ? AND model_id = ?",
                        end_ts_str, latency_ms, out_bytes, final_tokens_out,
                        final_tokens_in, final_tokens_in,
                        session_id_rx, m_id_rx
                    ).execute(&pool_rx).await;

                    // Finalize sessions.status when all models have reached a terminal state.
                    let total: i64 = sqlx::query_scalar(
                        "SELECT COUNT(*) FROM execution_metrics WHERE session_id = ?",
                    )
                    .bind(&session_id_rx)
                    .fetch_one(&pool_rx)
                    .await
                    .unwrap_or(0);
                    let done: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status IN ('complete','error','cancelled')")
                        .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                    if total > 0 && done >= total {
                        let errors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'error'")
                            .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                        let final_sess = if errors == 0 {
                            "complete"
                        } else if errors < total {
                            "partial"
                        } else {
                            "error"
                        };
                        let _ = sqlx::query(
                            "UPDATE sessions SET status = ?, completed_at = ? WHERE id = ?",
                        )
                        .bind(final_sess)
                        .bind(&end_ts_str)
                        .bind(&session_id_rx)
                        .execute(&pool_rx)
                        .await;

                        let _ = sqlx::query("UPDATE sessions SET first_pass = CASE WHEN correction_count = 0 THEN 1 ELSE 0 END, session_state = CASE WHEN correction_count = 0 THEN 'soft_closed' ELSE session_state END WHERE id = ? AND first_pass IS NULL")
                            .bind(&session_id_rx)
                            .execute(&pool_rx).await;
                        if let Some(eng) = app_handle_for_rx.try_state::<EngineState>() {
                            eng.cancel_tokens.lock().await.remove(&session_id_rx);
                        }
                    }

                    let payload = StreamDonePayload {
                        session_id: session_id_rx.clone(),
                        model_id: m_id_rx.clone(),
                        timestamp: end_ts_str,
                    };
                    let _ = app_handle_for_rx.emit(
                        &format!("stream:done:{}:{}", session_id_rx, m_id_rx),
                        payload,
                    );
                    let _ = app_handle_for_rx.emit("session:updated", ());

                    let _ = app_handle_for_rx.emit(
                        "metrics:end",
                        serde_json::json!({
                            "session_id": session_id_rx,
                            "model_id": m_id_rx,
                            "latency_ms": latency_ms,
                            "status": "success"
                        }),
                    );
                    break;
                }
                // O7 — accumulate cache tokens in debate/chain path too
                AdapterEvent::CacheHit(payload) => {
                    if !payload.starts_with("creation:") {
                        _cache_read_toks2 += payload.parse::<i64>().unwrap_or(0);
                    }
                }
                AdapterEvent::Error(err_msg) => {
                    let final_status = if err_msg == "Cancelled by user" {
                        "cancelled"
                    } else {
                        "error"
                    };
                    let end_ts_dt = chrono::Utc::now();
                    let end_ts_str = end_ts_dt.to_rfc3339();

                    let _ = sqlx::query!(
                        "UPDATE session_responses
                         SET content = ?, chunks_received = ?, status = ?, error_message = ?, completed_at = ?
                         WHERE id = ?",
                        full_text, chunks_received, final_status, err_msg, end_ts_str, response_id_rx
                    ).execute(&pool_rx).await;

                    if final_status == "error" {
                        let error_id = Uuid::new_v4().to_string();
                        let _ = sqlx::query!(
                            "INSERT INTO session_errors (id, session_id, model_id, error_message, occurred_at)
                             VALUES (?, ?, ?, ?, ?)",
                            error_id, session_id_rx, m_id_rx, err_msg, end_ts_str
                        ).execute(&pool_rx).await;

                        // Circuit breaker — same logic as Chat path above.
                        let err_lower = err_msg.to_lowercase();
                        let is_gone = err_lower.contains("404")
                            || err_lower.contains("deprecated")
                            || err_lower.contains("does not exist")
                            || err_lower.contains("not available")
                            || err_lower.contains("no longer")
                            || err_lower.contains("model not found")
                            || err_lower.contains("not found");
                        if is_gone {
                            let _ = sqlx::query!(
                                "UPDATE models SET health_status = 'offline' WHERE id = ?",
                                m_id_rx
                            )
                            .execute(&pool_rx)
                            .await;
                            if let Ok(Some(failed)) = sqlx::query!(
                                "SELECT provider_type, cost_tier, endpoint_url FROM models WHERE id = ?",
                                m_id_rx
                            ).fetch_optional(&pool_rx).await {
                                let cost_tier_val = if failed.cost_tier.is_empty() { "mid" } else { &failed.cost_tier };
                                let replacement = sqlx::query!(
                                    r#"SELECT id, display_name FROM models
                                       WHERE provider_type = ?
                                         AND endpoint_url = ?
                                         AND id != ?
                                         AND enabled = 1
                                         AND (health_status IS NULL OR health_status != 'offline')
                                       ORDER BY
                                         ABS(CASE cost_tier WHEN ? THEN 0 ELSE 1 END),
                                         COALESCE(input_cost_per_mtok, 0) DESC
                                       LIMIT 1"#,
                                    failed.provider_type, failed.endpoint_url,
                                    m_id_rx, cost_tier_val
                                ).fetch_optional(&pool_rx).await.ok().flatten();
                                if let Some(r) = replacement {
                                    let _ = app_handle_for_rx.emit("swarm:model_replaced", serde_json::json!({
                                        "old_model_id":     m_id_rx,
                                        "new_model_id":     r.id,
                                        "new_display_name": r.display_name,
                                        "reason":           err_msg,
                                    }));
                                }
                            }
                        }
                    }

                    let start_row = sqlx::query!("SELECT start_ts FROM execution_metrics WHERE session_id = ? AND model_id = ?", session_id_rx, m_id_rx).fetch_optional(&pool_rx).await.unwrap_or(None);
                    let latency_ms = if let Some(r) = start_row {
                        if let Ok(st) = chrono::DateTime::parse_from_rfc3339(&r.start_ts) {
                            (end_ts_dt - st.with_timezone(&chrono::Utc)).num_milliseconds()
                        } else {
                            0
                        }
                    } else {
                        0
                    };

                    let out_bytes = full_text.len() as i64;
                    let final_tokens_in = actual_tokens_in.unwrap_or(0);
                    let final_tokens_out = actual_tokens_out.unwrap_or_else(|| out_bytes / 4);

                    let _ = sqlx::query!(
                        "UPDATE execution_metrics
                         SET end_ts = ?, latency_ms = ?, status = ?, error_code = ?, output_bytes = ?, token_estimate_out = ?, token_estimate_in = CASE WHEN ? > 0 THEN ? ELSE token_estimate_in END
                         WHERE session_id = ? AND model_id = ?",
                        end_ts_str, latency_ms, final_status, err_msg, out_bytes, final_tokens_out,
                        final_tokens_in, final_tokens_in,
                        session_id_rx, m_id_rx
                    ).execute(&pool_rx).await;

                    // Finalize sessions.status when all models have reached a terminal state.
                    let total: i64 = sqlx::query_scalar(
                        "SELECT COUNT(*) FROM execution_metrics WHERE session_id = ?",
                    )
                    .bind(&session_id_rx)
                    .fetch_one(&pool_rx)
                    .await
                    .unwrap_or(0);
                    let done: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status IN ('complete','error','cancelled')")
                        .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                    if total > 0 && done >= total {
                        let errors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'error'")
                            .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                        let cancelled: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'cancelled'")
                            .bind(&session_id_rx).fetch_one(&pool_rx).await.unwrap_or(0);
                        let final_sess = if cancelled == total {
                            "cancelled"
                        } else if errors == 0 {
                            "complete"
                        } else if errors < total {
                            "partial"
                        } else {
                            "error"
                        };
                        let _ = sqlx::query("UPDATE sessions SET status = ?, completed_at = ?, last_activity_at = ? WHERE id = ?")
                            .bind(final_sess).bind(&end_ts_str).bind(&end_ts_str).bind(&session_id_rx)
                            .execute(&pool_rx).await;

                        let _ = sqlx::query("UPDATE sessions SET first_pass = CASE WHEN correction_count = 0 THEN 1 ELSE 0 END, session_state = CASE WHEN correction_count = 0 THEN 'soft_closed' ELSE session_state END WHERE id = ? AND first_pass IS NULL")
                            .bind(&session_id_rx)
                            .execute(&pool_rx).await;
                        if let Some(eng) = app_handle_for_rx.try_state::<EngineState>() {
                            eng.cancel_tokens.lock().await.remove(&session_id_rx);
                        }
                    }

                    let payload = StreamErrorPayload {
                        session_id: session_id_rx.clone(),
                        model_id: m_id_rx.clone(),
                        error: err_msg.clone(),
                        timestamp: end_ts_str,
                    };
                    let _ = app_handle_for_rx.emit(
                        &format!("stream:error:{}:{}", session_id_rx, m_id_rx),
                        payload,
                    );
                    let _ = app_handle_for_rx.emit("session:updated", ());

                    let _ = app_handle_for_rx.emit(
                        "metrics:end",
                        serde_json::json!({
                            "session_id": session_id_rx,
                            "model_id": m_id_rx,
                            "latency_ms": latency_ms,
                            "status": final_status
                        }),
                    );
                    break;
                }
            }
        }
    });

    Ok(())
}

// ── Token-budget estimation ───────────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct LocalTokenEstimate {
    pub estimated_tokens: u32,
    pub ctx_size: u32,
    pub percent: f32,
    pub turns_loaded: u32,
}

/// Estimate the total token load that would be sent to a local llama.cpp model.
/// Uses the same history-loading and depth-trim logic as `execute_prompt` so the
/// number shown in the UI matches what actually gets dispatched.
///
/// Token count uses chars/4 (standard BPE approximation). Advisory only —
/// the real server-side trim in `execute_prompt` is the authoritative enforcement.
#[tauri::command]
pub async fn estimate_local_prompt_tokens(
    state: State<'_, crate::AppState>,
    conversation_id: Option<String>,
    prompt: String,
    system_prompt: Option<String>,
    history_depth: Option<usize>,
    ctx_size: u32,
) -> Result<LocalTokenEstimate, String> {
    let history: Vec<(String, String)> = if let Some(ref conv_id) = conversation_id {
        let rows = sqlx::query(
            "SELECT turn, role, model_label, content FROM swarm_messages
             WHERE conversation_id = ?
             ORDER BY turn ASC, id ASC LIMIT 200",
        )
        .bind(conv_id)
        .fetch_all(&*state.pool)
        .await
        .unwrap_or_default();

        let mut result: Vec<(String, String)> = Vec::new();
        let mut current_turn: i64 = -1;
        let mut current_role = String::new();
        let mut current_parts: Vec<String> = Vec::new();

        for row in &rows {
            let t: i64 = row.get("turn");
            let role: String = row.get("role");
            let label: String = row.get("model_label");
            let content: String = row.get("content");

            if t != current_turn {
                if !current_parts.is_empty() {
                    result.push((current_role.clone(), current_parts.join("\n\n---\n\n")));
                    current_parts.clear();
                }
                current_turn = t;
                current_role = role.clone();
            }
            if role == "user" {
                current_parts.push(content);
            } else {
                current_parts.push(format!("[{}]: {}", label, content));
            }
        }
        if !current_parts.is_empty() {
            result.push((current_role, current_parts.join("\n\n---\n\n")));
        }

        if let Some(depth) = history_depth {
            let max_msgs = depth * 2;
            if result.len() > max_msgs {
                result = result.split_off(result.len() - max_msgs);
            }
        }
        result
    } else {
        Vec::new()
    };

    let turns_loaded = (history.len() / 2) as u32;
    let sys_chars = system_prompt.as_deref().unwrap_or("").len();
    let prompt_chars = prompt.len();
    let history_chars: usize = history
        .iter()
        .map(|(role, content)| role.len() + content.len() + 4)
        .sum();
    let estimated = ((sys_chars + prompt_chars + history_chars) / 4) as u32;
    let percent = if ctx_size > 0 {
        (estimated as f32 / ctx_size as f32) * 100.0
    } else {
        0.0
    };

    Ok(LocalTokenEstimate {
        estimated_tokens: estimated,
        ctx_size,
        percent,
        turns_loaded,
    })
}

// ── Unit tests ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn record_correction_event(
    session_id: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE sessions
         SET correction_count = correction_count + 1,
             first_pass       = 0,
             last_activity_at = ?
         WHERE id = ?",
    )
    .bind(chrono::Utc::now().to_rfc3339())
    .bind(&session_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn mark_session_gate_passed(
    session_id: String,
    passed: bool,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    if passed {
        sqlx::query(
            "UPDATE sessions
             SET gate_passed      = 1,
                 session_state    = 'soft_closed',
                 last_activity_at = ?
             WHERE id = ?",
        )
        .bind(&now)
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        sqlx::query(
            "UPDATE sessions
             SET gate_passed      = 0,
                 last_activity_at = ?
             WHERE id = ?",
        )
        .bind(&now)
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    fn apply_trim(history: Vec<(String, String)>, depth: Option<usize>) -> Vec<(String, String)> {
        let mut out = history;
        if let Some(d) = depth {
            let max_msgs = d * 2;
            if out.len() > max_msgs {
                out = out.split_off(out.len() - max_msgs);
            }
        }
        out
    }

    fn make_history(n: usize) -> Vec<(String, String)> {
        (0..n)
            .map(|i| {
                let role = if i % 2 == 0 { "user" } else { "assistant" };
                (role.to_string(), format!("message {i}"))
            })
            .collect()
    }

    #[test]
    fn depth_trim_keeps_last_n_turns() {
        let out = apply_trim(make_history(40), Some(10));
        assert_eq!(out.len(), 20, "depth=10 must keep exactly 20 messages");
        assert_eq!(
            out[0].1, "message 20",
            "must retain the LAST 10 turns, not the first"
        );
    }

    #[test]
    fn depth_zero_yields_empty() {
        let out = apply_trim(make_history(40), Some(0));
        assert_eq!(out.len(), 0, "depth=0 must yield no history injected");
    }

    #[test]
    fn no_depth_limit_passes_all_messages() {
        let out = apply_trim(make_history(40), None);
        assert_eq!(
            out.len(),
            40,
            "no depth limit must pass all messages through"
        );
    }

    #[test]
    fn forty_model_session_cannot_overflow_small_ctx() {
        // 40 AI models × 20 turns condenses to many messages; depth=5 must hard-cap the injection.
        let out = apply_trim(make_history(800), Some(5));
        assert!(
            out.len() <= 10,
            "40-model session with depth=5 must inject ≤10 messages, got {}",
            out.len()
        );
    }

    #[test]
    fn trim_is_deterministic_and_takes_from_end() {
        let h: Vec<(String, String)> = (0..10)
            .map(|i| ("user".to_string(), format!("turn {i}")))
            .collect();
        let out = apply_trim(h, Some(2));
        assert_eq!(out.len(), 4);
        assert_eq!(out[0].1, "turn 6");
        assert_eq!(out[3].1, "turn 9");
    }
}

pub fn compute_response_cost(
    input_tokens: i64,
    output_tokens: i64,
    input_cost_per_mtok: Option<f64>,
    output_cost_per_mtok: Option<f64>,
    provider_type: &str,
) -> f64 {
    // Free providers always cost $0.00 — never compute a price for them
    if matches!(
        provider_type,
        "ollama" | "llama_cpp" | "vllm" | "bitnet" | "embedded"
    ) {
        return 0.0;
    }
    let in_rate = input_cost_per_mtok.unwrap_or(0.0) / 1_000_000.0;
    let out_rate = output_cost_per_mtok.unwrap_or(0.0) / 1_000_000.0;
    (input_tokens as f64 * in_rate) + (output_tokens as f64 * out_rate)
}
