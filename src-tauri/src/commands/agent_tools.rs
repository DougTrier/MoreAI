// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_tools.rs — IDE Agent Loop with Tool Calling
//! ====================================================
//! Gives AI models in the IDE the same file-system read/write/search
//! capabilities that VS Code Copilot / Cursor / Claude Code have.
//!
//! TOOLS (always available — read-only):
//!   read_file(path)                        read a workspace file (50 KB cap)
//!   list_dir(path?)                        list directory contents
//!   grep(pattern, path?, glob?, max?)      regex search across workspace
//!
//! TOOLS (opt-in via allow_write / allow_terminal):
//!   write_file(path, content)              create or overwrite a file
//!   run_command(command, working_dir?)     run a shell command
//!
//! PROVIDER SUPPORT:
//!   anthropic      → native tool_use via /v1/messages  (non-streaming)
//!   everything else → native function_calling via /v1/chat/completions
//!                     (OpenAI, OpenRouter, Groq, DeepSeek, Ollama, etc.)
//!
//! EVENTS emitted (all scoped by session_id):
//!   "agent:tool_call"   { session_id, call_id, tool_name, tool_input_json }
//!   "agent:tool_result" { session_id, call_id, result_preview, truncated, is_error }
//!   "agent:text_chunk"  { session_id, text }
//!   "agent:done"        { session_id, tool_calls_made }
//!   "agent:error"       { session_id, message }

use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;
use tauri::{AppHandle, Emitter, State};
use walkdir::WalkDir;
use regex::Regex;
use eventsource_stream::Eventsource;
use futures_util::StreamExt;

use crate::AppState;
use crate::commands::audit_chain::{append_internal, AppendEntryInput};
use crate::key_store::retrieve_key;

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_FILE_READ:       usize = 50_000;   // 50 KB per read_file call
const MAX_GREP_RESULTS:    usize = 50;       // grep result ceiling
const MAX_CMD_OUTPUT:      usize = 50_000;   // 50 KB terminal output cap
const MAX_GREP_LINE_LEN:   usize = 300;      // truncate long matched lines
const RESULT_PREVIEW:      usize = 2_000;    // chars sent in tool_result event
const DEFAULT_MAX_TURNS:   u32   = 500;      // default budget per loop run
const HARD_MAX_TURNS:      u32   = 5_000;    // absolute ceiling — prevents infinite loops

// Context management — prevents token explosion on long audit runs
/// If total serialized message chars exceed this, prune old tool results.
/// ~200 K chars ≈ ~50 K tokens — well inside every major provider's window.
const MAX_CONTEXT_CHARS:   usize = 200_000;
/// After pruning, old tool results are replaced with this many chars of preview.
const PRUNED_RESULT_KEEP:  usize = 500;
/// Never prune the most-recent N messages (keep fresh context intact).
const KEEP_RECENT_MSGS:    usize = 10;

const GREP_SKIP: &[&str] = &[
    "node_modules", "target", ".git", "dist", "__pycache__", ".next",
    "build", "_archive", "archive", ".cache", "vendor", "venv", ".venv",
    "test-results", "playwright-report", "screenshots", "gen", "dist-tauri",
];

/// Paths the agent is never allowed to write — secrets, databases, governance files.
/// Checked case-insensitively against the relative path (forward-slashes).
const WRITE_DENYLIST: &[&str] = &[
    ".env", ".env.local", ".env.production", ".env.development", ".env.staging",
    "governance/hashes.json", "governance/determinism.md", "governance/",
    "keys.db", "more_ai.db", "model_scores.db", "provenance.db", "memory.db",
];

// ── Per-session message injection queue ──────────────────────────────────────

/// Managed state that holds a per-session queue of messages injected by the
/// user while an agent loop is already running.  The loop checks this queue
/// at the start of each turn and splices any queued messages into the
/// conversation before calling the model.
pub struct AgentInjectState {
    pub queues: std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, Vec<String>>>>,
}

impl AgentInjectState {
    pub fn new() -> Self {
        AgentInjectState {
            queues: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

// ── Event payloads ────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct EvToolCall {
    session_id: String,
    call_id: String,
    tool_name: String,
    tool_input_json: String,
}

#[derive(Serialize, Clone)]
struct EvToolResult {
    session_id: String,
    call_id: String,
    result_preview: String,
    truncated: bool,
    is_error: bool,
}

#[derive(Serialize, Clone)]
struct EvTextChunk {
    session_id: String,
    text: String,
}

#[derive(Serialize, Clone)]
struct EvDone {
    session_id:          String,
    tool_calls_made:     u32,
    turns_made:          u32,
    total_input_tokens:  u64,
    total_output_tokens: u64,
}

/// Emitted after each model API round-trip so the frontend can update a live token counter.
#[derive(Serialize, Clone)]
struct EvTurnStats {
    session_id:    String,
    turn:          u32,
    input_tokens:  u64,
    output_tokens: u64,
    /// Total cumulative tokens across all turns so far
    total_input:   u64,
    total_output:  u64,
}

#[derive(Serialize, Clone)]
struct EvError {
    session_id: String,
    message: String,
}

/// Emitted when a mid-run injected message is spliced into the conversation.
#[derive(Serialize, Clone)]
struct EvInjectedMessage {
    session_id: String,
    message: String,
}

/// Emitted on agent:done and agent:error so the frontend can store the full
/// message array and pass it back on the next run for seamless continuation.
#[derive(Serialize, Clone)]
struct EvMessagesSnapshot {
    session_id:    String,
    /// JSON-serialized Vec<serde_json::Value> — the complete messages array.
    messages_json: String,
}

/// Emitted when a command matches a `require_approval` policy row.
/// The frontend must emit back `agent:cmd_approved:<token>` or
/// `agent:cmd_rejected:<token>` to resume the loop (future work).
/// For now this fires and the command is blocked — approval gate is surfaced as UI feedback.
#[derive(Serialize, Clone)]
struct EvCmdApprovalRequired {
    session_id:      String,
    command:         String,
    reason:          String,
    approval_token:  String,
}

// ── ARCH-001: DB-backed agent command policy engine ───────────────────────────

/// Decision returned by `evaluate_command_policy`.
pub enum PolicyDecision {
    Allow,
    Deny   { reason: String },
    RequireApproval { token: String, reason: String },
}

/// Evaluate the command against the `agent_command_policies` table in `more_ai.db`.
/// Matching algorithm:
///   1. Load all rows from the table.
///   2. Score each row's `command_pattern` against the command (case-insensitive):
///        - Exact match (no wildcard) → score 3 (most specific)
///        - Prefix pattern `prefix *` where command starts with `prefix ` → score 2
///        - Global wildcard `*` → score 1 (least specific / default)
///   3. Among all matching rows, the highest-score row wins (ties: first inserted).
///   4. If no row matches at all → default Deny (fail-safe).
async fn evaluate_command_policy(
    pool:    &sqlx::SqlitePool,
    command: &str,
) -> PolicyDecision {
    let cmd_lower = command.trim().to_lowercase();

    let rows = sqlx::query!(
        "SELECT command_pattern, action, reason, audit_chain FROM agent_command_policies ORDER BY created_at ASC"
    )
    .fetch_all(pool)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[AGENT-POLICY] DB error reading policies — defaulting to Deny: {e}");
            return PolicyDecision::Deny { reason: "Policy DB unavailable — deny by default".to_string() };
        }
    };

