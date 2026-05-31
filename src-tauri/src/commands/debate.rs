// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! debate.rs — IDE Agent Debate Mode Sandbox
//! ==========================================
//! Implements the I0 sandbox layer for Debate Mode: isolated git worktrees
//! where two agents can freely read, write, and argue — without touching
//! the real workspace until the human explicitly approves.
//!
//! Tauri commands:
//!   create_debate_worktree(workspace_path) → worktree_path
//!   get_debate_diff(worktree_path, workspace_path) → DebateDiff
//!   apply_debate_changes(worktree_path, workspace_path, files) → Vec<String>
//!   cleanup_debate_worktree(workspace_path, worktree_path) → ()

use serde::Serialize;
use std::path::Path;

// ── Data types ────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct DebateDiff {
    /// Path to the worktree (for reference in the UI)
    pub worktree_path: String,
    /// Full unified diff text (capped at 30 KB)
    pub diff: String,
    /// List of files changed in the worktree relative to HEAD
    pub changed_files: Vec<String>,
    /// Human-readable stat summary (e.g. "3 files changed, 47 insertions(+)")
    pub stat_summary: String,
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// I0-1: Create an isolated git worktree for the debate sandbox.
///
/// Both Phase 2 (Agent B challenger) and Phase 3 (Agent A defender) receive
/// `worktree_path` as their `workspace_path` — they operate freely on the copy.
/// The real workspace is never touched until the human clicks "Apply".
#[tauri::command]
pub async fn create_debate_worktree(workspace_path: String) -> Result<String, String> {
    let ws = Path::new(&workspace_path);
    if !ws.is_dir() {
        return Err(format!("Workspace '{}' is not a directory", workspace_path));
    }

    // Require git — debate mode depends on worktrees
    let git_dir = ws.join(".git");
    if !git_dir.exists() {
        return Err(
            "Debate Mode requires a git repository. Run 'git init' in your workspace to enable it."
                .to_string(),
        );
    }

    // Unique path in system temp dir (short to avoid Windows MAX_PATH issues)
    let short_id: String = uuid::Uuid::new_v4().to_string().chars().take(8).collect();
    let worktree_path = std::env::temp_dir().join(format!("maid_{short_id}"));
    let worktree_str = worktree_path
        .to_str()
        .ok_or("Worktree path is not valid UTF-8")?
        .to_string();

    // git worktree add --detach <path>  (detached HEAD = no branch conflict)
    let output = std::process::Command::new("git")
        .args(["worktree", "add", "--detach", &worktree_str])
        .current_dir(ws)
        .output()
        .map_err(|e| format!("Failed to invoke git: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git worktree add failed: {stderr}"));
    }

    Ok(worktree_str)
}

/// I0-3: Diff the debate worktree against the original HEAD.
/// Returns unified diff + stat summary + list of changed files.
/// Capped at 30 KB for display safety.
#[tauri::command]
pub async fn get_debate_diff(
    worktree_path: String,
    _workspace_path: String,
) -> Result<DebateDiff, String> {
    let wt = Path::new(&worktree_path);
    if !wt.is_dir() {
        return Err(format!(
            "Worktree '{}' not found — it may have been cleaned up already",
            worktree_path
        ));
    }

    // git diff HEAD — uncommitted changes vs the original HEAD commit
    let diff_out = std::process::Command::new("git")
        .args(["diff", "HEAD"])
        .current_dir(wt)
        .output()
        .map_err(|e| format!("git diff failed: {e}"))?;
    let diff_full = String::from_utf8_lossy(&diff_out.stdout).to_string();

    // Cap diff at 30 KB
    let diff = if diff_full.len() > 30_000 {
        format!(
            "{}…\n[diff truncated — showing first 30 KB]",
            crate::text_utils::truncate_bytes(&diff_full, 30_000)
        )
    } else {
        diff_full
    };

    // git diff HEAD --stat
    let stat_out = std::process::Command::new("git")
        .args(["diff", "HEAD", "--stat"])
        .current_dir(wt)
        .output()
        .map_err(|e| format!("git diff --stat failed: {e}"))?;
    let stat_summary = String::from_utf8_lossy(&stat_out.stdout)
        .lines()
        .last()
        .unwrap_or("no changes")
        .trim()
        .to_string();

    // git diff HEAD --name-only
    let names_out = std::process::Command::new("git")
        .args(["diff", "HEAD", "--name-only"])
        .current_dir(wt)
        .output()
        .map_err(|e| format!("git diff --name-only failed: {e}"))?;
    let changed_files: Vec<String> = String::from_utf8_lossy(&names_out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.to_string())
        .collect();

    Ok(DebateDiff {
        worktree_path,
        diff,
        changed_files,
        stat_summary,
    })
}

/// I0-3: Copy a set of changed files from the debate worktree into the real workspace.
/// Only the files the human explicitly selects are copied — others are discarded.
#[tauri::command]
pub async fn apply_debate_changes(
    worktree_path: String,
    workspace_path: String,
    files: Vec<String>,
) -> Result<Vec<String>, String> {
    let wt = Path::new(&worktree_path);
    let ws = Path::new(&workspace_path);

    if !wt.is_dir() {
        return Err(format!("Worktree '{}' not found", worktree_path));
    }

    let mut applied: Vec<String> = Vec::new();

    for rel in &files {
        // Security: reject path traversal
        if rel.contains("..") {
            return Err(format!("Path traversal rejected: {rel}"));
        }

        let src = wt.join(rel);
        let dst = ws.join(rel);

        // Create intermediate directories if needed
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directories for '{}': {e}", rel))?;
        }

        std::fs::copy(&src, &dst).map_err(|e| format!("Failed to copy '{}': {e}", rel))?;
        applied.push(rel.clone());
    }

    Ok(applied)
}

/// I0-4: Remove the debate worktree.
/// Safe to call multiple times — silently succeeds if already removed.
#[tauri::command]
pub async fn cleanup_debate_worktree(
    workspace_path: String,
    worktree_path: String,
) -> Result<(), String> {
    let wt = Path::new(&worktree_path);

    // Already gone — nothing to do
    if !wt.exists() {
        return Ok(());
    }

    // git worktree remove --force <path>
    let output = std::process::Command::new("git")
        .args(["worktree", "remove", "--force", &worktree_path])
        .current_dir(&workspace_path)
        .output()
        .map_err(|e| format!("git worktree remove failed: {e}"))?;

    if !output.status.success() {
        // Fallback: delete directory directly (e.g. if git worktree list is corrupted)
        let _ = std::fs::remove_dir_all(wt);
    }

    Ok(())
}
