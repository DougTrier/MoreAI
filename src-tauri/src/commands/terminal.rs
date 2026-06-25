// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! terminal.rs — Shell command execution for the IDE terminal panel
//!
//! Security constraints applied at the boundary:
//! - `working_dir` must resolve to an existing directory; falls back to cwd.
//! - Command string is limited to 4 KB to prevent abuse.
//! - stdout+stderr combined output is truncated at 256 KB.
//! - Execution is capped at 30 s via a blocking-thread deadline.
//!
//! This is a user-facing terminal (user types every command). There is no
//! AI-automated execution path to this command handler; AI and stored skill
//! commands must route through shell_skill_registry, where tier approvals are
//! enforced before execution.

use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};
use tokio::io::AsyncReadExt;
use tokio::task;

const MAX_CMD_BYTES: usize = 4 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;

pub struct TerminalCommandState {
    cancels: Arc<Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>>,
}

impl TerminalCommandState {
    pub fn new() -> Self {
        Self {
            cancels: Arc::new(Mutex::new(std::collections::HashMap::new())),
        }
    }
}

#[derive(Serialize)]
struct TerminalAuditEntry<'a> {
    timestamp: String,
    command: &'a str,
    working_dir: &'a str,
    user_approved: bool,
    source: &'static str,
}

fn terminal_audit_log_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("terminal audit app data dir: {e}"))?
        .join("audit");
    fs::create_dir_all(&dir).map_err(|e| format!("terminal audit mkdir: {e}"))?;
    Ok(dir.join("terminal_commands.jsonl"))
}

fn append_terminal_audit(
    app: &tauri::AppHandle,
    working_dir: &str,
    command: &str,
) -> Result<(), String> {
    let entry = TerminalAuditEntry {
        timestamp: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        command,
        working_dir,
        user_approved: true,
        source: "ide_terminal",
    };
    let line =
        serde_json::to_string(&entry).map_err(|e| format!("terminal audit serialize: {e}"))?;
    let path = terminal_audit_log_path(app)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("terminal audit open {}: {e}", path.display()))?;
    writeln!(file, "{line}").map_err(|e| format!("terminal audit write: {e}"))
}

fn resolve_terminal_working_dir(working_dir: &str) -> String {
    let p = std::path::Path::new(working_dir);
    if p.is_absolute() && p.is_dir() {
        working_dir.to_string()
    } else {
        std::env::current_dir()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".to_string())
    }
}

async fn read_bounded_pipe<R>(mut reader: R) -> Vec<u8>
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut out = Vec::new();
    let mut buf = [0_u8; 8192];
    loop {
        let Ok(read) = reader.read(&mut buf).await else {
            break;
        };
        if read == 0 {
            break;
        }
        let remaining = MAX_OUTPUT_BYTES.saturating_sub(out.len());
        if remaining == 0 {
            continue;
        }
        out.extend_from_slice(&buf[..read.min(remaining)]);
    }
    out
}

fn merge_terminal_output(stdout: Vec<u8>, stderr: Vec<u8>) -> String {
    let stdout = String::from_utf8_lossy(&stdout);
    let stderr = String::from_utf8_lossy(&stderr);
    let mut result =
        String::with_capacity((stdout.len() + stderr.len()).min(MAX_OUTPUT_BYTES + 64));
    result.push_str(&stdout);
    if !stderr.is_empty() {
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(&stderr);
    }
    if result.len() > MAX_OUTPUT_BYTES {
        result.truncate(MAX_OUTPUT_BYTES);
        result.push_str("\n[output truncated]");
    }
    result
}

#[cfg(target_os = "windows")]
async fn terminate_terminal_process_tree(pid: u32) {
    let pid = pid.to_string();
    let mut taskkill_cmd = tokio::process::Command::new("taskkill");
    crate::commands::process_utils::hide_window_tokio(&mut taskkill_cmd);
    taskkill_cmd.args(["/PID", &pid, "/T", "/F"]);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), taskkill_cmd.output()).await;
}

#[cfg(not(target_os = "windows"))]
async fn terminate_terminal_process_tree(pid: u32) {
    let pid = pid.to_string();
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::process::Command::new("pkill")
            .args(["-TERM", "-P", &pid])
            .output(),
    )
    .await;
}

async fn wait_terminal_cancel(cancel: Arc<AtomicBool>) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

fn terminal_cancel_flag(
    state: &TerminalCommandState,
    session_id: &str,
) -> Result<Arc<AtomicBool>, String> {
    let mut cancels = state
        .cancels
        .lock()
        .map_err(|_| "terminal cancel registry lock poisoned".to_string())?;
    let flag = Arc::new(AtomicBool::new(false));
    cancels.insert(session_id.to_string(), flag.clone());
    Ok(flag)
}