    // Score each pattern against the command
    let mut best_score: i32 = -1;
    let mut best_action = String::new();
    let mut best_reason = String::new();

    for row in &rows {
        let pattern = row.command_pattern.trim().to_lowercase();
        let score: i32 = if pattern == "*" {
            // Global wildcard — matches everything, lowest specificity
            1
        } else if pattern.ends_with(" *") {
            // Prefix pattern: "git log *" matches any command starting with "git log "
            let prefix = pattern.trim_end_matches(" *").trim();
            if cmd_lower == prefix || cmd_lower.starts_with(&format!("{prefix} ")) {
                2
            } else {
                continue; // no match
            }
        } else if pattern.ends_with('*') && !pattern.contains(' ') {
            // Bare wildcard suffix: "cat*" — prefix without space
            let prefix = pattern.trim_end_matches('*');
            if cmd_lower.starts_with(prefix) { 2 } else { continue; }
        } else {
            // Exact match
            if cmd_lower == pattern { 3 } else { continue; }
        };

        if score > best_score {
            best_score = score;
            best_action = row.action.clone();
            best_reason = row.reason.clone();
        }
    }

    if best_score < 0 {
        // No policy matched at all — fail-safe deny
        return PolicyDecision::Deny {
            reason: "No matching policy — deny by default (fail-safe)".to_string(),
        };
    }

    match best_action.as_str() {
        "allow"            => PolicyDecision::Allow,
        "require_approval" => PolicyDecision::RequireApproval {
            token:  uuid::Uuid::new_v4().to_string(),
            reason: best_reason,
        },
        _                  => PolicyDecision::Deny { reason: best_reason },
    }
}

// ── Public types ──────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct GrepMatch {
    pub file_path:   String,
    pub line_number: usize,
    pub line_text:   String,
}

#[derive(Deserialize)]
pub struct AgentLoopInput {
    pub workspace_path:        String,
    pub prompt:                String,
    pub model_id:              String,
    pub session_id:            String,
    pub system_prompt:         Option<String>,
    pub history:               Option<Vec<HistoryMsg>>,
    pub allow_write:           Option<bool>,
    pub allow_terminal:        Option<bool>,
    pub max_tool_calls:        Option<u32>,
    /// Full message array from a prior run — enables Stop → continue without losing context.
    /// When supplied, the loop seeds from this instead of building fresh from `history`.
    /// The new `prompt` is appended as the next user turn on top of it.
    pub continuation_messages: Option<Vec<serde_json::Value>>,
}

#[derive(Deserialize, Clone)]
pub struct HistoryMsg {
    pub role:    String,
    pub content: String,
}

// ── grep_workspace (standalone command used by the IDE search too) ────────────

#[tauri::command]
pub async fn grep_workspace(
    workspace_path: String,
    pattern:        String,
    glob_filter:    Option<String>,
    max_results:    Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    let re    = Regex::new(&pattern).map_err(|e| format!("Invalid regex: {e}"))?;
    let limit = max_results.unwrap_or(MAX_GREP_RESULTS).min(500);
    let ext_filter: Option<String> = glob_filter
        .map(|g| g.trim_start_matches("*.").to_lowercase());

    let ws = std::path::Path::new(&workspace_path);
    if !ws.is_dir() {
        return Err(format!("Not a directory: {workspace_path}"));
    }

    let mut matches: Vec<GrepMatch> = Vec::new();

    let walker = WalkDir::new(ws)
        .follow_links(false)
        .max_depth(20)
        .into_iter()
        .filter_entry(|e| {
            if e.file_type().is_dir() {
                let name = e.file_name().to_string_lossy().to_lowercase();
                !GREP_SKIP.iter().any(|s| *s == name.as_str())
            } else {
                true
            }
        });

    for entry in walker.filter_map(|e| e.ok()) {
        if matches.len() >= limit { break; }
        let path = entry.path();
        if !path.is_file() { continue; }

        if let Some(ref ext) = ext_filter {
            let file_ext = path.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
                .unwrap_or_default();
            if &file_ext != ext { continue; }
        }

        let content = match std::fs::read_to_string(path) {
            Ok(s) => s,
            Err(_) => continue,
        };

        for (i, line) in content.lines().enumerate() {
            if matches.len() >= limit { break; }
            if re.is_match(line) {
                let line_text = if line.len() > MAX_GREP_LINE_LEN {
                    format!("{}…", &line[..MAX_GREP_LINE_LEN])
                } else {
                    line.to_string()
                };
                let rel = path.strip_prefix(ws)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| path.to_string_lossy().to_string());
                matches.push(GrepMatch { file_path: rel, line_number: i + 1, line_text });
            }
        }
    }

    Ok(matches)
}

// ── Context management helpers ────────────────────────────────────────────────

/// Rough token estimate: serialised JSON length of the whole message list.
fn estimate_context_chars(messages: &[serde_json::Value]) -> usize {
    messages.iter().map(|m| m.to_string().len()).sum()
}

/// Replace oversized tool results in old messages with a short placeholder.
/// Keeps `keep_recent` tail messages untouched so current context stays intact.
/// Handles both OpenAI-compat (`role:"tool"`) and Anthropic (`type:"tool_result"`).
fn prune_old_tool_results(messages: &mut Vec<serde_json::Value>, keep_recent: usize) {
    let len = messages.len();
    if len <= keep_recent + 1 { return; }
    let prune_until = len.saturating_sub(keep_recent);

    for msg in messages[1..prune_until].iter_mut() {
        let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("").to_string();

        // OpenAI-compat tool result message
        if role == "tool" {
            if let Some(content) = msg.get("content").and_then(|c| c.as_str()) {
                if content.len() > PRUNED_RESULT_KEEP && !content.starts_with("[context-pruned") {
                    let preview: String = content.chars().take(PRUNED_RESULT_KEEP).collect();
                    msg["content"] = json!(format!(
                        "[context-pruned — {original_len} chars, keeping first {keep}]\n{preview}…",
                        original_len = content.len(),
                        keep = PRUNED_RESULT_KEEP,
                        preview = preview
                    ));
                }
            }
            continue;
        }

        // Anthropic: user turn whose content is an array of tool_result blocks
        if role == "user" {
            if let Some(arr) = msg.get_mut("content").and_then(|c| c.as_array_mut()) {
                for item in arr.iter_mut() {
                    if item.get("type").and_then(|t| t.as_str()) != Some("tool_result") { continue; }
                    if let Some(c) = item.get("content").and_then(|c| c.as_str()) {
                        if c.len() > PRUNED_RESULT_KEEP && !c.starts_with("[context-pruned") {
                            let preview: String = c.chars().take(PRUNED_RESULT_KEEP).collect();
                            item["content"] = json!(format!(
                                "[context-pruned — {original_len} chars, keeping first {keep}]\n{preview}…",
                                original_len = c.len(),
                                keep = PRUNED_RESULT_KEEP,
                                preview = preview
                            ));
                        }
                    }
                }
            }
        }
    }
}

