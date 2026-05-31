// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::time::Duration;
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug)]
pub struct CommandEvidencePayload {
    pub command: String,
    pub exit_code: Option<i32>,
    pub stdout_summary: String,
    pub stderr_summary: String,
    pub timed_out: bool,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct FileEvidencePayload {
    pub path: String,
    pub exists: bool,
    pub current_hash: Option<String>,
    pub previous_hash: Option<String>,
}

pub async fn insert_evidence(
    pool: &SqlitePool,
    run_id: &str,
    evidence_type: &str,
    payload_str: &str,
) -> Result<String, String> {
    let evidence_id = Uuid::new_v4().to_string();
    let collected_at = Utc::now().to_rfc3339();

    let mut hasher = Sha256::new();
    hasher.update(payload_str.as_bytes());
    let evidence_hash = hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<String>();

    sqlx::query(
        "INSERT INTO verification_evidence (id, run_id, evidence_type, payload, evidence_hash, collected_at)
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&evidence_id)
    .bind(run_id)
    .bind(evidence_type)
    .bind(&payload_str)
    .bind(&evidence_hash)
    .bind(&collected_at)
    .execute(pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    Ok(evidence_id)
}

#[tauri::command]
pub async fn collect_file_exists(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    path: String,
) -> Result<String, String> {
    let workspace_dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let target_path = workspace_dir.join(&path);

    // Boundary check / path traversal prevention
    if !target_path.starts_with(&workspace_dir) {
        return Err("Path traversal attempt blocked".into());
    }

    let exists = target_path.exists();
    let payload = FileEvidencePayload {
        path: path.clone(),
        exists,
        current_hash: None,
        previous_hash: None,
    };

    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    insert_evidence(&*state.pool, &run_id, "file_exists", &payload_str).await
}

#[tauri::command]
pub async fn collect_file_changed(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    path: String,
    previous_hash: String,
) -> Result<String, String> {
    let workspace_dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let target_path = workspace_dir.join(&path);

    if !target_path.starts_with(&workspace_dir) {
        return Err("Path traversal attempt blocked".into());
    }

    let exists = target_path.exists();
    let current_hash = if exists {
        let content = tokio::fs::read(&target_path)
            .await
            .map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        hasher.update(&content);
        Some(
            hasher
                .finalize()
                .iter()
                .map(|b| format!("{:02x}", b))
                .collect::<String>(),
        )
    } else {
        None
    };

    let payload = FileEvidencePayload {
        path: path.clone(),
        exists,
        current_hash,
        previous_hash: Some(previous_hash),
    };

    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    insert_evidence(&*state.pool, &run_id, "file_changed", &payload_str).await
}

/// Parses a command string into (executable, args) without shell interpretation.
/// Only executables in the allowlist are accepted; shell metacharacters are rejected.
fn parse_safe_command(command: &str) -> Result<(String, Vec<String>), String> {
    const ALLOWED_EXE: &[&str] = &[
        "cargo", "npm", "npx", "yarn", "pnpm", "pytest", "python", "python3", "pip", "pip3", "go",
        "make", "mvn", "gradle", "dotnet", "ruby", "rspec", "jest", "vitest",
    ];
    const BLOCKED_CHARS: &[char] = &['|', '&', ';', '$', '`', '(', ')', '{', '}', '<', '>'];

    let parts: Vec<&str> = command.split_whitespace().collect();
    let exe = parts.first().ok_or("Empty command")?;

    if !ALLOWED_EXE.contains(exe) {
        return Err(format!(
            "'{}' is not in the permitted command allowlist",
            exe
        ));
    }

    for part in &parts {
        if part.chars().any(|c| BLOCKED_CHARS.contains(&c)) {
            return Err("Command contains disallowed shell metacharacters".to_string());
        }
    }

    let args: Vec<String> = parts[1..].iter().map(|s| s.to_string()).collect();
    Ok((exe.to_string(), args))
}

async fn run_command_with_timeout(command: &str) -> Result<CommandEvidencePayload, String> {
    let workspace_dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let (exe, args) = parse_safe_command(command.trim())?;

    let child = tokio::process::Command::new(&exe)
        .args(&args)
        .current_dir(workspace_dir)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn command: {}", e))?;

    let timeout_duration = Duration::from_secs(30);

    match timeout(timeout_duration, child.wait_with_output()).await {
        Ok(Ok(output)) => {
            let stdout_str = String::from_utf8_lossy(&output.stdout).to_string();
            let stderr_str = String::from_utf8_lossy(&output.stderr).to_string();

            // Truncate to avoid massive payloads
            let stdout_summary = if stdout_str.len() > 2000 {
                format!("{}...", &stdout_str[..2000])
            } else {
                stdout_str
            };

            let stderr_summary = if stderr_str.len() > 2000 {
                format!("{}...", &stderr_str[..2000])
            } else {
                stderr_str
            };

            Ok(CommandEvidencePayload {
                command: command.to_string(),
                exit_code: output.status.code(),
                stdout_summary,
                stderr_summary,
                timed_out: false,
            })
        }
        Ok(Err(e)) => Err(format!("Command execution failed: {}", e)),
        Err(_) => Ok(CommandEvidencePayload {
            command: command.to_string(),
            exit_code: None,
            stdout_summary: "".to_string(),
            stderr_summary: "Process timed out after 30 seconds".to_string(),
            timed_out: true,
        }),
    }
}

#[tauri::command]
pub async fn collect_build_passed(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    command: String,
) -> Result<String, String> {
    let payload = run_command_with_timeout(&command).await?;
    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    insert_evidence(&*state.pool, &run_id, "build_passed", &payload_str).await
}

#[tauri::command]
pub async fn collect_test_passed(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    command: String,
) -> Result<String, String> {
    let payload = run_command_with_timeout(&command).await?;
    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    insert_evidence(&*state.pool, &run_id, "test_passed", &payload_str).await
}

#[tauri::command]
pub async fn collect_lint_passed(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    command: String,
) -> Result<String, String> {
    let payload = run_command_with_timeout(&command).await?;
    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    insert_evidence(&*state.pool, &run_id, "lint_passed", &payload_str).await
}
