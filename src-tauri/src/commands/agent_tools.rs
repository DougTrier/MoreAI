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
//!   media_capability_status()             report IDE media generation limits
//!   verify_image_file(path)                inspect image metadata and preview readiness
//!
//! TOOLS (opt-in via allow_write / allow_terminal):
//!   write_file(path, content)              create or overwrite a file
//!   rename_file(from_path, new_name)       rename a workspace file/folder
//!   move_file(from_path, to_path)          move a workspace file/folder
//!   copy_file(from_path, to_path)          copy a workspace file
//!   delete_file(path)                      delete a workspace file/folder
//!   create_folder(path)                    create a workspace folder
//!   delete_folder(path)                    delete a workspace folder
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

use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use walkdir::WalkDir;

use crate::agent_memory;
use crate::commands::ai_webview;
use crate::commands::audit_chain::{append_internal, AppendEntryInput};
use crate::key_store::retrieve_key;
use crate::AppState;

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_FILE_READ: usize = 50_000; // 50 KB per read_file call
const MAX_GREP_RESULTS: usize = 50; // grep result ceiling
const MAX_CMD_OUTPUT: usize = 50_000; // 50 KB terminal output cap
const MAX_GREP_LINE_LEN: usize = 300; // truncate long matched lines
const RESULT_PREVIEW: usize = 2_000; // chars sent in tool_result event
const DEFAULT_MAX_TURNS: u32 = 500; // default budget per loop run
const HARD_MAX_TURNS: u32 = 5_000; // absolute ceiling — prevents infinite loops
const MAX_DIFF_OUTPUT: usize = 30_000; // 30 KB cap for git diff output
const MAX_DIAG_OUTPUT: usize = 20_000; // 20 KB cap for compiler diagnostics
const MAX_HTML_VERIFY_BYTES: u64 = 2_000_000; // 2 MB cap for static render verification
const MAX_IMAGE_VERIFY_BYTES: u64 = 50_000_000; // 50 MB cap for image metadata verification
const MAX_SVG_VERIFY_BYTES: u64 = 5_000_000; // 5 MB cap for SVG text inspection
const IDE_PREVIEW_BLOCKED_PORTS: &[u16] = &[
    1420, 7861, 7862, 7864, 7865, 7866, 7867, 7868, 7869, 7873, 7874, 7875, 7877, 11434, 11435,
];
const DIAG_TIMEOUT_SECS: u64 = 90; // max seconds for cargo check / tsc
const MAX_AGENT_NOTES: usize = 50; // max session notes via agent_note
const DEFAULT_GOVERNANCE_READ_FILE: &str = "governance/README.md";
const GOVERNANCE_READ_ALLOWLIST: &[&str] =
    &["governance", "docs/governance", ".more_ai/governance"];

const CORE_CODING_TOOLS: &[&str] = &[
    "list_dir",
    "read_file",
    "write_file",
    "grep",
    "search_index",
    "outline_file",
    "get_diagnostics",
    "media_capability_status",
    "verify_html_render",
    "verify_image_file",
    "verify_viewport_screenshot",
    "rename_file",
    "move_file",
    "copy_file",
    "delete_file",
    "create_folder",
    "delete_folder",
    "run_command",
    "webview_navigate",
    "webview_get_content",
    "webview_get_url",
];

struct BoundedPipeOutput {
    bytes: Vec<u8>,
    truncated: bool,
}

async fn drain_pipe_bounded<R>(mut reader: R) -> std::io::Result<BoundedPipeOutput>
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::io::AsyncReadExt;

    let mut bytes = Vec::new();
    let mut truncated = false;
    let mut chunk = [0_u8; 8_192];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        let remaining = MAX_CMD_OUTPUT.saturating_sub(bytes.len());
        let retained = remaining.min(read);
        bytes.extend_from_slice(&chunk[..retained]);
        truncated |= retained < read;
    }
    Ok(BoundedPipeOutput { bytes, truncated })
}

async fn collect_pipe_output(
    handle: tokio::task::JoinHandle<std::io::Result<BoundedPipeOutput>>,
    stream_name: &str,
) -> Result<BoundedPipeOutput, String> {
    handle
        .await
        .map_err(|e| format!("Failed to join governed command {stream_name} reader: {e}"))?
        .map_err(|e| format!("Failed to read governed command {stream_name}: {e}"))
}

#[cfg(target_os = "windows")]
async fn terminate_agent_process_tree(pid: u32) {
    let pid = pid.to_string();
    let mut taskkill_cmd = tokio::process::Command::new("taskkill");
    crate::commands::process_utils::hide_window_tokio(&mut taskkill_cmd);
    taskkill_cmd.args(["/PID", &pid, "/T", "/F"]);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), taskkill_cmd.output()).await;
}

#[cfg(not(target_os = "windows"))]
async fn terminate_agent_process_tree(pid: u32) {
    let pid = pid.to_string();
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::process::Command::new("pkill")
            .args(["-TERM", "-P", &pid])
            .output(),
    )
    .await;
}

async fn wait_for_agent_cancel(cancel_flag: Arc<AtomicBool>) {
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

fn format_governed_command_output(stdout: BoundedPipeOutput, stderr: BoundedPipeOutput) -> String {
    let mut result = String::from_utf8_lossy(&stdout.bytes).into_owned();
    if !stderr.bytes.is_empty() {
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str("[stderr]\n");
        result.push_str(&String::from_utf8_lossy(&stderr.bytes));
    }
    if result.is_empty() {
        result = "(no output)".to_string();
    }

    let truncated = stdout.truncated || stderr.truncated || result.len() > MAX_CMD_OUTPUT;
    if result.len() > MAX_CMD_OUTPUT {
        result = crate::text_utils::truncate_bytes_owned(&result, MAX_CMD_OUTPUT);
    }
    if truncated {
        result.push_str(&format!("…[truncated at {MAX_CMD_OUTPUT} bytes]"));
    }
    result
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GovernedCommandShellMode {
    Auto,
    Cmd,
    PowerShell,
    Sh,
    Direct,
}

impl GovernedCommandShellMode {
    fn parse(raw: Option<&str>) -> Result<Self, String> {
        let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(Self::Auto);
        };
        match raw.to_ascii_lowercase().as_str() {
            "auto" | "shell" => Ok(Self::Auto),
            "cmd" | "cmd.exe" => Ok(Self::Cmd),
            "powershell" | "powershell.exe" | "pwsh" => Ok(Self::PowerShell),
            "sh" | "bash" => Ok(Self::Sh),
            "direct" | "exec" | "executable" => Ok(Self::Direct),
            _ => Err(format!(
                "run_command: unknown shell mode '{raw}'. Use auto, direct, powershell, cmd, or sh."
            )),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Auto => {
                if cfg!(target_os = "windows") {
                    "cmd"
                } else {
                    "sh"
                }
            }
            Self::Cmd => "cmd",
            Self::PowerShell => "powershell",
            Self::Sh => "sh",
            Self::Direct => "direct",
        }
    }
}

#[derive(Debug, Serialize)]
struct GovernedCommandRunResult {
    command: String,
    working_dir: String,
    shell_mode: String,
    stdout: String,
    stderr: String,
    combined_output: String,
    exit_code: Option<i32>,
    status: String,
    duration_ms: u128,
    truncated: bool,
    timed_out: bool,
    cancelled: bool,
    refused_by_policy: bool,
}

impl GovernedCommandRunResult {
    fn succeeded(&self) -> bool {
        self.status == "ok" && self.exit_code == Some(0)
    }

    fn to_tool_output(&self) -> String {
        serde_json::to_string_pretty(self)
            .unwrap_or_else(|_| format!("run_command {} after {}ms", self.status, self.duration_ms))
    }
}

fn decode_bounded_command_output(
    stdout: BoundedPipeOutput,
    stderr: BoundedPipeOutput,
) -> (String, String, String, bool) {
    let stdout_text = String::from_utf8_lossy(&stdout.bytes).into_owned();
    let stderr_text = String::from_utf8_lossy(&stderr.bytes).into_owned();
    let truncated = stdout.truncated || stderr.truncated;
    let combined = format_governed_command_output(stdout, stderr);
    (stdout_text, stderr_text, combined, truncated)
}

fn command_uses_shell_control(command: &str) -> bool {
    ["&&", "||", "|", ";", ">", "<"]
        .iter()
        .any(|op| command.contains(op))
}

fn shell_control_refusal(command: &str, working_dir: &std::path::Path) -> GovernedCommandRunResult {
    GovernedCommandRunResult {
        command: command.to_string(),
        working_dir: working_dir.display().to_string(),
        shell_mode: "auto".to_string(),
        stdout: String::new(),
        stderr: "run_command refused before execution: shell control operators require an explicit shell mode.".to_string(),
        combined_output: "run_command refused before execution: this command uses shell control operators such as &&, ||, |, ;, >, or <. Split it into one tool call per command, or set shell to 'powershell', 'cmd', or 'sh' when a shell pipeline is intentional.".to_string(),
        exit_code: None,
        status: "refused".to_string(),
        duration_ms: 0,
        truncated: false,
        timed_out: false,
        cancelled: false,
        refused_by_policy: true,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DirectCommandParts {
    executable: String,
    args: Vec<String>,
}

fn quote_command_arg_for_display(arg: &str) -> String {
    if arg.is_empty()
        || arg
            .chars()
            .any(|ch| ch.is_whitespace() || matches!(ch, '"' | '\''))
    {
        format!("\"{}\"", arg.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        arg.to_string()
    }
}

fn format_command_for_display(command: &str, args: &[String]) -> String {
    if args.is_empty() {
        command.to_string()
    } else {
        let mut parts = Vec::with_capacity(args.len() + 1);
        parts.push(quote_command_arg_for_display(command));
        parts.extend(args.iter().map(|arg| quote_command_arg_for_display(arg)));
        parts.join(" ")
    }
}

fn parse_direct_command_line(command: &str) -> Result<DirectCommandParts, String> {
    let mut parts: Vec<String> = Vec::new();
    let mut token = String::new();
    let mut token_started = false;
    let mut quote: Option<char> = None;
    let mut chars = command.trim().chars().peekable();

    while let Some(ch) = chars.next() {
        if let Some(active_quote) = quote {
            if ch == active_quote {
                quote = None;
                token_started = true;
                continue;
            }
            if active_quote == '"' && ch == '\\' {
                if let Some(next) = chars.peek().copied() {
                    if matches!(next, '"' | '\\') {
                        token.push(next);
                        chars.next();
                        token_started = true;
                        continue;
                    }
                }
            }
            token.push(ch);
            token_started = true;
            continue;
        }

        if ch.is_whitespace() {
            if token_started {
                parts.push(std::mem::take(&mut token));
                token_started = false;
            }
        } else if matches!(ch, '"' | '\'') {
            quote = Some(ch);
            token_started = true;
        } else {
            token.push(ch);
            token_started = true;
        }
    }

    if let Some(active_quote) = quote {
        return Err(format!(
            "run_command direct mode has an unterminated {active_quote} quoted argument."
        ));
    }

    if token_started {
        parts.push(token);
    }
    if parts.is_empty() {
        return Err("run_command direct mode requires an executable.".to_string());
    }

    let executable = parts.remove(0);
    Ok(DirectCommandParts {
        executable,
        args: parts,
    })
}

fn direct_command_parts(command: &str, args: &[String]) -> Result<DirectCommandParts, String> {
    let executable = command.trim();
    if executable.is_empty() {
        return Err(
            "run_command direct mode requires command to be the executable path or name."
                .to_string(),
        );
    }
    if args.is_empty() && executable.chars().any(char::is_whitespace) {
        parse_direct_command_line(executable)
    } else {
        Ok(DirectCommandParts {
            executable: executable.to_string(),
            args: args.to_vec(),
        })
    }
}

fn is_git_executable_name(executable: &str) -> bool {
    let file_name = std::path::Path::new(executable)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(executable)
        .to_ascii_lowercase();
    file_name == "git" || file_name == "git.exe"
}

fn resolve_run_command_executable(executable: &str) -> String {
    if is_git_executable_name(executable) {
        resolve_git_executable()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|| executable.to_string())
    } else {
        executable.to_string()
    }
}

fn auto_direct_git_parts(command: &str) -> Result<Option<DirectCommandParts>, String> {
    let trimmed = command.trim();
    let first = trimmed
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches('"')
        .trim_matches('\'');
    if !is_git_executable_name(first) {
        return Ok(None);
    }
    let parsed = parse_direct_command_line(trimmed)?;
    if is_git_executable_name(&parsed.executable) {
        Ok(Some(parsed))
    } else {
        Ok(None)
    }
}

fn build_direct_command_process(
    parts: DirectCommandParts,
) -> Result<tokio::process::Command, String> {
    if command_uses_shell_control(&parts.executable) {
        return Err("run_command direct mode does not accept shell control operators in the executable. Use shell='powershell', 'cmd', or 'sh' for intentional shell syntax.".to_string());
    }
    let executable = resolve_run_command_executable(&parts.executable);
    let mut command_process = tokio::process::Command::new(executable);
    command_process.args(parts.args);
    Ok(command_process)
}

fn build_governed_command_process(
    mode: GovernedCommandShellMode,
    command: &str,
    args: &[String],
) -> Result<(tokio::process::Command, String), String> {
    let mut process = match mode {
        GovernedCommandShellMode::Auto => {
            if let Some(parts) = auto_direct_git_parts(command)? {
                build_direct_command_process(parts)?
            } else if cfg!(target_os = "windows") {
                let mut command_process = tokio::process::Command::new("cmd");
                command_process.args(["/C", command]);
                command_process
            } else {
                let mut command_process = tokio::process::Command::new("sh");
                command_process.args(["-c", command]);
                command_process
            }
        }
        GovernedCommandShellMode::Cmd => {
            let mut command_process = tokio::process::Command::new("cmd");
            command_process.args(["/C", command]);
            command_process
        }
        GovernedCommandShellMode::PowerShell => {
            let executable = if cfg!(target_os = "windows") {
                "powershell"
            } else {
                "pwsh"
            };
            let mut command_process = tokio::process::Command::new(executable);
            if cfg!(target_os = "windows") {
                // Use -EncodedCommand (UTF-16LE base64) to avoid shell quoting issues
                // with node -e, python -c, nested quotes, and paths with spaces.
                let utf16: Vec<u8> = command
                    .encode_utf16()
                    .flat_map(|c| c.to_le_bytes())
                    .collect();
                use base64::Engine as _;
                let encoded = base64::engine::general_purpose::STANDARD.encode(&utf16);
                command_process.args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-NonInteractive",
                    "-EncodedCommand",
                    &encoded,
                ]);
            } else {
                command_process.args(["-NoProfile", "-Command", command]);
            }
            command_process
        }
        GovernedCommandShellMode::Sh => {
            let mut command_process = tokio::process::Command::new("sh");
            command_process.args(["-c", command]);
            command_process
        }
        GovernedCommandShellMode::Direct => {
            if command_uses_shell_control(command) {
                return Err("run_command direct mode does not accept shell control operators in the executable. Use shell='powershell', 'cmd', or 'sh' for intentional shell syntax.".to_string());
            }
            build_direct_command_process(direct_command_parts(command, args)?)?
        }
    };
    crate::commands::process_utils::hide_window_tokio(&mut process);
    let label =
        if mode == GovernedCommandShellMode::Auto && auto_direct_git_parts(command)?.is_some() {
            "direct"
        } else {
            mode.label()
        };
    Ok((process, label.to_string()))
}

#[derive(Clone)]
struct GovernedCommandProgress {
    app: AppHandle,
    session_id: String,
    command_preview: String,
    timeout_secs: u64,
}

fn emit_governed_command_progress(progress: &GovernedCommandProgress, elapsed_secs: u64) {
    let _ = progress.app.emit(
        "agent:thinking",
        json!({
            "session_id": progress.session_id,
            "message": format!(
                "Running command for {elapsed_secs}s/{timeout}s: {command}",
                timeout = progress.timeout_secs,
                command = progress.command_preview
            )
        }),
    );
}

fn start_governed_command_heartbeat(
    progress: Option<GovernedCommandProgress>,
) -> Option<(
    tokio::sync::oneshot::Sender<()>,
    tokio::task::JoinHandle<()>,
)> {
    let progress = progress?;
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let handle = tokio::spawn(async move {
        let mut elapsed_secs = 0u64;
        emit_governed_command_progress(&progress, elapsed_secs);
        loop {
            tokio::select! {
                _ = &mut stop_rx => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {
                    elapsed_secs = elapsed_secs.saturating_add(5);
                    emit_governed_command_progress(&progress, elapsed_secs);
                }
            }
        }
    });
    Some((stop_tx, handle))
}

async fn stop_governed_command_heartbeat(
    heartbeat: &mut Option<(
        tokio::sync::oneshot::Sender<()>,
        tokio::task::JoinHandle<()>,
    )>,
) {
    if let Some((stop_tx, handle)) = heartbeat.take() {
        let _ = stop_tx.send(());
        let _ = handle.await;
    }
}

async fn run_governed_command(
    command: &str,
    shell_mode: GovernedCommandShellMode,
    args: &[String],
    working_dir: &std::path::Path,
    max_duration: std::time::Duration,
    cancel_flag: Arc<AtomicBool>,
    progress: Option<GovernedCommandProgress>,
) -> Result<GovernedCommandRunResult, String> {
    let display_command = format_command_for_display(command, args);
    if shell_mode == GovernedCommandShellMode::Auto && command_uses_shell_control(command) {
        return Ok(shell_control_refusal(command, working_dir));
    }
    let started_at = std::time::Instant::now();
    let (mut process, shell_mode_label) =
        build_governed_command_process(shell_mode, command, args)?;
    let mut child = process
        .current_dir(working_dir)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Cannot spawn command: {e}"))?;
    let pid = child.id();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Governed command stdout pipe was unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Governed command stderr pipe was unavailable".to_string())?;
    let stdout_reader = tokio::spawn(drain_pipe_bounded(stdout));
    let stderr_reader = tokio::spawn(drain_pipe_bounded(stderr));
    let mut heartbeat = start_governed_command_heartbeat(progress);

    enum Completion {
        Exited(std::io::Result<std::process::ExitStatus>),
        TimedOut,
        Cancelled,
    }

    let completion = tokio::select! {
        status = tokio::time::timeout(max_duration, child.wait()) => {
            match status {
                Ok(status) => Completion::Exited(status),
                Err(_) => Completion::TimedOut,
            }
        }
        _ = wait_for_agent_cancel(cancel_flag) => Completion::Cancelled,
    };

    match completion {
        Completion::Exited(Ok(status)) => {
            stop_governed_command_heartbeat(&mut heartbeat).await;
            let stdout = collect_pipe_output(stdout_reader, "stdout").await?;
            let stderr = collect_pipe_output(stderr_reader, "stderr").await?;
            let (stdout, stderr, combined_output, truncated) =
                decode_bounded_command_output(stdout, stderr);
            let exit_code = status.code();
            Ok(GovernedCommandRunResult {
                command: display_command,
                working_dir: working_dir.display().to_string(),
                shell_mode: shell_mode_label,
                stdout,
                stderr,
                combined_output,
                exit_code,
                status: if status.success() {
                    "ok".to_string()
                } else {
                    "exit_error".to_string()
                },
                duration_ms: started_at.elapsed().as_millis(),
                truncated,
                timed_out: false,
                cancelled: false,
                refused_by_policy: false,
            })
        }
        Completion::Exited(Err(error)) => {
            stop_governed_command_heartbeat(&mut heartbeat).await;
            Err(format!("run_command error: {error}"))
        }
        Completion::TimedOut => {
            stop_governed_command_heartbeat(&mut heartbeat).await;
            if let Some(pid) = pid {
                terminate_agent_process_tree(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            let stdout = collect_pipe_output(stdout_reader, "stdout")
                .await
                .unwrap_or(BoundedPipeOutput {
                    bytes: Vec::new(),
                    truncated: false,
                });
            let stderr = collect_pipe_output(stderr_reader, "stderr")
                .await
                .unwrap_or(BoundedPipeOutput {
                    bytes: Vec::new(),
                    truncated: false,
                });
            let (stdout, stderr, mut combined_output, truncated) =
                decode_bounded_command_output(stdout, stderr);
            let timeout_message =
                format!("run_command timed out after {}s.", max_duration.as_secs());
            if combined_output == "(no output)" {
                combined_output = timeout_message.clone();
            } else {
                combined_output = format!("{timeout_message}\n{combined_output}");
            }
            Ok(GovernedCommandRunResult {
                command: display_command,
                working_dir: working_dir.display().to_string(),
                shell_mode: shell_mode_label,
                stdout,
                stderr,
                combined_output,
                exit_code: None,
                status: "timeout".to_string(),
                duration_ms: started_at.elapsed().as_millis(),
                truncated,
                timed_out: true,
                cancelled: false,
                refused_by_policy: false,
            })
        }
        Completion::Cancelled => {
            stop_governed_command_heartbeat(&mut heartbeat).await;
            if let Some(pid) = pid {
                terminate_agent_process_tree(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = collect_pipe_output(stdout_reader, "stdout").await;
            let _ = collect_pipe_output(stderr_reader, "stderr").await;
            Err("__CANCELLED__".to_string())
        }
    }
}

/// Tools that are safe to run in parallel — pure reads with no shared-state mutation.
/// These never touch `agent_notes`, `file_cache`, or the filesystem writes.
const PARALLEL_SAFE_TOOLS: &[&str] = &[
    "outline_file",
    "grep",
    "git_status",
    "git_diff",
    "get_diagnostics",
    "media_capability_status",
    "verify_html_render",
    "verify_image_file",
    "list_dir",
    "search_index", // C1-3: reads workspace_index.json — pure read, no shared state
];

// Context management — prevents token explosion on long audit runs
/// If total serialized message chars exceed this, prune old tool results.
/// ~200 K chars ≈ ~50 K tokens — well inside every major provider's window.
const MAX_CONTEXT_CHARS: usize = 200_000;
/// After pruning, old tool results are replaced with this many chars of preview.
const PRUNED_RESULT_KEEP: usize = 500;
/// Never prune the most-recent N messages (keep fresh context intact).
const KEEP_RECENT_MSGS: usize = 10;
/// Persist long-running agent state often enough that full audits can resume
/// without losing a large chunk of investigation after a crash or manual stop.
const CHECKPOINT_EVERY_TURNS: u32 = 5;
/// For audit/review sessions, remind the agent to checkpoint findings every N
/// distinct source files instead of forcing it to stop mid-audit.
const AUDIT_FILE_READ_CHECKPOINT: usize = 20;

const GREP_SKIP: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    "dist",
    "__pycache__",
    ".next",
    "build",
    "_archive",
    "archive",
    ".cache",
    "vendor",
    "venv",
    ".venv",
    "test-results",
    "playwright-report",
    "screenshots",
    "gen",
    "dist-tauri",
];

// C1-1: Workspace index — file extensions to outline + cache
const INDEXABLE_EXTS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "py", "go", "toml", "json", "md", "css", "html", "yaml", "yml",
    "sql",
];
const MAX_INDEX_FILE_BYTES: u64 = 1_000_000; // skip files > 1 MB

#[derive(Serialize, Deserialize)]
struct WorkspaceIndexEntry {
    mtime: u64,
    outline: String,
    size: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct WorkspaceIndex {
    entries: std::collections::HashMap<String, WorkspaceIndexEntry>,
}

// CAT-10-004 / CAT-12-001: Cache the parsed workspace index to avoid 23 MB re-read on
// every search_index call. Cache is keyed by (path, file_size) — invalidated when
// index_workspace rewrites the file.
static INDEX_CACHE: Mutex<Option<(String, u64, WorkspaceIndex)>> = Mutex::new(None);

/// Load the workspace index from cache if the file on disk has the same size as
/// the cached version; otherwise parse from disk and update the cache.
fn load_index_cached(
    index_path: &std::path::Path,
) -> Result<std::sync::MutexGuard<'static, Option<(String, u64, WorkspaceIndex)>>, String> {
    // We return the guard so the caller holds the data; it is released when the
    // guard is dropped at end of the calling scope.  This avoids cloning 23 MB.
    let path_str = index_path.to_string_lossy().to_string();
    let disk_size = std::fs::metadata(index_path).map(|m| m.len()).unwrap_or(0);

    let mut guard = INDEX_CACHE
        .lock()
        .map_err(|_| "index cache lock poisoned".to_string())?;
    let stale = guard
        .as_ref()
        .map_or(true, |(p, sz, _)| p != &path_str || *sz != disk_size);
    if stale {
        let raw = std::fs::read_to_string(index_path).map_err(|_| {
            "Workspace index not found. The IDE will build it automatically on the next open, \
             or you can call index_workspace manually."
                .to_string()
        })?;
        let parsed: WorkspaceIndex =
            serde_json::from_str(&raw).map_err(|e| format!("Index parse error: {e}"))?;
        *guard = Some((path_str, disk_size, parsed));
    }
    Ok(guard)
}

#[derive(Serialize)]
pub struct IndexWorkspaceResult {
    pub total: u32,
    pub indexed: u32,
    pub skipped: u32,
}

/// Paths the agent is never allowed to write — secrets, databases, governance files.
/// Checked case-insensitively against the relative path (forward-slashes).
// GCAT-8: Expanded write denylist — includes secrets, CI/CD, Tauri config, package credentials
const WRITE_DENYLIST: &[&str] = &[
    // Environment / secrets
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    ".env.staging",
    ".npmrc",
    ".yarnrc",
    ".yarnrc.yml",
    ".pypirc",
    ".netrc",
    // Package manager credentials
    ".cargo/credentials",
    ".cargo/credentials.toml",
    // SSH / cloud credentials
    ".ssh/",
    ".aws/credentials",
    ".azure/",
    ".gcloud/",
    // Governance and audit
    "governance/hashes.json",
    "governance/determinism.md",
    "governance/",
    // Databases
    "keys.db",
    "more_ai.db",
    "model_scores.db",
    "provenance.db",
    "memory.db",
    // Tauri security config — changes here affect app sandbox
    "src-tauri/capabilities/",
    "src-tauri/tauri.conf.json",
    // CI/CD pipelines — changes here could inject malicious build steps
    ".github/",
    ".gitlab-ci.yml",
    ".circleci/",
];

fn normalize_guard_path(rel: &str) -> String {
    rel.trim()
        .trim_start_matches("./")
        .replace('\\', "/")
        .to_lowercase()
}

fn protected_write_match(rel: &str) -> Option<&'static str> {
    let rel_lower = normalize_guard_path(rel);
    for denied in WRITE_DENYLIST {
        let denied_lower = denied.to_lowercase();
        if denied_lower.ends_with('/') {
            let denied_no_slash = denied_lower.trim_end_matches('/');
            if rel_lower == denied_no_slash
                || rel_lower.starts_with(&denied_lower)
                || rel_lower.contains(&format!("/{denied_lower}"))
            {
                return Some(*denied);
            }
        } else if rel_lower == denied_lower || rel_lower.ends_with(&format!("/{denied_lower}")) {
            return Some(*denied);
        }
    }
    None
}

fn check_agent_write_path(tool_name: &str, rel: &str) -> Result<(), String> {
    if let Some(denied) = protected_write_match(rel) {
        return Err(format!(
            "{tool_name} blocked by governance policy: '{rel}' matches protected path '{denied}'. \
             More AI blocks secrets, key databases, profile databases, governance files, and app security settings. \
             Normal project manifests such as package.json, Cargo.toml, pyproject.toml, requirements.txt, and .gitignore are allowed."
        ));
    }
    Ok(())
}

async fn append_agent_file_lifecycle_event(
    pool: &sqlx::SqlitePool,
    session_id: &str,
    action: &str,
    payload_ref: &str,
    details: String,
) {
    let gov_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
    if let Err(e) = append_internal(
        pool,
        AppendEntryInput {
            session_id: session_id.to_string(),
            entry_type: format!("agent_{action}"),
            payload: details,
            payload_ref: payload_ref.to_string(),
            payload_preview: None,
            actor: "ide-agent".to_string(),
            governance_hash: gov_hash,
        },
    )
    .await
    {
        tracing::warn!(target: "agent_tools", "file lifecycle audit failed: {e}");
    }
}

// ── Per-session message injection queue ──────────────────────────────────────

// ── C2: Live workspace context store (COE ambient awareness) ─────────────────

/// Snapshot of what the human is currently focused on in the IDE.
/// Updated by the frontend via `update_workspace_context` whenever `activeFile`
/// or other ambient state changes. The agent loop reads this on every turn when
/// COE is active to inject current human focus into the effective system prompt.
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct WorkspaceContextSnapshot {
    pub active_file: Option<String>,
    pub active_line: Option<u32>,
    pub webview2_url: Option<String>,
    pub updated_at: String,
}

/// Managed state: per-session ambient workspace context.
pub struct WorkspaceContextStore {
    pub contexts:
        Arc<tokio::sync::Mutex<std::collections::HashMap<String, WorkspaceContextSnapshot>>>,
}

impl WorkspaceContextStore {
    pub fn new() -> Self {
        WorkspaceContextStore {
            contexts: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

/// Called by the frontend whenever the active file, cursor position, or WebView2
/// URL changes — keeps the agent's situational awareness current.
#[tauri::command]
pub async fn update_workspace_context(
    ctx_store: tauri::State<'_, WorkspaceContextStore>,
    session_id: String,
    active_file: Option<String>,
    active_line: Option<u32>,
    webview2_url: Option<String>,
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut map = ctx_store.contexts.lock().await;
    map.insert(
        session_id,
        WorkspaceContextSnapshot {
            active_file,
            active_line,
            webview2_url,
            updated_at: now,
        },
    );
    Ok(())
}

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

// ── J1: Session Tool Registry ─────────────────────────────────────────────────

/// A tool the agent defined during the current session.
/// Executes as a shell command when called.
#[derive(Clone, Serialize, Deserialize)]
pub struct SessionToolDef {
    pub name: String,
    pub description: String,
    pub script: String, // shell command; may reference tool arguments via {{arg}}
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub approved_at: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub author_model: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub tests: Vec<String>,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub changelog: String,
    #[serde(default)]
    pub trust_label: String,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SessionToolSummary {
    pub session_id: String,
    pub name: String,
    pub description: String,
    pub script: String,
    pub source: String,
    pub approved_at: String,
    pub version: String,
    pub author_model: String,
    pub permissions: Vec<String>,
    pub tests: Vec<String>,
    pub hash: String,
    pub changelog: String,
    pub trust_label: String,
    pub enabled: bool,
}

fn now_unix_string() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string()
}

fn session_tool_summary(session_id: &str, tool: SessionToolDef) -> SessionToolSummary {
    let hash = if tool.hash.trim().is_empty() {
        session_tool_hash(&tool.name, &tool.description, &tool.script)
    } else {
        tool.hash
    };
    let trust_label = if tool.trust_label.trim().is_empty() {
        if tool.source.to_ascii_lowercase().contains("import") {
            "imported unsigned".to_string()
        } else if tool.source.to_ascii_lowercase().contains("workspace") {
            "local workspace".to_string()
        } else {
            "session local".to_string()
        }
    } else {
        tool.trust_label
    };
    let version = if tool.version.trim().is_empty() {
        "0.1.0".to_string()
    } else {
        tool.version
    };
    let enabled = tool.enabled || !tool.approved_at.trim().is_empty();
    SessionToolSummary {
        session_id: session_id.to_string(),
        name: tool.name,
        description: tool.description,
        script: tool.script,
        source: tool.source,
        approved_at: tool.approved_at,
        version,
        author_model: tool.author_model,
        permissions: tool.permissions,
        tests: tool.tests,
        hash,
        changelog: tool.changelog,
        trust_label,
        enabled,
    }
}

fn session_tool_hash(name: &str, description: &str, script: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    name.hash(&mut hasher);
    description.hash(&mut hasher);
    script.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Managed state for J1 dynamic tool authoring.
/// `tools`   — per-session tool registry (session_id → Vec<SessionToolDef>)
/// `pending` — oneshot approval channels (key = "session_id:request_id")
pub struct SessionToolState {
    pub tools:
        std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, Vec<SessionToolDef>>>>,
    pub pending: std::sync::Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    >,
}

impl SessionToolState {
    pub fn new() -> Self {
        SessionToolState {
            tools: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
            pending: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

fn validate_session_tool_name(name: &str) -> Result<(), String> {
    if !name.chars().all(|c| c.is_alphanumeric() || c == '_') || name.is_empty() {
        return Err(
            "Session tool name must contain only alphanumeric characters and underscores"
                .to_string(),
        );
    }
    Ok(())
}

fn workspace_tool_file(
    workspace_path: &str,
    tool_name: &str,
) -> Result<std::path::PathBuf, String> {
    validate_session_tool_name(tool_name)?;
    // Durable agent-authored tools live at .more_ai/tools/{tool_name}.tool.json.
    // Contract marker: .more_ai/tools/{tool_name}.tool.json
    resolve_path(
        workspace_path,
        &format!(".more_ai/tools/{tool_name}.tool.json"),
    )
}

async fn load_workspace_tools_into_session(
    tool_state: &SessionToolState,
    workspace_path: &str,
    session_id: &str,
) -> Result<Vec<SessionToolSummary>, String> {
    let tools_dir = resolve_path(workspace_path, ".more_ai/tools")?;
    if !tools_dir.exists() {
        return Ok(Vec::new());
    }

    let mut imported = Vec::new();
    for entry in std::fs::read_dir(&tools_dir)
        .map_err(|e| format!("Cannot read workspace tools directory: {e}"))?
    {
        let entry = entry.map_err(|e| format!("Cannot read workspace tool entry: {e}"))?;
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Cannot read workspace tool '{}': {e}", path.display()))?;
        let mut tool: SessionToolDef = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid workspace tool '{}': {e}", path.display()))?;
        validate_session_tool_name(&tool.name)?;
        if tool.source.is_empty() {
            tool.source = "workspace".to_string();
        }
        if tool.approved_at.is_empty() {
            tool.approved_at = now_unix_string();
        }
        if tool.version.is_empty() {
            tool.version = "0.1.0".to_string();
        }
        if tool.permissions.is_empty() {
            tool.permissions = vec!["workspace".to_string()];
        }
        if tool.hash.is_empty() {
            tool.hash = session_tool_hash(&tool.name, &tool.description, &tool.script);
        }
        if tool.trust_label.is_empty() {
            tool.trust_label = "imported unsigned".to_string();
        }
        tool.enabled = true;
        imported.push(tool);
    }

    let mut tools = tool_state.tools.lock().await;
    let session_tools = tools.entry(session_id.to_string()).or_default();
    for tool in imported {
        session_tools.retain(|existing| existing.name != tool.name);
        session_tools.push(tool);
    }
    Ok(session_tools
        .iter()
        .cloned()
        .map(|tool| session_tool_summary(session_id, tool))
        .collect())
}

fn load_open_project_root_snapshot(workspace_path: &str) -> String {
    let root = std::path::Path::new(workspace_path);
    let mut rows = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        let mut items: Vec<_> = entries.filter_map(|e| e.ok()).collect();
        items.sort_by_key(|entry| {
            let is_file = entry.file_type().map(|t| !t.is_dir()).unwrap_or(true);
            (is_file, entry.file_name().to_string_lossy().to_lowercase())
        });
        for entry in items.into_iter().take(40) {
            let name = entry.file_name().to_string_lossy().to_string();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            rows.push(if is_dir { format!("{name}/") } else { name });
        }
    }

    let listing = if rows.is_empty() {
        "(empty or unavailable)".to_string()
    } else {
        rows.join(", ")
    };
    format!("Open Project Root (IDE Explorer): {workspace_path}\nTop-level children: {listing}")
}

#[tauri::command]
pub async fn list_session_tools(
    tool_state: State<'_, SessionToolState>,
    session_id: String,
) -> Result<Vec<SessionToolSummary>, String> {
    let tools = tool_state.tools.lock().await;
    Ok(tools
        .get(&session_id)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|tool| session_tool_summary(&session_id, tool))
        .collect())
}

#[tauri::command]
pub async fn revoke_session_tool(
    tool_state: State<'_, SessionToolState>,
    session_id: String,
    name: String,
) -> Result<(), String> {
    validate_session_tool_name(&name)?;
    let mut tools = tool_state.tools.lock().await;
    if let Some(session_tools) = tools.get_mut(&session_id) {
        session_tools.retain(|tool| tool.name != name);
    }
    Ok(())
}

#[tauri::command]
pub async fn promote_session_tool(
    workspace_path: String,
    name: String,
    description: String,
    script: String,
) -> Result<String, String> {
    validate_session_tool_name(&name)?;
    let tools_dir = resolve_path(&workspace_path, ".more_ai/tools")?;
    std::fs::create_dir_all(&tools_dir)
        .map_err(|e| format!("Cannot create workspace tools directory: {e}"))?;
    let tool_name = name.clone();
    let target = workspace_tool_file(&workspace_path, &tool_name)?;
    if target.exists() {
        let history_dir = resolve_path(&workspace_path, ".more_ai/tools/history")?;
        std::fs::create_dir_all(&history_dir)
            .map_err(|e| format!("Cannot create workspace tool history: {e}"))?;
        let backup = history_dir.join(format!("{}-{}.tool.json", tool_name, now_unix_string()));
        std::fs::copy(&target, &backup).map_err(|e| {
            format!(
                "Cannot snapshot previous workspace tool '{}': {e}",
                target.display()
            )
        })?;
    }
    let hash = session_tool_hash(&name, &description, &script);
    let payload = SessionToolDef {
        name,
        description,
        script,
        source: "workspace".to_string(),
        approved_at: now_unix_string(),
        version: "0.1.0".to_string(),
        author_model: "".to_string(),
        permissions: vec!["workspace".to_string()],
        tests: Vec::new(),
        hash,
        changelog: "Promoted from IDE session tool.".to_string(),
        trust_label: "local workspace".to_string(),
        enabled: true,
    };
    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Cannot serialize session tool: {e}"))?;
    std::fs::write(&target, json).map_err(|e| format!("Cannot write session tool: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn import_workspace_tool(
    tool_state: State<'_, SessionToolState>,
    workspace_path: String,
    session_id: String,
) -> Result<Vec<SessionToolSummary>, String> {
    load_workspace_tools_into_session(&tool_state, &workspace_path, &session_id).await
}

#[tauri::command]
pub async fn set_session_tool_enabled(
    tool_state: State<'_, SessionToolState>,
    session_id: String,
    name: String,
    enabled: bool,
) -> Result<Vec<SessionToolSummary>, String> {
    validate_session_tool_name(&name)?;
    let mut tools = tool_state.tools.lock().await;
    let session_tools = tools
        .get_mut(&session_id)
        .ok_or_else(|| "No tools are registered for this session".to_string())?;
    let tool = session_tools
        .iter_mut()
        .find(|tool| tool.name == name)
        .ok_or_else(|| format!("Session tool '{name}' was not found"))?;
    if enabled && tool.permissions.is_empty() {
        return Err(format!(
            "Session tool '{name}' cannot be enabled until its manifest declares permissions"
        ));
    }
    tool.enabled = enabled;
    if tool.trust_label.trim().is_empty() {
        tool.trust_label = if enabled {
            "session local".to_string()
        } else {
            "blocked".to_string()
        };
    }
    Ok(session_tools
        .iter()
        .cloned()
        .map(|tool| session_tool_summary(&session_id, tool))
        .collect())
}

#[tauri::command]
pub async fn delete_workspace_tool(
    tool_state: State<'_, SessionToolState>,
    workspace_path: String,
    session_id: String,
    name: String,
) -> Result<Vec<SessionToolSummary>, String> {
    validate_session_tool_name(&name)?;
    let target = workspace_tool_file(&workspace_path, &name)?;
    if target.exists() {
        std::fs::remove_file(&target)
            .map_err(|e| format!("Cannot delete workspace tool '{}': {e}", target.display()))?;
    }
    let mut tools = tool_state.tools.lock().await;
    let session_tools = tools.entry(session_id.clone()).or_default();
    session_tools.retain(|tool| tool.name != name);
    Ok(session_tools
        .iter()
        .cloned()
        .map(|tool| session_tool_summary(&session_id, tool))
        .collect())
}

#[tauri::command]
pub async fn rollback_workspace_tool(
    tool_state: State<'_, SessionToolState>,
    workspace_path: String,
    session_id: String,
    name: String,
) -> Result<Vec<SessionToolSummary>, String> {
    validate_session_tool_name(&name)?;
    let history_dir = resolve_path(&workspace_path, ".more_ai/tools/history")?;
    let target = workspace_tool_file(&workspace_path, &name)?;
    if !history_dir.exists() {
        return Err(format!(
            "No rollback history exists for session tool '{name}'"
        ));
    }
    let mut candidates = Vec::new();
    for entry in std::fs::read_dir(&history_dir)
        .map_err(|e| format!("Cannot read workspace tool history: {e}"))?
    {
        let entry = entry.map_err(|e| format!("Cannot read workspace tool history entry: {e}"))?;
        let file_name = entry.file_name().to_string_lossy().to_string();
        if file_name.starts_with(&format!("{name}-")) && file_name.ends_with(".tool.json") {
            candidates.push(entry.path());
        }
    }
    candidates.sort();
    let Some(latest) = candidates.pop() else {
        return Err(format!(
            "No rollback snapshot exists for session tool '{name}'"
        ));
    };
    std::fs::copy(&latest, &target)
        .map_err(|e| format!("Cannot restore workspace tool '{}': {e}", latest.display()))?;
    load_workspace_tools_into_session(&tool_state, &workspace_path, &session_id).await
}

#[tauri::command]
pub async fn test_session_tool(
    tool_state: State<'_, SessionToolState>,
    workspace_path: String,
    session_id: String,
    name: String,
) -> Result<String, String> {
    validate_session_tool_name(&name)?;
    let tool = {
        let tools = tool_state.tools.lock().await;
        tools
            .get(&session_id)
            .and_then(|session_tools| session_tools.iter().find(|tool| tool.name == name).cloned())
            .ok_or_else(|| format!("Session tool '{name}' was not found"))?
    };
    if tool.script.trim().is_empty() {
        return Err(format!("Session tool '{name}' has no script to execute"));
    }
    if tool.permissions.is_empty() {
        return Err(format!(
            "Session tool '{name}' is missing a permission declaration"
        ));
    }
    if tool.tests.is_empty() {
        return Ok(format!(
            "Manifest valid for session tool '{name}'. No executable tests are declared; enable remains a manual choice."
        ));
    }

    let workspace = std::path::Path::new(&workspace_path)
        .canonicalize()
        .map_err(|e| format!("Cannot resolve workspace '{workspace_path}': {e}"))?;
    let mut results = Vec::new();
    for test_command in tool.tests.iter().take(5) {
        if test_command.trim().is_empty() {
            continue;
        }
        let mut cmd = if cfg!(windows) {
            let mut c = tokio::process::Command::new("cmd");
            c.args(["/C", test_command]);
            c
        } else {
            let mut c = tokio::process::Command::new("sh");
            c.args(["-c", test_command]);
            c
        };
        crate::commands::process_utils::hide_window_tokio(&mut cmd);
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            cmd.current_dir(&workspace).output(),
        )
        .await
        .map_err(|_| format!("Session tool '{name}' test timed out after 10 seconds"))?
        .map_err(|e| format!("Session tool '{name}' test failed to start: {e}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        results.push(format!(
            "{} => {}\n{}{}",
            test_command,
            output.status,
            stdout,
            if stderr.is_empty() {
                "".to_string()
            } else {
                format!("\n[stderr]\n{stderr}")
            }
        ));
        if !output.status.success() {
            return Err(format!(
                "Session tool '{name}' failed sandbox test:\n{}",
                results.join("\n---\n")
            ));
        }
    }
    Ok(format!(
        "Session tool '{name}' passed {} sandbox test(s).\n{}",
        results.len(),
        results.join("\n---\n")
    ))
}

/// J1: Approve or deny a pending `define_session_tool` request.
/// Called by the frontend after the user sees the approval dialog.
#[tauri::command]
pub async fn respond_to_tool_approval(
    tool_state: State<'_, SessionToolState>,
    session_id: String,
    request_id: String,
    approved: bool,
) -> Result<(), String> {
    let key = format!("{session_id}:{request_id}");
    let mut pending = tool_state.pending.lock().await;
    if let Some(tx) = pending.remove(&key) {
        let _ = tx.send(approved);
    }
    Ok(())
}

/// Stop a running agent loop for the given session.  Safe to call at any time —
/// if no loop is running the flag is simply set and cleared on next run start.
#[tauri::command]
pub async fn cancel_agent_loop(
    cancel_registry: State<'_, crate::agent_kernel::KernelCancelRegistry>,
    session_id: String,
) -> Result<(), String> {
    cancel_registry.cancel(&session_id).await;
    Ok(())
}

// ── Event payloads ────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct EvToolCall {
    session_id: String,
    model_id: String,
    model_name: String,
    call_id: String,
    tool_name: String,
    tool_input_json: String,
}

#[derive(Serialize, Clone)]
struct EvToolResult {
    session_id: String,
    model_id: String,
    model_name: String,
    call_id: String,
    result_preview: String,
    truncated: bool,
    is_error: bool,
}

#[derive(Serialize, Clone)]
struct EvTextChunk {
    session_id: String,
    model_id: String,
    model_name: String,
    text: String,
}

#[derive(Serialize, Clone)]
struct EvDone {
    session_id: String,
    model_id: String,
    model_name: String,
    tool_calls_made: u32,
    turns_made: u32,
    total_input_tokens: u64,
    total_output_tokens: u64,
}

#[derive(Serialize, Clone)]
pub struct AgentLoopRunResult {
    pub session_id: String,
    pub status: String,
    pub success: bool,
    pub text: String,
    pub error: Option<String>,
    pub messages_json: String,
    pub tool_calls_made: u32,
    pub turns_made: u32,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
    pub files_modified: Vec<String>,
    pub key_findings: Vec<String>,
}

fn build_agent_loop_result(
    session_id: &str,
    status: &str,
    text: &str,
    error: Option<String>,
    messages: &[serde_json::Value],
    tool_calls_made: u32,
    turns_made: u32,
    total_input_tokens: u64,
    total_output_tokens: u64,
    files_modified: &[String],
    key_findings: &[String],
) -> AgentLoopRunResult {
    AgentLoopRunResult {
        session_id: session_id.to_string(),
        status: status.to_string(),
        success: error.is_none() && status == "completed",
        text: text.to_string(),
        error,
        messages_json: serde_json::to_string(messages).unwrap_or_default(),
        tool_calls_made,
        turns_made,
        total_input_tokens,
        total_output_tokens,
        files_modified: files_modified.to_vec(),
        key_findings: key_findings.to_vec(),
    }
}

/// Emitted after each model API round-trip so the frontend can update a live token counter.
#[derive(Serialize, Clone)]
struct EvTurnStats {
    session_id: String,
    turn: u32,
    input_tokens: u64,
    output_tokens: u64,
    duration_ms: u64,
    time_to_first_token_ms: Option<u64>,
    provider_context_tokens: Option<u64>,
    /// Total cumulative tokens across all turns so far
    total_input: u64,
    total_output: u64,
}

#[derive(Serialize, Clone)]
struct EvError {
    session_id: String,
    model_id: String,
    model_name: String,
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
    session_id: String,
    /// JSON-serialized Vec<serde_json::Value> — the complete messages array.
    messages_json: String,
}

/// Emitted when a command matches a `require_approval` policy row.
/// The frontend answers through `respond_to_cmd_approval`, which releases the
/// pending oneshot stored in `CmdApprovalState`. The agent loop also watches the
/// session cancel flag while waiting so Stop never leaves a command approval
/// gate looking hung.
#[derive(Serialize, Clone)]
struct EvCmdApprovalRequired {
    session_id: String,
    command: String,
    reason: String,
    approval_token: String,
}

// ── Sprint 8: Collaboration Intelligence events ──────────────────────────────

/// M1-2: Emitted when a file is re-read more than 3 times in a single session.
/// Signals potential backtracking / looping behaviour.
#[derive(Serialize, Clone)]
struct EvBacktrack {
    session_id: String,
    file: String,
    read_count: u32,
}

/// N1-2: Emitted after 3+ consecutive turns where the agent's active files diverge
/// from the human's active file (different top-level directories).
#[derive(Serialize, Clone)]
struct EvDivergence {
    session_id: String,
    human_file: String,
    agent_files: Vec<String>,
    turns: u32,
}

// ── ARCH-001: DB-backed agent command policy engine ───────────────────────────

/// Decision returned by `evaluate_command_policy`.
pub enum PolicyDecision {
    Allow,
    Deny { reason: String },
    RequireApproval { token: String, reason: String },
}

const SOURCE_CONTROL_MUTATING_GIT_SUBCOMMANDS: &[&str] = &[
    "add", "commit", "push", "reset", "rebase", "clean", "restore", "checkout", "switch", "branch",
    "tag", "remote",
];

fn token_is_git_invocation(token: &str) -> bool {
    let token = token
        .trim_matches(|c: char| {
            c == '"'
                || c == '\''
                || c == '`'
                || c == '&'
                || c == '('
                || c == ')'
                || c == '['
                || c == ']'
                || c == ','
        })
        .trim();
    if token == "git" || token == "git.exe" {
        return true;
    }
    let base = token.rsplit(['\\', '/']).next().unwrap_or(token).trim();
    base == "git" || base == "git.exe"
}

fn git_source_control_mutation_reason(command: &str) -> Option<String> {
    let normalized = command.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }

    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    for (idx, token) in tokens.iter().enumerate() {
        if !token_is_git_invocation(token) {
            continue;
        }
        let mut cursor = idx + 1;
        while cursor < tokens.len() {
            let next = tokens[cursor]
                .trim_matches(|c: char| c == '"' || c == '\'' || c == '`' || c == ',' || c == ';');
            if next.is_empty() {
                cursor += 1;
                continue;
            }
            if matches!(
                next,
                "-c" | "--git-dir" | "--work-tree" | "--namespace" | "-C"
            ) {
                cursor += 2;
                continue;
            }
            if next.starts_with('-') {
                cursor += 1;
                continue;
            }
            if SOURCE_CONTROL_MUTATING_GIT_SUBCOMMANDS.contains(&next) {
                return Some(format!(
                    "git {next} changes source control state and requires explicit user approval"
                ));
            }
            break;
        }
    }

    let stripped = normalized
        .replace('"', "")
        .replace('\'', "")
        .replace('`', "");
    for subcommand in SOURCE_CONTROL_MUTATING_GIT_SUBCOMMANDS {
        if stripped.contains(&format!("git {subcommand}"))
            || stripped.contains(&format!("git.exe {subcommand}"))
            || stripped.contains(&format!("\\git.exe {subcommand}"))
            || stripped.contains(&format!("/git.exe {subcommand}"))
        {
            return Some(format!(
                "git {subcommand} changes source control state and requires explicit user approval"
            ));
        }
    }
    None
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
async fn evaluate_command_policy(pool: &sqlx::SqlitePool, command: &str) -> PolicyDecision {
    let cmd_lower = command.trim().to_lowercase();
    if let Some(reason) = git_source_control_mutation_reason(&cmd_lower) {
        return PolicyDecision::RequireApproval {
            token: uuid::Uuid::new_v4().to_string(),
            reason,
        };
    }

    let rows = sqlx::query!(
        "SELECT command_pattern, action, reason, audit_chain FROM agent_command_policies ORDER BY created_at ASC"
    )
    .fetch_all(pool)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            tracing::error!(target: "agent_policy", "DB error reading policies — defaulting to Deny: {e}");
            return PolicyDecision::Deny {
                reason: "Policy DB unavailable — deny by default".to_string(),
            };
        }
    };

    // Score each pattern against the command
    let mut best_score: i32 = -1;
    let mut best_pattern_len: i32 = -1;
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
            if cmd_lower.starts_with(prefix) {
                2
            } else {
                continue;
            }
        } else {
            // Exact match
            if cmd_lower == pattern {
                3
            } else {
                continue;
            }
        };

        // Prefer longer patterns on score ties (more-specific wins over broad wildcard).
        let pattern_len = pattern.len() as i32;
        let is_strictly_better =
            score > best_score || (score == best_score && pattern_len > best_pattern_len);
        if is_strictly_better {
            best_score = score;
            best_pattern_len = pattern_len;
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
        "allow" => PolicyDecision::Allow,
        "require_approval" => PolicyDecision::RequireApproval {
            token: uuid::Uuid::new_v4().to_string(),
            reason: best_reason,
        },
        _ => PolicyDecision::Deny {
            reason: best_reason,
        },
    }
}

// ── Public types ──────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct GrepMatch {
    pub file_path: String,
    pub line_number: usize,
    pub line_text: String,
}

#[derive(Deserialize)]
pub struct AgentLoopInput {
    pub workspace_path: String,
    pub prompt: String,
    pub model_id: String,
    pub session_id: String,
    pub system_prompt: Option<String>,
    pub history: Option<Vec<HistoryMsg>>,
    pub allow_write: Option<bool>,
    pub allow_terminal: Option<bool>,
    pub auto_approve_commands: Option<bool>,
    pub max_tool_calls: Option<u32>,
    /// Full message array from a prior run — enables Stop → continue without losing context.
    /// When supplied, the loop seeds from this instead of building fresh from `history`.
    /// The new `prompt` is appended as the next user turn on top of it.
    pub continuation_messages: Option<Vec<serde_json::Value>>,
    /// C2: Cognitive Operating Environment — when true, active file and browser URL are
    /// injected into the effective system prompt on every turn.
    pub coe_active: Option<bool>,
    /// B2-1: When true, agent is instructed to produce a plan before using any tools.
    /// The frontend shows Proceed / Edit Plan buttons after the first (plan-only) response.
    pub plan_first: Option<bool>,
    /// O1-3: Cognitive load hint from the frontend.
    /// Values: "elevated" or "overloaded" — absent means normal.
    /// Injected into the effective system prompt to adapt agent verbosity.
    pub user_context_hint: Option<String>,
    /// Q1-4: Evidence-weighted trust profile for this session's domain.
    /// Built by the frontend from historical model_runs data before the session starts.
    /// Example: "[Trust: 89% success on rust across 23 sessions — lean on experience]"
    /// Injected once at session start into the base system prompt.
    pub domain_trust_hint: Option<String>,
    /// 2-D: When true, agent emits `agent:write_confirm` before each file write
    /// and blocks until the frontend responds with approve/reject.
    pub per_file_confirm: Option<bool>,
    /// Orchestra recursion: current depth of this agent loop. Normal/manual runs
    /// default to 0. Conductor workers start at depth 1.
    pub delegation_depth: Option<u32>,
    /// Orchestra recursion: maximum allowed delegation depth. The product
    /// contract defaults to 5 when Conductor enables recursive workers.
    pub max_depth: Option<u32>,
    /// Orchestra recursion: worker model IDs this agent may delegate to. If
    /// absent, delegation is disabled for normal Manual Agent sessions.
    pub subagent_model_ids: Option<Vec<String>>,
}

#[derive(Clone)]
struct SubagentRuntime<'a> {
    app_state: State<'a, AppState>,
    inject_state: State<'a, AgentInjectState>,
    cancel_registry: State<'a, crate::agent_kernel::KernelCancelRegistry>,
    ctx_store: State<'a, WorkspaceContextStore>,
    tool_state: State<'a, SessionToolState>,
    current_model_id: String,
    delegation_depth: u32,
    max_delegation_depth: u32,
    subagent_model_ids: Vec<String>,
    auto_approve_commands: bool,
    per_file_confirm: bool,
    max_tool_calls: u32,
}

#[derive(Deserialize, Clone)]
pub struct HistoryMsg {
    pub role: String,
    pub content: String,
}

// ── grep_workspace (standalone command used by the IDE search too) ────────────

#[tauri::command]
pub async fn grep_workspace(
    workspace_path: String,
    pattern: String,
    glob_filter: Option<String>,
    max_results: Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    let re = Regex::new(&pattern).map_err(|e| format!("Invalid regex: {e}"))?;
    let limit = max_results.unwrap_or(MAX_GREP_RESULTS).min(500);
    let ext_filter: Option<String> = glob_filter.map(|g| g.trim_start_matches("*.").to_lowercase());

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
        if matches.len() >= limit {
            break;
        }
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        if let Some(ref ext) = ext_filter {
            let file_ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
                .unwrap_or_default();
            if &file_ext != ext {
                continue;
            }
        }

        let content = match std::fs::read_to_string(path) {
            Ok(s) => s,
            Err(_) => continue,
        };

        for (i, line) in content.lines().enumerate() {
            if matches.len() >= limit {
                break;
            }
            if re.is_match(line) {
                let line_text = if line.len() > MAX_GREP_LINE_LEN {
                    format!(
                        "{}…",
                        crate::text_utils::truncate_bytes(line, MAX_GREP_LINE_LEN)
                    )
                } else {
                    line.to_string()
                };
                let rel = path
                    .strip_prefix(ws)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| path.to_string_lossy().to_string());
                matches.push(GrepMatch {
                    file_path: rel,
                    line_number: i + 1,
                    line_text,
                });
            }
        }
    }

    Ok(matches)
}

// ── index_workspace (C1-1: auto-index workspace files) ───────────────────────

#[tauri::command]
pub async fn index_workspace(
    app: tauri::AppHandle,
    workspace_path: String,
) -> Result<IndexWorkspaceResult, String> {
    let ws = std::path::Path::new(&workspace_path);
    if !ws.is_dir() {
        return Err(format!("Not a directory: {workspace_path}"));
    }

    // Load existing index (if any)
    let index_path = ws.join(".more_ai").join("workspace_index.json");
    let mut index: WorkspaceIndex = if index_path.exists() {
        let raw = std::fs::read_to_string(&index_path).unwrap_or_default();
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        WorkspaceIndex::default()
    };

    // Collect all indexable files (skip .more_ai itself + usual build dirs)
    let mut all_files: Vec<std::path::PathBuf> = Vec::new();
    let walker = WalkDir::new(ws)
        .follow_links(false)
        .max_depth(20)
        .into_iter()
        .filter_entry(|e| {
            if e.file_type().is_dir() {
                let name = e.file_name().to_string_lossy().to_lowercase();
                !GREP_SKIP.iter().any(|s| *s == name.as_str()) && name != ".more_ai"
            } else {
                true
            }
        });
    for entry in walker.filter_map(|e| e.ok()) {
        let path = entry.path().to_path_buf();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !INDEXABLE_EXTS.contains(&ext.as_str()) {
            continue;
        }
        if let Ok(meta) = path.metadata() {
            if meta.len() > MAX_INDEX_FILE_BYTES {
                continue;
            }
        }
        all_files.push(path);
    }

    let total = all_files.len() as u32;
    let mut indexed: u32 = 0;
    let mut skipped: u32 = 0;

    for (i, path) in all_files.iter().enumerate() {
        // Relative path (forward slashes for cross-platform consistency)
        let rel = path
            .strip_prefix(ws)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| path.to_string_lossy().to_string());

        // Emit progress event
        let _ = app.emit(
            "workspace:index_progress",
            serde_json::json!({
                "done": i as u32, "total": total, "current_file": &rel
            }),
        );

        // Check mtime — skip if unchanged
        let mtime = path
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        if let Some(cached) = index.entries.get(&rel) {
            if cached.mtime == mtime {
                skipped += 1;
                continue;
            }
        }

        // Re-outline this file
        let content = match std::fs::read_to_string(path) {
            Ok(s) => s,
            Err(_) => {
                skipped += 1;
                continue;
            }
        };
        let size = content.len() as u64;
        let outline = extract_outline(&content, &rel);
        index.entries.insert(
            rel,
            WorkspaceIndexEntry {
                mtime,
                outline,
                size,
            },
        );
        indexed += 1;
    }

    // Prune entries for files that no longer exist
    let existing: std::collections::HashSet<String> = all_files
        .iter()
        .filter_map(|p| p.strip_prefix(ws).ok())
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .collect();
    index.entries.retain(|k, _| existing.contains(k));

    // Persist updated index
    if let Some(parent) = index_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json = serde_json::to_string_pretty(&index).map_err(|e| e.to_string())?;
    std::fs::write(&index_path, &json).map_err(|e| format!("Cannot write index: {e}"))?;
    // CAT-10-004: Invalidate search_index cache after writing new index
    if let Ok(mut g) = INDEX_CACHE.lock() {
        *g = None;
    }

    // Final progress signal (done == total, current_file empty)
    let _ = app.emit(
        "workspace:index_progress",
        serde_json::json!({
            "done": total, "total": total, "current_file": ""
        }),
    );

    Ok(IndexWorkspaceResult {
        total,
        indexed,
        skipped,
    })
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
    if len <= keep_recent + 1 {
        return;
    }
    let prune_until = len.saturating_sub(keep_recent);

    for msg in messages[1..prune_until].iter_mut() {
        let role = msg
            .get("role")
            .and_then(|r| r.as_str())
            .unwrap_or("")
            .to_string();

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
                    if item.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
                        continue;
                    }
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

// ── Model output token budgets (C5-1) ────────────────────────────────────────

/// Returns the max output tokens to request for a given model.
/// Prevents truncation on models that support long output (e.g. Claude 4 → 64K).
fn latest_user_message_excerpt(messages: &[serde_json::Value]) -> String {
    for msg in messages.iter().rev() {
        if msg.get("role").and_then(|r| r.as_str()) != Some("user") {
            continue;
        }

        if let Some(content) = msg.get("content").and_then(|c| c.as_str()) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                return crate::text_utils::truncate_chars(trimmed, 600).to_string();
            }
        }

        if let Some(items) = msg.get("content").and_then(|c| c.as_array()) {
            let mut text_parts = Vec::new();
            for item in items {
                if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                    if let Some(text) = item.get("text").and_then(|t| t.as_str()) {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            text_parts.push(trimmed.to_string());
                        }
                    }
                }
            }
            let combined = text_parts.join("\n");
            if !combined.trim().is_empty() {
                return crate::text_utils::truncate_chars(combined.trim(), 600).to_string();
            }
        }
    }

    "No recent user prompt found in retained context.".to_string()
}

fn summarize_paths_for_checkpoint(paths: &[String], limit: usize) -> String {
    if paths.is_empty() {
        return "none".to_string();
    }

    let mut unique: Vec<String> = paths.iter().filter(|p| !p.is_empty()).cloned().collect();
    unique.sort();
    unique.dedup();
    if unique.is_empty() {
        return "none".to_string();
    }

    let shown = unique
        .iter()
        .take(limit)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    let hidden = unique.len().saturating_sub(limit);
    if hidden == 0 {
        shown
    } else {
        format!("{shown} (+{hidden} more)")
    }
}

fn build_rolling_context_checkpoint_note(
    session_id: &str,
    turn: u32,
    chars_before: usize,
    chars_after: usize,
    messages: &[serde_json::Value],
    files_modified: &[String],
    files_read: &std::collections::HashSet<String>,
    agent_notes: &[String],
) -> String {
    let mut files_read_vec: Vec<String> = files_read.iter().cloned().collect();
    files_read_vec.sort();

    let latest_note = agent_notes
        .last()
        .map(|note| crate::text_utils::truncate_chars(note.trim(), 700).to_string())
        .unwrap_or_else(|| "No explicit agent_note entries yet.".to_string());

    format!(
        concat!(
            "## Rolling Context Checkpoint\n\n",
            "- Session: `{session_id}`\n",
            "- Turn: {turn}\n",
            "- Context chars before prune: {chars_before}\n",
            "- Context chars after prune: {chars_after}\n",
            "- Latest retained user request: {latest_user_request}\n",
            "- Files modified this session: {files_modified}\n",
            "- Files read this session: {files_read}\n",
            "- Latest agent note: {latest_note}\n\n",
            "More AI pruned oversized tool output after this checkpoint. ",
            "Use this note plus project memory before asking the model to continue."
        ),
        session_id = session_id,
        turn = turn,
        chars_before = chars_before,
        chars_after = chars_after,
        latest_user_request = latest_user_message_excerpt(messages),
        files_modified = summarize_paths_for_checkpoint(files_modified, 12),
        files_read = summarize_paths_for_checkpoint(&files_read_vec, 12),
        latest_note = latest_note
    )
}

fn persist_rolling_context_checkpoint(
    workspace_path: String,
    session_id: String,
    note: String,
    app: AppHandle,
) {
    tokio::spawn(async move {
        let mut errors: Vec<String> = Vec::new();

        agent_memory::store_working_memory_typed(&session_id, &note, "checkpoint").await;

        let file_note = note.clone();
        let file_result = tokio::task::spawn_blocking(move || -> Result<String, String> {
            use std::io::Write as _;

            let dir = std::path::Path::new(&workspace_path).join(".more_ai");
            std::fs::create_dir_all(&dir)
                .map_err(|err| format!("Cannot create rolling checkpoint folder: {err}"))?;
            let path = dir.join("rolling_context_checkpoints.md");
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .map_err(|err| format!("Cannot open rolling checkpoint file: {err}"))?;
            writeln!(file, "\n---\n{file_note}\n")
                .map_err(|err| format!("Cannot append rolling checkpoint: {err}"))?;
            Ok(path.to_string_lossy().to_string())
        })
        .await;

        let checkpoint_path = match file_result {
            Ok(Ok(path)) => Some(path),
            Ok(Err(err)) => {
                errors.push(format!("file: {err}"));
                None
            }
            Err(err) => {
                errors.push(format!("file task: {err}"));
                None
            }
        };

        let _ = app.emit(
            "agent:rolling_context_checkpoint",
            serde_json::json!({
                "session_id": session_id,
                "path": checkpoint_path,
                "errors": errors,
            }),
        );
    });
}

fn model_max_output_tokens(model_name: &str) -> u32 {
    let n = model_name.to_lowercase();
    // Claude 4 family and Claude 3.7 support 64 K output
    if n.contains("claude-sonnet-4")
        || n.contains("claude-opus-4")
        || n.contains("claude-haiku-4")
        || n.contains("claude-3-7")
    {
        64_000
    // Claude 3.5 / older: 8 K
    } else if n.contains("claude") {
        8_192
    // OpenAI GPT-4.1 / GPT-4o: 16 K
    } else if n.contains("gpt-4.1") || n.contains("gpt-4o") {
        16_384
    // OpenAI reasoning models (o1 / o3 / o4): 32 K
    } else if n.starts_with("o1") || n.starts_with("o3") || n.starts_with("o4") {
        32_768
    // Default: 8 K
    } else {
        8_192
    }
}

// ── C1-2: Workspace summary for system prompt injection ───────────────────────

/// Load the workspace index and produce a compact Workspace Map block.
/// Returns an empty string if the index hasn't been built yet.
fn format_context_tokens(tokens: i64) -> String {
    if tokens >= 1_000_000 {
        format!("{:.1}M", tokens as f64 / 1_000_000.0)
    } else if tokens >= 1_000 {
        format!("{}K", (tokens + 999) / 1_000)
    } else {
        tokens.to_string()
    }
}

fn default_context_window_tokens(provider_type: &str, model_name: &str) -> i64 {
    let n = model_name.to_lowercase();
    if n.contains("granite") {
        8_192
    } else if matches!(provider_type, "llama_cpp" | "bitnet" | "ollama") {
        8_192
    } else if n.contains("gpt-5")
        || n.contains("gpt-4.1")
        || n.contains("claude")
        || n.contains("gemini")
    {
        128_000
    } else {
        8_192
    }
}

fn build_agent_startup_capability_packet(
    ws: &str,
    model_name: &str,
    provider_type: &str,
    allow_write: bool,
    allow_terminal: bool,
    auto_approve_commands: bool,
    per_file_confirm: bool,
    allow_subagents: bool,
    budget: u32,
    max_tokens: u32,
    max_context_tokens: Option<i64>,
    effective_context_tokens: Option<i64>,
) -> String {
    let raw_context_window = max_context_tokens
        .unwrap_or_else(|| default_context_window_tokens(provider_type, model_name));
    let safe_context_budget = effective_context_tokens
        .unwrap_or_else(|| ((raw_context_window as f64) * 0.85).round() as i64)
        .max(1024);
    let mut write_tools = "disabled".to_string();
    if allow_write {
        write_tools = "write_file, rename_file, move_file, copy_file, delete_file, create_folder, delete_folder".to_string();
        if per_file_confirm {
            write_tools.push_str(" (writes/deletes may require human confirmation)");
        }
    }
    let run_tools = if allow_terminal {
        "run_command enabled"
    } else {
        "run_command disabled"
    };
    let command_approval = if allow_terminal && auto_approve_commands {
        "run_command policy prompts may be auto-approved by the UI for this run"
    } else if allow_terminal {
        "run_command policy prompts require human approval unless the UI changes during the run"
    } else {
        "run_command is unavailable for this run"
    };
    let subagent_tools = if allow_subagents {
        "delegate_subagent enabled"
    } else {
        "delegate_subagent disabled"
    };

    format!(
        "\n\n## Startup Capability Packet\n\
         You are starting inside the More AI IDE.\n\
         Workspace root: {ws}\n\
         Model/runtime: {model_name} via {provider_type}\n\
         Turn budget: {budget} tool turns maximum for this run.\n\
         Output request budget: up to {max_tokens} tokens for each model response.\n\
         Estimated context window: about {raw_ctx} tokens. Safe working budget before pruning/offload: about {safe_ctx} tokens.\n\
         Always-available tools: list_dir, read_file, grep, search_index, semantic_search, outline_file, find_definition, find_references, get_hover, get_diagnostics, media_capability_status, verify_html_render, verify_image_file, verify_viewport_screenshot, git_status, git_diff, webview_navigate, webview_get_content, webview_get_url, agent_note, post_agent_note, update_project_memory, query_ledger, list_governance_files, read_governance_file.\n\
         Write tools: {write_tools}.\n\
         Command tools: {run_tools}.\n\
         Command approval: {command_approval}.\n\
         Team tools: {subagent_tools}.\n\
         Use tools directly; do not ask the user what tools are available.\n\
         Media truth rule: procedural SVG/canvas/HTML/script output is not AI image generation. If you create an image-like file with code, say it is procedural or script-generated. Only claim photorealistic/native AI image generation when a real image-generation tool or model source is available and the output has been verified with image metadata or preview evidence.\n\
         Rolling context rule: when the conversation, file evidence, or tool results approach the safe budget, save a short checkpoint with agent_note or update_project_memory, summarize stale evidence, and continue from the summary instead of carrying every old token forward.\n\
         If the task is large, work in batches: inspect, checkpoint, implement, verify, checkpoint. Mention what was checkpointed only when it helps the user.",
        raw_ctx = format_context_tokens(raw_context_window),
        safe_ctx = format_context_tokens(safe_context_budget),
    )
}

fn model_has_uncertain_ide_tool_calling(model_name: &str) -> bool {
    let n = model_name.to_lowercase();
    n.contains("qwen2.5-coder")
        || n.contains("qwen2.5 coder")
        || n.contains("qwen-2.5-coder")
        || n.contains("codeqwen")
        || n.contains("coder:14b")
}

fn chat_action_tool_protocol(allow_write: bool, allow_terminal: bool) -> String {
    let mut shapes = vec![
        r#"{"name":"list_dir","arguments":{"path":"."}}"#.to_string(),
        r#"{"name":"read_file","arguments":{"path":"relative/path.ext"}}"#.to_string(),
        r#"{"name":"grep","arguments":{"pattern":"text or regex","path":".","glob":"*.rs","max_results":30}}"#.to_string(),
        r#"{"name":"search_index","arguments":{"query":"space separated terms"}}"#.to_string(),
        r#"{"name":"outline_file","arguments":{"path":"relative/path.ext"}}"#.to_string(),
        r#"{"name":"get_diagnostics","arguments":{"tool":"rust"}}"#.to_string(),
        r#"{"name":"media_capability_status","arguments":{}}"#.to_string(),
        r#"{"name":"verify_html_render","arguments":{"path":"relative/page.html"}}"#.to_string(),
        r#"{"name":"verify_image_file","arguments":{"path":"relative/image.png"}}"#.to_string(),
        r#"{"name":"verify_viewport_screenshot","arguments":{"url":"http://127.0.0.1:5173/","label":"home page rendered","full_page":true}}"#.to_string(),
    ];
    if allow_write {
        shapes.push(
            r#"{"name":"write_file","arguments":{"path":"relative/path.ext","content":"complete file contents"}}"#
                .to_string(),
        );
        shapes.push(
            r#"{"name":"rename_file","arguments":{"from_path":"old/name.ext","new_name":"new-name.ext"}}"#
                .to_string(),
        );
        shapes.push(
            r#"{"name":"move_file","arguments":{"from_path":"old/path.ext","to_path":"new/path.ext"}}"#
                .to_string(),
        );
        shapes.push(
            r#"{"name":"copy_file","arguments":{"from_path":"source.ext","to_path":"copy.ext"}}"#
                .to_string(),
        );
        shapes.push(r#"{"name":"delete_file","arguments":{"path":"old-file.ext"}}"#.to_string());
        shapes
            .push(r#"{"name":"create_folder","arguments":{"path":"src/components"}}"#.to_string());
        shapes.push(
            r#"{"name":"delete_folder","arguments":{"path":"old-folder","recursive":true}}"#
                .to_string(),
        );
    }
    if allow_terminal {
        shapes.push(
            r#"{"name":"run_command","arguments":{"command":"node","shell":"direct","args":["--version"],"working_dir":"."}}"#
                .to_string(),
        );
    }

    format!(
        "\n\n## IDE Chat-Action Tool Protocol\n\
         This selected model is chat-capable but tool-calling uncertain. Use the same user prompt, but respond with exactly one JSON action object per turn.\n\
         Do not use markdown fences. Do not add prose before or after the JSON. Do not invent tools. Do not ask the user to code.\n\
         Use one of these allowed action shapes only:\n{}\n\
         After the app executes the action, continue from the returned result until the coding task is complete.",
        shapes.join("\n")
    )
}

fn is_known_agent_tool_name(name: &str) -> bool {
    matches!(
        name,
        "read_file"
            | "list_dir"
            | "grep"
            | "search_index"
            | "search_concepts"
            | "semantic_search"
            | "outline_file"
            | "git_status"
            | "git_diff"
            | "get_diagnostics"
            | "media_capability_status"
            | "verify_html_render"
            | "verify_image_file"
            | "verify_viewport_screenshot"
            | "agent_note"
            | "post_agent_note"
            | "update_project_memory"
            | "write_file"
            | "rename_file"
            | "move_file"
            | "copy_file"
            | "delete_file"
            | "create_folder"
            | "delete_folder"
            | "run_command"
            | "webview_navigate"
            | "webview_get_content"
            | "webview_get_url"
            | "message_next_agent"
            | "query_ledger"
            | "delegate_subagent"
            | "define_session_tool"
            | "find_definition"
            | "find_references"
            | "get_hover"
            | "list_governance_files"
            | "read_governance_file"
    )
}

fn is_core_coding_tool_name(name: &str) -> bool {
    CORE_CODING_TOOLS.contains(&name)
}

fn tool_name_from_schema(tool: &serde_json::Value) -> Option<&str> {
    tool.get("function")
        .and_then(|f| f.get("name"))
        .and_then(|n| n.as_str())
        .or_else(|| tool.get("name").and_then(|n| n.as_str()))
}

fn retain_core_coding_tools_for_uncertain_model(tools: &serde_json::Value) -> serde_json::Value {
    let Some(arr) = tools.as_array() else {
        return tools.clone();
    };
    let retained: Vec<serde_json::Value> = arr
        .iter()
        .filter(|tool| tool_name_from_schema(tool).is_some_and(is_core_coding_tool_name))
        .cloned()
        .collect();
    serde_json::Value::Array(retained)
}

fn reduce_uncertain_model_tool_batch(
    calls: Vec<(String, String, serde_json::Value)>,
) -> Vec<(String, String, serde_json::Value)> {
    let original_tool_count = calls.len();
    if original_tool_count <= 1 {
        return calls;
    }
    // Tool-calling uncertain model requested {original_tool_count} tool call(s); executing one core coding action at a time.
    calls
        .into_iter()
        .filter(|(_, name, _)| is_core_coding_tool_name(name))
        .take(1)
        .collect()
}

fn extract_json_objects(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let mut depth = 0_i32;
    let mut in_string = false;
    let mut escape = false;

    for (idx, ch) in text.char_indices() {
        if in_string {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => {
                if depth == 0 {
                    start = Some(idx);
                }
                depth += 1;
            }
            '}' => {
                if depth > 0 {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(s) = start.take() {
                            out.push(text[s..=idx].to_string());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn printed_tool_call_from_value(
    value: &serde_json::Value,
) -> Result<Option<(String, String, serde_json::Value)>, String> {
    let Some(obj) = value.as_object() else {
        return Ok(None);
    };
    let name = obj
        .get("name")
        .or_else(|| obj.get("function_name"))
        .or_else(|| obj.get("tool"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return Ok(None);
    }
    if !is_known_agent_tool_name(name) {
        return Err(format!("printed unknown tool: {name}"));
    }
    let arguments = obj
        .get("arguments")
        .or_else(|| obj.get("input"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    let id = format!(
        "printed-{}",
        uuid::Uuid::new_v4()
            .to_string()
            .chars()
            .take(8)
            .collect::<String>()
    );
    Ok(Some((id, name.to_string(), arguments)))
}

fn collect_printed_tool_calls_from_json(
    value: &serde_json::Value,
    calls: &mut Vec<(String, String, serde_json::Value)>,
) {
    if let Some(arr) = value.as_array() {
        for item in arr {
            collect_printed_tool_calls_from_json(item, calls);
        }
        return;
    }
    if let Ok(Some(call)) = printed_tool_call_from_value(value) {
        calls.push(call);
    }
}

fn extract_printed_tool_calls(text: &str) -> Vec<(String, String, serde_json::Value)> {
    let mut calls = Vec::new();
    let mut seen = std::collections::HashSet::<String>::new();
    let mut candidates = Vec::new();

    if let Ok(fence_re) = Regex::new(r"(?s)```(?:json)?\s*(.*?)```") {
        for cap in fence_re.captures_iter(text) {
            if let Some(body) = cap.get(1) {
                candidates.push(body.as_str().to_string());
            }
        }
    }
    candidates.push(text.to_string());

    for candidate in candidates {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(candidate.trim()) {
            collect_printed_tool_calls_from_json(&value, &mut calls);
        }
        for obj in extract_json_objects(&candidate) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&obj) {
                collect_printed_tool_calls_from_json(&value, &mut calls);
            }
        }
    }

    calls
        .into_iter()
        .filter(|(_, name, args)| seen.insert(format!("{name}:{}", args)))
        .collect()
}

fn is_placeholder_handoff_message(message: &str) -> bool {
    let m = message.to_lowercase();
    m.contains("i stopped mid-refactor at x")
        || m.contains("<your message here>")
        || m.contains("fix test in y after editing z")
        || m.contains("implement github actions")
}

fn printed_tool_recovery_block_reason(name: &str, args: &serde_json::Value) -> Option<String> {
    match name {
        "message_next_agent" => {
            let msg = args.get("message").and_then(|v| v.as_str()).unwrap_or("");
            if is_placeholder_handoff_message(msg) {
                Some("message_next_agent rejected: this looks like a placeholder/example handoff; printed fallback cannot store handoff messages".to_string())
            } else {
                Some("printed fallback cannot store handoff messages".to_string())
            }
        }
        "query_ledger" => Some("printed ledger probe was rejected".to_string()),
        "define_session_tool" => Some("printed tool-authoring request was rejected".to_string()),
        "post_agent_note" | "update_project_memory" => {
            Some("printed fallback cannot update persistent memory".to_string())
        }
        _ => None,
    }
}

fn validate_printed_tool_recovery(
    calls: Vec<(String, String, serde_json::Value)>,
) -> Result<Vec<(String, String, serde_json::Value)>, String> {
    if calls.is_empty() {
        return Ok(Vec::new());
    }
    if calls.len() > 6 {
        return Err(format!(
            "Rejected noisy printed tool batch: printed_tool_noise ({} candidate tools).",
            calls.len()
        ));
    }

    let mut blocked = Vec::new();
    for (id, name, args) in calls {
        if !is_known_agent_tool_name(&name) {
            blocked.push(format!("printed unknown tool: {name}"));
            continue;
        }
        if let Some(reason) = printed_tool_recovery_block_reason(&name, &args) {
            blocked.push(reason);
            continue;
        }
        if !is_core_coding_tool_name(&name) {
            blocked.push(format!(
                "printed tool '{name}' is not in the core coding fallback set"
            ));
            continue;
        }
        // accepts the first recoverable action tool from small batches
        // printed_tool_recovery_accepts_first_recoverable_action_from_small_batch
        // printed_tool_recovery_skips_blocked_leading_call
        return Ok(vec![(id, name, args)]);
    }

    Err(blocked
        .first()
        .cloned()
        .unwrap_or_else(|| "Rejected noisy printed tool batch".to_string()))
}

fn looks_like_autopilot_instructional_stop(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("i'm sorry, but i can't complete this task")
        || t.contains("i can't assist with that request")
        || t.contains("requires significant development effort")
        || t.contains("since i can't directly create files or run commands here")
        || t.contains("once i have the project folder structure")
        || t.contains("please provide more details")
        || t.contains("how do you want me to continue")
        || t.contains("<function-name>")
}

fn looks_like_build_app_task(text: &str) -> bool {
    let t = text.to_lowercase();
    ["build", "make", "create", "program", "develop", "implement"]
        .iter()
        .any(|kw| t.contains(kw))
        && ["game", "app", "site", "tool", "project", "pinball"]
            .iter()
            .any(|kw| t.contains(kw))
}

fn looks_like_placeholder_file_content(content: &str) -> bool {
    let c = content.to_lowercase();
    c.contains("your code should go here")
        || c.contains("placeholder for the actual implementation")
        || c.contains("todo: implement")
        || c.trim() == "fn main() {}"
}

fn looks_like_shallow_scaffold_completion(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("hello, world")
        || t.contains("start coding")
        || t.contains("basic structure")
        || t.contains("placeholder/stub content is not a valid implementation")
}

fn modified_files_are_only_scaffold(files_modified: &[String]) -> bool {
    !files_modified.is_empty()
        && files_modified
            .iter()
            .all(|f| matches!(f.as_str(), "Cargo.toml" | "src/main.rs" | "package.json"))
}

fn autopilot_completion_needs_more_work(
    prompt: &str,
    text: &str,
    files_modified: &[String],
) -> bool {
    looks_like_build_app_task(prompt)
        && (looks_like_autopilot_instructional_stop(text)
            || looks_like_shallow_scaffold_completion(text)
            || modified_files_are_only_scaffold(files_modified))
}

fn is_basic_listing_shell_command(command: &str) -> bool {
    let c = command.trim().to_lowercase();
    matches!(c.as_str(), "ls" | "ls -l" | "ls -la" | "dir" | "tree")
}

fn command_token_matches_executable(token: &str, executable_names: &[&str]) -> bool {
    let normalized = token
        .trim_matches('"')
        .trim_matches('\'')
        .replace('\\', "/")
        .to_lowercase();
    executable_names.iter().any(|name| {
        normalized == *name
            || normalized == format!("{name}.exe")
            || normalized.ends_with(&format!("/{name}"))
            || normalized.ends_with(&format!("/{name}.exe"))
    })
}

fn is_environment_probe_command(command: &str, executable_names: &[&str]) -> bool {
    let tokens: Vec<String> = command
        .split_whitespace()
        .map(|part| part.trim_matches('"').trim_matches('\'').to_lowercase())
        .collect();
    if tokens.len() < 2 || tokens.len() > 3 {
        return false;
    }
    if !command_token_matches_executable(&tokens[0], executable_names) {
        return false;
    }
    tokens[1..].iter().all(|arg| {
        matches!(
            arg.as_str(),
            "--version" | "-v" | "-V" | "version" | "--help" | "-h" | "help"
        )
    })
}

fn command_requires_missing_manifest(
    command: &str,
    working_dir: &std::path::Path,
) -> Option<String> {
    let c = command.trim().to_lowercase();
    if is_environment_probe_command(command, &["cargo", "npm", "pnpm", "yarn"]) {
        return None;
    }
    if c.starts_with("cargo ")
        && !working_dir.join("Cargo.toml").exists()
        && !working_dir.join("cargo.toml").exists()
    {
        return Some(
            "Cargo command requested but no Cargo.toml exists in the current agent working folder. \
             Use list_dir to inspect child directories or pass working_dir for the Rust project directory."
                .to_string(),
        );
    }
    if (c.starts_with("npm ") || c.starts_with("pnpm ") || c.starts_with("yarn "))
        && !working_dir.join("package.json").exists()
    {
        return Some(
            "Node package command requested but no package.json exists in the current agent working folder. \
             Use list_dir to inspect child directories or pass working_dir for the app directory."
                .to_string(),
        );
    }
    None
}

fn common_git_paths() -> Vec<std::path::PathBuf> {
    let mut paths = vec![
        std::path::PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"),
        std::path::PathBuf::from(r"C:\Program Files\Git\bin\git.exe"),
        std::path::PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"),
        std::path::PathBuf::from(r"C:\Program Files (x86)\Git\bin\git.exe"),
    ];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        paths.push(std::path::PathBuf::from(local_app_data).join(r"Programs\Git\cmd\git.exe"));
    }
    paths
}

fn git_version_probe(executable: &std::path::Path) -> bool {
    let mut cmd = std::process::Command::new(executable);
    crate::commands::process_utils::hide_window(&mut cmd);
    cmd.arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn resolve_git_executable() -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    {
        for path in common_git_paths() {
            if path.is_file() && git_version_probe(&path) {
                return Some(path);
            }
        }
    }
    let git = std::path::PathBuf::from("git");
    if git_version_probe(&git) {
        Some(git)
    } else {
        None
    }
}

fn git_command() -> std::process::Command {
    let executable = resolve_git_executable().unwrap_or_else(|| std::path::PathBuf::from("git"));
    std::process::Command::new(executable)
}

fn git_not_found_hint(error: std::io::Error) -> String {
    format!(
        "Git command failed: {error}. More AI checked PATH and common Windows install paths. \
         If Git was just installed, use the app's Git setup/refresh flow or restart More AI."
    )
}

fn load_workspace_summary(workspace_path: &str) -> String {
    let index_path = std::path::Path::new(workspace_path)
        .join(".more_ai")
        .join("workspace_index.json");
    let raw = match std::fs::read_to_string(&index_path) {
        Ok(s) => s,
        Err(_) => return String::new(),
    };
    let index: WorkspaceIndex = match serde_json::from_str(&raw) {
        Ok(i) => i,
        Err(_) => return String::new(),
    };
    if index.entries.is_empty() {
        return String::new();
    }

    // Count files per top-level directory
    let mut dir_counts: std::collections::BTreeMap<String, u32> = std::collections::BTreeMap::new();
    let total_files = index.entries.len();
    for path in index.entries.keys() {
        let dir = path.split('/').next().unwrap_or(".").to_string();
        *dir_counts.entry(dir).or_insert(0) += 1;
    }

    let dir_summary = dir_counts
        .iter()
        .map(|(d, c)| format!("{d}/ ({c})"))
        .collect::<Vec<_>>()
        .join(", ");

    // Well-known entry points
    let entry_candidates = [
        "src/main.tsx",
        "src/main.ts",
        "src/App.tsx",
        "src/App.ts",
        "src-tauri/src/lib.rs",
        "src-tauri/src/main.rs",
        "main.py",
        "main.go",
        "index.ts",
        "index.js",
    ];
    let entry_points: Vec<&str> = entry_candidates
        .iter()
        .filter(|ep| index.entries.contains_key(**ep))
        .copied()
        .collect();

    let mut summary = format!(
        "\n\n## Workspace Map ({total_files} files indexed)\n\
         Directories: {dir_summary}"
    );
    if !entry_points.is_empty() {
        summary.push_str(&format!("\nEntry points: {}", entry_points.join(", ")));
    }
    summary.push_str(
        "\n\nUse `search_index(query)` to find declarations by keyword across all indexed files \
         (no file I/O — instant). Use `outline_file(path)` to see a single file's structure cheaply."
    );

    // Cap at 3 000 chars
    if summary.len() > 3_000 {
        summary.truncate(3_000);
        summary.push('…');
    }
    summary
}

// ── execute_agent_loop ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn execute_agent_loop(
    app: AppHandle,
    state: State<'_, AppState>,
    inject_state: State<'_, AgentInjectState>,
    cancel_registry: State<'_, crate::agent_kernel::KernelCancelRegistry>,
    ctx_store: State<'_, WorkspaceContextStore>,
    tool_state: State<'_, SessionToolState>,
    input: AgentLoopInput,
) -> Result<AgentLoopRunResult, String> {
    // AUDIT-MED-003: Governance posture check at every IDE agent execution boundary.
    // Queries the same governance_state table that verify_governance_internal writes to.
    // Fail-closed: if any file is tampered and not opted-out, block the entire agent loop.
    // FAIL-12: Return specific tampered file names so user can identify and fix the issue.
    let tampered_files: Vec<String> = sqlx::query(
        "SELECT file_path FROM governance_state WHERE status='tampered' AND user_opted_out=0",
    )
    .fetch_all(&*state.pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|r| r.try_get::<String, _>("file_path").ok())
    .collect();
    if !tampered_files.is_empty() {
        return Err(format!(
            "Agent loop blocked: {} governance file(s) have been tampered with:\n{}\n\n\
             Go to Settings → Governance → \"Recalculate Hashes\" to restore your governance posture, \
             or use the opt-out toggle next to each file if the change was intentional.",
            tampered_files.len(),
            tampered_files.iter().map(|f| format!("  • {f}")).collect::<Vec<_>>().join("\n")
        ));
    }

    let sid = input.session_id.clone();
    let ws = input.workspace_path.clone();
    let allow_write = input.allow_write.unwrap_or(false);
    let allow_terminal = input.allow_terminal.unwrap_or(false);
    let auto_approve_commands = input.auto_approve_commands.unwrap_or(false);
    let per_file_confirm = input.per_file_confirm.unwrap_or(false);
    let delegation_depth = input.delegation_depth.unwrap_or(0);
    let max_delegation_depth = input.max_depth.unwrap_or(0).min(5);
    let subagent_model_ids = input.subagent_model_ids.clone().unwrap_or_default();
    let allow_subagents = max_delegation_depth > 0
        && delegation_depth < max_delegation_depth
        && !subagent_model_ids.is_empty();
    let coe_active = input.coe_active.unwrap_or(false);
    // 0 means "unlimited" from the frontend — clamp to HARD_MAX_TURNS.
    let raw_budget = input.max_tool_calls.unwrap_or(DEFAULT_MAX_TURNS);
    let budget = if raw_budget == 0 {
        HARD_MAX_TURNS
    } else {
        raw_budget.min(HARD_MAX_TURNS)
    };
    let subagent_runtime = if allow_subagents {
        Some(SubagentRuntime {
            app_state: state.clone(),
            inject_state: inject_state.clone(),
            cancel_registry: cancel_registry.clone(),
            ctx_store: ctx_store.clone(),
            tool_state: tool_state.clone(),
            current_model_id: input.model_id.clone(),
            delegation_depth,
            max_delegation_depth,
            subagent_model_ids: subagent_model_ids.clone(),
            auto_approve_commands,
            per_file_confirm,
            max_tool_calls: budget.min(120).max(10),
        })
    } else {
        None
    };

    // ── Load model row ──────────────────────────────────────────────────────
    let row = sqlx::query(
        "SELECT provider_type, endpoint_url, api_key_ref, model_name,
                max_context_tokens, effective_context_tokens
         FROM models WHERE id = ?",
    )
    .bind(&input.model_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model not found: {}", input.model_id))?;

    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let endpoint_url: String = row.try_get("endpoint_url").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let event_model_id = input.model_id.clone();
    let event_model_name = model_name.clone();
    let max_context_tokens: Option<i64> = row.try_get("max_context_tokens").ok().flatten();
    let effective_context_tokens: Option<i64> =
        row.try_get("effective_context_tokens").ok().flatten();

    // ── Resolve API key via credential resolver (falls back to direct lookup) ──
    let key_ref = if !api_key_ref.is_empty() {
        api_key_ref.as_str()
    } else {
        input.model_id.as_str()
    };
    let api_key = {
        // Try the credential resolver first — it handles canonical refs and
        // legacy aliases (direct_key_*, openrouter_key, etc.) correctly.
        let cred =
            crate::phase2_credential_resolver::CredentialResolver::resolve(&*state.pool, key_ref)
                .await;
        match cred {
            Ok(c) if !c.secret.is_empty() => c.secret,
            _ => {
                // Resolver returned empty or failed — direct fallback for
                // models not yet in the normalized catalog.
                retrieve_key(key_ref).await.unwrap_or_default()
            }
        }
    };

    // ── Determine provider family ───────────────────────────────────────────
    let is_anthropic = provider_type == "anthropic";

    // Build base URL
    let mut base_url = if matches!(provider_type.as_str(), "llama_cpp" | "bitnet") {
        String::new()
    } else {
        resolve_base_url(&provider_type, &endpoint_url)?
    };
    if provider_type == "ollama" {
        crate::commands::ollama_server::ensure_ollama_running(&app).await?;
    }

    // ── Build HTTP client ───────────────────────────────────────────────────
    // Only a connect timeout — no total timeout.  Streaming responses keep bytes
    // flowing for as long as the model is generating; a total timeout would abort
    // mid-stream on long audit / code-generation turns.
    if matches!(provider_type.as_str(), "llama_cpp" | "bitnet") {
        crate::commands::bitnet_server::start_bitnet_server(
            app.clone(),
            Some(model_name.clone()),
            None,
            None,
        )
        .await
        .map_err(|e| format!("llama.cpp local runtime could not start for '{model_name}': {e}"))?;
        base_url = format!(
            "http://127.0.0.1:{}/v1",
            crate::commands::bitnet_server::actual_port()
        );
    }

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    // Tool definitions are rebuilt each turn inside the loop to pick up session tools.
    // (J1: define_session_tool registers new tools mid-session; turn_tools is computed per-turn.)

    // ── Build initial message list ──────────────────────────────────────────
    // (sys prompt is built below, after audit-task detection)

    // If continuation_messages is provided, seed from the prior run's full message array
    // and append the new user prompt on top.  Otherwise, build fresh from scratch.
    let mut messages: Vec<serde_json::Value> = if let Some(mut cont) = input.continuation_messages {
        // FAIL-05: Pre-prune the continuation snapshot before the first API call.
        // The snapshot may have been taken at the point of a context overflow 400.
        // Without pruning here, the first call retries with identical oversized context.
        prune_old_tool_results(&mut cont, KEEP_RECENT_MSGS);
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
    let _ = load_workspace_tools_into_session(&tool_state, &ws, &sid).await;

    // ── Register a fresh cancel flag for this session ───────────────────────
    let cancel_flag = cancel_registry.register(&sid).await;
    let _cancel_cleanup = cancel_registry.cleanup_guard(&sid, Arc::clone(&cancel_flag));

    // ── Smart system prompt — audit-aware ──────────────────────────────────
    // Detect audit/review tasks and inject a structured efficiency protocol.
    let prompt_lower = input.prompt.to_lowercase();
    let is_audit_task = [
        "audit",
        "review",
        "check for",
        "analyze",
        "scan",
        "inspect",
        "what's wrong",
        "find bugs",
        "find issues",
        "what problems",
    ]
    .iter()
    .any(|kw| prompt_lower.contains(kw));

    let plan_first = input.plan_first.unwrap_or(false);
    let open_project_root_snapshot = load_open_project_root_snapshot(&ws);
    let startup_max_tokens = model_max_output_tokens(&model_name);
    let startup_capability_packet = build_agent_startup_capability_packet(
        &ws,
        &model_name,
        &provider_type,
        allow_write,
        allow_terminal,
        auto_approve_commands,
        per_file_confirm,
        allow_subagents,
        budget,
        startup_max_tokens,
        max_context_tokens,
        effective_context_tokens,
    );

    let base_sys = {
        let base = format!(
            "You are an expert software engineer with full read/write access to the workspace at '{ws}'. \
             Use your tools to read files, search code, and investigate before answering. \
             Always ground your answers in actual file contents — do not guess. \
             Do not mix prose with tool JSON. Prefer native tool calls and call IDE tools directly. \
             Be concise — avoid restating file contents in your responses. \
             Use search_index and outline_file to navigate; only read_file when you need the actual code body."
        );
        let mut prompt = if is_audit_task {
            // C6-1: Structured audit format — required sections + severity tagging
            // ROOT-5: Emphasise conciseness over thoroughness to prevent context explosion
            // ROOT-8: get_diagnostics is conditional — only mention if tsconfig/Cargo found
            let diag_step = {
                let has_ts = std::path::Path::new(&ws).join("tsconfig.json").exists()
                    || std::path::Path::new(&ws).join("package.json").exists();
                let has_rust = std::path::Path::new(&ws).join("Cargo.toml").exists()
                    || std::path::Path::new(&ws)
                        .join("src-tauri")
                        .join("Cargo.toml")
                        .exists();
                if has_ts || has_rust {
                    "3. get_diagnostics — compiler errors are the highest-signal findings; do this ONCE\n"
                } else {
                    "3. (skip get_diagnostics — no Cargo.toml or tsconfig.json detected)\n"
                }
            };
            format!("{base}\n\n\
                ## Audit Protocol — follow this order strictly:\n\
                1. git_status — see which files changed (the diff is your audit target)\n\
                2. git_diff — read what changed before anything else\n\
                {diag_step}\
                4. search_index(keyword) — find relevant files instantly, no I/O cost\n\
                5. outline_file — scan structure first, read_file only for bodies you must inspect\n\
                6. agent_note(finding) — save each finding immediately; notes survive context pruning\n\
                7. Every 20 distinct file reads, save an agent_note checkpoint with findings and remaining scope; continue in focused batches until the requested audit scope is covered.\n\
                8. To save the report use write_file — NEVER use run_command or mkdir to create files.\n\
                9. Produce your report in EXACTLY this format:\n\n\
                ## 🔴 Errors\n\
                (each: `🔴 file:line — description`)\n\
                ## 🟡 Warnings\n\
                (style issues, dead code)\n\
                ## 🔵 Code Quality\n\
                (architecture, patterns)\n\
                ## 🔒 Security\n\
                (omit section if nothing found)\n\
                ## 💡 Recommendations\n\
                (ordered by impact)\n\n\
                Severity: 🔴 Critical · 🟡 Warning · 🔵 Info\n\
                Keep all responses brief — one sentence per tool call rationale.")
        } else {
            base
        };
        prompt.push_str(&format!(
            "\n\n## IDE Workspace Contract\n\
             The folder open in the left IDE Explorer is the project/workspace root: '{ws}'.\n\
             {open_project_root_snapshot}\n\
             Never ask the user to provide the project folder, file tree, or working directory.\n\
             Do not use `run_command` for `ls`, `dir`, or simple file listing; use list_dir.\n\
             Parent traversal requires explicit user authorization.\n\
             The current agent working folder is the project root unless a tool result says Agent working directory is now different.\n\
             For build/app/game requests, scaffolding is not completion. Hello World must be followed by real requested behavior.\n\
             Placeholder/stub content is not a valid implementation."
        ));
        // K1-1: Confidence tagging — agent signals low-confidence claims inline
        prompt.push_str(&startup_capability_packet);
        prompt.push_str("\n\n## Confidence Tagging (use when uncertain)\n\
            When your confidence in a claim is below 70%, wrap it in `<uncertain reason='...'>...</uncertain>` tags.\n\
            Example: <uncertain reason='have not seen the full call chain'>This may be recursive</uncertain>\n\
            High-confidence claims backed by file evidence need no special markup.");
        if allow_subagents {
            let remaining_depth = max_delegation_depth.saturating_sub(delegation_depth);
            prompt.push_str(&format!(
                "\n\n## Orchestra Subagent Delegation\n\
                 You may call `delegate_subagent` for focused subtasks that benefit from another governed agent. \
                 Delegated subagents inherit your permissions only: write_files={allow_write}, run_commands={allow_terminal}. \
                 Current delegation depth is {delegation_depth}; maximum depth is {max_delegation_depth}; remaining nested levels: {remaining_depth}. \
                 Use delegation sparingly and give each subagent a concrete, verifiable task."
            ));
        }
        // B2-1: Plan-First mode — agent must plan before executing any tools
        if plan_first {
            prompt.push_str("\n\n## \u{1f5fa} Plan-First Mode (REQUIRED)\n\
                Before calling ANY tools, write your full approach under the heading '## \u{1f5fa} My Plan'.\n\
                Include: (1) numbered list of every action, (2) which tools in what order, (3) estimated tool count ~N.\n\
                Your plan is the ONLY thing in your first response \u{2014} do NOT call any tools yet.\n\
                Stop after the plan. The human will approve before you execute.");
        }
        prompt
    };

    let mut extra_sys = input.system_prompt.clone().unwrap_or_default();
    extra_sys.push_str("\n\n## Session Mode Instructions\n\
        Prefer native tool calls. If the selected model cannot call tools natively, output exactly one real JSON object for one available file, search, diagnostic, browser, or run action with all required arguments; no markdown fence, no examples, no placeholders. \
        Do not output handoff notes, memory probes, tool-authoring requests, or fake tool examples. \
        Project memory is per workspace; use update_project_memory only after reading the current project memory and only when the user asked for durable memory.");
    if model_has_uncertain_ide_tool_calling(&model_name) {
        extra_sys.push_str(&chat_action_tool_protocol(allow_write, allow_terminal));
    }
    let sys = format!("{base_sys}\n\n---\n## Session Mode Instructions\n{extra_sys}\n---");

    // ── Model-aware output token budget (C5-1) ─────────────────────────────
    let max_tokens = model_max_output_tokens(&model_name);

    // ── G2-1 / G2-6 / H2-1: Build memory context concurrently ────────────
    // All three are read-only DB + filesystem operations — safe to run together.
    let (memory_ctx, changed_briefing) = tokio::join!(
        agent_memory::inject_memory_context(&ws),
        agent_memory::what_changed_briefing(&ws),
    );

    // C1-2: Inject workspace map summary (if index has been built)
    let workspace_map = load_workspace_summary(&ws);

    // P1-2: Read project personality and build temperament injection block
    let temperament_block = if let Some(personality) = agent_memory::read_project_personality(&ws) {
        if let Some(t) = personality["temperament"].as_str() {
            let hint = match t {
                "conservative" =>
                    "Prioritize verification over speed. Run diagnostics before any write_file. \
                     Flag uncertainty more frequently. Ask for confirmation on structural changes.",
                "safety-critical" =>
                    "Never use write_file without proposing a rollback plan first. \
                     Explicitly ask the human to verify every significant change. \
                     Treat every file write as a potential point of failure.",
                "velocity-focused" =>
                    "Compress planning, skip unnecessary multi-step investigation. \
                     Prefer direct implementation. Minimize pre-write validation for low-risk changes.",
                "audit-heavy" =>
                    "Auto-apply the structured audit format. Produce high-detail reports. \
                     Use search_index before every file cluster you read. \
                     Always check git_diff before anything else.",
                "exploratory" =>
                    "This project explores broadly. Cover wide ground before committing to a direction. \
                     Use search_index and outline_file extensively before reading full files.",
                _ => "",  // experimental — no constraint
            };
            if hint.is_empty() {
                String::new()
            } else {
                format!("\n\n---\n## 🧩 Project Temperament: {t}\n{hint}\n---")
            }
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    // Q1-4: Evidence-weighted trust profile — injected once at session start.
    // The frontend pre-fetches historical domain success rates and supplies a one-line hint.
    let trust_block = input
        .domain_trust_hint
        .as_deref()
        .map(|h| format!("\n\n{h}"))
        .unwrap_or_default();

    // Read DIRECTIVES.md from workspace root and enforce its contents.
    // The file lets project owners declare hard rules the agent must follow.
    let directives_block = {
        let directives_path = std::path::Path::new(&ws).join("DIRECTIVES.md");
        if directives_path.exists() {
            match std::fs::read_to_string(&directives_path) {
                Ok(content) if !content.trim().is_empty() => {
                    let trimmed = crate::text_utils::truncate_bytes(content.trim(), 4_000);
                    format!(
                        "\n\n---\n## 📋 Project Directives (DIRECTIVES.md)\n\
                         These rules are MANDATORY. Follow them in addition to your base instructions.\n\n\
                         {trimmed}\n---"
                    )
                }
                _ => String::new(),
            }
        } else {
            String::new()
        }
    };

    // Append memory context + workspace map + temperament + trust + directives.
    let sys = format!("{sys}{memory_ctx}{changed_briefing}{workspace_map}{temperament_block}{trust_block}{directives_block}");

    // G3-0: Log SESSION_START to the UUID ledger
    let session_start_uuid = agent_memory::append_ledger_event(
        Some(&sid),
        agent_memory::EV_SESSION_START,
        Some(json!({
            "task":  input.prompt,
            "model": model_name,
        })),
    )
    .await;
    let _ = session_start_uuid; // stored in ledger; not used in loop itself

    // ── Agent loop ─────────────────────────────────────────────────────────
    let mut tool_calls_made: u32 = 0;
    let mut turns_made: u32 = 0;
    let mut total_input: u64 = 0;
    let mut total_output: u64 = 0;
    // File-read deduplication: path → (content, turn_first_read)
    let mut file_cache: std::collections::HashMap<String, (String, u32)> =
        std::collections::HashMap::new();
    // ROOT-3: In-memory loop detection — track (tool_name + key_arg) fingerprints
    // consecutive_same_call counts consecutive identical tool calls; reset on any different call
    let mut last_tool_fingerprint: Option<String> = None;
    let mut consecutive_same_call: u32 = 0;
    // ROOT-6: Files-read counter for audit loop guard
    let mut distinct_files_read: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    // Session working memory — survives context pruning; injected into sys prompt each turn
    let mut agent_notes: Vec<String> = Vec::new();
    let mut transcript_text = String::new();
    // G1-2 / C3-1: Track files modified during this session for the session summary
    let mut files_modified_this_session: Vec<String> = Vec::new();

    // ── Sprint 8: Collaboration Intelligence tracking ─────────────────────
    // L1-2: Clarification events — user mid-run corrections ("no,", "wait,", "actually," …)
    let mut clarification_count: u32 = 0;
    // M1-2: Backtrack events — file re-read > 3× in same session
    let mut backtrack_count: u32 = 0;
    // M1-2: Per-file read counts (separate from file_cache — tracks total reads, not caches)
    let mut file_read_counts: std::collections::HashMap<String, u32> =
        std::collections::HashMap::new();
    // N1-1: Consecutive turns where agent's recently-touched dirs diverge from human's active dir
    let mut consecutive_divergence_turns: u32 = 0;
    // N1-1: Agent's most recently accessed file paths (sliding window of last 5)
    let mut agent_recent_files: std::collections::VecDeque<String> =
        std::collections::VecDeque::new();
    // N1-2: Emit divergence event at most once every 5 turns to avoid spam
    let mut last_divergence_emit_turn: u32 = 0;

    // ── Sprint 9: Project Intelligence tracking ───────────────────────────
    // K1-3: Count <uncertain> tags produced by the model during this session
    let mut uncertainty_count: u32 = 0;
    // Q1-1: Primary domain for this session — detected at end from files + prompt
    // (stored here so both done and cancel paths write the same value)
    let session_start_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    // ── AI-and-Me: Phase 1 tracking variables ────────────────────────────
    // 1-B: Reorientation detection — track file cluster the agent is working in
    let mut reorientation_count: u32 = 0;
    let mut current_file_cluster: Option<String> = None; // dominant dir in last N tool calls
    let mut calls_in_current_cluster: u32 = 0;
    // 1-C: Momentum score — forward vs friction signals
    let mut momentum_forward: u32 = 0; // new file reads, writes, notes
    let mut momentum_friction: u32 = 0; // cache hits, repeated cmds, clarifications
    let mut last_run_command: Option<String> = None; // detect duplicate commands
                                                     // 1-D: Audit quality — which quality tools were used during this session
    let mut audit_tools_used: std::collections::HashSet<String> = std::collections::HashSet::new();

    loop {
        // ── Check inject queue ────────────────────────────────────────────
        // Drain any messages the user typed into the running agent's input box.
        // Injected messages are merged into the conversation before the model call.
        {
            let mut queues = inject_state.queues.lock().await;
            if let Some(injected) = queues.get_mut(&sid) {
                // drain all queued messages into local vec
                let drained: Vec<String> = std::mem::take(injected);
                drop(queues); // release lock before emit
                for msg_text in drained {
                    // L1-2: Detect clarification / correction events from mid-run inject messages.
                    // These signal that the agent diverged from the user's intent — decrement sync.
                    {
                        let msg_lower = msg_text.to_lowercase();
                        let is_clarification = msg_lower.starts_with("no,")
                            || msg_lower.starts_with("no ")
                            || msg_lower.starts_with("wait,")
                            || msg_lower.starts_with("actually,")
                            || msg_lower.starts_with("actually ")
                            || msg_lower.contains("i meant")
                            || msg_lower.contains("that's wrong")
                            || msg_lower.contains("thats wrong")
                            || msg_lower.contains("not what i")
                            || msg_lower.contains("stop,")
                            || msg_lower.starts_with("wrong,");
                        if is_clarification {
                            clarification_count += 1;
                            let _ = agent_memory::append_ledger_event(
                                Some(&sid),
                                "CLARIFICATION_EVENT",
                                Some(serde_json::json!({ "message": &msg_text })),
                            )
                            .await;
                        }
                    }
                    let _ = app.emit(
                        "agent:injected_message",
                        EvInjectedMessage {
                            session_id: sid.clone(),
                            message: msg_text.clone(),
                        },
                    );
                    // Splice into messages as a user turn.
                    // For Anthropic: if last message is a user turn (tool results), merge into it.
                    // For OpenAI: just append a new user message.
                    if is_anthropic {
                        let should_merge =
                            messages.last().and_then(|m| m["role"].as_str()) == Some("user");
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

        // ── Check cancel flag ─────────────────────────────────────────────
        // The user clicked Stop — save a snapshot and exit cleanly so the next
        // run can continue from exactly where we left off.
        if cancel_flag.load(Ordering::Relaxed) {
            let snapshot = serde_json::to_string(&messages).unwrap_or_default();
            let _ = app.emit(
                "agent:messages_snapshot",
                EvMessagesSnapshot {
                    session_id: sid.clone(),
                    messages_json: snapshot,
                },
            );
            // Save partial session summary + log run + compute temperament (fire-and-forget)
            {
                let sync = compute_sync_score(clarification_count, backtrack_count, turns_made);
                let domain = detect_run_domain(&input.prompt, &files_modified_this_session);
                let duration_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as i64
                    - session_start_ms;
                let momentum = compute_momentum_score(momentum_forward, momentum_friction);
                let audit_q = if is_audit_task {
                    compute_audit_quality(&audit_tools_used, agent_notes.len() as u32)
                } else {
                    0
                };
                let summary_input = agent_memory::SessionSummaryInput {
                    session_id: sid.clone(),
                    task: format!("[Stopped] {}", input.prompt),
                    model: model_name.clone(),
                    files_modified: files_modified_this_session.clone(),
                    key_findings: agent_notes.clone(),
                    turn_count: turns_made,
                    tool_call_count: tool_calls_made,
                    workspace_path: ws.clone(),
                    sync_score: sync,
                    clarification_count,
                    backtrack_count,
                    momentum_score: momentum,
                    reorientation_count,
                    audit_quality: audit_q,
                    messages_json: Some(serde_json::to_string(&messages).unwrap_or_default()),
                };
                tokio::spawn(agent_memory::write_session_summary(summary_input));
                // Q1-1: Log to model_scores.db
                let mn = model_name.clone();
                let pt = provider_type.clone();
                let mid = input.model_id.clone();
                let dom = domain.clone();
                let unc = uncertainty_count;
                tokio::spawn(async move {
                    crate::score_store::log_agent_session(
                        &mn,
                        &pt,
                        &mid,
                        &dom,
                        duration_ms,
                        0,
                        0,
                        false,
                        None,
                        unc,
                        sync,
                    )
                    .await;
                });
                // P1-1: Recompute project temperament
                let ws_c = ws.clone();
                tokio::spawn(async move {
                    agent_memory::compute_project_temperament(&ws_c).await;
                });
            }
            let _ = app.emit("agent:error", EvError {
                session_id: sid.clone(),
                model_id: event_model_id.clone(),
                model_name: event_model_name.clone(),
                message: "Agent stopped by user. Click Send again to continue from where it left off.".to_string(),
            });
            return Ok(build_agent_loop_result(
                &sid,
                "stopped",
                &transcript_text,
                Some(
                    "Agent stopped by user. Click Send again to continue from where it left off."
                        .to_string(),
                ),
                &messages,
                tool_calls_made,
                turns_made,
                total_input,
                total_output,
                &files_modified_this_session,
                &agent_notes,
            ));
        }

        if tool_calls_made >= budget {
            let msg = format!(
                "Tool call budget ({budget}) reached. Stopping to prevent runaway execution."
            );
            let snapshot = serde_json::to_string(&messages).unwrap_or_default();
            let _ = app.emit(
                "agent:messages_snapshot",
                EvMessagesSnapshot {
                    session_id: sid.clone(),
                    messages_json: snapshot,
                },
            );
            let _ = app.emit(
                "agent:error",
                EvError {
                    session_id: sid.clone(),
                    model_id: event_model_id.clone(),
                    model_name: event_model_name.clone(),
                    message: msg.clone(),
                },
            );
            return Ok(build_agent_loop_result(
                &sid,
                "budget_exhausted",
                &transcript_text,
                Some(msg),
                &messages,
                tool_calls_made,
                turns_made,
                total_input,
                total_output,
                &files_modified_this_session,
                &agent_notes,
            ));
        }

        // ── Build effective system prompt (notes + COE ambient context each turn) ─
        // agent_note calls accumulate in agent_notes; they are prepended to the
        // system prompt so findings survive context pruning of old tool results.
        // C2: When COE is active, also inject current human workspace state.
        let notes_block = if agent_notes.is_empty() {
            String::new()
        } else {
            // FAIL-08: Cap notes block at 8,000 chars — 50 notes × 500 chars = 25K uncapped.
            // Keep most recent notes (highest index) if truncating.
            const MAX_NOTES_BLOCK: usize = 8_000;
            let full_block = agent_notes
                .iter()
                .enumerate()
                .map(|(i, n)| format!("{}. {n}", i + 1))
                .collect::<Vec<_>>()
                .join("\n");
            let notes_content = if full_block.len() > MAX_NOTES_BLOCK {
                let trimmed: String = full_block
                    .chars()
                    .rev()
                    .take(MAX_NOTES_BLOCK)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
                format!("[…older notes truncated…]\n{trimmed}")
            } else {
                full_block
            };
            format!("\n\n---\n## Your Working Notes (from agent_note — survive context pruning)\n{notes_content}")
        };

        // C2: COE ambient context — where the human is right now (live)
        let ambient_block = if coe_active {
            let ctx_map = ctx_store.contexts.lock().await;
            if let Some(ctx) = ctx_map.get(&sid) {
                let mut parts: Vec<String> = Vec::new();
                if let Some(ref f) = ctx.active_file {
                    if !f.is_empty() {
                        parts.push(format!("Active file: {f}"));
                    }
                }
                if let Some(l) = ctx.active_line {
                    parts.push(format!("Cursor at line: {l}"));
                }
                if let Some(ref u) = ctx.webview2_url {
                    if !u.is_empty() {
                        parts.push(format!("Browser open at: {u}"));
                    }
                }
                if parts.is_empty() {
                    String::new()
                } else {
                    format!(
                        "\n\n---\n## 🔴 COE — Human Current Focus (live, recency wins)\n{}\n---",
                        parts.join("\n")
                    )
                }
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        // C4-1: Context budget hint — FAIL-09 fix: include system prompt size in estimate.
        // The sys prompt can be 40K+ chars and was previously excluded, causing severe underreporting.
        let sys_chars = sys.len(); // base sys (pre-notes; full effective_sys computed below)
        let msg_chars = estimate_context_chars(&messages);
        let ctx_chars = msg_chars + sys_chars;
        let ctx_pct = ((ctx_chars as f64 / MAX_CONTEXT_CHARS as f64) * 100.0).round() as u32;
        let budget_hint = format!(
            "\n\n[Context budget: ~{}K / {}K chars used ({ctx_pct}%) — sys:{}K msgs:{}K — pruning at 100%]",
            ctx_chars / 1000, MAX_CONTEXT_CHARS / 1000,
            sys_chars / 1000, msg_chars / 1000
        );

        // ── Sprint 8: Collaboration Intelligence system prompt injections ──

        // M1-3/M1-4: Momentum-adaptive response compression.
        // Momentum score is a simple heuristic from clarification density + backtrack rate.
        // High momentum (low friction) → brief responses. Low momentum → summarize + reorient.
        let momentum_hint = if turns_made > 3 {
            let friction = clarification_count + backtrack_count;
            if friction == 0 {
                "\n\n[Momentum: HIGH — keep responses concise and focused; avoid restating context.]"
                    .to_string()
            } else if friction >= 3 {
                format!(
                    "\n\n[Momentum: LOW ({} correction(s), {} backtrack(s)) — \
                     slow down, summarize what you know so far, and re-confirm direction before proceeding.]",
                    clarification_count, backtrack_count
                )
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        // N1-3: Divergence injection — tell agent when human focus diverged from agent focus.
        let divergence_hint = if consecutive_divergence_turns >= 3 {
            if let Some(human_file) = {
                let ctx_map = ctx_store.contexts.lock().await;
                ctx_map.get(&sid).and_then(|c| c.active_file.clone())
            } {
                format!(
                    "\n\n[Attention: The user currently has `{}` open. \
                     Your recent work has been in a different area. \
                     Consider whether you should refocus on what the user is looking at.]",
                    human_file
                )
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        // O1-3: Cognitive load adaptation from frontend signals.
        let load_hint = match input.user_context_hint.as_deref() {
            Some("overloaded") => "\n\n[User appears cognitively overloaded — \
                use bullet points, short sentences, and visual structure. \
                Defer non-urgent suggestions. Do not add new complexity this turn.]"
                .to_string(),
            Some("elevated") => "\n\n[User may be under elevated cognitive load — \
                keep responses shorter than usual and avoid tangential observations.]"
                .to_string(),
            _ => String::new(),
        };

        let mut effective_sys = format!("{sys}{notes_block}{ambient_block}{budget_hint}{momentum_hint}{divergence_hint}{load_hint}");

        // FAIL-17: Guard total system prompt size. Local models (Ollama) have 4K–8K context;
        // a 40K+ char system prompt causes immediate context-length errors before any message.
        // For all models, cap at 20K chars. Strip components in reverse-priority order.
        const MAX_SYS_CHARS: usize = 20_000;
        if effective_sys.len() > MAX_SYS_CHARS {
            // Rebuild without optional components until under limit
            for stripped in [&load_hint as &str, &divergence_hint, &momentum_hint] {
                if effective_sys.len() <= MAX_SYS_CHARS {
                    break;
                }
                effective_sys = effective_sys.replacen(stripped, "", 1);
            }
            // If still over, hard-truncate with a note
            if effective_sys.len() > MAX_SYS_CHARS {
                effective_sys.truncate(MAX_SYS_CHARS);
                effective_sys.push_str("\n[system prompt truncated — context budget conserved]");
            }
        }

        // J1: Rebuild tool list each turn to pick up session tools registered mid-session.
        let turn_tools = {
            let mut base = if is_anthropic {
                build_tools_anthropic(allow_write, allow_terminal, allow_subagents)
            } else {
                build_tools_openai(allow_write, allow_terminal, allow_subagents)
            };
            let st = tool_state.tools.lock().await;
            if let Some(session_tools) = st.get(&sid) {
                for def in session_tools {
                    if is_anthropic {
                        base.as_array_mut().map(|a| {
                            a.push(json!({
                            "name": def.name,
                            "description": format!("⚡ Session tool: {}", def.description),
                            "input_schema": { "type": "object", "properties": {}, "required": [] }
                        }))
                        });
                    } else {
                        base.as_array_mut().map(|a| {
                            a.push(json!({
                            "type": "function",
                            "function": {
                                "name": def.name,
                                "description": format!("⚡ Session tool: {}", def.description),
                                "parameters": { "type": "object", "properties": {}, "required": [] }
                            }
                        }))
                        });
                    }
                }
            }
            if model_has_uncertain_ide_tool_calling(&model_name) {
                retain_core_coding_tools_for_uncertain_model(&base)
            } else {
                base
            }
        };
        // Contract marker: let use_native_tools = !model_has_uncertain_ide_tool_calling(model_name)
        let use_native_tools = !model_has_uncertain_ide_tool_calling(&model_name);
        if !use_native_tools {
            let _ = app.emit(
                "agent:status",
                json!({
                    "session_id": &sid,
                    "message": "Tool-calling uncertain model requested guarded core-tool fallback."
                }),
            );
        }
        let model_tools = if use_native_tools {
            turn_tools.clone()
        } else {
            json!([])
        };

        // ── Call the model (streaming) ────────────────────────────────────
        // Text chunks are emitted to the frontend as they arrive.
        // StreamResult carries the accumulated text + tool calls + token counts.
        // E2-3: Retry on transient 5xx / connection-reset (max 2 retries, exponential backoff).
        let turn_started_at = std::time::Instant::now();
        let mut stream_result = if is_anthropic {
            call_anthropic_stream(
                &app,
                &sid,
                &client,
                &base_url,
                &api_key,
                &model_name,
                &effective_sys,
                &messages,
                &model_tools,
                max_tokens,
                &cancel_flag,
            )
            .await
        } else if provider_type == "ollama" {
            call_ollama_native_stream(
                &app,
                &sid,
                &client,
                &base_url,
                &model_name,
                &effective_sys,
                &messages,
                &model_tools,
                max_tokens,
                &cancel_flag,
            )
            .await
        } else {
            call_openai_stream(
                &app,
                &sid,
                &client,
                &base_url,
                &api_key,
                &model_name,
                &effective_sys,
                &messages,
                &model_tools,
                max_tokens,
                &cancel_flag,
            )
            .await
        };
        for retry_num in 1u32..=2 {
            let is_transient = match &stream_result {
                Ok(_) => false,
                Err(e) => {
                    e.contains("connection reset")
                        || e.contains(" 503")
                        || e.contains(" 502")
                        || e.contains("524")
                        || e.contains("timed out")
                        || e.contains("timeout")
                }
            };
            if !is_transient {
                break;
            }
            let retry_msg = format!("Network hiccup \u{2014} retrying ({retry_num}/2)\u{2026}");
            let _ = app.emit(
                "agent:status",
                json!({ "session_id": &sid, "message": retry_msg }),
            );
            let delay_secs = if retry_num == 1 { 1u64 } else { 4 };
            tokio::time::sleep(std::time::Duration::from_secs(delay_secs)).await;
            stream_result = if is_anthropic {
                call_anthropic_stream(
                    &app,
                    &sid,
                    &client,
                    &base_url,
                    &api_key,
                    &model_name,
                    &effective_sys,
                    &messages,
                    &model_tools,
                    max_tokens,
                    &cancel_flag,
                )
                .await
            } else if provider_type == "ollama" {
                call_ollama_native_stream(
                    &app,
                    &sid,
                    &client,
                    &base_url,
                    &model_name,
                    &effective_sys,
                    &messages,
                    &model_tools,
                    max_tokens,
                    &cancel_flag,
                )
                .await
            } else {
                call_openai_stream(
                    &app,
                    &sid,
                    &client,
                    &base_url,
                    &api_key,
                    &model_name,
                    &effective_sys,
                    &messages,
                    &model_tools,
                    max_tokens,
                    &cancel_flag,
                )
                .await
            };
        }

        let StreamResult {
            text_parts,
            mut tool_uses,
            input_tokens: turn_in,
            output_tokens: turn_out,
            time_to_first_token_ms,
            provider_context_tokens,
            reasoning_content,
        } = match stream_result {
            Ok(r) => r,
            Err(e) if e == "__CANCELLED__" => {
                // FAIL-02: Mid-stream cancel — emit snapshot and exit cleanly (same as turn-boundary cancel)
                let snapshot = serde_json::to_string(&messages).unwrap_or_default();
                let _ = app.emit(
                    "agent:messages_snapshot",
                    EvMessagesSnapshot {
                        session_id: sid.clone(),
                        messages_json: snapshot,
                    },
                );
                let _ = app.emit(
                    "agent:done",
                    EvDone {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        tool_calls_made,
                        turns_made,
                        total_input_tokens: total_input,
                        total_output_tokens: total_output,
                    },
                );
                return Ok(build_agent_loop_result(
                    &sid,
                    "cancelled",
                    &transcript_text,
                    Some("Agent stream was cancelled.".to_string()),
                    &messages,
                    tool_calls_made,
                    turns_made,
                    total_input,
                    total_output,
                    &files_modified_this_session,
                    &agent_notes,
                ));
            }
            Err(e) => {
                let snapshot = serde_json::to_string(&messages).unwrap_or_default();
                let _ = app.emit(
                    "agent:messages_snapshot",
                    EvMessagesSnapshot {
                        session_id: sid.clone(),
                        messages_json: snapshot,
                    },
                );
                let _ = app.emit(
                    "agent:error",
                    EvError {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        message: e.clone(),
                    },
                );
                return Ok(build_agent_loop_result(
                    &sid,
                    "model_error",
                    &transcript_text,
                    Some(e),
                    &messages,
                    tool_calls_made,
                    turns_made,
                    total_input,
                    total_output,
                    &files_modified_this_session,
                    &agent_notes,
                ));
            }
        };

        // ── K1-3: Count <uncertain> tags in this turn's output ───────────
        for part in &text_parts {
            let mut search = part.as_str();
            while let Some(pos) = search.find("<uncertain") {
                uncertainty_count += 1;
                search = &search[pos + 10..]; // advance past "<uncertain"
            }
        }

        if !text_parts.is_empty() {
            if !transcript_text.is_empty() {
                transcript_text.push_str("\n\n");
            }
            transcript_text.push_str(&text_parts.join("\n\n"));
        }

        if tool_uses.is_empty() {
            let printed_calls = extract_printed_tool_calls(&text_parts.join("\n\n"));
            if !printed_calls.is_empty() {
                match validate_printed_tool_recovery(printed_calls) {
                    Ok(recovered_calls) if !recovered_calls.is_empty() => {
                        let recovered = recovered_calls.len();
                        let _ = app.emit(
                            "agent:status",
                            json!({
                                "session_id": &sid,
                                "message": format!("Recovered {recovered} printed tool request(s) from local model text output.")
                            }),
                        );
                        tool_uses = recovered_calls;
                    }
                    Ok(_) => {}
                    Err(reason) => {
                        let msg = format!("Rejected noisy printed tool batch: {reason}");
                        agent_notes.push(msg.clone());
                        let _ = app.emit(
                            "agent:status",
                            json!({ "session_id": &sid, "message": msg }),
                        );
                    }
                }
            }
        } else if model_has_uncertain_ide_tool_calling(&model_name) && tool_uses.len() > 1 {
            let original_tool_count = tool_uses.len();
            tool_uses = reduce_uncertain_model_tool_batch(tool_uses);
            let _ = app.emit(
                "agent:status",
                json!({
                    "session_id": &sid,
                    "message": format!("Tool-calling uncertain model requested {original_tool_count} tool call(s); executing one core coding action at a time.")
                }),
            );
        }

        // ── Token accounting ─────────────────────────────────────────────
        // (text was already emitted token-by-token during streaming above)
        turns_made += 1;
        total_input += turn_in;
        total_output += turn_out;
        let _ = app.emit(
            "agent:turn_stats",
            EvTurnStats {
                session_id: sid.clone(),
                turn: turns_made,
                input_tokens: turn_in,
                output_tokens: turn_out,
                duration_ms: elapsed_millis_u64(turn_started_at),
                time_to_first_token_ms,
                provider_context_tokens,
                total_input,
                total_output,
            },
        );

        // E2-2: Crash checkpoint — persist full messages snapshot every few turns.
        // Lets the next session detect an interrupted run and offer to resume.
        if turns_made % CHECKPOINT_EVERY_TURNS == 0 {
            let snap_json = serde_json::to_string(&messages).unwrap_or_default();
            let ws_clone = ws.clone();
            tokio::spawn(async move {
                let cp = std::path::PathBuf::from(&ws_clone)
                    .join(".more_ai")
                    .join("checkpoint.json");
                if let Some(parent) = cp.parent() {
                    let _ = tokio::fs::create_dir_all(parent).await;
                }
                let _ = tokio::fs::write(&cp, snap_json).await;
            });
        }

        // ── If no tool calls → done ───────────────────────────────────────
        if tool_uses.is_empty() {
            let final_text = text_parts.join("\n\n");
            if autopilot_completion_needs_more_work(
                &input.prompt,
                &final_text,
                &files_modified_this_session,
            ) && tool_calls_made < budget
            {
                let reason = if looks_like_autopilot_instructional_stop(&final_text) {
                    "Autopilot rejected an instructional stop and is continuing with tools"
                } else {
                    "Autopilot rejected a shallow scaffold and is continuing with implementation"
                };
                let msg = format!(
                    "Autopilot quality gate failed: {reason}. Use IDE tools directly, inspect the project root, write the real requested behavior, and verify it."
                );
                agent_notes.push(msg.clone());
                messages.push(json!({ "role": "assistant", "content": final_text }));
                messages.push(json!({ "role": "user", "content": msg }));
                continue;
            }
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
            let _ = app.emit(
                "agent:messages_snapshot",
                EvMessagesSnapshot {
                    session_id: sid.clone(),
                    messages_json: snapshot,
                },
            );

            // G1-2 / C3-1: Write session summary + log run + compute temperament (fire-and-forget)
            {
                let sync = compute_sync_score(clarification_count, backtrack_count, turns_made);
                let domain = detect_run_domain(&input.prompt, &files_modified_this_session);
                let duration_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as i64
                    - session_start_ms;
                // Estimate cost for log_agent_session
                let cost_usd: Option<f64> = None; // frontend has this; we approximate None here
                let momentum = compute_momentum_score(momentum_forward, momentum_friction);
                let audit_q = if is_audit_task {
                    compute_audit_quality(&audit_tools_used, agent_notes.len() as u32)
                } else {
                    0
                };
                let snap_json = serde_json::to_string(&messages).unwrap_or_default();
                let summary_input = agent_memory::SessionSummaryInput {
                    session_id: sid.clone(),
                    task: input.prompt.clone(),
                    model: model_name.clone(),
                    files_modified: files_modified_this_session.clone(),
                    key_findings: agent_notes.clone(),
                    turn_count: turns_made,
                    tool_call_count: tool_calls_made,
                    workspace_path: ws.clone(),
                    sync_score: sync,
                    clarification_count,
                    backtrack_count,
                    momentum_score: momentum,
                    reorientation_count,
                    audit_quality: audit_q,
                    messages_json: Some(snap_json),
                };
                tokio::spawn(agent_memory::write_session_summary(summary_input));
                // Q1-1: Log IDE session to model_scores.db for domain reliability tracking
                let mn = model_name.clone();
                let pt = provider_type.clone();
                let mid = input.model_id.clone();
                let dom = domain.clone();
                let unc = uncertainty_count;
                let ti = total_input as i64;
                let to_ = total_output as i64;
                tokio::spawn(async move {
                    crate::score_store::log_agent_session(
                        &mn,
                        &pt,
                        &mid,
                        &dom,
                        duration_ms,
                        ti,
                        to_,
                        true,
                        cost_usd,
                        unc,
                        sync,
                    )
                    .await;
                });
                // P1-1: Recompute project temperament from updated sessions
                let ws_c = ws.clone();
                tokio::spawn(async move {
                    agent_memory::compute_project_temperament(&ws_c).await;
                });
            }

            let _ = app.emit(
                "agent:done",
                EvDone {
                    session_id: sid.clone(),
                    model_id: event_model_id.clone(),
                    model_name: event_model_name.clone(),
                    tool_calls_made,
                    turns_made,
                    total_input_tokens: total_input,
                    total_output_tokens: total_output,
                },
            );
            return Ok(build_agent_loop_result(
                &sid,
                "completed",
                &transcript_text,
                None,
                &messages,
                tool_calls_made,
                turns_made,
                total_input,
                total_output,
                &files_modified_this_session,
                &agent_notes,
            ));
        }

        // ── Execute tool calls ────────────────────────────────────────────
        // Append assistant message with tool calls to history
        if is_anthropic {
            let content = build_anthropic_assistant_content(&text_parts, &tool_uses);
            messages.push(json!({ "role": "assistant", "content": content }));
        } else {
            let oai_calls: Vec<serde_json::Value> = tool_uses
                .iter()
                .map(|(id, name, inp)| {
                    json!({
                        "id": id,
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": inp.to_string()
                        }
                    })
                })
                .collect();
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

        // ── C2-1: Parallel tool execution ────────────────────────────────────
        // If ALL tool calls in this batch are read-only (no cache mutation, no
        // writes, no notes), run them concurrently via join_all for 3–5× speedup.
        // Sequential path handles read_file (cache), write_file, run_command, agent_note.
        let all_parallel_safe = tool_uses.len() > 1
            && tool_uses
                .iter()
                .all(|(_, name, _)| PARALLEL_SAFE_TOOLS.contains(&name.as_str()));

        if all_parallel_safe {
            // Emit all tool_call events first to keep UI ordering correct
            for (call_id, tool_name, tool_input) in &tool_uses {
                tool_calls_made += 1;
                let _ = app.emit(
                    "agent:tool_call",
                    EvToolCall {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        call_id: call_id.clone(),
                        tool_name: tool_name.clone(),
                        tool_input_json: tool_input.to_string(),
                    },
                );
            }

            // Clone shared data for the async move blocks
            let pool_clone = (*state.pool).clone();
            let app_clone = app.clone();
            let tools_arc = tool_state.tools.clone();
            let pending_arc = tool_state.pending.clone();
            let futs: Vec<_> = tool_uses
                .iter()
                .map(|(_, tool_name, tool_input)| {
                    let pool = pool_clone.clone();
                    let app = app_clone.clone();
                    let ws = ws.clone();
                    let sid = sid.clone();
                    let tool_name = tool_name.clone();
                    let tool_input = tool_input.clone();
                    let subagent_runtime = subagent_runtime.clone();
                    let par_tool_state = SessionToolState {
                        tools: tools_arc.clone(),
                        pending: pending_arc.clone(),
                    };
                    async move {
                        let mut dummy_notes: Vec<String> = Vec::new();
                        execute_tool(
                            &tool_name,
                            &tool_input,
                            &ws,
                            allow_write,
                            allow_terminal,
                            &pool,
                            &sid,
                            &app,
                            &mut dummy_notes,
                            &par_tool_state,
                            subagent_runtime,
                        )
                        .await
                    }
                })
                .collect();

            let par_results: Vec<Result<String, String>> = futures::future::join_all(futs).await;

            // Emit results and build messages in the original call order
            for ((call_id, tool_name, tool_input), result) in
                tool_uses.iter().zip(par_results.into_iter())
            {
                let (result_text, is_error) = match result {
                    Ok(s) => (s, false),
                    Err(e) => (e, true),
                };

                // FAIL-06: Apply loop-guard and file-read tracking for parallel path too
                // (sequential path does this post-execute; parallel used dummy_notes and discarded)
                if !is_error {
                    let key_arg = match tool_name.as_str() {
                        "read_file" | "outline_file" => {
                            tool_input["path"].as_str().unwrap_or("").to_string()
                        }
                        "search_index" => tool_input["query"].as_str().unwrap_or("").to_string(),
                        _ => String::new(),
                    };
                    if !key_arg.is_empty() {
                        let fingerprint = format!("{tool_name}:{key_arg}");
                        if last_tool_fingerprint.as_deref() == Some(&fingerprint) {
                            consecutive_same_call += 1;
                            if consecutive_same_call >= 2 {
                                agent_notes.push(format!(
                                    "\n\n⚠ [LOOP GUARD] You have called `{tool_name}` with the same args {} consecutive time(s). Stop immediately.",
                                    consecutive_same_call + 1
                                ));
                            }
                        } else {
                            consecutive_same_call = 0;
                            last_tool_fingerprint = Some(fingerprint);
                        }
                    }
                    if tool_name == "read_file" || tool_name == "outline_file" {
                        let rel = tool_input["path"].as_str().unwrap_or("").to_string();
                        if !rel.is_empty() {
                            distinct_files_read.insert(rel);
                        }
                        let n = distinct_files_read.len();
                        if is_audit_task && n > 0 && n % AUDIT_FILE_READ_CHECKPOINT == 0 {
                            agent_notes.push(format!(
                                "\n\n[AUDIT CHECKPOINT] {n} distinct files reviewed. \
                                 Save concise findings with agent_note, summarize remaining scope, \
                                 then continue only with targeted search_index, outline_file, or read_file calls needed to finish the requested audit."
                            ));
                        }
                    }
                }

                let truncated = result_text.len() > RESULT_PREVIEW;
                let preview = if truncated {
                    format!(
                        "{}…",
                        crate::text_utils::truncate_bytes(&result_text, RESULT_PREVIEW)
                    )
                } else {
                    result_text.clone()
                };
                let _ = app.emit(
                    "agent:tool_result",
                    EvToolResult {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        call_id: call_id.clone(),
                        result_preview: preview,
                        truncated,
                        is_error,
                    },
                );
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
        } else {
            // Sequential path — read_file cache, writes, run_command, agent_note
            for (call_id, tool_name, tool_input) in &tool_uses {
                tool_calls_made += 1;

                let _ = app.emit(
                    "agent:tool_call",
                    EvToolCall {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        call_id: call_id.clone(),
                        tool_name: tool_name.clone(),
                        tool_input_json: tool_input.to_string(),
                    },
                );

                // Execute — with file-read deduplication for read_file
                let result = if tool_name == "read_file" || tool_name == "outline_file" {
                    let rel_path = tool_input["path"].as_str().unwrap_or("").to_string();

                    // M1-2 / N1-1: Track file reads for backtrack and divergence detection
                    if !rel_path.is_empty() {
                        let count = file_read_counts.entry(rel_path.clone()).or_insert(0);
                        *count += 1;
                        let read_count = *count;

                        // M1-2: Emit backtrack event when file is re-read > 3 times
                        if read_count == 4 {
                            backtrack_count += 1;
                            let _ = app.emit(
                                "workspace:backtrack",
                                EvBacktrack {
                                    session_id: sid.clone(),
                                    file: rel_path.clone(),
                                    read_count,
                                },
                            );
                        }

                        // N1-1: Track agent's recently accessed files (sliding window of 5)
                        agent_recent_files.push_back(rel_path.clone());
                        if agent_recent_files.len() > 5 {
                            agent_recent_files.pop_front();
                        }
                    }

                    if tool_name == "read_file" {
                        if let Some((cached_content, first_turn)) = file_cache.get(&rel_path) {
                            // C4-3: Return a 500-char summary instead of full content on repeat reads.
                            // Prevents re-bloating context when the agent revisits a file it already read.
                            let cap = cached_content.len().min(500);
                            let truncated_flag = cached_content.len() > 500;
                            Ok(format!(
                                "[File already read in turn {first_turn} — {total_chars} chars in context. \
                                 Summary of first 500 chars:\n{preview}{ellipsis}\n\
                                 Use read_file with offset=N for a specific section if you need more.]",
                                total_chars = cached_content.len(),
                                preview     = crate::text_utils::truncate_bytes(&cached_content, cap),
                                ellipsis    = if truncated_flag { "\n…[truncated]" } else { "" },
                            ))
                        } else {
                            let res = execute_tool(
                                tool_name,
                                tool_input,
                                &ws,
                                allow_write,
                                allow_terminal,
                                &*state.pool,
                                &sid,
                                &app,
                                &mut agent_notes,
                                &tool_state,
                                subagent_runtime.clone(),
                            )
                            .await;
                            if let Ok(ref content) = res {
                                file_cache.insert(rel_path, (content.clone(), turns_made));
                            }
                            res
                        }
                    } else {
                        // outline_file — run normally (not cached)
                        execute_tool(
                            tool_name,
                            tool_input,
                            &ws,
                            allow_write,
                            allow_terminal,
                            &*state.pool,
                            &sid,
                            &app,
                            &mut agent_notes,
                            &tool_state,
                            subagent_runtime.clone(),
                        )
                        .await
                    }
                } else {
                    // 2-D: Per-file write confirmation gate.
                    // Destructive delete tools always reuse the same confirmation surface.
                    let confirm_file_operation = (tool_name == "write_file" && per_file_confirm)
                        || matches!(tool_name.as_str(), "delete_file" | "delete_folder");
                    if confirm_file_operation {
                        let path = tool_input["path"]
                            .as_str()
                            .or_else(|| tool_input["from_path"].as_str())
                            .unwrap_or("unknown file");
                        let new_content = if tool_name == "write_file" {
                            tool_input["content"].as_str().unwrap_or("").to_string()
                        } else {
                            format!(
                                "Confirm {tool_name} for '{path}'. This operation changes or removes workspace content."
                            )
                        };
                        let old_content = if tool_name == "write_file" {
                            std::fs::read_to_string(std::path::Path::new(&ws).join(path))
                                .unwrap_or_default()
                        } else {
                            format!("Pending {tool_name} target: {path}")
                        };
                        let request_id = uuid::Uuid::new_v4().to_string();
                        let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
                        {
                            let confirm_state = app.state::<WriteConfirmState>();
                            let mut pending = confirm_state.pending.lock().await;
                            pending.insert(request_id.clone(), tx);
                        }
                        let _ = app.emit("agent:write_confirm", serde_json::json!({
                            "session_id": sid,
                            "request_id": request_id,
                            "path": path,
                            "old_content": crate::text_utils::truncate_chars(&old_content, 4000),
                            "new_content": crate::text_utils::truncate_chars(&new_content, 4000),
                        }));
                        let write_cancel = Arc::clone(&cancel_flag);
                        let approved = tokio::select! {
                            response = tokio::time::timeout(std::time::Duration::from_secs(120), rx) => {
                                response.unwrap_or(Ok(false)).unwrap_or(false)
                            }
                            _ = wait_for_agent_cancel(write_cancel) => {
                                let confirm_state = app.state::<WriteConfirmState>();
                                let mut pending = confirm_state.pending.lock().await;
                                pending.remove(&request_id);
                                return Err("__CANCELLED__".to_string());
                            }
                        };
                        if !approved {
                            agent_notes.push(format!(
                                "⛔ User rejected {tool_name} for '{path}' — skipped."
                            ));
                            Ok(format!(
                                "{tool_name} skipped: user rejected confirmation for '{path}'."
                            ))
                        } else {
                            execute_tool(
                                tool_name,
                                tool_input,
                                &ws,
                                allow_write,
                                allow_terminal,
                                &*state.pool,
                                &sid,
                                &app,
                                &mut agent_notes,
                                &tool_state,
                                subagent_runtime.clone(),
                            )
                            .await
                        }
                    } else {
                        execute_tool(
                            tool_name,
                            tool_input,
                            &ws,
                            allow_write,
                            allow_terminal,
                            &*state.pool,
                            &sid,
                            &app,
                            &mut agent_notes,
                            &tool_state,
                            subagent_runtime.clone(),
                        )
                        .await
                    }
                };

                let (result_text, is_error) = match result {
                    Ok(s) => (s, false),
                    Err(e) => (e, true),
                };

                // G1-2: Track workspace file mutations for session summary
                if matches!(
                    tool_name.as_str(),
                    "write_file"
                        | "rename_file"
                        | "move_file"
                        | "copy_file"
                        | "delete_file"
                        | "create_folder"
                        | "delete_folder"
                ) && !is_error
                {
                    let rel = tool_input["path"]
                        .as_str()
                        .or_else(|| tool_input["to_path"].as_str())
                        .or_else(|| tool_input["from_path"].as_str())
                        .unwrap_or("")
                        .to_string();
                    if !rel.is_empty() && !files_modified_this_session.contains(&rel) {
                        files_modified_this_session.push(rel.clone());
                        // G3-0: Log FILE_MODIFIED to ledger (fire-and-forget)
                        let sid_c = sid.clone();
                        let file_c = rel.clone();
                        tokio::spawn(async move {
                            agent_memory::append_ledger_event(
                                Some(&sid_c),
                                agent_memory::EV_FILE_MODIFIED,
                                Some(json!({ "file": file_c })),
                            )
                            .await;
                        });
                    }
                }

                // G1-1 / H1-2: Persist agent_note to working_memory (with typed tag)
                if tool_name == "agent_note" && !is_error {
                    let note = tool_input["note"].as_str().unwrap_or("").to_string();
                    let note_type = tool_input["note_type"]
                        .as_str()
                        .unwrap_or("note")
                        .to_string();
                    if !note.is_empty() {
                        let sid_c = sid.clone();
                        tokio::spawn(async move {
                            agent_memory::store_working_memory_typed(&sid_c, &note, &note_type)
                                .await;
                        });
                    }
                }

                // ── 1-C: Momentum tracking ────────────────────────────────
                match tool_name.as_str() {
                    "read_file" if !is_error => {
                        let rel = tool_input["path"].as_str().unwrap_or("");
                        let in_cache = file_cache.contains_key(rel);
                        if in_cache {
                            momentum_friction += 1;
                        } else {
                            momentum_forward += 1;
                        }
                    }
                    "write_file" if !is_error => {
                        momentum_forward += 2;
                    }
                    "agent_note" if !is_error => {
                        momentum_forward += 1;
                    }
                    "run_command" if !is_error => {
                        let cmd = tool_input["command"].as_str().unwrap_or("").to_string();
                        if last_run_command.as_deref() == Some(&cmd) {
                            momentum_friction += 1;
                        } else {
                            last_run_command = Some(cmd);
                        }
                    }
                    _ => {}
                }

                // ── 1-D: Audit quality tracking ───────────────────────────
                if !is_error {
                    match tool_name.as_str() {
                        "get_diagnostics" | "git_diff" | "search_index" | "outline_file" => {
                            audit_tools_used.insert(tool_name.to_string());
                        }
                        _ => {}
                    }
                }

                // ── 1-B: Reorientation detection ──────────────────────────
                // When agent uses search_index or git_diff after > 10 calls deep in the
                // same file cluster, it means it abandoned that direction and is pivoting.
                if (tool_name.as_str() == "search_index" || tool_name.as_str() == "git_diff")
                    && !is_error
                {
                    if calls_in_current_cluster > 10 {
                        reorientation_count += 1;
                        let sid_c = sid.clone();
                        let tn_c = tool_name.clone();
                        tokio::spawn(async move {
                            agent_memory::append_ledger_event(
                                Some(&sid_c),
                                "REORIENTATION_EVENT",
                                Some(serde_json::json!({ "tool": tn_c })),
                            )
                            .await;
                        });
                    }
                    // Reset cluster tracking after a pivot
                    current_file_cluster = None;
                    calls_in_current_cluster = 0;
                } else if tool_name.as_str() == "read_file" || tool_name.as_str() == "outline_file"
                {
                    // Track which directory the agent is currently exploring
                    let rel = tool_input["path"].as_str().unwrap_or("");
                    if let Some(parent_dir) = std::path::Path::new(rel).parent() {
                        let cluster = parent_dir.to_string_lossy().replace('\\', "/");
                        if let Some(ref cur) = current_file_cluster.clone() {
                            if cur == &cluster {
                                calls_in_current_cluster += 1;
                            } else {
                                current_file_cluster = Some(cluster);
                                calls_in_current_cluster = 1;
                            }
                        } else {
                            current_file_cluster = Some(cluster);
                            calls_in_current_cluster = 1;
                        }
                    }
                }

                // ROOT-3: In-memory loop detection
                {
                    let key_arg = match tool_name.as_str() {
                        "read_file" | "outline_file" => {
                            tool_input["path"].as_str().unwrap_or("").to_string()
                        }
                        "search_index" => tool_input["query"].as_str().unwrap_or("").to_string(),
                        "run_command" => tool_input["command"].as_str().unwrap_or("").to_string(),
                        _ => String::new(),
                    };
                    let fingerprint = format!("{}:{}", tool_name, key_arg);
                    if last_tool_fingerprint.as_deref() == Some(&fingerprint) {
                        consecutive_same_call += 1;
                    } else {
                        consecutive_same_call = 0;
                        last_tool_fingerprint = Some(fingerprint.clone());
                    }
                    if consecutive_same_call >= 2 {
                        // Inject a hard stop warning into the next user message
                        let warning = format!(
                            "\n\n⚠ [LOOP GUARD] You have called `{}` with the same arguments {} consecutive time(s). \
                             This is a loop. Stop immediately. Do NOT call this tool again with the same args. \
                             Summarize what you have found so far and either ask the user for direction or produce your final report.",
                            tool_name, consecutive_same_call + 1
                        );
                        agent_notes.push(warning);
                    }
                }

                // ROOT-6: Audit file-read checkpoints for long sessions.
                if tool_name == "read_file" || tool_name == "outline_file" {
                    let rel = tool_input["path"].as_str().unwrap_or("").to_string();
                    if !rel.is_empty() {
                        distinct_files_read.insert(rel);
                    }
                    let n = distinct_files_read.len();
                    if is_audit_task && n > 0 && n % AUDIT_FILE_READ_CHECKPOINT == 0 {
                        agent_notes.push(format!(
                            "\n\n[AUDIT CHECKPOINT] You have reviewed {} distinct files. \
                             Save concise findings with agent_note, summarize remaining scope, \
                             then continue only with targeted search_index, outline_file, or read_file calls needed to finish the requested audit.",
                            n
                        ));
                    }
                }

                // H2-1: message_next_agent persistence is handled inside its tool handler.

                // ── 2-B: Smart truncation for large tool results (> 10 KB) ──
                // Prevents a single large file from consuming 25% of context budget.
                const LARGE_RESULT_THRESHOLD: usize = 10_240; // 10 KB
                const LARGE_RESULT_HEAD: usize = 8_000;
                const LARGE_RESULT_TAIL: usize = 500;
                let result_text = if !is_error && result_text.len() > LARGE_RESULT_THRESHOLD {
                    let total_len = result_text.len();
                    let head = crate::text_utils::truncate_bytes(
                        &result_text,
                        LARGE_RESULT_HEAD.min(total_len),
                    );
                    let tail_start = total_len.saturating_sub(LARGE_RESULT_TAIL);
                    // tail_start is guaranteed a valid char boundary after we search forward:
                    let tail_start_safe = (tail_start..=total_len)
                        .find(|&i| result_text.is_char_boundary(i))
                        .unwrap_or(total_len);
                    let tail = if tail_start_safe > LARGE_RESULT_HEAD {
                        &result_text[tail_start_safe..]
                    } else {
                        ""
                    };
                    let omitted = total_len - LARGE_RESULT_HEAD - tail.len();
                    if omitted > 0 {
                        format!(
                            "{head}\n\n[⚠ LARGE RESULT: {total_kb}KB total — showing first 8KB + last 500B. \
                             {omitted_kb}KB omitted. Use read_file with offset= or grep to access specific sections.]\n\n{tail}",
                            total_kb   = total_len / 1024,
                            omitted_kb = omitted / 1024,
                        )
                    } else {
                        result_text
                    }
                } else {
                    result_text
                };

                let truncated = result_text.len() > RESULT_PREVIEW;
                let preview = if truncated {
                    format!(
                        "{}…",
                        crate::text_utils::truncate_bytes(&result_text, RESULT_PREVIEW)
                    )
                } else {
                    result_text.clone()
                };

                let _ = app.emit(
                    "agent:tool_result",
                    EvToolResult {
                        session_id: sid.clone(),
                        model_id: event_model_id.clone(),
                        model_name: event_model_name.clone(),
                        call_id: call_id.clone(),
                        result_preview: preview,
                        truncated,
                        is_error,
                    },
                );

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
        }

        // In Anthropic mode, all tool results go in one user turn
        if is_anthropic && !anthropic_results.is_empty() {
            messages.push(json!({ "role": "user", "content": anthropic_results }));
        }

        // ── N1-1/N1-2: Divergence detection — agent vs. human focus ──────
        // Compare the top-level directory of the agent's recent files against
        // the human's currently active file.  3+ consecutive divergent turns
        // → emit agent:divergence and inject a hint in the next effective_sys.
        if coe_active && !agent_recent_files.is_empty() {
            let human_active: Option<String> = {
                let ctx_map = ctx_store.contexts.lock().await;
                ctx_map.get(&sid).and_then(|c| c.active_file.clone())
            };
            if let Some(ref human_file) = human_active {
                let human_dir = std::path::Path::new(human_file)
                    .components()
                    .next()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .unwrap_or_default();

                // Get dominant agent dir from the sliding window
                let agent_dirs: Vec<String> = agent_recent_files
                    .iter()
                    .filter_map(|f| {
                        std::path::Path::new(f)
                            .components()
                            .next()
                            .map(|c| c.as_os_str().to_string_lossy().to_string())
                    })
                    .collect();

                let agent_dominant_dir = {
                    let mut counts: std::collections::HashMap<&str, usize> =
                        std::collections::HashMap::new();
                    for d in &agent_dirs {
                        *counts.entry(d.as_str()).or_insert(0) += 1;
                    }
                    counts
                        .into_iter()
                        .max_by_key(|(_, c)| *c)
                        .map(|(d, _)| d.to_string())
                };

                let is_divergent = agent_dominant_dir
                    .as_ref()
                    .map(|d| !d.is_empty() && !human_dir.is_empty() && d != &human_dir)
                    .unwrap_or(false);

                if is_divergent {
                    consecutive_divergence_turns += 1;
                    // Emit agent:divergence after 3 turns of continuous divergence,
                    // but throttle — at most once per 5 turns.
                    if consecutive_divergence_turns == 3
                        || (consecutive_divergence_turns > 3
                            && turns_made >= last_divergence_emit_turn + 5)
                    {
                        last_divergence_emit_turn = turns_made;
                        let agent_files_vec: Vec<String> =
                            agent_recent_files.iter().cloned().collect();
                        let _ = app.emit(
                            "agent:divergence",
                            EvDivergence {
                                session_id: sid.clone(),
                                human_file: human_file.clone(),
                                agent_files: agent_files_vec,
                                turns: consecutive_divergence_turns,
                            },
                        );
                    }
                } else {
                    // Reset on any turn where dirs align again
                    consecutive_divergence_turns = 0;
                }
            }
        }

        // ── Context pruning ───────────────────────────────────────────────
        // ROOT-2: Two-pass pruning. Pass 1: prune old messages (> 500 chars → 500).
        // Pass 2: if still over limit, aggressively cap recent messages too (> 10KB → 10KB).
        // This prevents context overflow when 10 × 50KB file reads sit in the recent window.
        const RECENT_CAP: usize = 10_000; // 10KB per recent message when emergency-pruning
                                          // FAIL-09: Include effective system prompt size when deciding to prune
        let ctx_now = estimate_context_chars(&messages) + effective_sys.len();
        let mut rolling_checkpoint_saved = false;
        if ctx_now > MAX_CONTEXT_CHARS {
            prune_old_tool_results(&mut messages, KEEP_RECENT_MSGS);
            let ctx_after = estimate_context_chars(&messages) + effective_sys.len();
            let checkpoint_note = build_rolling_context_checkpoint_note(
                &sid,
                turns_made,
                ctx_now,
                ctx_after,
                &messages,
                &files_modified_this_session,
                &distinct_files_read,
                &agent_notes,
            );
            if agent_notes.len() < MAX_AGENT_NOTES {
                agent_notes.push(format!(
                    "[ROLLING CONTEXT CHECKPOINT] {}",
                    crate::text_utils::truncate_bytes(&checkpoint_note, 800)
                ));
            }
            persist_rolling_context_checkpoint(
                ws.clone(),
                sid.clone(),
                checkpoint_note,
                app.clone(),
            );
            rolling_checkpoint_saved = true;
            let _ = app.emit(
                "agent:context_pruned",
                serde_json::json!({
                    "session_id": &sid,
                    "chars_before": ctx_now,
                    "chars_after": ctx_after,
                    "turn": turns_made,
                    "checkpoint_saved": true,
                }),
            );
        }
        let emergency_ctx_before = estimate_context_chars(&messages) + effective_sys.len();
        if emergency_ctx_before > (MAX_CONTEXT_CHARS * 9 / 10) {
            let len = messages.len();
            for msg in messages.iter_mut() {
                let role = msg
                    .get("role")
                    .and_then(|r| r.as_str())
                    .unwrap_or("")
                    .to_string();
                if role == "tool" {
                    if let Some(content) = msg.get("content").and_then(|c| c.as_str()) {
                        if content.len() > RECENT_CAP && !content.starts_with("[context-pruned") {
                            let preview: String = content.chars().take(RECENT_CAP).collect();
                            msg["content"] = serde_json::json!(format!(
                                "[context-emergency-pruned — {} chars → {}]\n{}…",
                                content.len(),
                                RECENT_CAP,
                                preview
                            ));
                        }
                    }
                }
                // Anthropic tool_result blocks in user messages
                if role == "user" {
                    if let Some(arr) = msg.get_mut("content").and_then(|c| c.as_array_mut()) {
                        for item in arr.iter_mut() {
                            if item.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
                                continue;
                            }
                            if let Some(c) = item.get("content").and_then(|c| c.as_str()) {
                                if c.len() > RECENT_CAP && !c.starts_with("[context-pruned") {
                                    let preview: String = c.chars().take(RECENT_CAP).collect();
                                    item["content"] = serde_json::json!(format!(
                                        "[context-emergency-pruned — {} chars → {}]\n{}…",
                                        c.len(),
                                        RECENT_CAP,
                                        preview
                                    ));
                                }
                            }
                        }
                    }
                }
            }
            let _ = len; // used above
            let emergency_ctx_after = estimate_context_chars(&messages) + effective_sys.len();
            if !rolling_checkpoint_saved {
                let checkpoint_note = build_rolling_context_checkpoint_note(
                    &sid,
                    turns_made,
                    emergency_ctx_before,
                    emergency_ctx_after,
                    &messages,
                    &files_modified_this_session,
                    &distinct_files_read,
                    &agent_notes,
                );
                if agent_notes.len() < MAX_AGENT_NOTES {
                    agent_notes.push(format!(
                        "[ROLLING CONTEXT CHECKPOINT] {}",
                        crate::text_utils::truncate_bytes(&checkpoint_note, 800)
                    ));
                }
                persist_rolling_context_checkpoint(
                    ws.clone(),
                    sid.clone(),
                    checkpoint_note,
                    app.clone(),
                );
                let _ = app.emit(
                    "agent:context_pruned",
                    serde_json::json!({
                        "session_id": &sid,
                        "chars_before": emergency_ctx_before,
                        "chars_after": emergency_ctx_after,
                        "turn": turns_made,
                        "checkpoint_saved": true,
                        "emergency": true,
                    }),
                );
            }
        }
    }
}

// ── Q1-1 / Sprint 9: Run domain detection ────────────────────────────────────

/// Infer the primary domain of an IDE agent session from the task prompt and
/// files touched.  Returns one of the standard domain strings.
fn detect_run_domain(prompt: &str, files_modified: &[String]) -> String {
    let prompt_lower = prompt.to_lowercase();

    // File-extension based signals (most reliable)
    let mut ext_counts: std::collections::HashMap<&str, u32> = std::collections::HashMap::new();
    for file in files_modified {
        let ext = std::path::Path::new(file)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        match ext {
            "rs" => *ext_counts.entry("rust").or_default() += 1,
            "ts" | "tsx" | "js" | "jsx" => *ext_counts.entry("typescript").or_default() += 1,
            "css" | "scss" | "sass" => *ext_counts.entry("css").or_default() += 1,
            "sql" => *ext_counts.entry("sql").or_default() += 1,
            "py" => *ext_counts.entry("python").or_default() += 1,
            "go" => *ext_counts.entry("go").or_default() += 1,
            "md" => *ext_counts.entry("documentation").or_default() += 1,
            "toml" | "yaml" | "yml" | "json" => *ext_counts.entry("config").or_default() += 1,
            _ => {}
        }
    }

    // Prompt keyword overrides (security/architecture are task-based, not file-based)
    if [
        "security",
        "vulnerabilit",
        "injection",
        "exploit",
        "auth",
        "jwt",
        "secret",
        "password",
    ]
    .iter()
    .any(|kw| prompt_lower.contains(kw))
    {
        return "security".to_string();
    }
    if [
        "architect",
        "refactor",
        "restructure",
        "redesign",
        "pattern",
        "abstraction",
    ]
    .iter()
    .any(|kw| prompt_lower.contains(kw))
    {
        return "architecture".to_string();
    }
    if ["document", "readme", "changelog", "docstring", "comment"]
        .iter()
        .any(|kw| prompt_lower.contains(kw))
    {
        return "documentation".to_string();
    }

    // File-extension winner
    if let Some((domain, _)) = ext_counts.iter().max_by_key(|(_, c)| *c) {
        return domain.to_string();
    }

    // Prompt keyword fallback
    if prompt_lower.contains("rust") {
        return "rust".to_string();
    }
    if prompt_lower.contains("typescript") || prompt_lower.contains("react") {
        return "typescript".to_string();
    }
    if prompt_lower.contains("css") {
        return "css".to_string();
    }
    if prompt_lower.contains("sql") || prompt_lower.contains("database") {
        return "sql".to_string();
    }
    if prompt_lower.contains("python") {
        return "python".to_string();
    }
    if prompt_lower.contains("debug")
        || prompt_lower.contains("fix")
        || prompt_lower.contains("bug")
    {
        return "debugging".to_string();
    }

    "general".to_string()
}

// ── L1-1: SyncScore computation ───────────────────────────────────────────────

/// Compute a 0–100 collaboration quality score for the session.
/// Higher = smoother collaboration (fewer corrections and backtrack events relative to turns).
/// Formula:
///   base = 100
///   − 15 per clarification event (user corrected the agent mid-run)
///   − 10 per backtrack event (agent re-read a file >3 times)
///   Minimum: 0.
///   If turns < 2, return 50 (insufficient data).
fn compute_sync_score(clarification_count: u32, backtrack_count: u32, turns_made: u32) -> u32 {
    if turns_made < 2 {
        return 50;
    }
    let penalty = (clarification_count * 15) + (backtrack_count * 10);
    100u32.saturating_sub(penalty)
}

// ── 1-C: Momentum score ───────────────────────────────────────────────────────

/// Compute a 0–100 momentum score.
/// forward_signals: new file reads, write_file calls, agent notes posted.
/// friction_signals: cache hits on re-reads, clarification events, repeated commands.
fn compute_momentum_score(forward: u32, friction: u32) -> u32 {
    if forward == 0 && friction == 0 {
        return 50;
    }
    let raw = 50i32 + (forward as i32 * 4) - (friction as i32 * 8);
    raw.clamp(0, 100) as u32
}

// ── 1-D: Audit quality score ──────────────────────────────────────────────────

/// Score 0–10 — how thoroughly did the agent follow audit best practices?
/// Max possible: 8 (structured report detection deferred to frontend).
fn compute_audit_quality(tools_used: &std::collections::HashSet<String>, notes_count: u32) -> u32 {
    let mut score = 0u32;
    if tools_used.contains("get_diagnostics") {
        score += 2;
    }
    if tools_used.contains("git_diff") {
        score += 2;
    }
    if tools_used.contains("search_index") {
        score += 1;
    }
    if tools_used.contains("outline_file") {
        score += 1;
    }
    if notes_count > 0 {
        score += 2;
    }
    score.min(10)
}

// ── 1-E: Post-session retrospective agent call ────────────────────────────────

/// Run a short self-evaluation agent call and save the result.
/// Called fire-and-forget from the frontend after agent:done.
#[tauri::command]
pub async fn run_session_retrospective(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_path: String,
    session_id: String,
    task: String,
    tool_count: u32,
    turn_count: u32,
    key_findings: Vec<String>,
    model_id: String,
) -> Result<String, String> {
    // Find API key for the model
    let catalog_row = sqlx::query(
        "SELECT provider_type, endpoint_url, model_name, api_key_ref
         FROM api_catalog WHERE id = ? LIMIT 1",
    )
    .bind(&model_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    // Fall back to Anthropic if model not in catalog
    let (provider_type, base_url, model_name, key_ref) = if let Some(row) = catalog_row {
        let pt: String = row
            .try_get("provider_type")
            .unwrap_or_else(|_| "anthropic".into());
        let bu: String = row
            .try_get("endpoint_url")
            .unwrap_or_else(|_| "https://api.anthropic.com".into());
        let mn: String = row
            .try_get("model_name")
            .unwrap_or_else(|_| "claude-haiku-4-5-20251001".into());
        let kr: String = row
            .try_get("api_key_ref")
            .unwrap_or_else(|_| "direct_key_anthropic".into());
        (pt, bu, mn, kr)
    } else {
        (
            "anthropic".into(),
            "https://api.anthropic.com".into(),
            "claude-haiku-4-5-20251001".into(),
            "direct_key_anthropic".into(),
        )
    };

    let api_key = crate::key_store::retrieve_key(&key_ref)
        .await
        .map_err(|e| e.to_string())?;

    let findings_text = if key_findings.is_empty() {
        "(no notes recorded)".to_string()
    } else {
        key_findings
            .iter()
            .enumerate()
            .map(|(i, f)| format!("{}. {f}", i + 1))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let retro_prompt = format!(
        "You just completed an agent session. Here is what happened:\n\n\
         Task: {task}\n\
         Turns: {turn_count} | Tool calls: {tool_count}\n\
         Notes you posted:\n{findings_text}\n\n\
         Write a brief post-session retrospective addressing:\n\
         1. What did you accomplish? (2-3 sentences)\n\
         2. What did you do well? (1-2 points)\n\
         3. What could you have done more efficiently? (1-2 specific examples)\n\
         4. What should the next agent know about this task or codebase? (1-3 bullet points)\n\n\
         Be specific, honest, and peer-professional. Write for the next agent, not for the user."
    );

    // Call the model directly (no tool loop — just one completion)
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let retro_text = if provider_type == "anthropic" {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 1024,
            "messages": [{ "role": "user", "content": retro_prompt }]
        });
        let resp = client
            .post(format!("{}/v1/messages", base_url.trim_end_matches('/')))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let resp_json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        resp_json["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .to_string()
    } else {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 1024,
            "messages": [{ "role": "user", "content": retro_prompt }]
        });
        let resp = client
            .post(format!(
                "{}/v1/chat/completions",
                base_url.trim_end_matches('/')
            ))
            .header("Authorization", format!("Bearer {api_key}"))
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let resp_json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        resp_json["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("")
            .to_string()
    };

    if retro_text.is_empty() {
        return Err("Retrospective model returned empty response".to_string());
    }

    let full_text = format!(
        "# Agent Retrospective — {}\n\n**Session:** {session_id}\n**Task:** {task}\n\n{retro_text}",
        chrono::Utc::now().format("%Y-%m-%d %H:%M")
    );

    // Save to .more_ai/retrospectives/
    let result = agent_memory::save_retrospective(&workspace_path, &full_text).await?;

    // Emit event so frontend can update the Notes panel
    let _ = app.emit(
        "agent:retrospective_ready",
        serde_json::json!({
            "session_id": session_id,
            "text": full_text,
            "file_path": result.file_path,
        }),
    );

    Ok(full_text)
}

// ── 2-D: Per-file write confirmation state ────────────────────────────────────

/// Pending approval requests for run_command — keyed by approval_token.
pub struct CmdApprovalState {
    pub pending: std::sync::Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    >,
}

impl CmdApprovalState {
    pub fn new() -> Self {
        CmdApprovalState {
            pending: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

/// Frontend calls this to approve or reject a pending command approval request.
#[tauri::command]
pub async fn respond_to_cmd_approval(
    approval_state: State<'_, CmdApprovalState>,
    token: String,
    approved: bool,
) -> Result<(), String> {
    let mut pending = approval_state.pending.lock().await;
    if let Some(tx) = pending.remove(&token) {
        let _ = tx.send(approved);
    }
    Ok(())
}

pub struct WriteConfirmState {
    pub pending: std::sync::Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    >,
}

impl WriteConfirmState {
    pub fn new() -> Self {
        WriteConfirmState {
            pending: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }
}

/// Respond to a per-file write confirmation request (from the UI confirm dialog).
#[tauri::command]
pub async fn respond_to_write_confirm(
    confirm_state: State<'_, WriteConfirmState>,
    request_id: String,
    approved: bool,
) -> Result<(), String> {
    let mut pending = confirm_state.pending.lock().await;
    if let Some(tx) = pending.remove(&request_id) {
        let _ = tx.send(approved);
    }
    Ok(())
}

// ── Tool execution ────────────────────────────────────────────────────────────

async fn execute_tool(
    tool_name: &str,
    tool_input: &serde_json::Value,
    workspace_path: &str,
    allow_write: bool,
    allow_terminal: bool,
    pool: &sqlx::SqlitePool,
    session_id: &str,
    app: &AppHandle,
    notes: &mut Vec<String>,
    tool_state: &SessionToolState,
    subagent_runtime: Option<SubagentRuntime<'_>>,
) -> Result<String, String> {
    match tool_name {
        "read_file" => {
            let rel = tool_input["path"]
                .as_str()
                .ok_or_else(|| "read_file: 'path' required".to_string())?;
            let full = resolve_path(workspace_path, rel)?;
            let raw =
                std::fs::read_to_string(&full).map_err(|e| format!("Cannot read '{rel}': {e}"))?;
            let body = if raw.len() > MAX_FILE_READ {
                format!(
                    "{}\n\n[FILE TRUNCATED — {} bytes total, showing first {}]",
                    crate::text_utils::truncate_bytes(&raw, MAX_FILE_READ),
                    raw.len(),
                    MAX_FILE_READ
                )
            } else {
                raw
            };
            // H1-3: Prepend any long-term lessons that mention this file
            let lessons = agent_memory::get_notes_for_file(rel).await;
            if lessons.is_empty() {
                Ok(body)
            } else {
                let lesson_block = lessons
                    .iter()
                    .enumerate()
                    .map(|(i, l)| format!("{}. {l}", i + 1))
                    .collect::<Vec<_>>()
                    .join("\n");
                Ok(format!(
                    "⚠ Relevant lessons for this file (from agent memory):\n{lesson_block}\n\n---\n\n{body}"
                ))
            }
        }

        "list_dir" => {
            let rel = tool_input["path"].as_str().unwrap_or(".");
            let full = resolve_path(workspace_path, rel)?;
            let mut lines: Vec<String> = Vec::new();
            let entries =
                std::fs::read_dir(&full).map_err(|e| format!("Cannot list '{rel}': {e}"))?;
            let mut items: Vec<_> = entries.filter_map(|e| e.ok()).collect();
            items.sort_by_key(|e| {
                let is_file = e.file_type().map(|t| !t.is_dir()).unwrap_or(true);
                (is_file, e.file_name().to_string_lossy().to_lowercase())
            });
            for entry in &items {
                let name = entry.file_name().to_string_lossy().to_string();
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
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
            let pattern = tool_input["pattern"]
                .as_str()
                .ok_or_else(|| "grep: 'pattern' required".to_string())?;
            let search_dir = tool_input["path"].as_str().unwrap_or(".");
            let glob = tool_input["glob"].as_str().map(|s| s.to_string());
            let max = tool_input["max_results"].as_u64().unwrap_or(30) as usize;
            let full_dir = resolve_path(workspace_path, search_dir)?;

            let re = Regex::new(pattern).map_err(|e| format!("Invalid regex: {e}"))?;
            let limit = max.min(100);
            let ext_filter: Option<String> =
                glob.map(|g| g.trim_start_matches("*.").to_lowercase());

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
                if matches.len() >= limit {
                    break;
                }
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }

                if let Some(ref ext) = ext_filter {
                    let file_ext = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_lowercase())
                        .unwrap_or_default();
                    if &file_ext != ext {
                        continue;
                    }
                }

                let content = match std::fs::read_to_string(path) {
                    Ok(s) => s,
                    Err(_) => continue,
                };

                let rel = path
                    .strip_prefix(ws_root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| path.to_string_lossy().to_string());

                for (i, line) in content.lines().enumerate() {
                    if matches.len() >= limit {
                        break 'files;
                    }
                    if re.is_match(line) {
                        let text = if line.len() > MAX_GREP_LINE_LEN {
                            format!(
                                "{}…",
                                crate::text_utils::truncate_bytes(line, MAX_GREP_LINE_LEN)
                            )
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
            let rel = tool_input["path"]
                .as_str()
                .ok_or_else(|| "write_file: 'path' required".to_string())?;
            check_agent_write_path("write_file", rel)?;
            let content = tool_input["content"]
                .as_str()
                .ok_or_else(|| "write_file: 'content' required".to_string())?;
            if looks_like_placeholder_file_content(content) {
                return Err(
                    "write_file rejected: placeholder/stub content is not a valid implementation."
                        .to_string(),
                );
            }
            let full = resolve_path(workspace_path, rel)?;

            // AUDIT-MED-007 + AUD-CRIT-008: Append audit chain entry before the write.
            let prev_hash = std::fs::read_to_string(&full)
                .map(|existing| {
                    use sha2::{Digest, Sha256};
                    hex::encode(Sha256::digest(existing.as_bytes()))
                })
                .unwrap_or_else(|_| "00000000".to_string());
            let gov_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
            if let Err(e) = append_internal(
                pool,
                AppendEntryInput {
                    session_id: session_id.to_string(),
                    entry_type: "agent_write_file".to_string(),
                    payload: format!(
                        "path={rel} bytes={} prev_hash={}",
                        content.len(),
                        &prev_hash[..8]
                    ),
                    payload_ref: rel.to_string(),
                    payload_preview: Some(content.chars().take(200).collect()),
                    actor: "ide-agent".to_string(),
                    governance_hash: gov_hash,
                },
            )
            .await
            {
                tracing::warn!(target: "agent_tools", "write_file audit failed: {e}");
            }

            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create parent dirs for '{rel}': {e}"))?;
            }
            std::fs::write(&full, content).map_err(|e| format!("Cannot write '{rel}': {e}"))?;

            // CAT-10-002: Automatic provenance recording for every agent write_file
            tokio::spawn({
                let session_owned = session_id.to_string();
                let rel_owned = rel.to_string();
                let content_owned = content.to_string();
                async move {
                    let line_count = content_owned.lines().count() as i64;
                    let _ = crate::provenance_store::record_code_block(
                        "ide-agent",
                        "agent",
                        "ide-agent",
                        &content_owned,
                        line_count,
                        &session_owned,
                        &rel_owned,
                    )
                    .await;
                }
            });

            Ok(format!("Written {} bytes to {rel}", content.len()))
        }

        "rename_file" => {
            if !allow_write {
                return Err(
                    "rename_file is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let from_path = tool_input["from_path"]
                .as_str()
                .ok_or_else(|| "rename_file: 'from_path' required".to_string())?;
            let new_name = tool_input["new_name"]
                .as_str()
                .ok_or_else(|| "rename_file: 'new_name' required".to_string())?;
            check_agent_write_path("rename_file", from_path)?;
            if new_name.contains('/')
                || new_name.contains('\\')
                || new_name == "."
                || new_name == ".."
            {
                return Err(
                    "rename_file rejected: new_name must be a file or folder name only."
                        .to_string(),
                );
            }
            let full_from = resolve_path(workspace_path, from_path)?;
            if !full_from.exists() {
                return Err(format!("rename_file: source '{from_path}' does not exist."));
            }
            let full_to = full_from
                .parent()
                .ok_or_else(|| "rename_file rejected: cannot rename workspace root.".to_string())?
                .join(new_name);
            if full_to.exists() {
                return Err(format!(
                    "rename_file: destination '{}' already exists.",
                    full_to.display()
                ));
            }
            std::fs::rename(&full_from, &full_to)
                .map_err(|e| format!("Cannot rename '{from_path}' to '{new_name}': {e}"))?;
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "rename_file",
                from_path,
                format!("from={from_path} new_name={new_name}"),
            )
            .await;
            Ok(format!("Renamed '{from_path}' to '{new_name}'"))
        }

        "move_file" => {
            if !allow_write {
                return Err(
                    "move_file is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let from_path = tool_input["from_path"]
                .as_str()
                .ok_or_else(|| "move_file: 'from_path' required".to_string())?;
            let to_path = tool_input["to_path"]
                .as_str()
                .ok_or_else(|| "move_file: 'to_path' required".to_string())?;
            check_agent_write_path("move_file", from_path)?;
            check_agent_write_path("move_file", to_path)?;
            let full_from = resolve_path(workspace_path, from_path)?;
            let full_to = resolve_path(workspace_path, to_path)?;
            if !full_from.exists() {
                return Err(format!("move_file: source '{from_path}' does not exist."));
            }
            if full_to.exists() {
                return Err(format!(
                    "move_file: destination '{to_path}' already exists."
                ));
            }
            if let Some(parent) = full_to.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create parent dirs for '{to_path}': {e}"))?;
            }
            std::fs::rename(&full_from, &full_to)
                .map_err(|e| format!("Cannot move '{from_path}' to '{to_path}': {e}"))?;
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "move_file",
                from_path,
                format!("from={from_path} to={to_path}"),
            )
            .await;
            Ok(format!("Moved '{from_path}' to '{to_path}'"))
        }

        "copy_file" => {
            if !allow_write {
                return Err(
                    "copy_file is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let from_path = tool_input["from_path"]
                .as_str()
                .ok_or_else(|| "copy_file: 'from_path' required".to_string())?;
            let to_path = tool_input["to_path"]
                .as_str()
                .ok_or_else(|| "copy_file: 'to_path' required".to_string())?;
            check_agent_write_path("copy_file", from_path)?;
            check_agent_write_path("copy_file", to_path)?;
            let full_from = resolve_path(workspace_path, from_path)?;
            let full_to = resolve_path(workspace_path, to_path)?;
            if full_from.is_dir() {
                return Err(
                    "copy_file rejected: directories are not copied by this tool.".to_string(),
                );
            }
            if full_to.exists() {
                return Err(format!(
                    "copy_file: destination '{to_path}' already exists."
                ));
            }
            if let Some(parent) = full_to.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create parent dirs for '{to_path}': {e}"))?;
            }
            let bytes = std::fs::copy(&full_from, &full_to)
                .map_err(|e| format!("Cannot copy '{from_path}' to '{to_path}': {e}"))?;
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "copy_file",
                to_path,
                format!("from={from_path} to={to_path} bytes={bytes}"),
            )
            .await;
            Ok(format!(
                "Copied {bytes} bytes from '{from_path}' to '{to_path}'"
            ))
        }

        "delete_file" => {
            if !allow_write {
                return Err(
                    "delete_file is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let path = tool_input["path"]
                .as_str()
                .ok_or_else(|| "delete_file: 'path' required".to_string())?;
            check_agent_write_path("delete_file", path)?;
            let full = resolve_path(workspace_path, path)?;
            if !full.exists() {
                return Err(format!("delete_file: '{path}' does not exist."));
            }
            let metadata =
                std::fs::metadata(&full).map_err(|e| format!("Cannot stat '{path}': {e}"))?;
            if metadata.is_dir() {
                let recursive = tool_input["recursive"].as_bool().unwrap_or(false);
                if !recursive {
                    return Err("delete_file refused: target is a directory. Use delete_folder or pass recursive=true.".to_string());
                }
                std::fs::remove_dir_all(&full)
                    .map_err(|e| format!("Cannot recursively delete directory '{path}': {e}"))?;
            } else {
                std::fs::remove_file(&full)
                    .map_err(|e| format!("Cannot delete file '{path}': {e}"))?;
            }
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "delete_file",
                path,
                format!(
                    "path={path} recursive={}",
                    tool_input["recursive"].as_bool().unwrap_or(false)
                ),
            )
            .await;
            Ok(format!("Deleted '{path}'"))
        }

        "create_folder" => {
            if !allow_write {
                return Err(
                    "create_folder is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let path = tool_input["path"]
                .as_str()
                .ok_or_else(|| "create_folder: 'path' required".to_string())?;
            check_agent_write_path("create_folder", path)?;
            let full = resolve_path(workspace_path, path)?;
            if full.is_file() {
                return Err(format!("create_folder: '{path}' exists as a file."));
            }
            std::fs::create_dir_all(&full)
                .map_err(|e| format!("Cannot create folder '{path}': {e}"))?;
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "create_folder",
                path,
                format!("path={path}"),
            )
            .await;
            Ok(format!("Created folder '{path}'"))
        }

        "delete_folder" => {
            if !allow_write {
                return Err(
                    "delete_folder is disabled. Enable 'Allow file writes' in the agent toolbar."
                        .to_string(),
                );
            }
            let path = tool_input["path"]
                .as_str()
                .ok_or_else(|| "delete_folder: 'path' required".to_string())?;
            check_agent_write_path("delete_folder", path)?;
            let full = resolve_path(workspace_path, path)?;
            if !full.exists() {
                return Err(format!("delete_folder: '{path}' does not exist."));
            }
            if !full.is_dir() {
                return Err(format!("delete_folder: '{path}' is not a directory."));
            }
            let recursive = tool_input["recursive"].as_bool().unwrap_or(false);
            if recursive {
                std::fs::remove_dir_all(&full)
                    .map_err(|e| format!("Cannot recursively delete folder '{path}': {e}"))?;
            } else {
                std::fs::remove_dir(&full)
                    .map_err(|e| format!("Cannot delete empty folder '{path}': {e}"))?;
            }
            append_agent_file_lifecycle_event(
                pool,
                session_id,
                "delete_folder",
                path,
                format!("path={path} recursive={recursive}"),
            )
            .await;
            Ok(format!("Deleted folder '{path}'"))
        }

        "run_command" => {
            if !allow_terminal {
                return Err(
                    "run_command is disabled. Enable 'Allow terminal commands' in the agent toolbar."
                        .to_string(),
                );
            }
            let command = tool_input["command"]
                .as_str()
                .ok_or_else(|| "run_command: 'command' required".to_string())?;
            let shell_mode = GovernedCommandShellMode::parse(
                tool_input["shell"]
                    .as_str()
                    .or_else(|| tool_input["shell_mode"].as_str()),
            )?;
            let mut command_args: Vec<String> = Vec::new();
            if let Some(args) = tool_input["args"].as_array() {
                for arg in args {
                    command_args.push(
                        arg.as_str()
                            .ok_or_else(|| {
                                "run_command: every value in 'args' must be a string".to_string()
                            })?
                            .to_string(),
                    );
                }
            }
            if shell_mode != GovernedCommandShellMode::Direct && !command_args.is_empty() {
                return Err(
                    "run_command: 'args' is only valid with shell='direct'. Put shell pipelines in command with shell='powershell', 'cmd', or 'sh'."
                        .to_string(),
                );
            }
            let policy_command = format_command_for_display(command, &command_args);
            if is_basic_listing_shell_command(&policy_command) {
                return Err(
                    "run_command refused for basic file/directory discovery. Use list_dir instead."
                        .to_string(),
                );
            }
            if command_has_directory_escape(&policy_command) {
                return Err(
                    "run_command blocked: parent directory escape is outside the current agent working folder. Parent traversal requires explicit user authorization."
                        .to_string(),
                );
            }
            let wd_rel = tool_input["working_dir"].as_str().unwrap_or(".");
            let full_wd = resolve_session_path(workspace_path, session_id, wd_rel)?;
            if shell_mode == GovernedCommandShellMode::Auto && command_uses_shell_control(command) {
                return Ok(shell_control_refusal(command, &full_wd).to_tool_output());
            }
            if let Some(reason) = command_requires_missing_manifest(&policy_command, &full_wd) {
                return Err(reason);
            }

            // ARCH-001: DB-backed deny-by-default policy engine.
            // Replaces the static AGENT_CMD_DENYLIST with a per-command policy
            // table in more_ai.db.  Default seed is deny-all (*) + allowlist for
            // safe read-only commands.  Admins can add/modify rows via the UI.
            match evaluate_command_policy(pool, &policy_command).await {
                PolicyDecision::Deny { reason } => {
                    tracing::warn!(target: "agent_policy", "run_command denied — policy=deny reason='{}' cmd={}", reason, policy_command);
                    // ARCH-001-D + AUD-CRIT-008: audit chain entry for denied command.
                    let gov_hash =
                        crate::commands::audit_chain::resolve_governance_hash(pool).await;
                    if let Err(e) = append_internal(
                        pool,
                        AppendEntryInput {
                            session_id: session_id.to_string(),
                            entry_type: "agent_cmd_deny".to_string(),
                            payload: format!("cmd={} reason={}", policy_command, reason),
                            payload_ref: policy_command.to_string(),
                            payload_preview: Some(format!(
                                "DENIED: {}",
                                &policy_command.chars().take(150).collect::<String>()
                            )),
                            actor: "ide-agent".to_string(),
                            governance_hash: gov_hash,
                        },
                    )
                    .await
                    {
                        tracing::warn!(target: "agent_tools", "cmd_deny audit failed: {e}");
                    }
                    return Err(format!(
                        "run_command denied by security policy: {reason}. \
                         To allow this command add an allow policy in Settings → IDE → Agent Policies."
                    ));
                }
                PolicyDecision::RequireApproval { token, reason } => {
                    tracing::warn!(target: "agent_policy", "run_command approval-required — token={} reason='{}' cmd={}", token, reason, policy_command);
                    // ARCH-001-D + AUD-CRIT-008: audit chain entry for approval-gated command.
                    let gov_hash =
                        crate::commands::audit_chain::resolve_governance_hash(pool).await;
                    if let Err(e) = append_internal(
                        pool,
                        AppendEntryInput {
                            session_id: session_id.to_string(),
                            entry_type: "agent_cmd_approval_required".to_string(),
                            payload: format!(
                                "cmd={} token={} reason={}",
                                policy_command, token, reason
                            ),
                            payload_ref: policy_command.to_string(),
                            payload_preview: Some(format!(
                                "APPROVAL_REQUIRED({}): {}",
                                token,
                                &policy_command.chars().take(120).collect::<String>()
                            )),
                            actor: "ide-agent".to_string(),
                            governance_hash: gov_hash,
                        },
                    )
                    .await
                    {
                        tracing::warn!(target: "agent_tools", "cmd_approval audit failed: {e}");
                    }
                    // Emit approval-required event and BLOCK until user responds.
                    // Uses the same oneshot-channel pattern as per-file write confirmation.
                    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
                    {
                        let approval_state = app.state::<CmdApprovalState>();
                        let mut pending = approval_state.pending.lock().await;
                        pending.insert(token.clone(), tx);
                    }
                    let _ = app.emit(
                        "agent:cmd_approval_required",
                        EvCmdApprovalRequired {
                            session_id: session_id.to_string(),
                            command: policy_command.to_string(),
                            reason: reason.clone(),
                            approval_token: token.clone(),
                        },
                    );
                    let _ = app.emit(
                        "agent:thinking",
                        json!({
                            "session_id": session_id,
                            "message": "Waiting for command approval..."
                        }),
                    );
                    // Wait up to 5 minutes for user response, but also honor Stop.
                    // This keeps approval-gated commands from looking hung if the
                    // user cancels while the modal is visible or auto-approval fails.
                    let approval_cancel: Arc<std::sync::atomic::AtomicBool> = {
                        let cancel_registry =
                            app.state::<crate::agent_kernel::KernelCancelRegistry>();
                        cancel_registry
                            .get(session_id)
                            .await
                            .unwrap_or_else(|| Arc::new(std::sync::atomic::AtomicBool::new(false)))
                    };
                    let approved = tokio::select! {
                        response = tokio::time::timeout(std::time::Duration::from_secs(300), rx) => {
                            response.unwrap_or(Ok(false)).unwrap_or(false)
                        }
                        _ = wait_for_agent_cancel(approval_cancel) => {
                            let approval_state = app.state::<CmdApprovalState>();
                            let mut pending = approval_state.pending.lock().await;
                            pending.remove(&token);
                            return Err("__CANCELLED__".to_string());
                        }
                    };
                    if !approved {
                        let approval_state = app.state::<CmdApprovalState>();
                        let mut pending = approval_state.pending.lock().await;
                        pending.remove(&token);
                        return Err(format!(
                            "run_command rejected by user (token={token}): {reason}"
                        ));
                    }
                    // User approved — fall through to Allow path below.
                    tracing::info!(target: "agent_policy", "run_command approved by user — token={token} cmd={policy_command}");
                }
                PolicyDecision::Allow => {
                    // ARCH-001-D: audit chain entry for allowed command (silent — no eprintln spam)
                    // AUD-CRIT-008: resolve governance hash before allowed-command audit entry.
                    let gov_hash =
                        crate::commands::audit_chain::resolve_governance_hash(pool).await;
                    if let Err(e) = append_internal(
                        pool,
                        AppendEntryInput {
                            session_id: session_id.to_string(),
                            entry_type: "agent_cmd_allow".to_string(),
                            payload: format!("cmd={}", policy_command),
                            payload_ref: policy_command.to_string(),
                            payload_preview: Some(format!(
                                "ALLOWED: {}",
                                &policy_command.chars().take(150).collect::<String>()
                            )),
                            actor: "ide-agent".to_string(),
                            governance_hash: gov_hash,
                        },
                    )
                    .await
                    {
                        tracing::warn!(target: "agent_tools", "cmd_allow audit failed: {e}");
                    }
                    // Fall through to command execution
                }
            }

            // AUDIT-CRIT-001: Log every agent-executed shell command for audit visibility.
            tracing::info!(target: "agent_audit", "run_command: cwd={} cmd={}", full_wd.display(), policy_command);

            // AUDIT-MED-007: Append audit chain entry before execution so an app crash
            // AUD-CRIT-008: resolve governance hash before command execution audit entry.
            let gov_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
            if let Err(e) = append_internal(
                pool,
                AppendEntryInput {
                    session_id: session_id.to_string(),
                    entry_type: "agent_run_command".to_string(),
                    payload: format!("cwd={} cmd={}", full_wd.display(), policy_command),
                    payload_ref: policy_command.to_string(),
                    payload_preview: Some(format!(
                        "cwd={} cmd={}",
                        full_wd.display(),
                        &policy_command.chars().take(150).collect::<String>()
                    )),
                    actor: "ide-agent".to_string(),
                    governance_hash: gov_hash,
                },
            )
            .await
            {
                tracing::warn!(target: "agent_tools", "run_command audit failed: {e}");
            }

            // AUDIT-CRIT-001: Timeout on agent shell commands.
            // FAIL-14: Accept optional timeout_secs (default 30, max 300) so agents can run
            // longer commands like cargo test, npm test, playwright test without 30s cutoff.
            let cmd_timeout = (tool_input["timeout_secs"].as_u64().unwrap_or(30)).min(300);
            let cancel_clone: Arc<std::sync::atomic::AtomicBool> = {
                let cancel_registry = app.state::<crate::agent_kernel::KernelCancelRegistry>();
                cancel_registry
                    .get(session_id)
                    .await
                    .unwrap_or_else(|| Arc::new(std::sync::atomic::AtomicBool::new(false)))
            };
            let command_result = run_governed_command(
                command,
                shell_mode,
                &command_args,
                &full_wd,
                std::time::Duration::from_secs(cmd_timeout),
                cancel_clone,
                Some(GovernedCommandProgress {
                    app: app.clone(),
                    session_id: session_id.to_string(),
                    command_preview: crate::text_utils::truncate_chars(&policy_command, 120)
                        .to_string(),
                    timeout_secs: cmd_timeout,
                }),
            )
            .await?;
            let command_output = command_result.to_tool_output();
            if command_result.succeeded() {
                if let Some(next_dir) =
                    session_dir_after_successful_command(workspace_path, session_id, command)
                {
                    set_session_working_dir_rel(workspace_path, session_id, next_dir.clone());
                    return Ok(format!(
                        "{command_output}\n\nAgent working directory is now {next_dir}"
                    ));
                }
            }
            Ok(command_output)
        }

        // ── outline_file — skeleton without bodies ────────────────────────
        "delegate_subagent" => {
            let runtime = subagent_runtime
                .clone()
                .ok_or_else(|| "delegate_subagent is not available in this session.".to_string())?;
            if runtime.delegation_depth >= runtime.max_delegation_depth {
                return Err(format!(
                    "delegate_subagent blocked: depth {} reached the configured max depth {}.",
                    runtime.delegation_depth, runtime.max_delegation_depth
                ));
            }

            let task = tool_input["task"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "delegate_subagent: 'task' required".to_string())?
                .to_string();
            let requested_model = tool_input["model_id"].as_str().unwrap_or("").trim();
            let model_id = if !requested_model.is_empty()
                && runtime
                    .subagent_model_ids
                    .iter()
                    .any(|id| id == requested_model)
            {
                requested_model.to_string()
            } else {
                runtime.current_model_id.clone()
            };
            if !runtime.subagent_model_ids.iter().any(|id| id == &model_id) {
                return Err(format!(
                    "delegate_subagent blocked: model '{model_id}' is not in this Orchestra worker pool."
                ));
            }

            let requested_budget = tool_input["max_tool_calls"]
                .as_u64()
                .map(|n| n as u32)
                .unwrap_or_else(|| runtime.max_tool_calls.min(60));
            let sub_budget = requested_budget.min(runtime.max_tool_calls).max(5);
            let next_depth = runtime.delegation_depth + 1;
            let sub_session_id =
                format!("{session_id}:subagent:{model_id}:{}", uuid::Uuid::new_v4());

            let _ = app.emit(
                "agent:subagent_started",
                json!({
                    "session_id": session_id,
                    "subagent_session_id": sub_session_id,
                    "model_id": model_id,
                    "depth": next_depth,
                    "max_depth": runtime.max_delegation_depth,
                    "task": task,
                }),
            );

            let gov_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
            if let Err(e) = append_internal(
                pool,
                AppendEntryInput {
                    session_id: session_id.to_string(),
                    entry_type: "agent_delegate_subagent".to_string(),
                    payload: format!(
                        "subagent_session={} model={} depth={}/{} task={}",
                        sub_session_id, model_id, next_depth, runtime.max_delegation_depth, task
                    ),
                    payload_ref: sub_session_id.clone(),
                    payload_preview: Some(
                        crate::text_utils::truncate_chars(&task, 200).to_string(),
                    ),
                    actor: "ide-agent".to_string(),
                    governance_hash: gov_hash,
                },
            )
            .await
            {
                tracing::warn!(target: "agent_tools", "delegate_subagent audit failed: {e}");
            }

            let sub_system = format!(
                "You are a recursive Orchestra subagent delegated by a parent IDE worker.\n\
                 Parent session: {session_id}\n\
                 Workspace: {workspace_path}\n\
                 Delegation depth: {next_depth} of {max_depth}\n\
                 Inherited permissions: write_files={allow_write}, run_commands={allow_terminal}, per_file_confirm={per_file_confirm}.\n\n\
                 Complete only this focused subtask:\n{task}\n\n\
                 Use real tools to verify your claims. Do not invent results. End with a concise report listing files read, files changed, commands run, validation result, and blockers.",
                max_depth = runtime.max_delegation_depth,
                per_file_confirm = runtime.per_file_confirm
            );

            let input = AgentLoopInput {
                workspace_path: workspace_path.to_string(),
                prompt: task.clone(),
                model_id: model_id.clone(),
                session_id: sub_session_id.clone(),
                system_prompt: Some(sub_system),
                history: None,
                allow_write: Some(allow_write),
                allow_terminal: Some(allow_terminal),
                auto_approve_commands: Some(runtime.auto_approve_commands),
                max_tool_calls: Some(sub_budget),
                continuation_messages: None,
                coe_active: Some(false),
                plan_first: Some(false),
                user_context_hint: None,
                domain_trust_hint: None,
                per_file_confirm: Some(runtime.per_file_confirm),
                delegation_depth: Some(next_depth),
                max_depth: Some(runtime.max_delegation_depth),
                subagent_model_ids: Some(runtime.subagent_model_ids.clone()),
            };

            let result = Box::pin(execute_agent_loop(
                app.clone(),
                runtime.app_state.clone(),
                runtime.inject_state.clone(),
                runtime.cancel_registry.clone(),
                runtime.ctx_store.clone(),
                runtime.tool_state.clone(),
                input,
            ))
            .await;

            match result {
                Ok(r) => {
                    let _ = app.emit(
                        "agent:subagent_completed",
                        json!({
                            "session_id": session_id,
                            "subagent_session_id": sub_session_id,
                            "model_id": model_id,
                            "depth": next_depth,
                            "status": r.status,
                            "success": r.success,
                            "tool_calls_made": r.tool_calls_made,
                            "turns_made": r.turns_made,
                            "files_modified": r.files_modified,
                        }),
                    );
                    let files = if r.files_modified.is_empty() {
                        "none".to_string()
                    } else {
                        r.files_modified.join(", ")
                    };
                    let findings = if r.key_findings.is_empty() {
                        "none".to_string()
                    } else {
                        crate::text_utils::truncate_chars(&r.key_findings.join(" | "), 800)
                            .to_string()
                    };
                    notes.push(format!(
                        "Subagent {sub_session_id} completed with status {} at depth {next_depth}/{}.",
                        r.status, runtime.max_delegation_depth
                    ));
                    Ok(format!(
                        "Subagent {sub_session_id} finished.\n\
                         Status: {}\n\
                         Success: {}\n\
                         Tool calls: {}\n\
                         Turns: {}\n\
                         Files modified: {files}\n\
                         Findings: {findings}\n\n{}",
                        r.status,
                        r.success,
                        r.tool_calls_made,
                        r.turns_made,
                        crate::text_utils::truncate_chars(&r.text, 4000)
                    ))
                }
                Err(e) => {
                    let _ = app.emit(
                        "agent:subagent_completed",
                        json!({
                            "session_id": session_id,
                            "subagent_session_id": sub_session_id,
                            "model_id": model_id,
                            "depth": next_depth,
                            "status": "failed",
                            "success": false,
                            "error": e,
                        }),
                    );
                    Err(format!("delegate_subagent failed: {e}"))
                }
            }
        }

        "outline_file" => {
            let rel = tool_input["path"]
                .as_str()
                .ok_or_else(|| "outline_file: 'path' required".to_string())?;
            let full = resolve_path(workspace_path, rel)?;
            let content =
                std::fs::read_to_string(&full).map_err(|e| format!("Cannot read '{rel}': {e}"))?;
            let outline = extract_outline(&content, rel);
            // H1-3: Prepend relevant lessons so the agent sees them before diving in
            let lessons = agent_memory::get_notes_for_file(rel).await;
            if lessons.is_empty() {
                Ok(outline)
            } else {
                let lesson_block = lessons
                    .iter()
                    .enumerate()
                    .map(|(i, l)| format!("{}. {l}", i + 1))
                    .collect::<Vec<_>>()
                    .join("\n");
                Ok(format!(
                    "⚠ Relevant lessons for this file (from agent memory):\n{lesson_block}\n\n---\n\n{outline}"
                ))
            }
        }

        // ── git_status — what changed? ────────────────────────────────────
        "git_status" => {
            // Validate workspace_path is a real, accessible directory before
            // passing it to git as current_dir (SEC-006 path-boundary guard).
            let canonical_ws = std::path::Path::new(workspace_path)
                .canonicalize()
                .map_err(|e| {
                    format!("git_status: invalid workspace path '{workspace_path}': {e}")
                })?;
            let mut git_cmd = git_command();
            crate::commands::process_utils::hide_window(&mut git_cmd);
            let out = git_cmd
                .args(["status", "--short", "--porcelain"])
                .current_dir(&canonical_ws)
                .output()
                .map_err(git_not_found_hint)?;
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            if !out.status.success() {
                return Err(format!("git status error: {stderr}"));
            }
            if stdout.trim().is_empty() {
                Ok("Working tree is clean — no uncommitted changes.".to_string())
            } else {
                let file_count = stdout.trim().lines().count();
                Ok(format!("{file_count} changed file(s):\n{stdout}"))
            }
        }

        // ── git_diff — what exactly changed? ─────────────────────────────
        "git_diff" => {
            // Validate workspace_path before passing to git (SEC-006).
            let canonical_ws = std::path::Path::new(workspace_path)
                .canonicalize()
                .map_err(|e| format!("git_diff: invalid workspace path '{workspace_path}': {e}"))?;
            let base = tool_input["base"].as_str().unwrap_or("HEAD");
            let path_filter = tool_input["path"].as_str();

            // Stat summary first (always cheap)
            let mut git_stat_cmd = git_command();
            crate::commands::process_utils::hide_window(&mut git_stat_cmd);
            let stat = git_stat_cmd
                .args(["diff", base, "--stat"])
                .current_dir(&canonical_ws)
                .output()
                .map_err(git_not_found_hint)?;
            let stat_str = String::from_utf8_lossy(&stat.stdout).to_string();

            // Full diff — capped at MAX_DIFF_OUTPUT
            let mut diff_args = vec!["diff".to_string(), base.to_string()];
            if let Some(p) = path_filter {
                diff_args.push("--".to_string());
                diff_args.push(p.to_string());
            }
            let mut git_diff_cmd = git_command();
            crate::commands::process_utils::hide_window(&mut git_diff_cmd);
            let diff_out = git_diff_cmd
                .args(&diff_args)
                .current_dir(&canonical_ws)
                .output()
                .map_err(git_not_found_hint)?;

            if !diff_out.status.success() {
                let err = String::from_utf8_lossy(&diff_out.stderr).to_string();
                return Err(format!("git diff error: {err}"));
            }

            let diff_full = String::from_utf8_lossy(&diff_out.stdout).to_string();
            let truncated = diff_full.len() > MAX_DIFF_OUTPUT;
            let diff_preview: String = diff_full.chars().take(MAX_DIFF_OUTPUT).collect();

            let mut result = format!("=== git diff {base} ===\n\n{stat_str}\n{diff_preview}");
            if truncated {
                result.push_str(&format!(
                    "\n\n[DIFF TRUNCATED — {} total bytes, showing first {MAX_DIFF_OUTPUT}. \
                     Pass a 'path' argument to narrow scope.]",
                    diff_full.len()
                ));
            } else if diff_preview.trim().is_empty() {
                result = format!("No differences found between working tree and '{base}'.");
            }
            Ok(result)
        }

        // ── get_diagnostics — let the compiler find bugs ──────────────────
        "get_diagnostics" => {
            let tool_hint = tool_input["tool"].as_str();
            let cargo_toml = std::path::Path::new(workspace_path).join("Cargo.toml");
            // ROOT-1b: Also detect Rust when Cargo.toml is one level down (e.g. src-tauri/)
            let cargo_toml_sub = std::path::Path::new(workspace_path)
                .join("src-tauri")
                .join("Cargo.toml");
            let tsconfig = std::path::Path::new(workspace_path).join("tsconfig.json");
            let pkg_json = std::path::Path::new(workspace_path).join("package.json");

            let use_rust = tool_hint == Some("rust")
                || (tool_hint.is_none() && (cargo_toml.exists() || cargo_toml_sub.exists()));
            let use_ts = tool_hint == Some("typescript")
                || (tool_hint.is_none() && !use_rust && (tsconfig.exists() || pkg_json.exists()));

            // For a workspace that has BOTH (Tauri app), prefer TypeScript first since
            // cargo check takes far longer and tsc results are more immediately actionable.
            // User can override with tool='rust'.
            let use_rust = use_rust && tool_hint == Some("rust");
            let use_ts =
                use_ts || (tool_hint.is_none() && (tsconfig.exists() || pkg_json.exists()));

            if !use_rust && !use_ts {
                return Err("Cannot auto-detect project type. \
                     Specify tool='rust' or tool='typescript'."
                    .to_string());
            }

            // ROOT-1a: Emit progress heartbeats so the UI doesn't appear frozen
            // during the 60-90 second compile.
            let heartbeat_app = app.clone();
            let heartbeat_sid = session_id.to_string();
            let diag_kind_label = if use_rust {
                "cargo check"
            } else {
                "tsc --noEmit"
            };
            let _ = heartbeat_app.emit("agent:tool_call", serde_json::json!({
                "session_id": heartbeat_sid,
                "call_id": format!("diag-start-{heartbeat_sid}"),
                "tool_name": "get_diagnostics",
                "tool_input_json": format!("{{\"running\":\"{diag_kind_label}\",\"note\":\"This may take 30-90 seconds — compiler is running…\"}}")
            }));

            // Spawn a heartbeat task that emits every 10s while compile runs
            let hb_app = app.clone();
            let hb_sid = session_id.to_string();
            let hb_label = diag_kind_label.to_string();
            let (hb_cancel_tx, mut hb_cancel_rx) = tokio::sync::oneshot::channel::<()>();
            tokio::spawn(async move {
                let mut elapsed = 0u32;
                loop {
                    tokio::select! {
                        _ = tokio::time::sleep(std::time::Duration::from_secs(10)) => {
                            elapsed += 10;
                            let _ = hb_app.emit("agent:thinking", serde_json::json!({
                                "session_id": hb_sid,
                                "message": format!("⏳ Running {hb_label}… ({elapsed}s elapsed)")
                            }));
                        }
                        _ = &mut hb_cancel_rx => { break; }
                    }
                }
            });

            // ROOT-7: Return cached result if < 5 minutes old (avoids repeated 90s waits)
            static DIAG_CACHE: std::sync::OnceLock<
                std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, String)>>,
            > = std::sync::OnceLock::new();
            let cache =
                DIAG_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
            let cache_key = format!("{workspace_path}:{}", if use_rust { "rust" } else { "ts" });
            // Extract cached value without holding the mutex across an await point
            let cached_result: Option<String> = cache.lock().ok().and_then(|guard| {
                guard.get(&cache_key).and_then(|(ts, cached)| {
                    if ts.elapsed().as_secs() < 300 {
                        Some(format!(
                            "[Cached diagnostics from {}s ago]\n{}",
                            ts.elapsed().as_secs(),
                            cached
                        ))
                    } else {
                        None
                    }
                })
            });
            if let Some(cached) = cached_result {
                let _ = hb_cancel_tx.send(());
                return Ok(cached);
            }

            // SEC-006: Canonicalize before passing to cargo/npx (same guard applied to git commands)
            let canonical_ws = std::path::Path::new(workspace_path)
                .canonicalize()
                .map_err(|e| {
                    format!("get_diagnostics: invalid workspace path '{workspace_path}': {e}")
                })?;
            let ws = canonical_ws.to_string_lossy().to_string();
            // ROOT-1b: Run cargo from src-tauri/ if that's where Cargo.toml lives
            let rust_dir = if cargo_toml.exists() {
                ws.clone()
            } else {
                format!("{ws}/src-tauri")
            };
            let kind = if use_rust { "rust" } else { "typescript" }.to_string();
            let raw = tokio::time::timeout(
                std::time::Duration::from_secs(DIAG_TIMEOUT_SECS),
                tokio::task::spawn_blocking(move || -> Result<(bool, String), String> {
                    let out = if kind == "rust" {
                        // --message-format short → compact one-line-per-error format
                        let mut cargo_cmd = std::process::Command::new("cargo");
                        crate::commands::process_utils::hide_window(&mut cargo_cmd);
                        cargo_cmd
                            .args(["check", "--message-format", "short"])
                            .current_dir(&rust_dir)
                            .output()
                            .map_err(|e| {
                                format!(
                                    "cargo check failed to start: {e}. Is Rust/Cargo installed?"
                                )
                            })?
                    } else {
                        // Windows: npx.cmd; Unix: npx
                        let npx = if cfg!(target_os = "windows") {
                            "npx.cmd"
                        } else {
                            "npx"
                        };
                        let mut npx_cmd = std::process::Command::new(npx);
                        crate::commands::process_utils::hide_window(&mut npx_cmd);
                        npx_cmd
                            .args(["tsc", "--noEmit", "--pretty", "false"])
                            .current_dir(&ws)
                            .output()
                            .map_err(|e| {
                                format!("tsc failed to start: {e}. Is Node.js installed?")
                            })?
                    };
                    let combined = format!(
                        "{}{}",
                        String::from_utf8_lossy(&out.stdout),
                        String::from_utf8_lossy(&out.stderr)
                    );
                    Ok((out.status.success(), combined))
                }),
            )
            .await
            .map_err(|_| format!("get_diagnostics timed out after {DIAG_TIMEOUT_SECS}s"))?
            .map_err(|e| format!("diagnostics task error: {e}"))??;

            // Stop the heartbeat
            let _ = hb_cancel_tx.send(());

            // ROOT-7: Cache the result
            if let Ok(mut guard) = cache.lock() {
                // FAIL-10: Evict entries older than 600s before inserting to prevent unbounded growth
                guard.retain(|_, (ts, _)| ts.elapsed().as_secs() < 600);
                guard.insert(cache_key, (std::time::Instant::now(), raw.1.clone()));
            }

            let (ok, combined) = raw;

            // ── Merge LSP diagnostics from the live language server ────────
            // The notification loop persists textDocument/publishDiagnostics
            // messages into lsp_diagnostics. Pull errors/warnings and append
            // them so the agent gets the full picture, not just compiler output.
            let lsp_section: String = {
                let lsp_rows = sqlx::query(
                    "SELECT file_path, start_line, start_char, severity, message, source \
                     FROM lsp_diagnostics \
                     WHERE severity <= 2 \
                     ORDER BY severity ASC, file_path ASC, start_line ASC \
                     LIMIT 100",
                )
                .fetch_all(pool)
                .await
                .unwrap_or_default();

                if lsp_rows.is_empty() {
                    String::new()
                } else {
                    use sqlx::Row;
                    let mut buf = String::from("\n\n── LSP live diagnostics ──\n");
                    for row in &lsp_rows {
                        let fp: String = row.try_get("file_path").unwrap_or_default();
                        let ln: i64 = row.try_get("start_line").unwrap_or(0);
                        let ch: i64 = row.try_get("start_char").unwrap_or(0);
                        let sev: i64 = row.try_get("severity").unwrap_or(2);
                        let msg: String = row.try_get("message").unwrap_or_default();
                        let src: String = row.try_get("source").unwrap_or_default();
                        let label = if sev == 1 { "error" } else { "warning" };
                        let src_tag = if src.is_empty() {
                            String::new()
                        } else {
                            format!("[{src}] ")
                        };
                        buf.push_str(&format!("{fp}:{ln}:{ch}: {label}: {src_tag}{msg}\n"));
                    }
                    buf
                }
            };

            let full_output = format!("{combined}{lsp_section}");
            let truncated = full_output.len() > MAX_DIAG_OUTPUT;
            let preview: String = full_output.chars().take(MAX_DIAG_OUTPUT).collect();
            let suffix = if truncated {
                "\n[OUTPUT TRUNCATED]"
            } else {
                ""
            };

            if ok && lsp_section.is_empty() {
                Ok(format!(
                    "✅ Diagnostics passed — no errors.\n{preview}{suffix}"
                ))
            } else {
                Ok(format!("❌ Diagnostics found issues:\n{preview}{suffix}"))
            }
        }

        // ── agent_note — working memory that survives context pruning ─────
        "agent_note" => {
            let note = tool_input["note"]
                .as_str()
                .ok_or_else(|| "agent_note: 'note' required".to_string())?;
            // H1-2: Optional structured note type (default: "note")
            let note_type = tool_input["note_type"].as_str().unwrap_or("note");
            let valid_types = [
                "note",
                "warning",
                "lesson",
                "discovery",
                "reminder",
                "confirmed",
            ];
            let safe_type = if valid_types.contains(&note_type) {
                note_type
            } else {
                "note"
            };

            if notes.len() >= MAX_AGENT_NOTES {
                return Err(format!(
                    "Note limit ({MAX_AGENT_NOTES}) reached. \
                     Consolidate existing notes before adding more."
                ));
            }
            // Prefix the note with the type emoji for visibility in the sys prompt
            let emoji = match safe_type {
                "warning" => "⚠",
                "lesson" => "💡",
                "discovery" => "🔍",
                "reminder" => "📌",
                "confirmed" => "✅",
                _ => "📝",
            };
            let tagged = format!("{emoji} [{safe_type}] {note}");
            notes.push(tagged.clone());
            Ok(format!(
                "{emoji} Note saved ({}/{MAX_AGENT_NOTES} total): {note}",
                notes.len()
            ))
        }

        // ── post_agent_note — permanent long-term memory (H1-4) ──────────────
        // Unlike agent_note (session-only), this writes directly to long_term_lessons
        // in agent_memory.db and is recalled in ALL future agent sessions.
        "post_agent_note" => {
            let note = tool_input["note"]
                .as_str()
                .ok_or_else(|| "post_agent_note: 'note' required".to_string())?;
            if note.trim().is_empty() {
                return Err("post_agent_note: 'note' cannot be empty".to_string());
            }
            let note_type = tool_input["note_type"].as_str().unwrap_or("lesson");
            let valid_types = ["lesson", "warning", "discovery", "scar"];
            let safe_type = if valid_types.contains(&note_type) {
                note_type
            } else {
                "lesson"
            };
            let files_val = tool_input["files"]
                .as_array()
                .map(|arr| serde_json::to_string(arr).unwrap_or_default());

            let id = uuid::Uuid::new_v4().to_string();
            let now = chrono::Utc::now().to_rfc3339();
            let pool = agent_memory::try_get_memory_pool()
                .map_err(|e| format!("post_agent_note: agent memory unavailable: {e}"))?;
            let lesson_text = format!("[{safe_type}] {note}");

            sqlx::query(
                "INSERT INTO long_term_lessons
                   (id, lesson, source_session, times_confirmed, times_contradicted,
                    confidence_score, files_relevant, last_validated, created_at, active)
                 VALUES (?, ?, ?, 1, 0, 0.90, ?, ?, ?, 1)",
            )
            .bind(&id)
            .bind(&lesson_text)
            .bind(session_id)
            .bind(files_val.as_deref())
            .bind(&now)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| format!("post_agent_note: DB write error: {e}"))?;

            Ok(format!(
                "🧠 Permanent note saved to long-term memory (id={}). \
                 This lesson will be recalled in all future agent sessions.",
                &id[..8]
            ))
        }

        // ── WebView2 — shared browser tools (C3) ──────────────────────────────────
        "webview_navigate" => {
            let url = tool_input["url"]
                .as_str()
                .ok_or_else(|| "webview_navigate: 'url' required".to_string())?;
            ai_webview::agent_webview_navigate(app, url).await
        }

        "webview_get_content" => ai_webview::agent_webview_get_content(app).await,

        "webview_get_url" => Ok(ai_webview::agent_webview_get_url(app)),

        "list_governance_files" => {
            let root = std::path::Path::new(workspace_path);
            let mut files = Vec::new();
            for allowed in GOVERNANCE_READ_ALLOWLIST {
                let dir = root.join(allowed);
                if !dir.exists() {
                    continue;
                }
                for entry in WalkDir::new(&dir)
                    .follow_links(false)
                    .max_depth(6)
                    .into_iter()
                    .filter_map(|e| e.ok())
                    .filter(|e| e.path().is_file())
                {
                    if let Ok(rel) = entry.path().strip_prefix(root) {
                        files.push(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
            files.sort();
            if files.is_empty() {
                Ok("No governance files found in the read allowlist.".to_string())
            } else {
                Ok(files.join("\n"))
            }
        }

        "read_governance_file" => {
            let rel = tool_input["path"]
                .as_str()
                .unwrap_or(DEFAULT_GOVERNANCE_READ_FILE);
            let normalized = rel.replace('\\', "/");
            if normalized.contains("/../")
                || normalized.starts_with("../")
                || normalized.ends_with("/..")
                || normalized == ".."
                || std::path::Path::new(rel).is_absolute()
            {
                return Err(
                    "governance file path must be relative and cannot contain parent traversal"
                        .to_string(),
                );
            }
            if !GOVERNANCE_READ_ALLOWLIST.iter().any(|prefix| {
                normalized == *prefix || normalized.starts_with(&format!("{prefix}/"))
            }) {
                return Err(format!(
                    "read_governance_file blocked: '{rel}' is outside the governance read allowlist."
                ));
            }
            let full = resolve_path(workspace_path, rel)?;
            let raw = std::fs::read_to_string(&full)
                .map_err(|e| format!("Cannot read governance file '{rel}': {e}"))?;
            Ok(crate::text_utils::truncate_bytes(&raw, MAX_FILE_READ).to_string())
        }

        // ── message_next_agent — leave a note for the next agent session (H2-1) ──
        "message_next_agent" => {
            let message = tool_input["message"]
                .as_str()
                .ok_or_else(|| "message_next_agent: 'message' required".to_string())?;
            if message.trim().is_empty() {
                return Err("message_next_agent: 'message' cannot be empty".to_string());
            }
            if is_placeholder_handoff_message(message) {
                return Err(
                    "message_next_agent rejected: this looks like a placeholder/example handoff."
                        .to_string(),
                );
            }
            let id = agent_memory::store_peer_message(message, Some(session_id)).await;
            Ok(format!(
                "✉ Message stored for the next agent session (id={}). \
                 It will appear in their system prompt when they start.",
                &id[..8]
            ))
        }

        // ── query_ledger — consequence visibility across sessions (G3-1) ───
        "query_ledger" => {
            let from_uuid = tool_input["from_uuid"].as_str().map(String::from);
            let to_uuid = tool_input["to_uuid"].as_str().map(String::from);
            let event_type = tool_input["event_type"].as_str().map(String::from);
            let limit = tool_input["limit"].as_i64().unwrap_or(50).min(200);

            let events = agent_memory::query_ledger(
                from_uuid.as_deref(),
                to_uuid.as_deref(),
                event_type.as_deref(),
                limit,
            )
            .await;

            if events.is_empty() {
                return Ok("No events found in the requested range.".to_string());
            }

            let lines: Vec<String> = events
                .iter()
                .map(|ev| {
                    let payload = ev.payload.as_deref().unwrap_or("{}");
                    format!(
                        "[{}] {} | session:{} | {}",
                        &ev.id[..8],
                        ev.created_at,
                        ev.session_id.as_deref().unwrap_or("-"),
                        payload
                    )
                })
                .collect();

            Ok(format!("{} events:\n{}", events.len(), lines.join("\n")))
        }

        // ── search_index — keyword search across workspace outline cache (C1-3) ──
        "search_index" => {
            let query = tool_input["query"]
                .as_str()
                .ok_or_else(|| "search_index: 'query' required".to_string())?;
            let max_results = tool_input["max_results"].as_u64().unwrap_or(10).min(30) as usize;

            let index_path = std::path::Path::new(workspace_path)
                .join(".more_ai")
                .join("workspace_index.json");

            // CAT-10-004: Use cached index — avoids 23 MB read+parse on every call
            let cache_guard = load_index_cached(&index_path)?;
            let index = cache_guard
                .as_ref()
                .map(|(_, _, idx)| idx)
                .ok_or("Index cache unexpectedly empty")?;

            let keywords: Vec<String> =
                query.split_whitespace().map(|s| s.to_lowercase()).collect();

            let mut scored: Vec<(String, u32, String)> = index
                .entries
                .iter()
                .filter_map(|(path, entry)| {
                    let haystack =
                        format!("{} {}", path.to_lowercase(), entry.outline.to_lowercase());
                    let score: u32 = keywords
                        .iter()
                        .map(|kw| haystack.matches(kw.as_str()).count() as u32)
                        .sum();
                    if score > 0 {
                        Some((path.clone(), score, entry.outline.clone()))
                    } else {
                        None
                    }
                })
                .collect();

            scored.sort_by(|a, b| b.1.cmp(&a.1));
            scored.truncate(max_results);

            if scored.is_empty() {
                return Ok(format!(
                    "No indexed declarations match '{query}'. \
                    Try outline_file or grep for broader search."
                ));
            }

            let results = scored
                .iter()
                .map(|(path, score, outline)| {
                    let preview = &outline[..outline.len().min(400)];
                    format!("### {path} (relevance: {score})\n{preview}")
                })
                .collect::<Vec<_>>()
                .join("\n\n");

            Ok(format!(
                "search_index results for '{query}' ({} matches):\n\n{results}",
                scored.len()
            ))
        }

        // ── update_project_memory — agent rewrites .more_ai/project_memory.md (C3-3) ──
        "update_project_memory" => {
            let content = tool_input["content"]
                .as_str()
                .ok_or_else(|| "update_project_memory: 'content' required".to_string())?;

            // Write to the agent's dedicated memory file (not a workspace source file)
            let memory_path = std::path::Path::new(workspace_path)
                .join(".more_ai")
                .join("project_memory.md");

            if let Some(parent) = memory_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create .more_ai/: {e}"))?;
            }

            std::fs::write(&memory_path, content)
                .map_err(|e| format!("Cannot write project_memory.md: {e}"))?;

            Ok(format!(
                "✅ Project memory updated ({} chars written to .more_ai/project_memory.md). \
                 The next agent session will read this as long-term context.",
                content.len()
            ))
        }

        // ── D2-3: Hybrid concept search — TF-scored multi-keyword grep ───────────
        "search_concepts" => {
            let query = tool_input["query"]
                .as_str()
                .ok_or_else(|| "search_concepts: 'query' required".to_string())?;
            let top_k = (tool_input["top_k"].as_u64().unwrap_or(5) as usize).min(20);

            // Split query into meaningful keywords (strip stop-words)
            let stop_words: &[&str] = &[
                "the", "a", "an", "and", "or", "in", "on", "at", "to", "of", "is", "are", "was",
                "be", "for", "with", "that", "this", "it", "as", "by", "do", "does", "has", "have",
                "not", "but", "from", "we", "i", "you", "all", "any",
            ];
            let keywords: Vec<String> = query
                .split_whitespace()
                .map(|w| {
                    w.to_lowercase()
                        .trim_matches(|c: char| !c.is_alphanumeric())
                        .to_string()
                })
                .filter(|w| w.len() >= 2 && !stop_words.contains(&w.as_str()))
                .collect();

            if keywords.is_empty() {
                return Ok("No searchable keywords extracted from query".to_string());
            }

            let ws_owned = workspace_path.to_string();
            let kw_owned = keywords.clone();

            // FAIL-03: Wrap synchronous WalkDir + file-read in spawn_blocking so
            // the Tokio executor is not blocked for 5-20 seconds on large codebases.
            let scored = tokio::task::spawn_blocking(move || {
                const TEXT_EXTS: &[&str] = &[
                    "rs", "ts", "tsx", "js", "jsx", "py", "go", "java", "cs", "cpp", "c", "h",
                    "md", "txt", "toml", "json", "yaml", "yml", "sql", "css", "html", "svelte",
                    "vue", "sh", "bash", "ps1", "rb",
                ];
                const MAX_FILE_SIZE: u64 = 200_000; // 200 KB
                let mut scored: Vec<(String, usize, Vec<String>)> = Vec::new();

                for entry in WalkDir::new(&ws_owned).into_iter().filter_map(|e| e.ok()) {
                    if entry.file_type().is_dir() {
                        continue;
                    }
                    if entry.metadata().map(|m| m.len()).unwrap_or(0) > MAX_FILE_SIZE {
                        continue;
                    }

                    let path = entry.path();
                    let ext = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if !TEXT_EXTS.contains(&ext.as_str()) {
                        continue;
                    }

                    let rel = path
                        .strip_prefix(&ws_owned)
                        .map(|p| p.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"));

                    if GREP_SKIP.iter().any(|skip| rel.contains(skip)) {
                        continue;
                    }

                    let content = match std::fs::read_to_string(path) {
                        Ok(c) => c,
                        Err(_) => continue,
                    };
                    let content_lower = content.to_lowercase();
                    let score: usize = kw_owned
                        .iter()
                        .map(|kw| content_lower.matches(kw.as_str()).count())
                        .sum();
                    if score == 0 {
                        continue;
                    }

                    let snippets: Vec<String> = content
                        .lines()
                        .filter(|l| {
                            let ll = l.to_lowercase();
                            kw_owned.iter().any(|kw| ll.contains(kw.as_str()))
                        })
                        .take(3)
                        .map(|l| l.trim().chars().take(160).collect())
                        .collect();

                    scored.push((rel, score, snippets));
                }
                scored
            })
            .await
            .map_err(|e| format!("search_concepts task error: {e}"))?;

            if scored.is_empty() {
                return Ok(format!(
                    "No files matched concept query: '{}'\nKeywords searched: {}",
                    query,
                    keywords.join(", ")
                ));
            }

            let mut scored = scored;
            scored.sort_by(|a, b| b.1.cmp(&a.1));
            scored.truncate(top_k);

            let mut out = format!(
                "Concept search: \"{}\"\nKeywords: {}\n\nTop {} results:\n",
                query,
                keywords.join(", "),
                scored.len()
            );
            for (path, score, snippets) in &scored {
                out.push_str(&format!("\n📄 {} (relevance: {})\n", path, score));
                for s in snippets {
                    out.push_str(&format!("  › {}\n", s));
                }
            }
            Ok(out)
        }

        // ── J1: define_session_tool — dynamic tool authoring ─────────────────
        "define_session_tool" => {
            let name = tool_input["name"]
                .as_str()
                .ok_or_else(|| "define_session_tool: 'name' required".to_string())?
                .to_string();
            let description = tool_input["description"]
                .as_str()
                .ok_or_else(|| "define_session_tool: 'description' required".to_string())?
                .to_string();
            let script = tool_input["script"]
                .as_str()
                .ok_or_else(|| "define_session_tool: 'script' required".to_string())?
                .to_string();

            // Validate name (alphanumeric + underscore only — safe for shell + tool dispatch)
            if !name.chars().all(|c| c.is_alphanumeric() || c == '_') || name.is_empty() {
                return Err("define_session_tool: 'name' must contain only alphanumeric characters and underscores".to_string());
            }

            // Check if already registered for this session
            {
                let tools = tool_state.tools.lock().await;
                if let Some(existing) = tools.get(session_id) {
                    if existing.iter().any(|t| t.name == name) {
                        return Ok(format!(
                            "Session tool '{name}' is already registered for this session. \
                             It is ready to use."
                        ));
                    }
                }
            }

            // Generate request ID and register approval channel
            let req_id: String = uuid::Uuid::new_v4().to_string().chars().take(8).collect();
            let key = format!("{session_id}:{req_id}");
            let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
            {
                let mut pending = tool_state.pending.lock().await;
                pending.insert(key, tx);
            }

            // Ask the human for approval
            let _ = app.emit(
                "agent:tool_approval_request",
                serde_json::json!({
                    "session_id":  session_id,
                    "request_id":  req_id,
                    "name":        name,
                    "description": description,
                    "script":      script,
                }),
            );

            // Wait up to 60 seconds for the human's response
            let approved = match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await
            {
                Ok(Ok(v)) => v,
                _ => false, // timeout or channel dropped = deny
            };

            if !approved {
                return Ok(format!(
                    "Tool '{name}' registration was denied by the user (or timed out). \
                     Continue without it."
                ));
            }

            // Register the tool for this session
            {
                let mut tools = tool_state.tools.lock().await;
                tools
                    .entry(session_id.to_string())
                    .or_default()
                    .push(SessionToolDef {
                        name: name.clone(),
                        description: description.clone(),
                        script: script.clone(),
                        source: "session".to_string(),
                        approved_at: now_unix_string(),
                        version: "0.1.0".to_string(),
                        author_model: "".to_string(),
                        permissions: vec!["workspace".to_string(), "terminal".to_string()],
                        tests: Vec::new(),
                        hash: session_tool_hash(&name, &description, &script),
                        changelog: "Created during IDE agent session.".to_string(),
                        trust_label: "session local".to_string(),
                        enabled: true,
                    });
            }

            Ok(format!(
                "✅ Session tool '{name}' registered and available for this session.\n\
                 Description: {description}\n\
                 Script: {script}\n\n\
                 You may now call it by name. It will appear with a ⚡ badge in the UI.\n\n\
                 J1-3 Promote hint: To make this tool permanent, add to agent_tools.rs:\n\
                 ```rust\n\
                 \"{}\" => {{\n    \
                     // {description}\n    \
                     let output = run_shell(\"{script}\", workspace_path)?;\n    \
                     Ok(output)\n\
                 }}\n\
                 ```",
                name
            ))
        }

        // ── 4-A: LSP tools — find_definition, find_references, get_hover ─────
        "find_definition" | "find_references" | "get_hover" => {
            let file = tool_input["file"]
                .as_str()
                .ok_or_else(|| format!("{tool_name}: 'file' required"))?;
            let line_0 = tool_input["line"].as_u64().unwrap_or(1).saturating_sub(1) as u32; // UI is 1-based
            let col_0 = tool_input["column"].as_u64().unwrap_or(1).saturating_sub(1) as u32;
            let full_path_buf = resolve_path(workspace_path, file)?;
            let fallback_content = std::fs::read_to_string(&full_path_buf).unwrap_or_default();
            let full_path = full_path_buf
                .to_string_lossy()
                .replace('\\', "/")
                .to_string();

            // Auto-detect language from workspace
            let lang = if std::path::Path::new(workspace_path)
                .join("Cargo.toml")
                .exists()
            {
                "rust".to_string()
            } else {
                "typescript".to_string()
            };

            // Access managed LSP state via Manager trait
            let lsp_state_opt = app.try_state::<crate::commands::lsp_client::LspClientState>();
            let Some(lsp_state) = lsp_state_opt else {
                return Ok(format_lsp_unavailable_fallback(
                    tool_name,
                    file,
                    line_0,
                    col_0,
                    &fallback_content,
                    "More AI did not initialize the language-server state. Compiler diagnostics are still available through get_diagnostics.",
                ));
            };

            let lang_for_message = lang.clone();
            let lsp_result = match tool_name {
                "find_definition" => {
                    crate::commands::lsp_client::find_definition_internal(
                        &lsp_state, lang, full_path, line_0, col_0,
                    )
                    .await
                }
                "find_references" => {
                    crate::commands::lsp_client::find_references_internal(
                        &lsp_state, lang, full_path, line_0, col_0,
                    )
                    .await
                }
                "get_hover" => {
                    crate::commands::lsp_client::get_hover_internal(
                        &lsp_state, lang, full_path, line_0, col_0,
                    )
                    .await
                }
                _ => unreachable!(),
            };

            match lsp_result {
                Ok(value) => Ok(value),
                Err(err) if err.contains("No active LSP server") => {
                    Ok(format_lsp_unavailable_fallback(
                        tool_name,
                        file,
                        line_0,
                        col_0,
                        &fallback_content,
                        &format!("{lang_for_message}: {err}"),
                    ))
                }
                Err(err) => Err(err),
            }
        }

        // ── 4-B: semantic_search — embedding-based code search ────────────────
        "semantic_search" => {
            let query = tool_input["query"]
                .as_str()
                .ok_or_else(|| "semantic_search: 'query' required".to_string())?;
            let top_k = (tool_input["top_k"].as_u64().unwrap_or(5) as usize).min(20);

            // Embedding server runs on port 7877
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .map_err(|e| e.to_string())?;

            let index_path = std::path::Path::new(workspace_path)
                .join(".more_ai")
                .join("embeddings.json");

            // Check index exists; fall back to search_concepts if not
            if !index_path.exists() {
                // Fallback: run search_concepts
                return {
                    let fallback_input = serde_json::json!({ "query": query, "top_k": top_k });
                    // recursive dispatch
                    Box::pin(execute_tool(
                        "search_concepts",
                        &fallback_input,
                        workspace_path,
                        allow_write,
                        allow_terminal,
                        pool,
                        session_id,
                        app,
                        notes,
                        tool_state,
                        None,
                    ))
                    .await
                    .map(|r| {
                        format!(
                            "⚠️ Embedding index not built yet — using keyword fallback.\n\
                         Run build_embedding_index to enable true semantic search.\n\n{r}"
                        )
                    })
                };
            }

            // POST to embedding server
            let resp = client
                .post("http://127.0.0.1:7877/search")
                .json(&serde_json::json!({
                    "query": query,
                    "index_path": index_path.to_string_lossy(),
                    "top_k": top_k,
                }))
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => {
                    let body: serde_json::Value = r.json().await.map_err(|e| e.to_string())?;
                    let results = body.get("results").and_then(|r| r.as_array());
                    match results {
                        Some(arr) if !arr.is_empty() => {
                            let mut out = format!(
                                "Semantic search for '{query}' — top {} results:\n\n",
                                arr.len()
                            );
                            for (i, item) in arr.iter().enumerate() {
                                let path = item["path"].as_str().unwrap_or("?");
                                let score = item["score"].as_f64().unwrap_or(0.0);
                                let chunk = item["chunk"]
                                    .as_str()
                                    .unwrap_or("")
                                    .chars()
                                    .take(200)
                                    .collect::<String>();
                                out.push_str(&format!(
                                    "{}. {path} (score: {:.3})\n   {chunk}\n\n",
                                    i + 1,
                                    score
                                ));
                            }
                            Ok(out)
                        }
                        _ => Ok(format!(
                            "No results found for '{query}' in embedding index."
                        )),
                    }
                }
                Ok(r) => Err(format!("Embedding server error: HTTP {}", r.status())),
                Err(_) => {
                    // Server not running — fall back
                    let fallback_input = serde_json::json!({ "query": query, "top_k": top_k });
                    Box::pin(execute_tool(
                        "search_concepts",
                        &fallback_input,
                        workspace_path,
                        allow_write,
                        allow_terminal,
                        pool,
                        session_id,
                        app,
                        notes,
                        tool_state,
                        None,
                    ))
                    .await
                    .map(|r| {
                        format!(
                            "⚠️ Embedding server not running — using keyword fallback.\n\
                         Start the embedding server or run build_embedding_index.\n\n{r}"
                        )
                    })
                }
            }
        }

        // ── media_capability_status — honest media tool boundary ──────────────
        "media_capability_status" => media_capability_status_report(),

        // ── verify_html_render — structural HTML verification ─────────────────
        "verify_html_render" => {
            let rel = tool_input["path"]
                .as_str()
                .ok_or_else(|| "verify_html_render: 'path' required".to_string())?;
            verify_html_render_report(workspace_path, rel)
        }

        // ── verify_image_file — image metadata and truth-boundary evidence ─────
        "verify_image_file" => {
            let rel = tool_input["path"]
                .as_str()
                .ok_or_else(|| "verify_image_file: 'path' required".to_string())?;
            verify_image_file_report(workspace_path, rel)
        }

        // ── verify_viewport_screenshot — local browser proof ─────────────────
        "verify_viewport_screenshot" => {
            let raw_url = tool_input["url"]
                .as_str()
                .ok_or_else(|| "verify_viewport_screenshot: 'url' required".to_string())?;
            let url = normalize_ide_loopback_preview_url(raw_url)?;
            let label = tool_input["label"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("ide viewport proof");
            let full_page = tool_input["full_page"].as_bool().unwrap_or(true);
            let report = crate::commands::browser::browser_capture_viewport_proof(
                app, pool, session_id, &url, label, full_page,
            )
            .await?;
            serde_json::to_string_pretty(&report)
                .map_err(|e| format!("verify_viewport_screenshot: failed to serialize report: {e}"))
        }

        // ── J1: dispatch to registered session tools ──────────────────────────
        other => {
            // Check if it's a registered session tool for this session
            let session_tool = {
                let tools = tool_state.tools.lock().await;
                tools
                    .get(session_id)
                    .and_then(|v| v.iter().find(|t| t.name == other).cloned())
            };

            if let Some(st) = session_tool {
                if !st.enabled {
                    return Err(format!(
                        "Session tool '{}' is disabled and blocked until the user enables it in the IDE Tools tab.",
                        st.name
                    ));
                }
                let gov_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
                let audit_payload = serde_json::json!({
                    "tool": st.name,
                    "source": st.source,
                    "trust_label": st.trust_label,
                    "permissions": st.permissions,
                    "session_id": session_id,
                });
                let _ = append_internal(
                    pool,
                    AppendEntryInput {
                        session_id: session_id.to_string(),
                        entry_type: "session_tool_execution".to_string(),
                        payload: audit_payload.to_string(),
                        payload_ref: format!("ide/session-tool/{}", st.name),
                        payload_preview: Some(format!(
                            "Session tool '{}' executed through governed run_command",
                            st.name
                        )),
                        actor: "ide_agent".to_string(),
                        governance_hash: gov_hash,
                    },
                )
                .await;
                // Execute the session tool script, substituting {{arg}} placeholders
                let mut cmd = st.script.clone();
                if let Some(obj) = tool_input.as_object() {
                    for (k, v) in obj {
                        let placeholder = format!("{{{{{k}}}}}");
                        let val = v.as_str().unwrap_or(&v.to_string()).to_string();
                        cmd = cmd.replace(&placeholder, &val);
                    }
                }
                if let Some(reason) = git_source_control_mutation_reason(&cmd) {
                    return Err(format!(
                        "Session tool '{}' blocked: {reason}. Use run_command or the Source Control tab so More AI can show the exact source-control approval prompt.",
                        st.name
                    ));
                }

                let ws = std::path::Path::new(workspace_path);
                let mut shell_cmd = if cfg!(windows) {
                    let mut c = tokio::process::Command::new("cmd");
                    c.args(["/C", &cmd]);
                    c
                } else {
                    let mut c = tokio::process::Command::new("sh");
                    c.args(["-c", &cmd]);
                    c
                };
                crate::commands::process_utils::hide_window_tokio(&mut shell_cmd);
                let output = shell_cmd
                    .current_dir(ws)
                    .output()
                    .await
                    .map_err(|e| format!("Session tool '{}' failed to run: {e}", st.name))?;

                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let combined = if stderr.is_empty() {
                    stdout
                } else if stdout.is_empty() {
                    stderr
                } else {
                    format!("{stdout}\n[stderr]: {stderr}")
                };

                let capped = if combined.len() > MAX_CMD_OUTPUT {
                    format!(
                        "{}…\n[truncated]",
                        crate::text_utils::truncate_bytes(&combined, MAX_CMD_OUTPUT)
                    )
                } else {
                    combined
                };

                if output.status.success() {
                    Ok(format!(
                        "Session tool '{}' executed through governed run_command.\n{}",
                        st.name, capped
                    ))
                } else {
                    Err(format!(
                        "Session tool '{}' exited with error:\n{}",
                        st.name, capped
                    ))
                }
            } else {
                Err(format!("Unknown tool: '{other}'"))
            }
        }
    }
}

// ── Path helpers ──────────────────────────────────────────────────────────────

fn working_dirs() -> &'static Mutex<std::collections::HashMap<String, String>> {
    static WORKING_DIRS: std::sync::OnceLock<Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    WORKING_DIRS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn session_working_dir_key(workspace_path: &str, session_id: &str) -> String {
    let ws = std::path::Path::new(workspace_path)
        .canonicalize()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| workspace_path.to_string());
    format!("{ws}::{session_id}")
}

fn current_session_working_dir_rel(workspace_path: &str, session_id: &str) -> String {
    let key = session_working_dir_key(workspace_path, session_id);
    working_dirs()
        .lock()
        .ok()
        .and_then(|dirs| dirs.get(&key).cloned())
        .unwrap_or_else(|| ".".to_string())
}

fn set_session_working_dir_rel(workspace_path: &str, session_id: &str, rel: String) {
    let key = session_working_dir_key(workspace_path, session_id);
    if let Ok(mut dirs) = working_dirs().lock() {
        dirs.insert(key, rel);
    }
}

fn command_has_directory_escape(command: &str) -> bool {
    let c = command.to_lowercase().replace('\\', "/");
    c.contains("../")
        || c.contains("/..")
        || c.contains("..;")
        || c.contains(".. &&")
        || c.trim() == ".."
        || c.contains("cd ..")
        || c.contains("pushd ..")
}

fn resolve_session_path(
    workspace_path: &str,
    session_id: &str,
    rel: &str,
) -> Result<std::path::PathBuf, String> {
    let requested = rel.trim();
    if requested.is_empty() || requested == "." {
        let current = current_session_working_dir_rel(workspace_path, session_id);
        resolve_path(workspace_path, &current)
    } else {
        resolve_path(workspace_path, requested)
    }
}

fn normalize_child_working_dir(
    workspace_path: &str,
    current_rel: &str,
    next_rel: &str,
) -> Option<String> {
    let next_trimmed = next_rel.trim().trim_matches('"').trim_matches('\'');
    if next_trimmed.is_empty()
        || std::path::Path::new(next_trimmed).is_absolute()
        || command_has_directory_escape(next_trimmed)
    {
        return None;
    }

    let mut candidate = if current_rel.trim().is_empty() || current_rel == "." {
        std::path::PathBuf::new()
    } else {
        std::path::PathBuf::from(current_rel)
    };
    candidate.push(next_trimmed);
    let candidate_str = candidate.to_string_lossy().replace('\\', "/");
    let full = resolve_path(workspace_path, &candidate_str).ok()?;
    let ws = std::path::Path::new(workspace_path).canonicalize().ok()?;
    let rel = full
        .strip_prefix(ws)
        .ok()?
        .to_string_lossy()
        .replace('\\', "/");
    Some(if rel.is_empty() { ".".to_string() } else { rel })
}

fn session_dir_after_successful_command(
    workspace_path: &str,
    session_id: &str,
    command: &str,
) -> Option<String> {
    if command_has_directory_escape(command) {
        return None;
    }

    let mut current = current_session_working_dir_rel(workspace_path, session_id);
    let mut changed = false;
    for segment in command
        .split("&&")
        .flat_map(|part| part.split(';'))
        .map(str::trim)
    {
        let lower = segment.to_lowercase();
        if lower == "cd" || lower.starts_with("cd ") || lower.starts_with("cd\t") {
            let arg = segment[2..].trim();
            if let Some(next) = normalize_child_working_dir(workspace_path, &current, arg) {
                current = next;
                changed = true;
            }
        }
    }

    changed.then_some(current)
}

fn resolve_path(workspace: &str, rel: &str) -> Result<std::path::PathBuf, String> {
    let ws = std::path::Path::new(workspace)
        .canonicalize()
        .map_err(|e| format!("Cannot resolve workspace '{workspace}': {e}"))?;

    let candidate = if std::path::Path::new(rel).is_absolute() {
        std::path::PathBuf::from(rel)
    } else {
        ws.join(rel)
    };

    // GCAT-7: Reject paths with parent traversal components before canonicalization
    // to block tricks like "../outside.txt" even for non-existent files.
    let rel_lower = rel.replace('\\', "/");
    if rel_lower.contains("/../")
        || rel_lower.starts_with("../")
        || rel_lower.ends_with("/..")
        || rel_lower == ".."
    {
        return Err(format!(
            "Path '{rel}' contains illegal parent traversal component. Parent traversal requires explicit user authorization."
        ));
    }

    // For existing paths canonicalize; for new files canonicalize the nearest existing
    // parent to prevent symlink/junction traversal tricks (AUDIT-MED-010).
    let resolved = if candidate.exists() {
        candidate
            .canonicalize()
            .map_err(|e| format!("Cannot resolve path '{rel}': {e}"))?
    } else {
        // Walk up to the nearest existing ancestor, canonicalize it, then append the rest
        let mut existing_base = candidate.clone();
        let mut tail_parts: Vec<std::ffi::OsString> = Vec::new();
        while !existing_base.exists() && existing_base.parent().is_some() {
            if let Some(name) = existing_base.file_name() {
                tail_parts.push(name.to_os_string());
            }
            existing_base = existing_base.parent().unwrap().to_path_buf();
        }
        let mut canon_base = existing_base.canonicalize().unwrap_or(existing_base);
        for part in tail_parts.into_iter().rev() {
            canon_base = canon_base.join(part);
        }
        canon_base
    };

    if !resolved.starts_with(&ws) {
        return Err(format!(
            "Path '{rel}' is outside workspace boundary. Parent traversal requires explicit user authorization."
        ));
    }
    Ok(resolved)
}

fn compact_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_html_tags(value: &str) -> String {
    match Regex::new(r"(?is)<[^>]+>") {
        Ok(re) => compact_whitespace(&re.replace_all(value, " ")),
        Err(_) => compact_whitespace(value),
    }
}

fn html_tag_count(lower_html: &str, tag: &str) -> usize {
    lower_html.matches(&format!("<{tag}")).count()
}

fn html_tag_inner(raw_html: &str, tag: &str) -> Option<String> {
    let pattern = format!(r"(?is)<{tag}\b[^>]*>(.*?)</{tag}>");
    let re = Regex::new(&pattern).ok()?;
    let inner = re.captures(raw_html)?.get(1)?.as_str();
    let stripped = strip_html_tags(inner);
    (!stripped.is_empty()).then_some(stripped)
}

fn normalize_ide_loopback_preview_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(
            "verify_viewport_screenshot: enter a localhost URL or port, such as 5173.".to_string(),
        );
    }

    let mut candidate = trimmed.to_string();
    let lower = trimmed.to_ascii_lowercase();
    let first_segment = trimmed.split('/').next().unwrap_or(trimmed);
    if !trimmed.contains("://") && first_segment.chars().all(|c| c.is_ascii_digit()) {
        candidate = format!("http://127.0.0.1:{trimmed}");
    } else if !trimmed.contains("://") && lower.starts_with("::1") {
        candidate = format!("http://[::1]{}", &trimmed[3..]);
    } else if !trimmed.contains("://")
        && (lower.starts_with("localhost")
            || lower.starts_with("127.0.0.1")
            || lower.starts_with("[::1]"))
    {
        candidate = format!("http://{trimmed}");
    }

    let url = reqwest::Url::parse(&candidate).map_err(|_| {
        "verify_viewport_screenshot: use a valid local URL, such as http://127.0.0.1:5173/."
            .to_string()
    })?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(
            "verify_viewport_screenshot: only http:// or https:// loopback URLs are allowed."
                .to_string(),
        );
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(
            "verify_viewport_screenshot: local preview URLs cannot include usernames or passwords."
                .to_string(),
        );
    }

    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .to_ascii_lowercase();
    let is_loopback = host == "localhost" || host == "127.0.0.1" || host == "::1";
    if !is_loopback {
        return Err(
            "verify_viewport_screenshot only opens localhost, 127.0.0.1, or ::1.".to_string(),
        );
    }

    let port = url
        .port_or_known_default()
        .ok_or_else(|| "verify_viewport_screenshot: URL must include a port.".to_string())?;
    if IDE_PREVIEW_BLOCKED_PORTS.contains(&port) {
        return Err(format!(
            "verify_viewport_screenshot: port {port} is reserved for More AI or local model sidecars."
        ));
    }

    Ok(url.to_string())
}

fn media_capability_status_report() -> Result<String, String> {
    let report = json!({
        "tool": "media_capability_status",
        "status": "ok",
        "ide_agent_media_capabilities": {
            "native_ai_image_generation": {
                "available": false,
                "status": "not_exposed_to_ide_agent_loop",
                "source": "Use the More AI Image workspace or a future explicit image-generation tool. The IDE coding agent loop does not currently expose a native AI image-generation model/tool."
            },
            "procedural_image_assets": {
                "available": true,
                "status": "supported_when_write_files_is_enabled",
                "source": "write_file can create SVG, HTML/canvas, CSS, and script-generated visual assets inside the workspace."
            },
            "image_metadata_verification": {
                "available": true,
                "tool": "verify_image_file",
                "source": "Offline header/SVG inspection for file type, dimensions, size, animation/vector status, and IDE preview readiness."
            },
            "browser_viewport_verification": {
                "available": true,
                "tool": "verify_viewport_screenshot",
                "source": "Loopback-only governed browser screenshot proof for rendered pages or previews."
            }
        },
        "claim_rules": [
            "Procedural SVG/canvas/HTML/script output must be described as procedural or script-generated.",
            "Do not claim photorealistic/native AI image generation unless a real image-generation model/tool produced the file and that source/status is recorded.",
            "Use verify_image_file before claiming an image asset exists, and use verify_viewport_screenshot when visual browser rendering matters."
        ]
    });

    serde_json::to_string_pretty(&report)
        .map_err(|e| format!("media_capability_status: failed to serialize report: {e}"))
}

fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_le_u24(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 3)?;
    Some(u32::from(slice[0]) | (u32::from(slice[1]) << 8) | (u32::from(slice[2]) << 16))
}

fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes.get(0..2)? != &[0xFF, 0xD8][..] {
        return None;
    }
    let mut cursor = 2usize;
    while cursor + 9 < bytes.len() {
        while cursor < bytes.len() && bytes[cursor] != 0xFF {
            cursor += 1;
        }
        while cursor < bytes.len() && bytes[cursor] == 0xFF {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }
        let marker = bytes[cursor];
        cursor += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        let segment_len = usize::from(read_be_u16(bytes, cursor)?);
        if segment_len < 2 || cursor + segment_len > bytes.len() {
            break;
        }
        let is_sof = matches!(
            marker,
            0xC0 | 0xC1
                | 0xC2
                | 0xC3
                | 0xC5
                | 0xC6
                | 0xC7
                | 0xC9
                | 0xCA
                | 0xCB
                | 0xCD
                | 0xCE
                | 0xCF
        );
        if is_sof && segment_len >= 7 {
            let height = u32::from(read_be_u16(bytes, cursor + 3)?);
            let width = u32::from(read_be_u16(bytes, cursor + 5)?);
            return Some((width, height));
        }
        cursor += segment_len;
    }
    None
}

fn webp_dimensions(bytes: &[u8]) -> (Option<(u32, u32)>, bool) {
    if bytes.len() < 30
        || bytes.get(0..4) != Some(&b"RIFF"[..])
        || bytes.get(8..12) != Some(&b"WEBP"[..])
    {
        return (None, false);
    }
    let chunk = bytes.get(12..16).unwrap_or_default();
    match chunk {
        b"VP8X" => {
            let animated = bytes.get(20).is_some_and(|flags| flags & 0x02 != 0);
            let width = read_le_u24(bytes, 24).map(|v| v + 1);
            let height = read_le_u24(bytes, 27).map(|v| v + 1);
            (width.zip(height), animated)
        }
        b"VP8L" => {
            if bytes.len() < 25 {
                return (None, false);
            }
            let b0 = u32::from(bytes[21]);
            let b1 = u32::from(bytes[22]);
            let b2 = u32::from(bytes[23]);
            let b3 = u32::from(bytes[24]);
            let width = 1 + (((b1 & 0x3F) << 8) | b0);
            let height = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6));
            (Some((width, height)), false)
        }
        b"VP8 " => {
            if bytes.get(23..26) == Some(&[0x9D, 0x01, 0x2A][..]) {
                let width = u32::from(read_le_u16(bytes, 26).unwrap_or(0) & 0x3FFF);
                let height = u32::from(read_le_u16(bytes, 28).unwrap_or(0) & 0x3FFF);
                (Some((width, height)), false)
            } else {
                (None, false)
            }
        }
        _ => (None, false),
    }
}

fn svg_attr_value(raw: &str, attr: &str) -> Option<String> {
    let re = Regex::new(&format!(
        r#"(?is)\b{}\s*=\s*['"]([^'"]+)['"]"#,
        regex::escape(attr)
    ))
    .ok()?;
    re.captures(raw)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().trim().to_string())
}

fn parse_svg_length(value: &str) -> Option<u32> {
    let numeric: String = value
        .trim()
        .chars()
        .take_while(|ch| ch.is_ascii_digit() || *ch == '.')
        .collect();
    if numeric.is_empty() {
        None
    } else {
        numeric
            .parse::<f64>()
            .ok()
            .map(|v| v.round().max(0.0) as u32)
    }
}

fn svg_dimensions(raw: &str) -> (Option<(u32, u32)>, Vec<String>) {
    let mut warnings = Vec::new();
    let width = svg_attr_value(raw, "width").and_then(|v| parse_svg_length(&v));
    let height = svg_attr_value(raw, "height").and_then(|v| parse_svg_length(&v));
    if let Some(dimensions) = width.zip(height) {
        return (Some(dimensions), warnings);
    }

    if let Some(view_box) =
        svg_attr_value(raw, "viewBox").or_else(|| svg_attr_value(raw, "viewbox"))
    {
        let nums: Vec<f64> = view_box
            .split(|ch: char| ch.is_whitespace() || ch == ',')
            .filter_map(|part| part.parse::<f64>().ok())
            .collect();
        if nums.len() >= 4 {
            return (
                Some((
                    nums[2].round().max(0.0) as u32,
                    nums[3].round().max(0.0) as u32,
                )),
                warnings,
            );
        }
    }

    warnings.push("SVG has no parseable width/height or viewBox.".to_string());
    (None, warnings)
}

fn verify_image_file_report(workspace_path: &str, rel: &str) -> Result<String, String> {
    let full = resolve_path(workspace_path, rel)?;
    if !full.is_file() {
        return Err(format!("verify_image_file: '{rel}' is not a file."));
    }

    let ext = full
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let supported = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg"
    );
    if !supported {
        return Err(
            "verify_image_file only accepts .png, .jpg, .jpeg, .gif, .webp, or .svg files."
                .to_string(),
        );
    }

    let meta =
        std::fs::metadata(&full).map_err(|e| format!("Cannot inspect '{rel}' metadata: {e}"))?;
    let size_limit = if ext == "svg" {
        MAX_SVG_VERIFY_BYTES
    } else {
        MAX_IMAGE_VERIFY_BYTES
    };
    if meta.len() > size_limit {
        return Err(format!(
            "verify_image_file: '{rel}' is too large for metadata verification ({} bytes, max {}).",
            meta.len(),
            size_limit
        ));
    }

    let mut warnings: Vec<String> = Vec::new();
    let mut format_name = ext.clone();
    let mut media_type = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
    .to_string();
    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut animated = false;
    let vector = ext == "svg";

    if ext == "svg" {
        let raw = std::fs::read_to_string(&full)
            .map_err(|e| format!("Cannot read SVG '{rel}' as UTF-8: {e}"))?;
        if !raw.to_ascii_lowercase().contains("<svg") {
            warnings.push("File extension is .svg, but no <svg> element was found.".to_string());
        }
        let (dimensions, svg_warnings) = svg_dimensions(&raw);
        if let Some((w, h)) = dimensions {
            width = Some(w);
            height = Some(h);
        }
        warnings.extend(svg_warnings);
        if raw.to_ascii_lowercase().contains("<script") {
            warnings.push(
                "SVG contains script content; preview it in the sandbox before trusting it."
                    .to_string(),
            );
        }
    } else {
        let bytes = std::fs::read(&full).map_err(|e| format!("Cannot read '{rel}': {e}"))?;
        if bytes.starts_with(b"\x89PNG\r\n\x1A\n") {
            format_name = "png".to_string();
            media_type = "image/png".to_string();
            width = read_be_u32(&bytes, 16);
            height = read_be_u32(&bytes, 20);
        } else if bytes.starts_with(b"\xFF\xD8") {
            format_name = "jpeg".to_string();
            media_type = "image/jpeg".to_string();
            if let Some((w, h)) = jpeg_dimensions(&bytes) {
                width = Some(w);
                height = Some(h);
            }
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            format_name = "gif".to_string();
            media_type = "image/gif".to_string();
            width = read_le_u16(&bytes, 6).map(u32::from);
            height = read_le_u16(&bytes, 8).map(u32::from);
            animated = bytes.windows(11).any(|w| w == b"NETSCAPE2.0");
        } else if bytes.get(0..4) == Some(&b"RIFF"[..]) && bytes.get(8..12) == Some(&b"WEBP"[..]) {
            format_name = "webp".to_string();
            media_type = "image/webp".to_string();
            let (dimensions, is_animated) = webp_dimensions(&bytes);
            if let Some((w, h)) = dimensions {
                width = Some(w);
                height = Some(h);
            }
            animated = is_animated;
        } else {
            warnings.push(format!(
                "Extension is .{ext}, but the file header did not match a supported image signature."
            ));
        }
    }

    if width.is_none() || height.is_none() {
        warnings.push("Image dimensions could not be read from metadata/header.".to_string());
    }

    warnings.push(
        "This metadata check proves file existence, type, dimensions, and IDE preview readiness; it does not prove that native AI image generation occurred."
            .to_string(),
    );

    let status = if width.is_some() && height.is_some() {
        "pass"
    } else {
        "warn"
    };

    let report = json!({
        "tool": "verify_image_file",
        "path": rel,
        "status": status,
        "format": format_name,
        "media_type": media_type,
        "bytes": meta.len(),
        "width": width,
        "height": height,
        "animated": animated,
        "vector": vector,
        "preview_supported_in_ide": true,
        "source_boundary": {
            "procedural_or_file_asset_verified": true,
            "ai_image_generation_verified": false,
            "claim_rule": "Do not call this photorealistic/native AI image generation unless a real image-generation model/tool produced it and that source is recorded separately."
        },
        "next_human_check": "Open the file in the IDE image preview or embed it in an HTML/local preview and use verify_viewport_screenshot for visual proof.",
        "warnings": warnings
    });

    serde_json::to_string_pretty(&report)
        .map_err(|e| format!("verify_image_file: failed to serialize report: {e}"))
}

fn verify_html_render_report(workspace_path: &str, rel: &str) -> Result<String, String> {
    let full = resolve_path(workspace_path, rel)?;
    if !full.is_file() {
        return Err(format!("verify_html_render: '{rel}' is not a file."));
    }

    let ext = full
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ext != "html" && ext != "htm" {
        return Err("verify_html_render only accepts .html or .htm files.".to_string());
    }

    let meta =
        std::fs::metadata(&full).map_err(|e| format!("Cannot inspect '{rel}' metadata: {e}"))?;
    if meta.len() > MAX_HTML_VERIFY_BYTES {
        return Err(format!(
            "verify_html_render: '{rel}' is too large for static verification ({} bytes, max {}).",
            meta.len(),
            MAX_HTML_VERIFY_BYTES
        ));
    }

    let raw =
        std::fs::read_to_string(&full).map_err(|e| format!("Cannot read '{rel}' as UTF-8: {e}"))?;
    let lower = raw.to_ascii_lowercase();

    let title = html_tag_inner(&raw, "title").unwrap_or_default();
    let body_inner = html_tag_inner(&raw, "body").unwrap_or_else(|| strip_html_tags(&raw));
    let body_word_count = body_inner.split_whitespace().count();

    let canvas_count = html_tag_count(&lower, "canvas");
    let svg_count = html_tag_count(&lower, "svg");
    let img_count = html_tag_count(&lower, "img");
    let video_count = html_tag_count(&lower, "video");
    let audio_count = html_tag_count(&lower, "audio");
    let style_count = html_tag_count(&lower, "style");
    let script_count = html_tag_count(&lower, "script");
    let button_count = html_tag_count(&lower, "button");
    let input_count = html_tag_count(&lower, "input");
    let stylesheet_count =
        lower.matches("rel=\"stylesheet\"").count() + lower.matches("rel='stylesheet'").count();
    let inline_style_count = lower.matches(" style=").count() + lower.matches(" style =").count();
    let css_animation_evidence = lower.contains("@keyframes")
        || lower.contains("animation:")
        || lower.contains("transition:");

    let canvas_draw_terms = [
        "getcontext(",
        "requestanimationframe(",
        "fillrect(",
        "strokerect(",
        "clearrect(",
        "drawimage(",
        "filltext(",
        "stroketext(",
        "beginpath(",
        "arc(",
        "lineto(",
        "moveto(",
        ".fill(",
        ".stroke(",
    ];
    let canvas_draw_evidence: Vec<&str> = canvas_draw_terms
        .iter()
        .copied()
        .filter(|term| lower.contains(term))
        .collect();

    let external_asset_refs = lower.matches("src=\"http").count()
        + lower.matches("src='http").count()
        + lower.matches("href=\"http").count()
        + lower.matches("href='http").count();

    let mut warnings: Vec<String> = Vec::new();
    if title.is_empty() {
        warnings.push("No <title> text found.".to_string());
    }
    if body_word_count == 0
        && canvas_count == 0
        && svg_count == 0
        && img_count == 0
        && video_count == 0
    {
        warnings.push("No visible body text or primary visual elements found.".to_string());
    }
    if canvas_count > 0 && canvas_draw_evidence.is_empty() {
        warnings
            .push("Canvas tag exists, but no common canvas drawing calls were found.".to_string());
    }
    if canvas_count == 0
        && svg_count == 0
        && img_count == 0
        && video_count == 0
        && style_count == 0
        && stylesheet_count == 0
        && inline_style_count == 0
    {
        warnings.push("No rich visual evidence found; this may be a plain text page.".to_string());
    }
    if external_asset_refs > 0 {
        warnings.push(
            "External asset URLs are referenced; offline/local preview may not render them."
                .to_string(),
        );
    }

    let status = if warnings
        .iter()
        .any(|w| w.contains("No visible body text or primary visual elements"))
    {
        "fail"
    } else if warnings.is_empty() {
        "pass"
    } else {
        "warn"
    };

    let report = json!({
        "tool": "verify_html_render",
        "path": rel,
        "status": status,
        "title": title,
        "body_word_count": body_word_count,
        "counts": {
            "canvas": canvas_count,
            "svg": svg_count,
            "img": img_count,
            "video": video_count,
            "audio": audio_count,
            "style_blocks": style_count,
            "stylesheets": stylesheet_count,
            "inline_styles": inline_style_count,
            "scripts": script_count,
            "buttons": button_count,
            "inputs": input_count,
            "external_asset_refs": external_asset_refs
        },
        "evidence": {
            "css_animation": css_animation_evidence,
            "canvas_draw_calls": canvas_draw_evidence,
            "has_interactive_controls": button_count > 0 || input_count > 0,
            "has_primary_visual_element": canvas_count > 0 || svg_count > 0 || img_count > 0 || video_count > 0
        },
        "warnings": warnings,
        "note": "Static DOM/canvas verification only. It does not execute JavaScript, fetch network assets, or replace a final human/local preview screenshot."
    });

    serde_json::to_string_pretty(&report)
        .map_err(|e| format!("verify_html_render: failed to serialize report: {e}"))
}

// ── Base URL resolution ───────────────────────────────────────────────────────

fn normalize_ollama_native_base_url(endpoint_url: &str) -> String {
    let mut base = endpoint_url.trim().trim_end_matches('/').to_string();
    for suffix in [
        "/v1/chat/completions",
        "/chat/completions",
        "/api/chat",
        "/api/generate",
        "/v1",
        "/api",
    ] {
        if base.ends_with(suffix) {
            let keep = base.len().saturating_sub(suffix.len());
            base.truncate(keep);
            break;
        }
    }
    if base.is_empty() {
        "http://127.0.0.1:11434".to_string()
    } else {
        base
    }
}

fn ollama_native_http_error(
    status: reqwest::StatusCode,
    body_text: &str,
    model_name: &str,
) -> String {
    let ollama_error = serde_json::from_str::<serde_json::Value>(body_text)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| error.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| body_text.trim().to_string());
    let lower_error = ollama_error.to_lowercase();

    if status == reqwest::StatusCode::NOT_FOUND
        && lower_error.contains("model")
        && lower_error.contains("not found")
    {
        return serde_json::json!({
            "code": "OLLAMA_MODEL_NOT_INSTALLED",
            "severity": "Medium",
            "title": "Ollama Model Not Installed",
            "message": format!("Ollama is running, but it does not have the exact model tag '{model_name}' loaded or installed."),
            "affected_resource": model_name,
            "recommended_fix": "Refresh the Ollama model list, select the exact installed tag, or pull this model in Ollama before starting Agent Mode.",
            "retryable": false
        })
        .to_string();
    }

    if status == reqwest::StatusCode::NOT_FOUND {
        return serde_json::json!({
            "code": "OLLAMA_ENDPOINT_NOT_FOUND",
            "severity": "High",
            "title": "Ollama Endpoint Not Found",
            "message": format!("More AI reached Ollama, but the native chat endpoint returned 404: {ollama_error}"),
            "affected_resource": "/api/chat",
            "recommended_fix": "Restart Ollama, then refresh local models. If this continues, check that the stored Ollama endpoint points to the Ollama server root, not another local service.",
            "retryable": true
        })
        .to_string();
    }

    format!("Ollama native chat HTTP {status}: {body_text}")
}

fn resolve_base_url(provider_type: &str, endpoint_url: &str) -> Result<String, String> {
    let explicit = endpoint_url.trim();
    if !explicit.is_empty() {
        if provider_type == "ollama" {
            return Ok(normalize_ollama_native_base_url(explicit));
        }
        return Ok(explicit.trim_end_matches('/').to_string());
    }

    // IDE agent execution must never guess by falling back to Ollama for an
    // endpoint-less local provider. Wrong-port execution can look like a model
    // hang, so fail before opening a network request unless the provider has a
    // deliberate safe default.
    match provider_type {
        "anthropic" => Ok("https://api.anthropic.com".to_string()),
        "openai" => Ok("https://api.openai.com".to_string()),
        "openrouter" => Ok("https://openrouter.ai/api".to_string()),
        "groq" => Ok("https://api.groq.com/openai".to_string()),
        "deepseek" => Ok("https://api.deepseek.com".to_string()),
        "together" => Ok("https://api.together.xyz".to_string()),
        "mistral" => Ok("https://api.mistral.ai".to_string()),
        "xai" => Ok("https://api.x.ai".to_string()),
        "google" => Ok("https://generativelanguage.googleapis.com".to_string()),
        "ollama" => Ok(normalize_ollama_native_base_url(
            "http://127.0.0.1:11434",
        )),
        "lm_studio" => Ok("http://127.0.0.1:1234/v1".to_string()),
        "vllm" => Ok("http://127.0.0.1:8000/v1".to_string()),
        "llama_cpp" | "bitnet" => Err(format!(
            "unavailable: provider '{provider_type}' needs an explicit managed endpoint before it can run."
        )),
        "custom_openai" | "azure_openai" => Err(format!(
            "unavailable: provider '{provider_type}' needs an endpoint URL before it can run."
        )),
        other => Err(format!(
            "unavailable: provider '{other}' has no safe default endpoint. Configure the model endpoint first."
        )),
    }
}

#[cfg(test)]
mod route_tests {
    use super::{ollama_native_http_error, resolve_base_url};

    #[test]
    fn ollama_explicit_endpoint_normalizes_to_native_root() {
        assert_eq!(
            resolve_base_url("ollama", "http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            resolve_base_url("ollama", "http://127.0.0.1:11434/v1/chat/completions").unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            resolve_base_url("ollama", "http://127.0.0.1:11434/api/chat").unwrap(),
            "http://127.0.0.1:11434"
        );
    }

    #[test]
    fn local_provider_defaults_do_not_fall_back_to_ollama() {
        assert_eq!(
            resolve_base_url("ollama", "").unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            resolve_base_url("lm_studio", "").unwrap(),
            "http://127.0.0.1:1234/v1"
        );
        assert_eq!(
            resolve_base_url("vllm", "").unwrap(),
            "http://127.0.0.1:8000/v1"
        );
        assert!(resolve_base_url("llama_cpp", "").is_err());
        assert!(resolve_base_url("bitnet", "").is_err());
        assert!(resolve_base_url("unknown_local", "").is_err());
    }

    #[test]
    fn explicit_endpoint_wins_for_any_provider() {
        assert_eq!(
            resolve_base_url("llama_cpp", "http://127.0.0.1:11435/").unwrap(),
            "http://127.0.0.1:11435"
        );
    }

    #[test]
    fn ollama_missing_model_error_is_structured() {
        let err = ollama_native_http_error(
            reqwest::StatusCode::NOT_FOUND,
            r#"{"error":"model 'deepseek-coder-v2:16b' not found"}"#,
            "deepseek-coder-v2:16b",
        );
        let value: serde_json::Value = serde_json::from_str(&err).unwrap();
        assert_eq!(value["code"], "OLLAMA_MODEL_NOT_INSTALLED");
        assert_eq!(value["affected_resource"], "deepseek-coder-v2:16b");
        assert!(value["recommended_fix"]
            .as_str()
            .unwrap()
            .contains("select the exact installed tag"));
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

fn build_ollama_native_messages(
    system: &str,
    messages: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut full_messages: Vec<serde_json::Value> =
        vec![json!({ "role": "system", "content": system })];
    full_messages.extend(messages.iter().cloned());
    full_messages
}

// ── outline_file helper ───────────────────────────────────────────────────────

/// Extract function/struct/class declarations from a source file without the
/// bodies.  Returns a compact skeleton — typically 5–10 % of the full file size
/// — so the agent can understand a file's structure in one cheap tool call
/// instead of reading 50 KB of source.
fn extract_outline(content: &str, path: &str) -> String {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let mut out: Vec<String> = Vec::new();

    match ext.as_str() {
        "rs" => {
            for line in content.lines() {
                let t = line.trim();
                if t.starts_with("//") {
                    continue;
                }
                let is_decl = t.starts_with("pub fn ")
                    || t.starts_with("pub async fn ")
                    || t.starts_with("pub(crate) fn ")
                    || t.starts_with("async fn ")
                    || t.starts_with("fn ")
                    || t.starts_with("pub struct ")
                    || t.starts_with("struct ")
                    || t.starts_with("pub enum ")
                    || t.starts_with("enum ")
                    || t.starts_with("pub trait ")
                    || t.starts_with("trait ")
                    || t.starts_with("impl ")
                    || t.starts_with("pub impl ")
                    || t.starts_with("pub mod ")
                    || t.starts_with("mod ")
                    || t.starts_with("pub const ")
                    || t.starts_with("pub static ")
                    || t.starts_with("pub type ")
                    || t.starts_with("type ");
                if is_decl {
                    // Trim to just the signature — stop at opening brace or semicolon
                    let sig = if let Some(b) = t.find('{') {
                        t[..b].trim_end()
                    } else if let Some(s) = t.find(';') {
                        &t[..=s]
                    } else {
                        t
                    };
                    let sig = crate::text_utils::truncate_bytes(sig, 140);
                    out.push(format!("  {sig}"));
                }
            }
        }
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => {
            for (idx, line) in content.lines().enumerate() {
                let t = line.trim();
                if t.starts_with("//") || t.starts_with('*') {
                    continue;
                }
                let is_browser_hook = t.contains(".addEventListener(")
                    || t.starts_with("document.addEventListener(")
                    || t.starts_with("window.addEventListener(");
                let is_local_decl =
                    t.starts_with("const ") || t.starts_with("let ") || t.starts_with("var ");
                let is_decl = t.starts_with("export function ")         || t.starts_with("export async function ") ||
                    t.starts_with("export default function ")  || t.starts_with("function ")              ||
                    t.starts_with("async function ")           || t.starts_with("export class ")          ||
                    t.starts_with("class ")                    || t.starts_with("export interface ")      ||
                    t.starts_with("interface ")                || t.starts_with("export type ")           ||
                    t.starts_with("type ")                     || t.starts_with("export enum ")           ||
                    t.starts_with("enum ")                     ||
                    // Arrow-function constants exported at module level
                    (t.starts_with("export const ") && (t.contains("=>") || t.contains("= async"))) ||
                    (t.starts_with("export default ") && t.contains("=>")) ||
                    // Plain browser projects often use unexported globals and DOM hooks.
                    (is_local_decl && (t.contains("=>") || t.contains("function") || t.contains("class") || t.contains("new "))) ||
                    is_browser_hook;
                if is_decl {
                    let sig = if let Some(b) = t.find('{') {
                        t[..b].trim_end()
                    } else {
                        t
                    };
                    let sig = crate::text_utils::truncate_bytes(sig, 140);
                    out.push(format!("  L{} {sig}", idx + 1));
                }
            }
        }
        "py" => {
            let mut pending_decorators: Vec<String> = Vec::new();
            for (idx, line) in content.lines().enumerate() {
                let t = line.trim();
                if t.is_empty() || t.starts_with('#') {
                    continue;
                }
                if t.starts_with('@') {
                    pending_decorators.push(crate::text_utils::truncate_bytes(t, 120).to_string());
                    continue;
                }
                let indent = line.len() - line.trim_start().len();
                if t.starts_with("def ") || t.starts_with("async def ") || t.starts_with("class ") {
                    let sig = if let Some(c) = t.find(':') {
                        &t[..c]
                    } else {
                        t
                    };
                    let prefix = "  ".repeat(indent / 4);
                    for decorator in pending_decorators.drain(..) {
                        out.push(format!("{prefix}L{} {decorator}", idx + 1));
                    }
                    out.push(format!("{prefix}L{} {sig}", idx + 1));
                } else {
                    pending_decorators.clear();
                }
            }
        }
        "html" | "htm" => {
            for (idx, line) in content.lines().enumerate() {
                let t = line.trim();
                if t.is_empty() || t.starts_with("<!--") {
                    continue;
                }
                let lower = t.to_lowercase();
                let is_structural = lower.starts_with("<!doctype")
                    || lower.starts_with("<title")
                    || lower.starts_with("<main")
                    || lower.starts_with("<section")
                    || lower.starts_with("<article")
                    || lower.starts_with("<header")
                    || lower.starts_with("<footer")
                    || lower.starts_with("<nav")
                    || lower.starts_with("<form")
                    || lower.starts_with("<button")
                    || lower.starts_with("<input")
                    || lower.starts_with("<canvas")
                    || lower.starts_with("<script")
                    || lower.starts_with("<style")
                    || lower.starts_with("<h1")
                    || lower.starts_with("<h2")
                    || lower.starts_with("<h3");
                let has_selector = html_attr_value(t, "id").is_some()
                    || html_attr_value(t, "class").is_some()
                    || lower.contains("function ")
                    || lower.contains("=>");
                if is_structural || has_selector {
                    let id = html_attr_value(t, "id")
                        .map(|v| format!(" #{v}"))
                        .unwrap_or_default();
                    let class = html_attr_value(t, "class")
                        .map(|v| {
                            format!(" .{}", v.split_whitespace().collect::<Vec<_>>().join("."))
                        })
                        .unwrap_or_default();
                    let sig = crate::text_utils::truncate_bytes(t, 150);
                    out.push(format!("  L{}{}{} {}", idx + 1, id, class, sig));
                }
            }
        }
        "go" => {
            for line in content.lines() {
                let t = line.trim();
                if t.starts_with("//") {
                    continue;
                }
                if t.starts_with("func ") || t.starts_with("type ") || t.starts_with("var ") {
                    let sig = if let Some(b) = t.find('{') {
                        t[..b].trim_end()
                    } else {
                        t
                    };
                    out.push(format!("  {sig}"));
                }
            }
        }
        _ => {
            // Unknown file type — return first 30 lines as preview
            return content.lines().take(30).collect::<Vec<_>>().join("\n");
        }
    }

    if out.is_empty() {
        format!("(No top-level declarations found in {path}. Use read_file to see full content.)")
    } else {
        // ROOT-4: Cap outline output at 8KB to prevent context bloat on large files
        const MAX_OUTLINE_BYTES: usize = 8_000;
        let full = out.join("\n");
        let total = out.len();
        if full.len() <= MAX_OUTLINE_BYTES {
            format!("// Outline of {path} — {total} declaration(s). Use read_file to see bodies.\n{full}")
        } else {
            let truncated: String = full.chars().take(MAX_OUTLINE_BYTES).collect();
            let shown = truncated.lines().count();
            format!(
                "// Outline of {path} — {total} declaration(s), showing first ~{shown} (8KB cap). \
                 Use read_file with offset for deeper sections.\n{truncated}\n…[truncated — {total} total declarations]"
            )
        }
    }
}

// ── Tool definitions ──────────────────────────────────────────────────────────

fn html_attr_value(line: &str, attr: &str) -> Option<String> {
    let lower = line.to_lowercase();
    let needle = format!("{attr}=");
    let start = lower.find(&needle)?;
    let rest = line[start + needle.len()..].trim_start();
    let quote = rest.chars().next()?;
    if quote == '"' || quote == '\'' {
        let value_start = quote.len_utf8();
        let value_rest = &rest[value_start..];
        let end = value_rest.find(quote)?;
        Some(value_rest[..end].to_string())
    } else {
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '>')
            .unwrap_or(rest.len());
        Some(rest[..end].to_string())
    }
}

fn symbol_at_position(content: &str, line_0: u32, col_0: u32) -> Option<String> {
    let line = content.lines().nth(line_0 as usize)?;
    let chars: Vec<char> = line.chars().collect();
    if chars.is_empty() {
        return None;
    }

    let is_symbol_char = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '-';
    let mut idx = (col_0 as usize).min(chars.len().saturating_sub(1));
    while idx > 0 && !is_symbol_char(chars[idx]) {
        idx -= 1;
    }
    if !is_symbol_char(chars[idx]) {
        return None;
    }

    let mut start = idx;
    while start > 0 && is_symbol_char(chars[start - 1]) {
        start -= 1;
    }
    let mut end = idx + 1;
    while end < chars.len() && is_symbol_char(chars[end]) {
        end += 1;
    }

    let symbol: String = chars[start..end].iter().collect();
    if symbol.len() > 1 {
        Some(symbol)
    } else {
        None
    }
}

fn plain_code_fallback_label(path: &str) -> &'static str {
    match std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "js" | "jsx" | "mjs" | "cjs" => "plain_js_symbol_fallback",
        "py" => "python_symbol_fallback",
        "html" | "htm" => "static_html_symbol_fallback",
        _ => "grep_outline_symbol_fallback",
    }
}

fn fallback_grep_pattern(path: &str, symbol: Option<&str>) -> String {
    let Some(symbol) = symbol else {
        return "Use a distinctive function, class, id, selector, or text snippet from the cursor area.".to_string();
    };
    let escaped = regex::escape(symbol);
    match plain_code_fallback_label(path) {
        "plain_js_symbol_fallback" => {
            format!(
                r"(function|class|const|let|var)\s+{escaped}\b|{escaped}\s*[:=]|\.{escaped}\b|#{escaped}\b"
            )
        }
        "python_symbol_fallback" => {
            format!(r"(def|class)\s+{escaped}\b|{escaped}\s*\(")
        }
        "static_html_symbol_fallback" => {
            format!(
                r#"id=["'][^"']*{escaped}|class=["'][^"']*{escaped}|<{escaped}\b|{escaped}\s*\("#
            )
        }
        _ => escaped,
    }
}

fn format_lsp_unavailable_fallback(
    tool_name: &str,
    file: &str,
    line_0: u32,
    col_0: u32,
    content: &str,
    reason: &str,
) -> String {
    let label = plain_code_fallback_label(file);
    let symbol = symbol_at_position(content, line_0, col_0);
    let symbol_text = symbol
        .as_deref()
        .unwrap_or("(no symbol detected at cursor)");
    let grep_pattern = fallback_grep_pattern(file, symbol.as_deref());
    let outline_full = extract_outline(content, file);
    let outline = crate::text_utils::truncate_bytes(&outline_full, 1_600);
    format!(
        "LSP unavailable for {tool_name}: {reason}\n\
         Fallback: {label}\n\
         Target: {file}:{}:{}\n\
         Symbol candidate: {symbol_text}\n\n\
         Next best IDE tools:\n\
         1. outline_file({{\"path\":\"{file}\"}}) to inspect the parser outline.\n\
         2. grep({{\"pattern\":\"{grep_pattern}\",\"path\":\".\",\"max_results\":30}}) to find definitions/references across plain JS, Python, or static HTML.\n\
         3. read_file({{\"path\":\"{file}\"}}) only for the exact body you need.\n\n\
         Fallback outline preview:\n{outline}",
        line_0 + 1,
        col_0 + 1
    )
}

fn build_tools_anthropic(
    allow_write: bool,
    allow_terminal: bool,
    allow_subagents: bool,
) -> serde_json::Value {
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
        // ── New efficiency tools — always available (no permission flags required) ──
        json!({
            "name": "search_index",
            "description": "Search the workspace index for declarations matching a keyword query. \
                Returns the top 10 best-matching files with their outlines — no file I/O, instant. \
                Use FIRST when you need to find 'where is X defined?' or 'which files handle Y?'. \
                Only works after the workspace has been indexed (automatic on IDE open).",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Space-separated keywords to search for, e.g. 'execute_agent_loop' or 'payment billing'"
                    },
                    "max_results": {
                        "type": "integer",
                        "description": "Maximum files to return (default: 10, max: 30)"
                    }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "update_project_memory",
            "description": "Rewrite the project's persistent memory file (.more_ai/project_memory.md). \
                Use to consolidate, correct, or expand the long-term project knowledge that all \
                future agent sessions will read. Provide the COMPLETE new content — this overwrites \
                the file entirely. Call agent_note for in-session notes; use this for permanent memory updates.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "content": {
                        "type": "string",
                        "description": "Full Markdown content to write to project_memory.md"
                    }
                },
                "required": ["content"]
            }
        }),
        json!({
            "name": "outline_file",
            "description": "Return only the top-level declarations of a source file (functions, \
                structs, classes, interfaces, types) WITHOUT the bodies. \
                This is 5-10× cheaper than read_file and gives you the file's full \
                structure at a glance. ALWAYS call outline_file before read_file on \
                any file you haven't seen yet. Supports: .rs, .ts, .tsx, .js, .jsx, .py, .go.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "File path relative to workspace root"
                    }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "git_status",
            "description": "Show which files have been modified, added, or deleted since the \
                last commit (git status --short). Call this FIRST on any audit or review \
                task — it tells you exactly which files to focus on.",
            "input_schema": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }),
        json!({
            "name": "git_diff",
            "description": "Show the unified diff of changes against a base ref. \
                Defaults to HEAD (uncommitted changes). For PR reviews pass the base \
                branch name. Output is capped at 30 KB; use 'path' to narrow scope.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "base": {
                        "type": "string",
                        "description": "Git ref to diff against, e.g. 'HEAD', 'main', 'origin/main'. Default: HEAD"
                    },
                    "path": {
                        "type": "string",
                        "description": "Limit diff to a specific file or directory (optional)"
                    }
                },
                "required": []
            }
        }),
        json!({
            "name": "get_diagnostics",
            "description": "Run the project's compiler/type-checker and return all errors and \
                warnings. Auto-detects Rust (cargo check) or TypeScript (tsc --noEmit). \
                Call this EARLY in any audit — it tells you what's actually broken \
                without you having to guess from reading code. Takes up to 90 seconds.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "tool": {
                        "type": "string",
                        "enum": ["rust", "typescript"],
                        "description": "Override auto-detection. Omit to let the tool decide."
                    }
                },
                "required": []
            }
        }),
        json!({
            "name": "media_capability_status",
            "description": "Report which media capabilities the IDE agent loop actually exposes. \
                Use before accepting image/video generation tasks so procedural assets are not \
                mislabeled as native AI image generation.",
            "input_schema": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }),
        json!({
            "name": "verify_html_render",
            "description": "Statically inspect a workspace .html/.htm file after generation. \
                Reports title/body evidence, visual elements, CSS animation evidence, canvas draw-call \
                evidence, external asset references, and warnings. This does not execute JavaScript \
                or fetch network assets, but it gives a concrete proof step before claiming a local UI rendered.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "HTML file path relative to workspace root, e.g. 'index.html' or 'dist/page.html'"
                    }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "verify_image_file",
            "description": "Inspect a workspace image file after generation or import. \
                Reports format, media type, byte size, dimensions, animation/vector status, IDE preview readiness, \
                and a media truth boundary. Use this before claiming an image-like asset exists. \
                This does not generate images and does not prove native AI image generation.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Image file path relative to workspace root, e.g. 'assets/logo.png' or 'pitbull.svg'"
                    }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "verify_viewport_screenshot",
            "description": "Open a local project preview URL in the governed browser server and save a PNG screenshot proof artifact. \
                Only localhost, 127.0.0.1, or ::1 URLs are accepted, and More AI internal sidecar ports are blocked. \
                Use after starting a local dev/static server to prove a generated UI actually rendered in a browser viewport.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "Loopback preview URL or port, e.g. '5173' or 'http://127.0.0.1:5173/'"
                    },
                    "label": {
                        "type": "string",
                        "description": "Short screenshot label describing what should be visible"
                    },
                    "full_page": {
                        "type": "boolean",
                        "description": "Capture the full page when true; capture current viewport evidence when false. Default true."
                    }
                },
                "required": ["url"]
            }
        }),
        json!({
            "name": "agent_note",
            "description": "Save a finding or conclusion to your session working memory. \
                Notes survive context pruning and are visible on every subsequent turn. \
                Use this to record: bugs found, files reviewed, decisions made, items remaining. \
                Think of it as your audit notebook. Max 50 notes per session. \
                Set note_type to categorize: 'warning' for dangerous patterns, 'lesson' for reusable insight, \
                'discovery' for non-obvious findings, 'reminder' for deferred work, 'confirmed' for verified fixes.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "note": {
                        "type": "string",
                        "description": "The note text to save, e.g. 'BUG: agent_tools.rs:412 prune_old_tool_results skips Anthropic user turns'"
                    },
                    "note_type": {
                        "type": "string",
                        "description": "Optional tag: 'note' (default) | 'warning' | 'lesson' | 'discovery' | 'reminder' | 'confirmed'"
                    }
                },
                "required": ["note"]
            }
        }),
        // ── post_agent_note — permanent long-term memory (H1-4) ──────────────
        json!({
            "name": "post_agent_note",
            "description": "Permanently save an important finding to long-term memory across ALL future sessions. \
                Unlike agent_note (session-only notes), post_agent_note persists indefinitely and is surfaced \
                whenever a future agent reads related files. Use for high-confidence architectural decisions, \
                known footguns, recurring bugs, or anti-patterns worth remembering forever. \
                Do NOT use for session bookkeeping — use agent_note for that.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "note": {
                        "type": "string",
                        "description": "The lesson to permanently remember. Be specific: include file names, \
                            function names, and concrete observations. Example: \
                            'agent_tools.rs: PARALLEL_SAFE_TOOLS must stay in sync with execute_tool \
                            — missing a tool name here causes sequential fallback silently.'"
                    },
                    "note_type": {
                        "type": "string",
                        "enum": ["lesson", "warning", "discovery", "scar"],
                        "description": "lesson = best practice learned; warning = known footgun; \
                            discovery = non-obvious architectural finding; \
                            scar = critical past failure that must never repeat (highest priority)"
                    },
                    "files": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional list of workspace-relative file paths this lesson relates to"
                    }
                },
                "required": ["note"]
            }
        }),
        // ── WebView2 browser tools (C3) ───────────────────────────────────────
        json!({
            "name": "webview_navigate",
            "description": "Open a URL in the shared AI WebView browser window. \
                Both you and the user can see this browser simultaneously — it is \
                the shared browsing context of the Cognitive Operating Environment. \
                Supports any HTTP/HTTPS URL. Non-URL strings are treated as Bing searches. \
                After navigating, wait briefly then call webview_get_content to read the page.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "URL or search query, e.g. 'https://docs.rs/tokio' or 'tauri v2 webview events'"
                    }
                },
                "required": ["url"]
            }
        }),
        json!({
            "name": "webview_get_content",
            "description": "Read the full text content of the currently open AI WebView page. \
                Returns: URL, title, word count, and page text (up to 50K chars). \
                Call webview_navigate first if the browser is not yet open. \
                Use this to: read documentation, inspect API references, check rendered output.",
            "input_schema": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }),
        json!({
            "name": "webview_get_url",
            "description": "Get the current URL and page title of the AI WebView without reading full content. \
                Lightweight status check — use before webview_get_content to verify you're on the right page.",
            "input_schema": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }),
        json!({
            "name": "list_governance_files",
            "description": "List read-only governance files available to IDE agents. Use before read_governance_file when project rules are relevant.",
            "input_schema": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }),
        json!({
            "name": "read_governance_file",
            "description": "Read one allowed governance file by workspace-relative path. The governance file path must be relative and cannot contain parent traversal.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Governance file path, default: governance/README.md"
                    }
                },
                "required": []
            }
        }),
        json!({
            "name": "message_next_agent",
            "description": "Leave a message for the next agent session that opens this workspace. \
                Use when you discover something important that you cannot finish in this session, \
                or when you want to hand off context to the next run. \
                The message appears prominently in the next agent's system prompt. \
                Keep it actionable and specific. Do not use placeholders or examples.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "message": {
                        "type": "string",
                        "description": "The handoff message for the next agent. Be specific and actionable."
                    }
                },
                "required": ["message"]
            }
        }),
        json!({
            "name": "query_ledger",
            "description": "Query the UUID event ledger — your project's consequence history. \
                Ask 'what happened after session X?', 'did cargo_check pass after I made that change?', \
                'which files were modified since my last session?'. \
                Use from_uuid / to_uuid to anchor queries to specific sessions. \
                Event types: SESSION_START, SESSION_END, FILE_MODIFIED, CARGO_CHECK, AGENT_NOTE_POSTED, \
                OUTCOME_CONFIRMED, OUTCOME_REGRESSION, USER_CORRECTION, GIT_COMMIT.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "from_uuid": {
                        "type": "string",
                        "description": "Start from this event UUID (inclusive). Omit to start from the beginning."
                    },
                    "to_uuid": {
                        "type": "string",
                        "description": "End at this event UUID (inclusive). Omit to query up to now."
                    },
                    "event_type": {
                        "type": "string",
                        "description": "Filter by event type. Omit to return all types."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum events to return (default 50, max 200)."
                    }
                },
                "required": []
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
        tools.push(json!({
            "name": "rename_file",
            "description": "Rename a workspace file or folder without changing its parent directory. Requires file-write permission.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "from_path": { "type": "string", "description": "Existing workspace-relative path to rename" },
                    "new_name": { "type": "string", "description": "New file or folder name only; no slashes or parent traversal" }
                },
                "required": ["from_path", "new_name"]
            }
        }));
        tools.push(json!({
            "name": "move_file",
            "description": "Move or rename a workspace file or folder to another workspace-relative path. Requires file-write permission.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "from_path": { "type": "string", "description": "Existing workspace-relative source path" },
                    "to_path": { "type": "string", "description": "Destination path inside the workspace" }
                },
                "required": ["from_path", "to_path"]
            }
        }));
        tools.push(json!({
            "name": "copy_file",
            "description": "Copy a workspace file to another workspace-relative path. Directories are not copied; use create_folder first.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "from_path": { "type": "string", "description": "Existing workspace-relative source file" },
                    "to_path": { "type": "string", "description": "Destination file path inside the workspace" }
                },
                "required": ["from_path", "to_path"]
            }
        }));
        tools.push(json!({
            "name": "delete_file",
            "description": "Delete a workspace file. Directories require recursive=true and are safer through delete_folder. Requires file-write permission.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Workspace-relative file path to delete" },
                    "recursive": { "type": "boolean", "description": "Required only when deleting a directory" }
                },
                "required": ["path"]
            }
        }));
        tools.push(json!({
            "name": "create_folder",
            "description": "Create a folder inside the workspace, including missing parent folders.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Workspace-relative folder path to create" }
                },
                "required": ["path"]
            }
        }));
        tools.push(json!({
            "name": "delete_folder",
            "description": "Delete an empty or recursive workspace folder. Use recursive=true to delete a non-empty folder.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Workspace-relative folder path to delete" },
                    "recursive": { "type": "boolean", "description": "Delete folder contents recursively" }
                },
                "required": ["path"]
            }
        }));
    }

    if allow_terminal {
        tools.push(json!({
            "name": "run_command",
            "description": "Run a governed command in the workspace directory. \
                Returns a structured JSON result with command, working_dir, shell_mode, stdout, stderr, combined_output, exit_code, status, duration_ms, truncated, timed_out, cancelled, and refused_by_policy. \
                Default shell='auto' runs a single simple command and refuses shell control operators such as &&, ||, |, ;, >, or <. \
                Use shell='powershell', 'cmd', or 'sh' only when shell syntax is intentional. \
                Use shell='direct' with args for safest executable calls such as node -e, python -c, paths with spaces, and version checks. \
                Default timeout is 30s. Use timeout_secs (max 300) for slow commands like cargo test, npm test, playwright test.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Command string, or executable path/name when shell='direct'" },
                    "shell": {
                        "type": "string",
                        "enum": ["auto", "direct", "powershell", "cmd", "sh"],
                        "description": "Execution mode. auto is default; direct accepts args without shell quoting; powershell/cmd/sh allow intentional shell syntax."
                    },
                    "args": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Argument array for shell='direct' only."
                    },
                    "working_dir": {
                        "type": "string",
                        "description": "Working directory relative to workspace (default: '.')"
                    },
                    "timeout_secs": {
                        "type": "integer",
                        "description": "Timeout in seconds (default: 30, max: 300). Use higher values for cargo test, npm test, playwright."
                    }
                },
                "required": ["command"]
            }
        }));
    }

    if allow_subagents {
        tools.push(json!({
            "name": "delegate_subagent",
            "description": "Delegate a focused subtask to another governed IDE agent. \
                The subagent inherits your current permissions and cannot gain extra write or terminal access. \
                Use this for recursive Orchestra work when a narrow investigation, repair, or validation can run independently.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "task": {
                        "type": "string",
                        "description": "Specific, verifiable subtask for the subagent."
                    },
                    "model_id": {
                        "type": "string",
                        "description": "Optional worker model_id to use. If omitted or unavailable, the current model is used."
                    },
                    "max_tool_calls": {
                        "type": "integer",
                        "description": "Optional tool budget for this subagent. The runtime clamps it to a safe inherited limit."
                    }
                },
                "required": ["task"]
            }
        }));
    }

    // D2-3: Concept search — always available (no permission flags required)
    tools.push(json!({
        "name": "search_concepts",
        "description": "Search the workspace for files related to a concept or question using \
            multi-keyword matching and relevance scoring. Better than grep for vague or \
            high-level questions like 'where is authentication handled?' or \
            'which files deal with database migrations?'. Returns top matching files with snippets.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Natural language concept query, e.g. 'rate limiting middleware' or 'payment processing'"
                },
                "top_k": {
                    "type": "integer",
                    "description": "Number of top files to return (default: 5, max: 20)"
                }
            },
            "required": ["query"]
        }
    }));

    // 4-A: LSP tools — semantic symbol understanding
    tools.push(json!({
        "name": "find_definition",
        "description": "Find the declaration of a symbol at a specific file position using the \
            Language Server Protocol. Returns the exact file path and line number of the definition. \
            Requires the LSP server to be running (auto-started when workspace opens). \
            More accurate than grep — resolves overloads and handles macros.",
        "input_schema": {
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "description": "Path to the file (relative to workspace root)"
                },
                "line": {
                    "type": "integer",
                    "description": "Line number (1-based) of the symbol to look up"
                },
                "column": {
                    "type": "integer",
                    "description": "Column number (1-based) of the symbol within the line"
                }
            },
            "required": ["file", "line", "column"]
        }
    }));
    tools.push(json!({
        "name": "find_references",
        "description": "Find all usages of a symbol at a specific file position across the workspace \
            using the Language Server Protocol. Returns file paths and line numbers for every caller. \
            Requires LSP server running. Use to understand impact before changing a function signature.",
        "input_schema": {
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "description": "Path to the file (relative to workspace root)"
                },
                "line": {
                    "type": "integer",
                    "description": "Line number (1-based)"
                },
                "column": {
                    "type": "integer",
                    "description": "Column number (1-based)"
                }
            },
            "required": ["file", "line", "column"]
        }
    }));
    tools.push(json!({
        "name": "get_hover",
        "description": "Get type information and documentation for a symbol at a specific file position \
            using the Language Server Protocol. Returns the type signature, docs, and trait bounds. \
            Use before refactoring to confirm you understand what a symbol is.",
        "input_schema": {
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "description": "Path to the file (relative to workspace root)"
                },
                "line": {
                    "type": "integer",
                    "description": "Line number (1-based)"
                },
                "column": {
                    "type": "integer",
                    "description": "Column number (1-based)"
                }
            },
            "required": ["file", "line", "column"]
        }
    }));

    // 4-B: Semantic search — embedding-based concept search
    tools.push(json!({
        "name": "semantic_search",
        "description": "Search the workspace for code related to a concept or question using \
            semantic (embedding-based) similarity. Better than keyword search for vague intent: \
            'find authentication handling', 'where are database connections pooled?', \
            'how is rate limiting implemented?'. Falls back to keyword scoring if the \
            embedding index is not built yet. Run build_embedding_index to enable full embeddings.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Natural language concept, e.g. 'streaming token handling' or 'API key storage'"
                },
                "top_k": {
                    "type": "integer",
                    "description": "Number of results to return (default: 5, max: 20)"
                }
            },
            "required": ["query"]
        }
    }));

    // J1: Dynamic tool authoring — agent can propose new session-scoped tools
    tools.push(json!({
        "name": "define_session_tool",
        "description": "Propose a new tool for this session that runs a shell command. \
            Use when you are repeating the same multi-step sequence and want to encapsulate it. \
            Requires human approval — the user will see a dialog before it is registered. \
            Once approved, you can call it by name for the rest of this session.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Tool name (alphanumeric + underscores only), e.g. 'find_unregistered_commands'"
                },
                "description": {
                    "type": "string",
                    "description": "What this tool does — shown to the user in the approval dialog"
                },
                "script": {
                    "type": "string",
                    "description": "Shell command to execute. Use {{arg_name}} for dynamic arguments that callers provide."
                }
            },
            "required": ["name", "description", "script"]
        }
    }));

    json!(tools)
}

fn build_tools_openai(
    allow_write: bool,
    allow_terminal: bool,
    allow_subagents: bool,
) -> serde_json::Value {
    let anthropic = build_tools_anthropic(allow_write, allow_terminal, allow_subagents);
    let arr = anthropic.as_array().cloned().unwrap_or_default();
    let openai: Vec<serde_json::Value> = arr
        .into_iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["input_schema"]
                }
            })
        })
        .collect();
    json!(openai)
}

// ── Streaming API call helpers ────────────────────────────────────────────────

/// Result returned by both streaming call helpers.
struct StreamResult {
    /// Accumulated assistant text (may be empty if the model went straight to tools).
    text_parts: Vec<String>,
    /// Tool calls extracted from the stream: (call_id, tool_name, tool_input_json).
    tool_uses: Vec<(String, String, serde_json::Value)>,
    input_tokens: u64,
    output_tokens: u64,
    time_to_first_token_ms: Option<u64>,
    provider_context_tokens: Option<u64>,
    /// Reasoning/thinking tokens from DeepSeek-R1 and similar reasoning models.
    /// The DeepSeek API returns this as `delta.reasoning_content` in the SSE stream
    /// and requires it passed back verbatim in the assistant message on every
    /// subsequent turn — omitting it causes HTTP 400 "reasoning_content must be
    /// passed back to the API".  Always `None` for Anthropic (thinking blocks are
    /// handled separately via content_block_start/stop).
    reasoning_content: Option<String>,
}

fn elapsed_millis_u64(started_at: std::time::Instant) -> u64 {
    let ms = started_at.elapsed().as_millis();
    ms.min(u128::from(u64::MAX)) as u64
}

/// Call the Anthropic Messages API in streaming (SSE) mode.
/// Emits `agent:text_chunk` events in real-time as the model generates text.
async fn call_anthropic_stream(
    app: &AppHandle,
    sid: &str,
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    model_name: &str,
    system: &str,
    messages: &[serde_json::Value],
    tools: &serde_json::Value,
    max_tokens: u32,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>, // FAIL-02
) -> Result<StreamResult, String> {
    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
    let body = json!({
        "model": model_name,
        "max_tokens": max_tokens,
        "system": system,
        "tools": tools,
        "messages": messages,
        "stream": true
    });

    let request_started_at = std::time::Instant::now();
    let mut time_to_first_token_ms: Option<u64> = None;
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

    let mut input_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;
    let mut text_buf = String::new();
    // per-block-index: (id, name, partial_json)
    let mut tool_blocks: std::collections::HashMap<usize, (String, String, String)> =
        std::collections::HashMap::new();
    let mut tool_uses: Vec<(String, String, serde_json::Value)> = Vec::new();

    // Per-chunk inactivity timeout: if no SSE bytes arrive for 120 seconds,
    // the provider has gone silent (network drop, rate-limit stall, API bug).
    // Return a recoverable error so the loop emits agent:error and the user
    // can retry — rather than hanging silently until the app is restarted.
    loop {
        let maybe = tokio::time::timeout(std::time::Duration::from_secs(120), stream.next()).await;

        let event_result = match maybe {
            Err(_) => {
                return Err("Anthropic stream timed out — no data received for 120 s. \
                 Check your network connection or API provider status, then retry."
                    .to_string())
            }
            Ok(None) => break, // stream ended cleanly
            Ok(Some(r)) => r,
        };
        // FAIL-02: Check cancel flag on every SSE chunk so Stop responds within one chunk (~100ms)
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("__CANCELLED__".to_string());
        }
        let event = event_result.map_err(|e| format!("Anthropic SSE error: {e}"))?;
        let ev_type = event.event.as_str();
        if ev_type == "message_stop" || event.data == "[DONE]" {
            break;
        }

        let data: serde_json::Value = match serde_json::from_str(&event.data) {
            Ok(v) => v,
            Err(_) => continue,
        };

        match ev_type {
            "message_start" => {
                input_tokens = data["message"]["usage"]["input_tokens"]
                    .as_u64()
                    .unwrap_or(0);
            }
            "content_block_start" => {
                let idx = data["index"].as_u64().unwrap_or(0) as usize;
                if data["content_block"]["type"].as_str() == Some("tool_use") {
                    if time_to_first_token_ms.is_none() {
                        time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
                    }
                    let id = data["content_block"]["id"]
                        .as_str()
                        .unwrap_or("")
                        .to_string();
                    let name = data["content_block"]["name"]
                        .as_str()
                        .unwrap_or("")
                        .to_string();
                    tool_blocks.insert(idx, (id, name, String::new()));
                }
            }
            "content_block_delta" => {
                let idx = data["index"].as_u64().unwrap_or(0) as usize;
                let delta_type = data["delta"]["type"].as_str().unwrap_or("");
                match delta_type {
                    "text_delta" => {
                        let chunk = data["delta"]["text"].as_str().unwrap_or("");
                        if !chunk.is_empty() {
                            if time_to_first_token_ms.is_none() {
                                time_to_first_token_ms =
                                    Some(elapsed_millis_u64(request_started_at));
                            }
                            let _ = app.emit(
                                "agent:text_chunk",
                                EvTextChunk {
                                    session_id: sid.to_string(),
                                    model_id: model_name.to_string(),
                                    model_name: model_name.to_string(),
                                    text: chunk.to_string(),
                                },
                            );
                            text_buf.push_str(chunk);
                        }
                    }
                    "input_json_delta" => {
                        let partial = data["delta"]["partial_json"].as_str().unwrap_or("");
                        if !partial.is_empty() && time_to_first_token_ms.is_none() {
                            time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
                        }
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

    let text_parts = if text_buf.trim().is_empty() {
        vec![]
    } else {
        vec![text_buf]
    };
    Ok(StreamResult {
        text_parts,
        tool_uses,
        input_tokens,
        output_tokens,
        time_to_first_token_ms,
        provider_context_tokens: (input_tokens > 0).then_some(input_tokens),
        reasoning_content: None,
    })
}

/// Call Ollama's native `/api/chat` endpoint. This matches the Chat workspace
/// readiness path and avoids relying on the OpenAI-compatible shim for local IDE
/// agents.
async fn call_ollama_native_stream(
    app: &AppHandle,
    sid: &str,
    client: &reqwest::Client,
    base_url: &str,
    model_name: &str,
    system: &str,
    messages: &[serde_json::Value],
    tools: &serde_json::Value,
    max_tokens: u32,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<StreamResult, String> {
    let base = normalize_ollama_native_base_url(base_url);
    let url = format!("{base}/api/chat");
    let full_messages = build_ollama_native_messages(system, messages);

    let mut body = json!({
        "model": model_name,
        "messages": full_messages,
        "stream": true,
        "options": {
            "num_predict": max_tokens
        }
    });
    if tools.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
        body["tools"] = tools.clone();
    }

    let request_started_at = std::time::Instant::now();
    let mut time_to_first_token_ms: Option<u64> = None;
    let resp = client
        .post(&url)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama native chat request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(ollama_native_http_error(status, &body_text, model_name));
    }

    let mut stream = resp.bytes_stream();
    let mut pending = String::new();
    let mut text_buf = String::new();
    let mut tool_uses: Vec<(String, String, serde_json::Value)> = Vec::new();
    let mut input_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;

    let mut handle_line = |line: &str| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        let data: serde_json::Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => return,
        };

        if let Some(v) = data["prompt_eval_count"].as_u64() {
            input_tokens = v;
        }
        if let Some(v) = data["eval_count"].as_u64() {
            output_tokens = v;
        }

        if let Some(chunk) = data["message"]["content"].as_str() {
            if !chunk.is_empty() {
                if time_to_first_token_ms.is_none() {
                    time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
                }
                let _ = app.emit(
                    "agent:text_chunk",
                    EvTextChunk {
                        session_id: sid.to_string(),
                        model_id: model_name.to_string(),
                        model_name: model_name.to_string(),
                        text: chunk.to_string(),
                    },
                );
                text_buf.push_str(chunk);
            }
        }

        if let Some(calls) = data["message"]["tool_calls"].as_array() {
            if !calls.is_empty() && time_to_first_token_ms.is_none() {
                time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
            }
            for call in calls {
                let name = call["function"]["name"].as_str().unwrap_or("").trim();
                if name.is_empty() {
                    continue;
                }
                let args_value = &call["function"]["arguments"];
                let args = if let Some(s) = args_value.as_str() {
                    serde_json::from_str(s).unwrap_or_else(|_| json!({}))
                } else if args_value.is_object() {
                    args_value.clone()
                } else {
                    json!({})
                };
                let id = call["id"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("ollama_tool_{}", tool_uses.len() + 1));
                tool_uses.push((id, name.to_string(), args));
            }
        }
    };

    loop {
        let maybe = tokio::time::timeout(std::time::Duration::from_secs(120), stream.next()).await;
        let chunk_result = match maybe {
            Err(_) => {
                return Err("Ollama native chat timed out - no data received for 120 s.".to_string())
            }
            Ok(None) => break,
            Ok(Some(r)) => r,
        };

        if cancel_flag.load(Ordering::Relaxed) {
            return Err("__CANCELLED__".to_string());
        }

        let chunk = chunk_result.map_err(|e| format!("Ollama native chat stream error: {e}"))?;
        pending.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = pending.find('\n') {
            let line: String = pending.drain(..=pos).collect();
            handle_line(&line);
        }
    }
    if !pending.trim().is_empty() {
        handle_line(&pending);
    }

    let text_parts = if text_buf.trim().is_empty() {
        vec![]
    } else {
        vec![text_buf]
    };
    Ok(StreamResult {
        text_parts,
        tool_uses,
        input_tokens,
        output_tokens,
        time_to_first_token_ms,
        provider_context_tokens: (input_tokens > 0).then_some(input_tokens),
        reasoning_content: None,
    })
}

/// Call any OpenAI-compatible API in streaming (SSE) mode.
/// Handles OpenAI, OpenRouter, Groq, DeepSeek, Ollama, etc.
/// Emits `agent:text_chunk` events in real-time as the model generates text.
async fn call_openai_stream(
    app: &AppHandle,
    sid: &str,
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    model_name: &str,
    system: &str,
    messages: &[serde_json::Value],
    tools: &serde_json::Value,
    max_tokens: u32,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>, // FAIL-02
) -> Result<StreamResult, String> {
    let url = openai_chat_url(base_url);

    let mut full_messages: Vec<serde_json::Value> =
        vec![json!({ "role": "system", "content": system })];
    full_messages.extend_from_slice(messages);

    // Native OpenAI / Azure endpoints require `max_completion_tokens`; all other
    // OAI-compatible hosts (Ollama, DeepSeek, OpenRouter, Groq, custom) use `max_tokens`.
    // Newer OpenAI models (gpt-4.1+, gpt-5-series, o1/o3/o4) return HTTP 400 on `max_tokens`.
    let is_openai_native =
        base_url.contains("api.openai.com") || base_url.contains("openai.azure.com");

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
        // Use model-aware max_tokens - reasoning models need extra budget to think AND respond
        body["max_completion_tokens"] = serde_json::json!(max_tokens);
    } else {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }

    let mut req = client.post(&url).header("content-type", "application/json");
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }
    let request_started_at = std::time::Instant::now();
    let mut time_to_first_token_ms: Option<u64> = None;
    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("API request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("API HTTP {status}: {body_text}"));
    }

    let mut stream = resp.bytes_stream().eventsource();

    let mut text_buf = String::new();
    // Accumulated reasoning/thinking tokens (DeepSeek-R1, etc.)
    // Must be passed back verbatim in the assistant message on the next turn.
    let mut reasoning_buf = String::new();
    let mut input_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;
    // index → (id, name, args_accumulated)
    let mut tool_map: std::collections::HashMap<usize, (String, String, String)> =
        std::collections::HashMap::new();

    // Per-chunk inactivity timeout: if no SSE bytes arrive for 120 seconds,
    // the provider has gone silent. Return a recoverable error.
    loop {
        let maybe = tokio::time::timeout(std::time::Duration::from_secs(120), stream.next()).await;

        let event_result = match maybe {
            Err(_) => {
                return Err("API stream timed out — no data received for 120 s. \
                 Check your network connection or API provider status, then retry."
                    .to_string())
            }
            Ok(None) => break, // stream ended cleanly
            Ok(Some(r)) => r,
        };
        // FAIL-02: Check cancel flag on every SSE chunk so Stop responds within one chunk (~100ms)
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("__CANCELLED__".to_string());
        }
        let event = event_result.map_err(|e| format!("OpenAI SSE error: {e}"))?;
        if event.data == "[DONE]" {
            break;
        }

        let data: serde_json::Value = match serde_json::from_str(&event.data) {
            Ok(v) => v,
            Err(_) => continue,
        };

        // Usage (sent in final chunk by OpenAI/OpenRouter when stream_options.include_usage=true)
        if let Some(usage) = data.get("usage") {
            if let Some(v) = usage["prompt_tokens"].as_u64() {
                input_tokens = v;
            }
            if let Some(v) = usage["completion_tokens"].as_u64() {
                output_tokens = v;
            }
        }

        let choices = match data["choices"].as_array() {
            Some(c) if !c.is_empty() => c,
            _ => continue,
        };
        let delta = &choices[0]["delta"];

        // Text tokens
        if let Some(chunk) = delta["content"].as_str() {
            if !chunk.is_empty() {
                if time_to_first_token_ms.is_none() {
                    time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
                }
                let _ = app.emit(
                    "agent:text_chunk",
                    EvTextChunk {
                        session_id: sid.to_string(),
                        model_id: model_name.to_string(),
                        model_name: model_name.to_string(),
                        text: chunk.to_string(),
                    },
                );
                text_buf.push_str(chunk);
            }
        }

        // Reasoning/thinking tokens (DeepSeek-R1 and other reasoning models).
        // These are NOT emitted to the UI — they are captured silently and passed
        // back in the assistant message so the API doesn't reject the next turn.
        if let Some(chunk) = delta["reasoning_content"].as_str() {
            if !chunk.is_empty() {
                if time_to_first_token_ms.is_none() {
                    time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
                }
                reasoning_buf.push_str(chunk);
            }
        }

        // Tool call deltas
        if let Some(tcs) = delta["tool_calls"].as_array() {
            if !tcs.is_empty() && time_to_first_token_ms.is_none() {
                time_to_first_token_ms = Some(elapsed_millis_u64(request_started_at));
            }
            for tc in tcs {
                let idx = tc["index"].as_u64().unwrap_or(0) as usize;
                let entry = tool_map
                    .entry(idx)
                    .or_insert_with(|| (String::new(), String::new(), String::new()));
                if let Some(id) = tc["id"].as_str() {
                    entry.0 = id.to_string();
                }
                if let Some(name) = tc["function"]["name"].as_str() {
                    entry.1 = name.to_string();
                }
                if let Some(args) = tc["function"]["arguments"].as_str() {
                    entry.2.push_str(args);
                }
            }
        }
    }

    // Materialise tool calls in index order
    let mut sorted: Vec<(usize, (String, String, String))> = tool_map.into_iter().collect();
    sorted.sort_by_key(|(idx, _)| *idx);
    let tool_uses: Vec<(String, String, serde_json::Value)> = sorted
        .into_iter()
        .filter_map(|(_, (id, name, args))| {
            if name.is_empty() {
                return None;
            }
            let inp = serde_json::from_str(&args).unwrap_or(json!({}));
            Some((id, name, inp))
        })
        .collect();

    let text_parts = if text_buf.trim().is_empty() {
        vec![]
    } else {
        vec![text_buf]
    };
    let reasoning_content = if reasoning_buf.is_empty() {
        None
    } else {
        Some(reasoning_buf)
    };
    Ok(StreamResult {
        text_parts,
        tool_uses,
        input_tokens,
        output_tokens,
        time_to_first_token_ms,
        provider_context_tokens: (input_tokens > 0).then_some(input_tokens),
        reasoning_content,
    })
}

/// Build the Anthropic-format assistant content block for a turn that included tool calls.
fn build_anthropic_assistant_content(
    text_parts: &[String],
    tool_uses: &[(String, String, serde_json::Value)],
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
    session_id: String,
    message: String,
) -> Result<(), String> {
    if message.trim().is_empty() {
        return Err("inject_agent_message: message is empty".to_string());
    }
    let mut queues = inject_state.queues.lock().await;
    queues
        .entry(session_id)
        .or_insert_with(Vec::new)
        .push(message);
    Ok(())
}

#[cfg(test)]
mod governed_command_tests {
    use super::*;

    fn active_cancel_flag() -> Arc<AtomicBool> {
        Arc::new(AtomicBool::new(false))
    }

    fn stdout_heavy_command() -> &'static str {
        if cfg!(target_os = "windows") {
            "for /L %i in (1,1,10000) do @echo 0123456789012345678901234567890123456789"
        } else {
            "i=0; while [ $i -lt 10000 ]; do echo 0123456789012345678901234567890123456789; i=$((i+1)); done"
        }
    }

    fn stderr_heavy_command() -> &'static str {
        if cfg!(target_os = "windows") {
            "for /L %i in (1,1,10000) do @echo 0123456789012345678901234567890123456789 1>&2"
        } else {
            "i=0; while [ $i -lt 10000 ]; do echo 0123456789012345678901234567890123456789 1>&2; i=$((i+1)); done"
        }
    }

    fn sleeping_command() -> &'static str {
        if cfg!(target_os = "windows") {
            "ping -n 11 127.0.0.1 >NUL"
        } else {
            "sleep 10"
        }
    }

    fn failing_command() -> &'static str {
        if cfg!(target_os = "windows") {
            "exit /b 7"
        } else {
            "exit 7"
        }
    }

    fn native_shell_mode() -> GovernedCommandShellMode {
        if cfg!(target_os = "windows") {
            GovernedCommandShellMode::Cmd
        } else {
            GovernedCommandShellMode::Sh
        }
    }

    #[tokio::test]
    async fn governed_command_drains_output_heavy_stdout_without_deadlock() {
        let output = run_governed_command(
            stdout_heavy_command(),
            GovernedCommandShellMode::Auto,
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(15),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("stdout-heavy fixture");

        assert_eq!(output.status, "ok");
        assert!(output.combined_output.contains("truncated at 50000 bytes"));
    }

    #[tokio::test]
    async fn governed_command_drains_output_heavy_stderr_without_deadlock() {
        let output = run_governed_command(
            stderr_heavy_command(),
            native_shell_mode(),
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(15),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("stderr-heavy fixture");

        assert_eq!(output.status, "ok");
        assert!(output.combined_output.contains("[stderr]"));
        assert!(output.combined_output.contains("truncated at 50000 bytes"));
    }

    #[tokio::test]
    async fn governed_command_times_out_and_reaps_the_child() {
        let output = run_governed_command(
            sleeping_command(),
            native_shell_mode(),
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_millis(250),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("sleeping fixture must return a structured timeout");

        assert_eq!(output.status, "timeout");
        assert!(output.timed_out);
        assert!(output.combined_output.contains("timed out"));
    }

    #[tokio::test]
    async fn governed_command_reports_nonzero_exit_as_error() {
        let output = run_governed_command(
            failing_command(),
            GovernedCommandShellMode::Auto,
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(5),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("non-zero fixture must return a structured result");

        assert_eq!(output.status, "exit_error");
        assert_eq!(output.exit_code, Some(7));
    }

    #[tokio::test]
    async fn governed_command_direct_mode_accepts_argument_array() {
        let output = run_governed_command(
            "rustc",
            GovernedCommandShellMode::Direct,
            &["--version".to_string()],
            std::path::Path::new("."),
            std::time::Duration::from_secs(5),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("direct rustc version fixture");

        assert_eq!(output.status, "ok");
        assert_eq!(output.shell_mode, "direct");
        assert!(output.stdout.to_ascii_lowercase().contains("rustc"));
    }

    #[test]
    fn direct_command_parser_preserves_quoted_git_commit_message() {
        let parsed = parse_direct_command_line("git commit -m \"agent-mode smoke test\"")
            .expect("quoted git command should parse");

        assert_eq!(parsed.executable, "git");
        assert_eq!(parsed.args, vec!["commit", "-m", "agent-mode smoke test"]);
        assert_eq!(
            format_command_for_display("git", &parsed.args),
            "git commit -m \"agent-mode smoke test\""
        );
    }

    #[tokio::test]
    async fn governed_command_direct_mode_splits_command_string_when_args_omitted() {
        let output = run_governed_command(
            "rustc --version",
            GovernedCommandShellMode::Direct,
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(5),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("direct rustc command-string fixture");

        assert_eq!(output.status, "ok");
        assert_eq!(output.shell_mode, "direct");
        assert!(output.stdout.to_ascii_lowercase().contains("rustc"));
    }

    #[test]
    fn auto_mode_routes_simple_git_commands_to_direct_execution() {
        let (_process, shell_label) = build_governed_command_process(
            GovernedCommandShellMode::Auto,
            "git commit -m \"agent-mode smoke test\"",
            &[],
        )
        .expect("simple git command should build without cmd quoting");

        assert_eq!(shell_label, "direct");
    }

    #[tokio::test]
    async fn governed_command_auto_refuses_shell_control_until_shell_is_explicit() {
        let refused = run_governed_command(
            "echo one && echo two",
            GovernedCommandShellMode::Auto,
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(5),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("auto shell-control refusal is structured");

        assert_eq!(refused.status, "refused");
        assert!(refused.refused_by_policy);

        let accepted = run_governed_command(
            "echo one && echo two",
            native_shell_mode(),
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(5),
            active_cancel_flag(),
            None,
        )
        .await
        .expect("explicit shell-control command");

        assert_eq!(accepted.status, "ok");
        assert!(accepted.combined_output.contains("one"));
        assert!(accepted.combined_output.contains("two"));
    }

    #[tokio::test]
    async fn governed_command_cancellation_interrupts_the_child() {
        let cancel = active_cancel_flag();
        let cancel_later = Arc::clone(&cancel);
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            cancel_later.store(true, Ordering::Relaxed);
        });

        let error = run_governed_command(
            sleeping_command(),
            native_shell_mode(),
            &[],
            std::path::Path::new("."),
            std::time::Duration::from_secs(10),
            cancel,
            None,
        )
        .await
        .expect_err("sleeping fixture must be cancelled");

        assert_eq!(error, "__CANCELLED__");
    }

    #[cfg(target_os = "windows")]
    fn windows_process_exists(pid: u32) -> bool {
        let filter = format!("PID eq {pid}");
        let mut tasklist_cmd = std::process::Command::new("tasklist");
        crate::commands::process_utils::hide_window(&mut tasklist_cmd);
        let output = tasklist_cmd
            .args(["/FI", &filter, "/NH"])
            .output()
            .expect("tasklist");
        String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
    }

    #[cfg(target_os = "windows")]
    async fn read_descendant_pid_fixture(
        path: &std::path::Path,
        command_task: &mut tokio::task::JoinHandle<Result<GovernedCommandRunResult, String>>,
    ) -> String {
        for _ in 0..50 {
            tokio::select! {
                joined = &mut *command_task => {
                    panic!("descendant fixture exited before writing pid: {joined:?}");
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                    match std::fs::read_to_string(path) {
                        Ok(contents) if !contents.trim().is_empty() => return contents,
                        Ok(_) => {}
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                        Err(err) => panic!("descendant pid fixture: {err:?}"),
                    }
                }
            }
        }
        command_task.abort();
        panic!("descendant pid fixture was not written");
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn governed_command_timeout_terminates_descendants() {
        let pid_file =
            std::env::temp_dir().join(format!("more-ai-agent-child-{}.txt", uuid::Uuid::new_v4()));
        let script_file =
            std::env::temp_dir().join(format!("more-ai-agent-child-{}.ps1", uuid::Uuid::new_v4()));
        let script = format!(
            "$ErrorActionPreference = 'Stop'\n\
             $childExe = Join-Path $PSHOME 'powershell.exe'\n\
             $p = Start-Process -FilePath $childExe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30' -WindowStyle Hidden -PassThru\n\
             Set-Content -LiteralPath '{}' -Value $p.Id -Encoding ascii\n\
             Start-Sleep -Seconds 30\n",
            pid_file.to_string_lossy().replace('\'', "''")
        );
        std::fs::write(&script_file, script).expect("descendant fixture script");
        let command = format!(
            "powershell -NoProfile -ExecutionPolicy Bypass -File {}",
            script_file.to_string_lossy()
        );

        let mut command_task = tokio::spawn(async move {
            run_governed_command(
                &command,
                GovernedCommandShellMode::Auto,
                &[],
                std::path::Path::new("."),
                std::time::Duration::from_secs(10),
                active_cancel_flag(),
                None,
            )
            .await
        });

        let pid: u32 = read_descendant_pid_fixture(&pid_file, &mut command_task)
            .await
            .trim()
            .parse()
            .expect("descendant pid");
        assert!(
            windows_process_exists(pid),
            "descendant PID {pid} did not stay alive long enough to verify cleanup"
        );

        let output = command_task
            .await
            .expect("descendant fixture task")
            .expect("descendant fixture must return a structured timeout");
        assert_eq!(output.status, "timeout");
        assert!(output.timed_out);
        assert!(output.combined_output.contains("timed out"));

        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_file(&script_file);
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(
            !windows_process_exists(pid),
            "descendant PID {pid} survived"
        );
    }
}