// ── execute_agent_loop ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn execute_agent_loop(
    app:          AppHandle,
    state:        State<'_, AppState>,
    inject_state: State<'_, AgentInjectState>,
    input:        AgentLoopInput,
) -> Result<(), String> {
    // AUDIT-MED-003: Governance posture check at every IDE agent execution boundary.
    // Queries the same governance_state table that verify_governance_internal writes to.
    // Fail-closed: if any file is tampered and not opted-out, block the entire agent loop.
    let compromised: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM governance_state WHERE status='tampered' AND user_opted_out=0",
    )
    .fetch_one(&*state.pool)
    .await
    .unwrap_or(0);
    if compromised > 0 {
        return Err(
            "Agent loop blocked: governance posture is 'compromised'. \
             Verify the governance pack in Settings → Governance before running the agent."
                .to_string(),
        );
    }

    let sid   = input.session_id.clone();
    let ws    = input.workspace_path.clone();
    let allow_write    = input.allow_write.unwrap_or(false);
    let allow_terminal = input.allow_terminal.unwrap_or(false);
    // 0 means "unlimited" from the frontend — clamp to HARD_MAX_TURNS.
    let raw_budget = input.max_tool_calls.unwrap_or(DEFAULT_MAX_TURNS);
    let budget = if raw_budget == 0 { HARD_MAX_TURNS } else { raw_budget.min(HARD_MAX_TURNS) };

    // ── Load model row ──────────────────────────────────────────────────────
    let row = sqlx::query(
        "SELECT provider_type, endpoint_url, api_key_ref, model_name
         FROM models WHERE id = ?"
    )
    .bind(&input.model_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model not found: {}", input.model_id))?;

    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let endpoint_url:  String = row.try_get("endpoint_url").unwrap_or_default();
    let api_key_ref:   String = row.try_get("api_key_ref").unwrap_or_default();
    let model_name:    String = row.try_get("model_name").unwrap_or_default();

    // ── Resolve API key ─────────────────────────────────────────────────────
    let key_ref = if !api_key_ref.is_empty() { &api_key_ref } else { &input.model_id };
    let api_key = match retrieve_key(key_ref).await {
        Ok(k) => k,
        Err(_) => String::new(), // local models need no key
    };

    // ── Determine provider family ───────────────────────────────────────────
    let is_anthropic = provider_type == "anthropic";

    // Build base URL
    let base_url = resolve_base_url(&provider_type, &endpoint_url);

    // ── Build HTTP client ───────────────────────────────────────────────────
    // Only a connect timeout — no total timeout.  Streaming responses keep bytes
    // flowing for as long as the model is generating; a total timeout would abort
    // mid-stream on long audit / code-generation turns.
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    // ── Build tool definitions ──────────────────────────────────────────────
    let tools = if is_anthropic {
        build_tools_anthropic(allow_write, allow_terminal)
    } else {
        build_tools_openai(allow_write, allow_terminal)
    };

    // ── Build initial message list ──────────────────────────────────────────
    let sys = input.system_prompt.clone().unwrap_or_else(|| {
        format!(
            "You are an expert software engineer with full read/write access to the workspace at '{ws}'. \
             Use your tools to read files, search code, and investigate before answering. \
             Always ground your answers in actual file contents — do not guess. \
             Before each tool call, briefly state in 1-2 sentences what you are about to look for and why. \
             Be thorough and verbose — explain your reasoning as you go."
        )
    });

    // If continuation_messages is provided, seed from the prior run's full message array
    // and append the new user prompt on top.  Otherwise, build fresh from scratch.
    let mut messages: Vec<serde_json::Value> = if let Some(mut cont) = input.continuation_messages {
        cont.push(json!({ "role": "user", "content": input.prompt }));
        cont
    } else {
        let mut m = Vec::new();
        if let Some(hist) = &input.history {
            for h in hist.iter().rev().take(20).rev() {
                m.push(json!({ "role": h.role, "content": h.content }));
            }
        }
        m.push(json!({ "role": "user", "content": input.prompt }));
        m
    };

    // Clear any stale inject queue for this session before starting
    {
        let mut queues = inject_state.queues.lock().await;
        queues.remove(&sid);
    }

    // ── Agent loop ─────────────────────────────────────────────────────────
    let mut tool_calls_made: u32 = 0;
    let mut turns_made:      u32 = 0;
    let mut total_input:     u64 = 0;
    let mut total_output:    u64 = 0;
    // File-read deduplication: path → (content, turn_first_read)
    let mut file_cache: std::collections::HashMap<String, (String, u32)> = std::collections::HashMap::new();

    loop {
        // ── Check inject queue ────────────────────────────────────────────
        // Drain any messages the user typed into the running agent's input box.
        // Injected messages are merged into the conversation before the model call.
        {
            let mut queues = inject_state.queues.lock().await;
            if let Some(injected) = queues.get_mut(&sid) {
                // drain all queued messages into local vec
                let drained: Vec<String> = injected.drain(..).collect();
                drop(queues); // release lock before emit
                for msg_text in drained {
                    let _ = app.emit("agent:injected_message", EvInjectedMessage {
                        session_id: sid.clone(),
                        message: msg_text.clone(),
                    });
                    // Splice into messages as a user turn.
                    // For Anthropic: if last message is a user turn (tool results), merge into it.
                    // For OpenAI: just append a new user message.
                    if is_anthropic {
                        let should_merge = messages.last()
                            .and_then(|m| m["role"].as_str()) == Some("user");
                        if should_merge {
                            if let Some(last) = messages.last_mut() {
                                match last["content"].as_array_mut() {
                                    Some(arr) => arr.push(json!({ "type": "text", "text": format!("[User directive mid-run]: {msg_text}") })),
                                    None => {
                                        let existing = last["content"].take();
                                        last["content"] = json!([
                                            { "type": "text", "text": existing },
                                            { "type": "text", "text": format!("[User directive mid-run]: {msg_text}") }
                                        ]);
                                    }
                                }
                            }
                        } else {
                            messages.push(json!({ "role": "user", "content": msg_text }));
                        }
                    } else {
                        messages.push(json!({ "role": "user", "content": msg_text }));
                    }
                }
            }
        }

        if tool_calls_made >= budget {
            let msg = format!(
                "Tool call budget ({budget}) reached. Stopping to prevent runaway execution."
            );
            let snapshot = serde_json::to_string(&messages).unwrap_or_default();
            let _ = app.emit("agent:messages_snapshot", EvMessagesSnapshot { session_id: sid.clone(), messages_json: snapshot });
            let _ = app.emit("agent:error", EvError { session_id: sid.clone(), message: msg });
            return Ok(());
        }

        // ── Call the model (streaming) ────────────────────────────────────
        // Text chunks are emitted to the frontend as they arrive.
        // StreamResult carries the accumulated text + tool calls + token counts.
        let stream_result = if is_anthropic {
            call_anthropic_stream(&app, &sid, &client, &base_url, &api_key, &model_name, &sys, &messages, &tools).await
        } else {
            call_openai_stream(&app, &sid, &client, &base_url, &api_key, &model_name, &sys, &messages, &tools).await
        };

        let StreamResult { text_parts, tool_uses, input_tokens: turn_in, output_tokens: turn_out, reasoning_content } = match stream_result {
            Ok(r) => r,
            Err(e) => {
                let snapshot = serde_json::to_string(&messages).unwrap_or_default();
                let _ = app.emit("agent:messages_snapshot", EvMessagesSnapshot { session_id: sid.clone(), messages_json: snapshot });
                let _ = app.emit("agent:error", EvError { session_id: sid.clone(), message: e });
                return Ok(());
            }
        };

        // ── Token accounting ─────────────────────────────────────────────
        // (text was already emitted token-by-token during streaming above)
        turns_made += 1;
        total_input  += turn_in;
        total_output += turn_out;
        let _ = app.emit("agent:turn_stats", EvTurnStats {
            session_id:   sid.clone(),
            turn:         turns_made,
            input_tokens: turn_in,
            output_tokens:turn_out,
            total_input,
            total_output,
        });

        // ── If no tool calls → done ───────────────────────────────────────
        if tool_uses.is_empty() {
            // Push the final assistant message so continuation snapshots include it.
            // Without this, the model's last response is absent from continuation_messages
            // on the next run, causing a gap in the conversation history.
            if is_anthropic {
                let content = build_anthropic_assistant_content(&text_parts, &[]);
                messages.push(json!({ "role": "assistant", "content": content }));
            } else {
                let final_text = text_parts.join("\n\n");
                let mut asst = json!({ "role": "assistant", "content": final_text });
                // Preserve reasoning_content for DeepSeek-R1 and similar reasoning models.
                if let Some(ref rc) = reasoning_content {
                    if !rc.is_empty() {
                        asst["reasoning_content"] = json!(rc);
                    }
                }
                messages.push(asst);
            }

            // Emit the full message array so the frontend can resume from here
            let snapshot = serde_json::to_string(&messages).unwrap_or_default();
            let _ = app.emit("agent:messages_snapshot", EvMessagesSnapshot {
                session_id: sid.clone(), messages_json: snapshot,
            });
            let _ = app.emit("agent:done", EvDone {
                session_id:          sid.clone(),
                tool_calls_made,
                turns_made,
                total_input_tokens:  total_input,
                total_output_tokens: total_output,
            });
            return Ok(());
        }

        // ── Execute tool calls ────────────────────────────────────────────
        // Append assistant message with tool calls to history
        if is_anthropic {
            let content = build_anthropic_assistant_content(&text_parts, &tool_uses);
            messages.push(json!({ "role": "assistant", "content": content }));
        } else {
            let oai_calls: Vec<serde_json::Value> = tool_uses.iter().map(|(id, name, inp)| {
                json!({
                    "id": id,
                    "type": "function",
                    "function": {
                        "name": name,
                        "arguments": inp.to_string()
                    }
                })
            }).collect();
            let mut asst_msg = json!({
                "role": "assistant",
                "content": text_parts.join("\n\n"),
                "tool_calls": oai_calls
            });
            // DeepSeek-R1 (and other reasoning models) require reasoning_content to be
            // passed back verbatim in every assistant message — omitting it causes HTTP 400.
            if let Some(ref rc) = reasoning_content {
                if !rc.is_empty() {
                    asst_msg["reasoning_content"] = json!(rc);
                }
            }
            messages.push(asst_msg);
        }

        // Collect tool results for batch append
        let mut anthropic_results: Vec<serde_json::Value> = Vec::new(); // only used in anthropic mode

        for (call_id, tool_name, tool_input) in &tool_uses {
            tool_calls_made += 1;

            // Emit tool_call event
            let _ = app.emit("agent:tool_call", EvToolCall {
                session_id: sid.clone(),
                call_id: call_id.clone(),
                tool_name: tool_name.clone(),
                tool_input_json: tool_input.to_string(),
            });

            // Execute — with file-read deduplication for read_file
            let result = if tool_name == "read_file" {
                let rel_path = tool_input["path"].as_str().unwrap_or("").to_string();
                if let Some((cached_content, first_turn)) = file_cache.get(&rel_path) {
                    // Return cached content with a header — avoids re-tokenising the full file
                    Ok(format!(
                        "[Cached read from turn {first_turn} — identical content served to preserve context]\n{content}",
                        content = cached_content
                    ))
                } else {
                    let res = execute_tool(tool_name, tool_input, &ws, allow_write, allow_terminal, &*state.pool, &sid, &app).await;
                    if let Ok(ref content) = res {
                        file_cache.insert(rel_path, (content.clone(), turns_made));
                    }
                    res
                }
            } else {
                execute_tool(tool_name, tool_input, &ws, allow_write, allow_terminal, &*state.pool, &sid, &app).await
            };

            let (result_text, is_error) = match result {
                Ok(s) => (s, false),
                Err(e) => (e, true),
            };

            let truncated = result_text.len() > RESULT_PREVIEW;
            let preview = if truncated {
                format!("{}…", &result_text[..RESULT_PREVIEW])
            } else {
                result_text.clone()
            };

            // Emit tool_result event
            let _ = app.emit("agent:tool_result", EvToolResult {
                session_id: sid.clone(),
                call_id: call_id.clone(),
                result_preview: preview,
                truncated,
                is_error,
            });

            // Append result to messages
            if is_anthropic {
                anthropic_results.push(json!({
                    "type": "tool_result",
                    "tool_use_id": call_id,
                    "content": result_text
                }));
            } else {
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": result_text
                }));
            }
        }

        // In Anthropic mode, all tool results go in one user turn
        if is_anthropic && !anthropic_results.is_empty() {
            messages.push(json!({ "role": "user", "content": anthropic_results }));
        }

        // ── Context pruning ───────────────────────────────────────────────
        // If the accumulated message history has grown beyond MAX_CONTEXT_CHARS,
        // replace oversized old tool results with short placeholders.  This keeps
        // the model's context window manageable on long audit/exploration runs.
        if estimate_context_chars(&messages) > MAX_CONTEXT_CHARS {
            prune_old_tool_results(&mut messages, KEEP_RECENT_MSGS);
        }
    }
}

