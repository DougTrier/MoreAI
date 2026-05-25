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

use crate::AppState;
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

// ── Public types ──────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct GrepMatch {
    pub file_path:   String,
    pub line_number: usize,
    pub line_text:   String,
}

#[derive(Deserialize)]
pub struct AgentLoopInput {
    pub workspace_path:  String,
    pub prompt:          String,
    pub model_id:        String,
    pub session_id:      String,
    pub system_prompt:   Option<String>,
    pub history:         Option<Vec<HistoryMsg>>,
    pub allow_write:     Option<bool>,
    pub allow_terminal:  Option<bool>,
    pub max_tool_calls:  Option<u32>,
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
    app:   AppHandle,
    state: State<'_, AppState>,
    input: AgentLoopInput,
) -> Result<(), String> {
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
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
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
            "You are an expert software engineer with full read access to the workspace at '{ws}'. \
             Use your tools to read files, search code, and investigate before answering. \
             Always ground your answers in actual file contents — do not guess. \
             Be concise and accurate."
        )
    });

    let mut messages: Vec<serde_json::Value> = Vec::new();

    // Inject history
    if let Some(hist) = &input.history {
        for h in hist.iter().rev().take(10).rev() {
            messages.push(json!({ "role": h.role, "content": h.content }));
        }
    }

    // Initial user message
    messages.push(json!({ "role": "user", "content": input.prompt }));

    // ── Agent loop ─────────────────────────────────────────────────────────
    let mut tool_calls_made: u32 = 0;
    let mut turns_made:      u32 = 0;
    let mut total_input:     u64 = 0;
    let mut total_output:    u64 = 0;
    // File-read deduplication: path → (content, turn_first_read)
    let mut file_cache: std::collections::HashMap<String, (String, u32)> = std::collections::HashMap::new();

    loop {
        if tool_calls_made >= budget {
            let msg = format!(
                "Tool call budget ({budget}) reached. Stopping to prevent runaway execution."
            );
            let _ = app.emit("agent:error", EvError { session_id: sid.clone(), message: msg });
            return Ok(());
        }

        // ── Call the model ────────────────────────────────────────────────
        let resp = if is_anthropic {
            call_anthropic(&client, &base_url, &api_key, &model_name, &sys, &messages, &tools).await
        } else {
            call_openai_compat(&client, &base_url, &api_key, &model_name, &sys, &messages, &tools).await
        };

        let resp_json = match resp {
            Ok(v) => v,
            Err(e) => {
                let _ = app.emit("agent:error", EvError { session_id: sid.clone(), message: e });
                return Ok(());
            }
        };

        // ── Token accounting ─────────────────────────────────────────────
        turns_made += 1;
        let (turn_in, turn_out) = extract_usage(&resp_json, is_anthropic);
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

        // ── Parse response ────────────────────────────────────────────────
        let (text_parts, tool_uses) = if is_anthropic {
            parse_anthropic_response(&resp_json)
        } else {
            parse_openai_response(&resp_json)
        };

        // Emit any inline text first (thinking / preamble)
        if !text_parts.is_empty() {
            let combined = text_parts.join("\n\n");
            let _ = app.emit("agent:text_chunk", EvTextChunk {
                session_id: sid.clone(),
                text: combined,
            });
        }

        // ── If no tool calls → done ───────────────────────────────────────
        if tool_uses.is_empty() {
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
            messages.push(json!({
                "role": "assistant",
                "content": text_parts.join("\n\n"),
                "tool_calls": oai_calls
            }));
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
                    let res = execute_tool(tool_name, tool_input, &ws, allow_write, allow_terminal).await;
                    if let Ok(ref content) = res {
                        file_cache.insert(rel_path, (content.clone(), turns_made));
                    }
                    res
                }
            } else {
                execute_tool(tool_name, tool_input, &ws, allow_write, allow_terminal).await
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
            let content = tool_input["content"].as_str()
                .ok_or_else(|| "write_file: 'content' required".to_string())?;
            let full = resolve_path(workspace_path, rel)?;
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
            let wd_rel = tool_input["working_dir"].as_str().unwrap_or(".");
            let full_wd = resolve_path(workspace_path, wd_rel)?;

            let out = if cfg!(target_os = "windows") {
                std::process::Command::new("cmd")
                    .args(["/C", command])
                    .current_dir(&full_wd)
                    .output()
            } else {
                std::process::Command::new("sh")
                    .args(["-c", command])
                    .current_dir(&full_wd)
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

// ── API call helpers ──────────────────────────────────────────────────────────

async fn call_anthropic(
    client:     &reqwest::Client,
    base_url:   &str,
    api_key:    &str,
    model_name: &str,
    system:     &str,
    messages:   &[serde_json::Value],
    tools:      &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
    let body = json!({
        "model": model_name,
        "max_tokens": 4096,
        "system": system,
        "tools": tools,
        "messages": messages,
        "stream": false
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

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Anthropic response parse error: {e}"))
}

async fn call_openai_compat(
    client:     &reqwest::Client,
    base_url:   &str,
    api_key:    &str,
    model_name: &str,
    system:     &str,
    messages:   &[serde_json::Value],
    tools:      &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let url = openai_chat_url(base_url);

    // Prepend system as a system-role message
    let mut full_messages: Vec<serde_json::Value> = vec![
        json!({ "role": "system", "content": system })
    ];
    full_messages.extend_from_slice(messages);

    let body = json!({
        "model": model_name,
        "messages": full_messages,
        "tools": tools,
        "tool_choice": "auto",
        "stream": false,
        "max_tokens": 4096
    });

    let mut req = client.post(&url).header("content-type", "application/json");
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }
    let resp = req.json(&body)
        .send()
        .await
        .map_err(|e| format!("API request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("API HTTP {status}: {body_text}"));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("API response parse error: {e}"))
}

// ── Response parsing ──────────────────────────────────────────────────────────

/// Extract (input_tokens, output_tokens) from either provider's response JSON.
/// Returns (0, 0) gracefully if the field is absent.
fn extract_usage(resp: &serde_json::Value, is_anthropic: bool) -> (u64, u64) {
    if is_anthropic {
        // {"usage": {"input_tokens": N, "output_tokens": N}}
        let i = resp["usage"]["input_tokens"].as_u64().unwrap_or(0);
        let o = resp["usage"]["output_tokens"].as_u64().unwrap_or(0);
        (i, o)
    } else {
        // {"usage": {"prompt_tokens": N, "completion_tokens": N}}
        let i = resp["usage"]["prompt_tokens"].as_u64().unwrap_or(0);
        let o = resp["usage"]["completion_tokens"].as_u64().unwrap_or(0);
        (i, o)
    }
}

/// Returns (text_parts, tool_uses) from an Anthropic /v1/messages response.
/// tool_uses: Vec<(call_id, tool_name, tool_input)>
fn parse_anthropic_response(
    resp: &serde_json::Value,
) -> (Vec<String>, Vec<(String, String, serde_json::Value)>) {
    let mut texts: Vec<String> = Vec::new();
    let mut tools: Vec<(String, String, serde_json::Value)> = Vec::new();

    if let Some(content) = resp["content"].as_array() {
        for block in content {
            match block["type"].as_str() {
                Some("text") => {
                    if let Some(t) = block["text"].as_str() {
                        if !t.trim().is_empty() {
                            texts.push(t.to_string());
                        }
                    }
                }
                Some("tool_use") => {
                    let id   = block["id"].as_str().unwrap_or("").to_string();
                    let name = block["name"].as_str().unwrap_or("").to_string();
                    let inp  = block["input"].clone();
                    if !name.is_empty() {
                        tools.push((id, name, inp));
                    }
                }
                _ => {}
            }
        }
    }
    (texts, tools)
}

/// Returns (text_parts, tool_uses) from an OpenAI /v1/chat/completions response.
fn parse_openai_response(
    resp: &serde_json::Value,
) -> (Vec<String>, Vec<(String, String, serde_json::Value)>) {
    let mut texts: Vec<String> = Vec::new();
    let mut tools: Vec<(String, String, serde_json::Value)> = Vec::new();

    let message = &resp["choices"][0]["message"];

    if let Some(t) = message["content"].as_str() {
        if !t.trim().is_empty() {
            texts.push(t.to_string());
        }
    }

    if let Some(calls) = message["tool_calls"].as_array() {
        for call in calls {
            let id   = call["id"].as_str().unwrap_or("").to_string();
            let name = call["function"]["name"].as_str().unwrap_or("").to_string();
            let args = call["function"]["arguments"].as_str().unwrap_or("{}");
            let inp: serde_json::Value = serde_json::from_str(args).unwrap_or(json!({}));
            if !name.is_empty() {
                tools.push((id, name, inp));
            }
        }
    }
    (texts, tools)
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
