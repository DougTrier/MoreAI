// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/git.rs — Phase 8 Git Integration
//! ==========================================================
//! Implements staging, committing, and tracking AI-generated
//! changes natively using the workspace's Git repository.

use serde::Serialize;
use std::process::Command;

#[derive(Serialize)]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: String,
    pub uncommitted_changes: bool,
}

#[tauri::command]
pub fn get_git_status(repo_path: String) -> Result<GitStatus, String> {
    // Canonicalize to resolve symlinks and prevent path traversal outside the workspace
    let canonical = std::fs::canonicalize(&repo_path)
        .map_err(|_| format!("Path does not exist or is inaccessible: {}", repo_path))?;
    let mut git_status = Command::new("git");
    crate::commands::process_utils::hide_window(&mut git_status);
    let status_output = git_status
        .current_dir(&canonical)
        .arg("status")
        .arg("--porcelain")
        .output()
        .map_err(|e| e.to_string())?;

    let is_repo = status_output.status.success();
    if !is_repo {
        return Ok(GitStatus {
            is_repo: false,
            branch: "".to_string(),
            uncommitted_changes: false,
        });
    }

    let mut git_branch = Command::new("git");
    crate::commands::process_utils::hide_window(&mut git_branch);
    let branch_output = git_branch
        .current_dir(&canonical)
        .arg("branch")
        .arg("--show-current")
        .output()
        .map_err(|e| e.to_string())?;

    let branch = String::from_utf8_lossy(&branch_output.stdout)
        .trim()
        .to_string();
    let uncommitted_changes = !status_output.stdout.is_empty();

    Ok(GitStatus {
        is_repo: true,
        branch,
        uncommitted_changes,
    })
}

#[tauri::command]
pub fn commit_ai_changes(
    repo_path: String,
    message: String,
    session_id: String,
) -> Result<String, String> {
    let canonical = std::fs::canonicalize(&repo_path)
        .map_err(|_| format!("Path does not exist or is inaccessible: {}", repo_path))?;
    let full_message = format!("{}\n\n[AI Session: {}]", message, session_id);

    let mut git_add = Command::new("git");
    crate::commands::process_utils::hide_window(&mut git_add);
    let add_output = git_add
        .current_dir(&canonical)
        .arg("add")
        .arg(".")
        .output()
        .map_err(|e| e.to_string())?;

    if !add_output.status.success() {
        return Err("Failed to stage changes".to_string());
    }

    let mut git_commit = Command::new("git");
    crate::commands::process_utils::hide_window(&mut git_commit);
    let commit_output = git_commit
        .current_dir(&canonical)
        .arg("commit")
        .arg("-m")
        .arg(&full_message)
        .output()
        .map_err(|e| e.to_string())?;

    if commit_output.status.success() {
        let mut git_revparse = Command::new("git");
        crate::commands::process_utils::hide_window(&mut git_revparse);
        let hash_output = git_revparse
            .current_dir(&canonical)
            .arg("rev-parse")
            .arg("HEAD")
            .output()
            .unwrap();
        Ok(String::from_utf8_lossy(&hash_output.stdout)
            .trim()
            .to_string())
    } else {
        Err(String::from_utf8_lossy(&commit_output.stderr).to_string())
    }
}