// ── Tool execution ────────────────────────────────────────────────────────────

async fn execute_tool(
    tool_name:       &str,
    tool_input:      &serde_json::Value,
    workspace_path:  &str,
    allow_write:     bool,
    allow_terminal:  bool,
    pool:            &sqlx::SqlitePool,
    session_id:      &str,
    app:             &AppHandle,
) -> Result<String, String> {
    match tool_name {
        "read_file" => {
            let rel = tool_input["path"].as_str()
                .ok_or_else(|| "read_file: 'path' required".to_string())?;
            let full = resolve_path(workspace_path, rel)?;
            let content = std::fs::read_to_string(&full)
                .map_err(|e| format!("Cannot read '{rel}': {e}"))?;
            if content.len() > MAX_FILE_READ {
                Ok(format!(
                    "{}\n\n[FILE TRUNCATED — {} bytes total, showing first {}]",
                    &content[..MAX_FILE_READ], content.len(), MAX_FILE_READ
                ))
            } else {
                Ok(content)
            }
        }

        "list_dir" => {
            let rel = tool_input["path"].as_str().unwrap_or(".");
            let full = resolve_path(workspace_path, rel)?;
            let mut lines: Vec<String> = Vec::new();
            let entries = std::fs::read_dir(&full)
                .map_err(|e| format!("Cannot list '{rel}': {e}"))?;
            let mut items: Vec<_> = entries.filter_map(|e| e.ok()).collect();
            items.sort_by_key(|e| {
                let is_file = e.file_type().map(|t| !t.is_dir()).unwrap_or(true);
                (is_file, e.file_name().to_string_lossy().to_lowercase())
            });
            for entry in &items {
                let name = entry.file_name().to_string_lossy().to_string();
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                let size  = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if is_dir {
                    lines.push(format!("  {name}/"));
                } else {
                    lines.push(format!("  {name}  ({size} bytes)"));
                }
            }
            if lines.is_empty() {
                Ok("(empty directory)".to_string())
            } else {
                Ok(lines.join("\n"))
            }
        }

        "grep" => {
            let pattern = tool_input["pattern"].as_str()
                .ok_or_else(|| "grep: 'pattern' required".to_string())?;
            let search_dir = tool_input["path"].as_str().unwrap_or(".");
            let glob       = tool_input["glob"].as_str().map(|s| s.to_string());
            let max        = tool_input["max_results"].as_u64().unwrap_or(30) as usize;
            let full_dir   = resolve_path(workspace_path, search_dir)?;

            let re = Regex::new(pattern).map_err(|e| format!("Invalid regex: {e}"))?;
            let limit = max.min(100);
            let ext_filter: Option<String> = glob
                .map(|g| g.trim_start_matches("*.").to_lowercase());

            let mut matches: Vec<String> = Vec::new();

            let walker = WalkDir::new(&full_dir)
                .follow_links(false)
                .max_depth(20)
                .into_iter()
                .filter_entry(|e| {
                    if e.file_type().is_dir() {
                        let name = e.file_name().to_string_lossy().to_lowercase();
                        !GREP_SKIP.iter().any(|s| *s == name.as_str())
                    } else {
                        true
                    }
                });

            let ws_root = std::path::Path::new(workspace_path);

            'files: for entry in walker.filter_map(|e| e.ok()) {
                if matches.len() >= limit { break; }
                let path = entry.path();
                if !path.is_file() { continue; }

                if let Some(ref ext) = ext_filter {
                    let file_ext = path.extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_lowercase())
                        .unwrap_or_default();
                    if &file_ext != ext { continue; }
                }

                let content = match std::fs::read_to_string(path) {
                    Ok(s) => s,
                    Err(_) => continue,
                };

                let rel = path.strip_prefix(ws_root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| path.to_string_lossy().to_string());

                for (i, line) in content.lines().enumerate() {
                    if matches.len() >= limit { break 'files; }
                    if re.is_match(line) {
                        let text = if line.len() > MAX_GREP_LINE_LEN {
                            format!("{}…", &line[..MAX_GREP_LINE_LEN])
                        } else {
                            line.to_string()
                        };
                        matches.push(format!("{rel}:{}: {text}", i + 1));
                    }
                }
            }

            if matches.is_empty() {
                Ok("No matches found.".to_string())
            } else {
                let header = format!("{} match(es):\n", matches.len());
                Ok(header + &matches.join("\n"))
            }
        }

        "write_file" => {
            if !allow_write {
                return Err(
                    "write_file is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let rel = tool_input["path"].as_str()
                .ok_or_else(|| "write_file: 'path' required".to_string())?;
            // Governance denylist — agent cannot overwrite secrets, databases, or governance files
            let rel_lower = rel.to_lowercase().replace('\\', "/");
            for denied in WRITE_DENYLIST {
                if rel_lower == *denied || rel_lower.ends_with(&format!("/{denied}")) || rel_lower.starts_with(denied) {
                    return Err(format!(
                        "write_file blocked by governance policy: '{}' is a protected path (secrets/database/governance). \
                         This restriction protects API keys, audit logs, and governance integrity.",
                        rel
                    ));
                }
            }
            let content = tool_input["content"].as_str()
                .ok_or_else(|| "write_file: 'content' required".to_string())?;
            let full = resolve_path(workspace_path, rel)?;

            // AUDIT-MED-007: Append audit chain entry before the write so an app crash
            // between the entry and the write leaves evidence of the intended mutation.
            let prev_hash = std::fs::read_to_string(&full)
                .map(|existing| {
                    use sha2::{Sha256, Digest};
                    hex::encode(Sha256::digest(existing.as_bytes()))
                })
                .unwrap_or_else(|_| "00000000".to_string());
            let _ = append_internal(pool, AppendEntryInput {
                session_id: session_id.to_string(),
                entry_type: "agent_write_file".to_string(),
                payload: format!("path={rel} bytes={} prev_hash={}", content.len(), &prev_hash[..8]),
                payload_ref: rel.to_string(),
                payload_preview: Some(content.chars().take(200).collect()),
                actor: "ide-agent".to_string(),
                governance_hash: String::new(),
            }).await;

            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create parent dirs for '{rel}': {e}"))?;
            }
            std::fs::write(&full, content)
                .map_err(|e| format!("Cannot write '{rel}': {e}"))?;
            Ok(format!("Written {} bytes to {rel}", content.len()))
        }

        "run_command" => {
            if !allow_terminal {
                return Err(
                    "run_command is disabled. Enable 'Allow terminal commands' in the agent toolbar."
                        .to_string(),
                );
            }
            let command = tool_input["command"].as_str()
                .ok_or_else(|| "run_command: 'command' required".to_string())?;

            // ARCH-001: DB-backed deny-by-default policy engine.
            // Replaces the static AGENT_CMD_DENYLIST with a per-command policy
            // table in more_ai.db.  Default seed is deny-all (*) + allowlist for
            // safe read-only commands.  Admins can add/modify rows via the UI.
            match evaluate_command_policy(pool, command).await {
                PolicyDecision::Deny { reason } => {
                    eprintln!(
                        "[AGENT-POLICY] run_command denied — policy=deny reason='{}' cmd={}",
                        reason, command
                    );
                    // ARCH-001-D: audit chain entry for denied command
                    let _ = append_internal(pool, AppendEntryInput {
                        session_id:       session_id.to_string(),
                        entry_type:       "agent_cmd_deny".to_string(),
                        payload:          format!("cmd={} reason={}", command, reason),
                        payload_ref:      command.to_string(),
                        payload_preview:  Some(format!("DENIED: {}", &command.chars().take(150).collect::<String>())),
                        actor:            "ide-agent".to_string(),
                        governance_hash:  String::new(),
                    }).await;
                    return Err(format!(
                        "run_command denied by security policy: {reason}. \
                         To allow this command add an allow policy in Settings → IDE → Agent Policies."
                    ));
                }
                PolicyDecision::RequireApproval { token, reason } => {
                    eprintln!(
                        "[AGENT-POLICY] run_command approval-required — token={} reason='{}' cmd={}",
                        token, reason, command
                    );
                    // ARCH-001-D: audit chain entry for approval-gated command
                    let _ = append_internal(pool, AppendEntryInput {
                        session_id:       session_id.to_string(),
                        entry_type:       "agent_cmd_approval_required".to_string(),
                        payload:          format!("cmd={} token={} reason={}", command, token, reason),
                        payload_ref:      command.to_string(),
                        payload_preview:  Some(format!("APPROVAL_REQUIRED({}): {}", token, &command.chars().take(120).collect::<String>())),
                        actor:            "ide-agent".to_string(),
                        governance_hash:  String::new(),
                    }).await;
                    // Emit approval-required event so the IDE can surface a confirmation dialog
                    let _ = app.emit("agent:cmd_approval_required", EvCmdApprovalRequired {
                        session_id:     session_id.to_string(),
                        command:        command.to_string(),
                        reason:         reason.clone(),
                        approval_token: token.clone(),
                    });
                    return Err(format!(
                        "run_command requires user approval (token={token}): {reason}. \
                         Approve or deny in the IDE toolbar."
                    ));
                }
                PolicyDecision::Allow => {
                    // ARCH-001-D: audit chain entry for allowed command (silent — no eprintln spam)
                    let _ = append_internal(pool, AppendEntryInput {
                        session_id:       session_id.to_string(),
                        entry_type:       "agent_cmd_allow".to_string(),
                        payload:          format!("cmd={}", command),
                        payload_ref:      command.to_string(),
                        payload_preview:  Some(format!("ALLOWED: {}", &command.chars().take(150).collect::<String>())),
                        actor:            "ide-agent".to_string(),
                        governance_hash:  String::new(),
                    }).await;
                    // Fall through to command execution
                }
            }

            let wd_rel = tool_input["working_dir"].as_str().unwrap_or(".");
            let full_wd = resolve_path(workspace_path, wd_rel)?;

            // AUDIT-CRIT-001: Log every agent-executed shell command to stderr for audit visibility.
            eprintln!(
                "[AGENT-AUDIT] run_command: cwd={} cmd={}",
                full_wd.display(), command
            );

            // AUDIT-MED-007: Append audit chain entry before execution so an app crash
            // between the entry and the command leaves evidence of the intended execution.
            let _ = append_internal(pool, AppendEntryInput {
                session_id: session_id.to_string(),
                entry_type: "agent_run_command".to_string(),
                payload: format!("cwd={} cmd={}", full_wd.display(), command),
                payload_ref: command.to_string(),
                payload_preview: Some(format!("cwd={} cmd={}", full_wd.display(), &command.chars().take(150).collect::<String>())),
                actor: "ide-agent".to_string(),
                governance_hash: String::new(),
            }).await;

            // AUDIT-CRIT-001: 30-second timeout on agent shell commands.
            let cmd_str = command.to_string();
            let full_wd_str = full_wd.to_string_lossy().to_string();
            let result_str = tokio::time::timeout(
                std::time::Duration::from_secs(30),
                tokio::task::spawn_blocking(move || -> Result<String, String> {
                    let out = if cfg!(target_os = "windows") {
                        std::process::Command::new("cmd")
                            .args(["/C", &cmd_str])
                            .current_dir(&full_wd_str)
                            .output()
                    } else {
                        std::process::Command::new("sh")
                            .args(["-c", &cmd_str])
                            .current_dir(&full_wd_str)
                            .output()
                    }.map_err(|e| format!("Cannot run command: {e}"))?;

                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    let mut result = stdout.to_string();
                    if !stderr.is_empty() {
                        if !result.is_empty() { result.push('\n'); }
                        result.push_str("[stderr]\n");
                        result.push_str(&stderr);
                    }
                    if result.is_empty() { result = "(no output)".to_string(); }
                    if result.len() > MAX_CMD_OUTPUT {
                        result = format!("{}…[truncated at {MAX_CMD_OUTPUT} bytes]", &result[..MAX_CMD_OUTPUT]);
                    }
                    Ok(result)
                })
            )
            .await
            .map_err(|_| "run_command timed out after 30 seconds".to_string())?
            .map_err(|e| format!("run_command task panicked: {e}"))?;

            result_str
        }

        other => Err(format!("Unknown tool: '{other}'")),
    }
}