fn clear_terminal_cancel_flag(state: &TerminalCommandState, session_id: &str) {
    if let Ok(mut cancels) = state.cancels.lock() {
        cancels.remove(session_id);
    }
}

#[tauri::command]
pub async fn execute_terminal_command(
    app: tauri::AppHandle,
    working_dir: String,
    command: String,
) -> Result<String, String> {
    if command.len() > MAX_CMD_BYTES {
        return Err(format!(
            "Command exceeds maximum length ({MAX_CMD_BYTES} bytes)"
        ));
    }

    // Resolve working directory — fall back to cwd if invalid
    let wd = {
        let p = std::path::Path::new(&working_dir);
        if p.is_absolute() && p.is_dir() {
            working_dir.clone()
        } else {
            std::env::current_dir()
                .map(|d| d.to_string_lossy().to_string())
                .unwrap_or_else(|_| ".".to_string())
        }
    };

    append_terminal_audit(&app, &wd, &command)?;

    let cmd = command.clone();

    // AUDIT-CRIT-001: 30-second timeout on user terminal commands. The comment
    // above claimed this existed; this implements it via tokio::time::timeout.
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        task::spawn_blocking(move || {
            let output = if cfg!(target_os = "windows") {
                let mut c = std::process::Command::new("cmd");
                crate::commands::process_utils::hide_window(&mut c);
                c.args(["/C", &cmd]).current_dir(&wd).output()
            } else {
                std::process::Command::new("sh")
                    .args(["-c", &cmd])
                    .current_dir(&wd)
                    .output()
            };

            match output {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    let mut result = String::with_capacity(
                        (stdout.len() + stderr.len()).min(MAX_OUTPUT_BYTES + 64),
                    );
                    result.push_str(&stdout);
                    if !stderr.is_empty() {
                        if !result.is_empty() {
                            result.push('\n');
                        }
                        result.push_str(&stderr);
                    }
                    if result.len() > MAX_OUTPUT_BYTES {
                        result.truncate(MAX_OUTPUT_BYTES);
                        result.push_str("\n[output truncated]");
                    }
                    Ok(result)
                }
                Err(e) => Err(e.to_string()),
            }
        }),
    )
    .await
    .map_err(|_| "Command timed out after 30 seconds".to_string())?
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn execute_terminal_command_session(
    app: tauri::AppHandle,
    state: State<'_, TerminalCommandState>,
    working_dir: String,
    command: String,
    session_id: String,
) -> Result<String, String> {
    if command.len() > MAX_CMD_BYTES {
        return Err(format!(
            "Command exceeds maximum length ({MAX_CMD_BYTES} bytes)"
        ));
    }

    let wd = resolve_terminal_working_dir(&working_dir);
    append_terminal_audit(&app, &wd, &command)?;
    let cancel = terminal_cancel_flag(&state, &session_id)?;

    let mut process = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", &command]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", &command]);
        c
    };
    crate::commands::process_utils::hide_window_tokio(&mut process);

    let mut child = process
        .current_dir(&wd)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Cannot spawn terminal command: {e}"))?;

    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        match stdout {
            Some(pipe) => read_bounded_pipe(pipe).await,
            None => Vec::new(),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr {
            Some(pipe) => read_bounded_pipe(pipe).await,
            None => Vec::new(),
        }
    });

    let outcome: Result<(), String> = tokio::select! {
        status = child.wait() => {
            let status = status.map_err(|e| format!("Terminal command wait failed: {e}"))?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("Command exited with status {status}"))
            }
        }
        _ = wait_terminal_cancel(cancel.clone()) => {
            if let Some(pid) = pid {
                terminate_terminal_process_tree(pid).await;
            }
            let _ = child.kill().await;
            Err("Command stopped by user".to_string())
        }
        _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => {
            if let Some(pid) = pid {
                terminate_terminal_process_tree(pid).await;
            }
            let _ = child.kill().await;
            Err("Command timed out after 30 seconds".to_string())
        }
    };

    clear_terminal_cancel_flag(&state, &session_id);
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    let output = merge_terminal_output(stdout, stderr);
    match outcome {
        Ok(()) => Ok(output),
        Err(message) => {
            if output.trim().is_empty() {
                Err(message)
            } else {
                Err(format!("{message}\n\n{output}"))
            }
        }
    }
}

#[tauri::command]
pub async fn cancel_terminal_command(
    state: State<'_, TerminalCommandState>,
    session_id: String,
) -> Result<(), String> {
    let cancels = state
        .cancels
        .lock()
        .map_err(|_| "terminal cancel registry lock poisoned".to_string())?;
    if let Some(flag) = cancels.get(&session_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}
