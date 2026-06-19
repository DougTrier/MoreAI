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
use tauri::Manager;
use tokio::task;

const MAX_CMD_BYTES: usize = 4 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;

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