// ── Path helpers ──────────────────────────────────────────────────────────────

fn resolve_path(workspace: &str, rel: &str) -> Result<std::path::PathBuf, String> {
    let ws = std::path::Path::new(workspace)
        .canonicalize()
        .map_err(|e| format!("Cannot resolve workspace '{workspace}': {e}"))?;

    let candidate = if std::path::Path::new(rel).is_absolute() {
        std::path::PathBuf::from(rel)
    } else {
        ws.join(rel)
    };

    // For existing paths canonicalize; for new files (write_file) just normalize
    let resolved = if candidate.exists() {
        candidate.canonicalize()
            .map_err(|e| format!("Cannot resolve path '{rel}': {e}"))?
    } else {
        candidate
    };

    if !resolved.starts_with(&ws) {
        return Err(format!("Path '{rel}' is outside workspace boundary"));
    }
    Ok(resolved)
}

// ── Base URL resolution ───────────────────────────────────────────────────────

fn resolve_base_url(provider_type: &str, endpoint_url: &str) -> String {
    if !endpoint_url.is_empty() {
        return endpoint_url.trim_end_matches('/').to_string();
    }
    match provider_type {
        "anthropic"   => "https://api.anthropic.com".to_string(),
        "openai"      => "https://api.openai.com".to_string(),
        "openrouter"  => "https://openrouter.ai/api".to_string(),
        "groq"        => "https://api.groq.com/openai".to_string(),
        "deepseek"    => "https://api.deepseek.com".to_string(),
        "together"    => "https://api.together.xyz".to_string(),
        "mistral"     => "https://api.mistral.ai".to_string(),
        "xai"         => "https://api.x.ai".to_string(),
        "ollama"
        | "llama_cpp"
        | "lm_studio"
        | "vllm"      => "http://localhost:11434".to_string(),
        _             => "https://api.openai.com".to_string(),
    }
}

