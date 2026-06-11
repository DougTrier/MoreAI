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
//! AI-automated execution path to this command handler.

use tokio::task;

const MAX_CMD_BYTES: usize = 4 * 1024;
const MAX_OUTPUT_BYTES: usize = 256 * 1024;

#[tauri::command]
pub async fn execute_terminal_command(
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