fn openai_chat_url(base: &str) -> String {
    // Handles various stored forms and avoids double /v1
    let b = base.trim_end_matches('/');
    if b.ends_with("/chat/completions") {
        b.to_string()
    } else if b.ends_with("/v1") || b.contains("/v1/") {
        format!("{b}/chat/completions")
    } else {
        format!("{b}/v1/chat/completions")
    }
}

// ── Tool definitions ──────────────────────────────────────────────────────────

fn build_tools_anthropic(allow_write: bool, allow_terminal: bool) -> serde_json::Value {
    let mut tools = vec![
        json!({
            "name": "read_file",
            "description": "Read the text content of a file in the workspace. \
                Returns up to 50 KB. Use to inspect source code, configs, or docs.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "File path relative to workspace root, e.g. 'src/main.rs'"
                    }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "list_dir",
            "description": "List files and subdirectories at a path in the workspace. \
                Use '.' for the workspace root.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Directory path relative to workspace root (default: '.')"
                    }
                },
                "required": []
            }
        }),
        json!({
            "name": "grep",
            "description": "Search file contents across the workspace using a regex pattern. \
                Returns matching lines with file:line format. Use to find function definitions, \
                usages, error patterns, or any text.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Regex pattern to search for, e.g. 'fn execute_prompt|pub async fn'"
                    },
                    "path": {
                        "type": "string",
                        "description": "Subdirectory to restrict search to (default: workspace root)"
                    },
                    "glob": {
                        "type": "string",
                        "description": "Filter by file extension, e.g. '*.rs' or '*.tsx'"
                    },
                    "max_results": {
                        "type": "integer",
                        "description": "Maximum number of matching lines to return (default: 30)"
                    }
                },
                "required": ["pattern"]
            }
        }),
    ];

    if allow_write {
        tools.push(json!({
            "name": "write_file",
            "description": "Create or overwrite a file in the workspace with the given content.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to workspace root" },
                    "content": { "type": "string", "description": "Full text content to write" }
                },
                "required": ["path", "content"]
            }
        }));
    }

    if allow_terminal {
        tools.push(json!({
            "name": "run_command",
            "description": "Run a shell command in the workspace directory. \
                Returns stdout and stderr. Use for builds, tests, linting.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Shell command to run" },
                    "working_dir": {
                        "type": "string",
                        "description": "Working directory relative to workspace (default: '.')"
                    }
                },
                "required": ["command"]
            }
        }));
    }

    json!(tools)
}

fn build_tools_openai(allow_write: bool, allow_terminal: bool) -> serde_json::Value {
    let anthropic = build_tools_anthropic(allow_write, allow_terminal);
    let arr = anthropic.as_array().cloned().unwrap_or_default();
    let openai: Vec<serde_json::Value> = arr.into_iter().map(|t| {
        json!({
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["input_schema"]
            }
        })
    }).collect();
    json!(openai)
}

// ── Streaming API call helpers ────────────────────────────────────────────────

/// Result returned by both streaming call helpers.
struct StreamResult {
    /// Accumulated assistant text (may be empty if the model went straight to tools).
    text_parts:        Vec<String>,
    /// Tool calls extracted from the stream: (call_id, tool_name, tool_input_json).
    tool_uses:         Vec<(String, String, serde_json::Value)>,
    input_tokens:      u64,
    output_tokens:     u64,
    /// Reasoning/thinking tokens from DeepSeek-R1 and similar reasoning models.
    /// The DeepSeek API returns this as `delta.reasoning_content` in the SSE stream
    /// and requires it passed back verbatim in the assistant message on every
    /// subsequent turn — omitting it causes HTTP 400 "reasoning_content must be
    /// passed back to the API".  Always `None` for Anthropic (thinking blocks are
    /// handled separately via content_block_start/stop).
    reasoning_content: Option<String>,
}

/// Call the Anthropic Messages API in streaming (SSE) mode.
/// Emits `agent:text_chunk` events in real-time as the model generates text.
async fn call_anthropic_stream(
    app:        &AppHandle,
    sid:        &str,
    client:     &reqwest::Client,
    base_url:   &str,
    api_key:    &str,
    model_name: &str,
    system:     &str,
    messages:   &[serde_json::Value],
    tools:      &serde_json::Value,
) -> Result<StreamResult, String> {
    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
    let body = json!({
        "model": model_name,
        "max_tokens": 8192,
        "system": system,
        "tools": tools,
        "messages": messages,
        "stream": true
    });

    let resp = client
        .post(&url)
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("Anthropic HTTP {status}: {body_text}"));
    }

    let mut stream = resp.bytes_stream().eventsource();

    let mut input_tokens:  u64 = 0;
    let mut output_tokens: u64 = 0;
    let mut text_buf = String::new();
    // per-block-index: (id, name, partial_json)
    let mut tool_blocks: std::collections::HashMap<usize, (String, String, String)> =
        std::collections::HashMap::new();
    let mut tool_uses: Vec<(String, String, serde_json::Value)> = Vec::new();

    while let Some(event_result) = stream.next().await {
        let event = event_result.map_err(|e| format!("Anthropic SSE error: {e}"))?;
        let ev_type = event.event.as_str();
        if ev_type == "message_stop" || event.data == "[DONE]" { break; }

        let data: serde_json::Value = match serde_json::from_str(&event.data) {
            Ok(v) => v,
            Err(_) => continue,
        };

        match ev_type {
            "message_start" => {
                input_tokens = data["message"]["usage"]["input_tokens"].as_u64().unwrap_or(0);
            }
            "content_block_start" => {
                let idx = data["index"].as_u64().unwrap_or(0) as usize;
                if data["content_block"]["type"].as_str() == Some("tool_use") {
                    let id   = data["content_block"]["id"].as_str().unwrap_or("").to_string();
                    let name = data["content_block"]["name"].as_str().unwrap_or("").to_string();
                    tool_blocks.insert(idx, (id, name, String::new()));
                }
            }
            "content_block_delta" => {
                let idx        = data["index"].as_u64().unwrap_or(0) as usize;
                let delta_type = data["delta"]["type"].as_str().unwrap_or("");
                match delta_type {
                    "text_delta" => {
                        let chunk = data["delta"]["text"].as_str().unwrap_or("");
                        if !chunk.is_empty() {
                            let _ = app.emit("agent:text_chunk", EvTextChunk {
                                session_id: sid.to_string(),
                                text: chunk.to_string(),
                            });
                            text_buf.push_str(chunk);
                        }
                    }
                    "input_json_delta" => {
                        let partial = data["delta"]["partial_json"].as_str().unwrap_or("");
                        if let Some(entry) = tool_blocks.get_mut(&idx) {
                            entry.2.push_str(partial);
                        }
                    }
                    _ => {}
                }
            }
            "content_block_stop" => {
                let idx = data["index"].as_u64().unwrap_or(0) as usize;
                if let Some((id, name, json_str)) = tool_blocks.remove(&idx) {
                    let inp = serde_json::from_str(&json_str).unwrap_or(json!({}));
                    if !name.is_empty() {
                        tool_uses.push((id, name, inp));
                    }
                }
            }
            "message_delta" => {
                output_tokens = data["usage"]["output_tokens"].as_u64().unwrap_or(0);
            }
            _ => {}
        }
    }

    let text_parts = if text_buf.trim().is_empty() { vec![] } else { vec![text_buf] };
    Ok(StreamResult { text_parts, tool_uses, input_tokens, output_tokens, reasoning_content: None })
}

/// Call any OpenAI-compatible API in streaming (SSE) mode.
/// Handles OpenAI, OpenRouter, Groq, DeepSeek, Ollama, etc.
/// Emits `agent:text_chunk` events in real-time as the model generates text.
async fn call_openai_stream(
    app:        &AppHandle,
    sid:        &str,
    client:     &reqwest::Client,
    base_url:   &str,
    api_key:    &str,
    model_name: &str,
    system:     &str,
    messages:   &[serde_json::Value],
    tools:      &serde_json::Value,
) -> Result<StreamResult, String> {
    let url = openai_chat_url(base_url);

    let mut full_messages: Vec<serde_json::Value> = vec![
        json!({ "role": "system", "content": system })
    ];
    full_messages.extend_from_slice(messages);

    // Native OpenAI / Azure endpoints require `max_completion_tokens`; all other
    // OAI-compatible hosts (Ollama, DeepSeek, OpenRouter, Groq, custom) use `max_tokens`.
    // Newer OpenAI models (gpt-4.1+, gpt-5-series, o1/o3/o4) return HTTP 400 on `max_tokens`.
    let is_openai_native = base_url.contains("api.openai.com")
        || base_url.contains("openai.azure.com");

    let mut body = json!({
        "model": model_name,
        "messages": full_messages,
        "tools": tools,
        "tool_choice": "auto",
        "stream": true,
        // Request usage in last chunk — supported by OpenAI, OpenRouter, Groq
        "stream_options": { "include_usage": true }
    });
    if is_openai_native {
        // Minimum 16 000 so reasoning models have budget to think AND respond.
        body["max_completion_tokens"] = serde_json::json!(16000_u32);
    } else {
        body["max_tokens"] = serde_json::json!(8192_u32);
    }

    let mut req = client.post(&url).header("content-type", "application/json");
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }
    let resp = req.json(&body).send().await
        .map_err(|e| format!("API request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("API HTTP {status}: {body_text}"));
    }

    let mut stream = resp.bytes_stream().eventsource();

    let mut text_buf       = String::new();
    // Accumulated reasoning/thinking tokens (DeepSeek-R1, etc.)
    // Must be passed back verbatim in the assistant message on the next turn.
    let mut reasoning_buf  = String::new();
    let mut input_tokens:  u64 = 0;
    let mut output_tokens: u64 = 0;
    // index → (id, name, args_accumulated)
    let mut tool_map: std::collections::HashMap<usize, (String, String, String)> =
        std::collections::HashMap::new();

    while let Some(event_result) = stream.next().await {
        let event = event_result.map_err(|e| format!("OpenAI SSE error: {e}"))?;
        if event.data == "[DONE]" { break; }

        let data: serde_json::Value = match serde_json::from_str(&event.data) {
            Ok(v) => v,
            Err(_) => continue,
        };

        // Usage (sent in final chunk by OpenAI/OpenRouter when stream_options.include_usage=true)
        if let Some(usage) = data.get("usage") {
            if let Some(v) = usage["prompt_tokens"].as_u64()     { input_tokens  = v; }
            if let Some(v) = usage["completion_tokens"].as_u64() { output_tokens = v; }
        }

        let choices = match data["choices"].as_array() {
            Some(c) if !c.is_empty() => c,
            _ => continue,
        };
        let delta = &choices[0]["delta"];

        // Text tokens
        if let Some(chunk) = delta["content"].as_str() {
            if !chunk.is_empty() {
                let _ = app.emit("agent:text_chunk", EvTextChunk {
                    session_id: sid.to_string(),
                    text: chunk.to_string(),
                });
                text_buf.push_str(chunk);
            }
        }

        // Reasoning/thinking tokens (DeepSeek-R1 and other reasoning models).
        // These are NOT emitted to the UI — they are captured silently and passed
        // back in the assistant message so the API doesn't reject the next turn.
        if let Some(chunk) = delta["reasoning_content"].as_str() {
            if !chunk.is_empty() {
                reasoning_buf.push_str(chunk);
            }
        }

        // Tool call deltas
        if let Some(tcs) = delta["tool_calls"].as_array() {
            for tc in tcs {
                let idx = tc["index"].as_u64().unwrap_or(0) as usize;
                let entry = tool_map.entry(idx).or_insert_with(|| (String::new(), String::new(), String::new()));
                if let Some(id)   = tc["id"].as_str()                     { entry.0 = id.to_string(); }
                if let Some(name) = tc["function"]["name"].as_str()        { entry.1 = name.to_string(); }
                if let Some(args) = tc["function"]["arguments"].as_str()   { entry.2.push_str(args); }
            }
        }
    }

    // Materialise tool calls in index order
    let mut sorted: Vec<(usize, (String, String, String))> = tool_map.into_iter().collect();
    sorted.sort_by_key(|(idx, _)| *idx);
    let tool_uses: Vec<(String, String, serde_json::Value)> = sorted
        .into_iter()
        .filter_map(|(_, (id, name, args))| {
            if name.is_empty() { return None; }
            let inp = serde_json::from_str(&args).unwrap_or(json!({}));
            Some((id, name, inp))
        })
        .collect();

    let text_parts = if text_buf.trim().is_empty() { vec![] } else { vec![text_buf] };
    let reasoning_content = if reasoning_buf.is_empty() { None } else { Some(reasoning_buf) };
    Ok(StreamResult { text_parts, tool_uses, input_tokens, output_tokens, reasoning_content })
}

/// Build the Anthropic-format assistant content block for a turn that included tool calls.
fn build_anthropic_assistant_content(
    text_parts: &[String],
    tool_uses:  &[(String, String, serde_json::Value)],
) -> serde_json::Value {
    let mut content: Vec<serde_json::Value> = Vec::new();
    for t in text_parts {
        content.push(json!({ "type": "text", "text": t }));
    }
    for (id, name, inp) in tool_uses {
        content.push(json!({
            "type": "tool_use",
            "id": id,
            "name": name,
            "input": inp
        }));
    }
    json!(content)
}

// ── inject_agent_message ──────────────────────────────────────────────────────

/// Push a user message into a running agent loop's inject queue.
/// The message will be spliced into the conversation at the start of the
/// next turn, before the model is called.  Returns immediately — the loop
/// will pick it up asynchronously.
#[tauri::command]
pub async fn inject_agent_message(
    inject_state: State<'_, AgentInjectState>,
    session_id:   String,
    message:      String,
) -> Result<(), String> {
    if message.trim().is_empty() {
        return Err("inject_agent_message: message is empty".to_string());
    }
    let mut queues = inject_state.queues.lock().await;
    queues.entry(session_id).or_insert_with(Vec::new).push(message);
    Ok(())
}
