// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/git.rs — Phase 8 Git Integration
//! ==========================================================
//! Implements staging, committing, and tracking AI-generated
//! changes natively using the workspace's Git repository.

use serde::Serialize;
use std::path::{Component, Path};
use std::process::Command;

#[derive(Serialize)]
pub struct GitChangedFile {
    pub path: String,
    pub index_status: String,
    pub worktree_status: String,
    pub bucket: String,
}

#[derive(Serialize)]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: String,
    pub uncommitted_changes: bool,
    pub dirty_count: usize,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub conflict_count: usize,
    pub changed_files: Vec<GitChangedFile>,
}

#[derive(Serialize)]
pub struct GitBranchSummary {
    pub name: String,
    pub current: bool,
}

fn canonical_repo_path(repo_path: &str) -> Result<std::path::PathBuf, String> {
    std::fs::canonicalize(repo_path)
        .map_err(|_| format!("Path does not exist or is inaccessible: {}", repo_path))
}

fn validate_relative_git_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("Git path is required".to_string());
    }
    let path_obj = Path::new(&trimmed);
    if path_obj.is_absolute() {
        return Err("Git path must be relative to the workspace".to_string());
    }
    for component in path_obj.components() {
        if matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err("Git path cannot leave the workspace".to_string());
        }
    }
    Ok(trimmed)
}

fn run_git(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    crate::commands::process_utils::hide_window(&mut cmd);
    let output = cmd
        .current_dir(repo)
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("git {} failed", args.join(" "))
        } else {
            stderr
        })
    }
}

#[tauri::command]
pub fn get_git_status(repo_path: String) -> Result<GitStatus, String> {
    // Canonicalize to resolve symlinks and prevent path traversal outside the workspace
    let canonical = canonical_repo_path(&repo_path)?;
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
            dirty_count: 0,
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
            conflict_count: 0,
            changed_files: Vec::new(),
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
    let status_text = String::from_utf8_lossy(&status_output.stdout);
    let mut changed_files = Vec::new();
    let mut staged_count = 0usize;
    let mut unstaged_count = 0usize;
    let mut untracked_count = 0usize;
    let mut conflict_count = 0usize;

    for line in status_text.lines() {
        if line.len() < 3 {
            continue;
        }
        let mut chars = line.chars();
        let index_status = chars.next().unwrap_or(' ');
        let worktree_status = chars.next().unwrap_or(' ');
        let raw_path = line.get(3..).unwrap_or("").trim();
        let path = raw_path
            .rsplit(" -> ")
            .next()
            .unwrap_or(raw_path)
            .to_string();
        let is_untracked = index_status == '?' && worktree_status == '?';
        let is_conflict = matches!(index_status, 'U' | 'A' | 'D')
            && matches!(worktree_status, 'U' | 'A' | 'D')
            || index_status == 'U'
            || worktree_status == 'U';
        let bucket = if is_conflict {
            conflict_count += 1;
            "conflict"
        } else if is_untracked {
            untracked_count += 1;
            "untracked"
        } else if index_status != ' ' {
            staged_count += 1;
            "staged"
        } else {
            unstaged_count += 1;
            "unstaged"
        };
        if !is_untracked && worktree_status != ' ' && bucket != "unstaged" && !is_conflict {
            unstaged_count += 1;
        }
        changed_files.push(GitChangedFile {
            path,
            index_status: index_status.to_string(),
            worktree_status: worktree_status.to_string(),
            bucket: bucket.to_string(),
        });
    }

    Ok(GitStatus {
        is_repo: true,
        branch,
        uncommitted_changes,
        dirty_count: changed_files.len(),
        staged_count,
        unstaged_count,
        untracked_count,
        conflict_count,
        changed_files,
    })
}

#[tauri::command]
pub fn git_file_diff(repo_path: String, path: String, staged: bool) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let rel = validate_relative_git_path(&path)?;
    if staged {
        run_git(&canonical, &["diff", "--cached", "--", rel.as_str()])
    } else {
        run_git(&canonical, &["diff", "--", rel.as_str()])
    }
}

#[tauri::command]
pub fn git_stage_file(repo_path: String, path: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let rel = validate_relative_git_path(&path)?;
    run_git(&canonical, &["add", "--", rel.as_str()])?;
    Ok(format!("Staged {}", rel))
}

#[tauri::command]
pub fn git_unstage_file(repo_path: String, path: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let rel = validate_relative_git_path(&path)?;
    run_git(&canonical, &["restore", "--staged", "--", rel.as_str()])?;
    Ok(format!("Unstaged {}", rel))
}

#[tauri::command]
pub fn git_discard_file(
    repo_path: String,
    path: String,
    untracked: bool,
) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let rel = validate_relative_git_path(&path)?;
    if untracked {
        run_git(&canonical, &["clean", "-f", "--", rel.as_str()])?;
    } else {
        run_git(&canonical, &["restore", "--", rel.as_str()])?;
    }
    Ok(format!("Discarded {}", rel))
}

#[tauri::command]
pub fn git_commit_staged(repo_path: String, message: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let clean_message = message.trim();
    if clean_message.len() < 3 {
        return Err("Commit message must be at least 3 characters".to_string());
    }
    run_git(&canonical, &["commit", "-m", clean_message])?;
    run_git(&canonical, &["rev-parse", "HEAD"]).map(|s| s.trim().to_string())
}

#[tauri::command]
pub fn git_list_branches(repo_path: String) -> Result<Vec<GitBranchSummary>, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let raw = run_git(&canonical, &["branch", "--format=%(HEAD)|%(refname:short)"])?;
    Ok(raw
        .lines()
        .filter_map(|line| {
            let (head, name) = line.split_once('|')?;
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return None;
            }
            Some(GitBranchSummary {
                name: trimmed.to_string(),
                current: head.trim() == "*",
            })
        })
        .collect())
}

#[tauri::command]
pub fn git_switch_branch(repo_path: String, branch: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let clean_branch = branch.trim();
    if clean_branch.is_empty() || clean_branch.contains("..") || clean_branch.starts_with('-') {
        return Err("Invalid branch name".to_string());
    }
    run_git(&canonical, &["switch", clean_branch])?;
    Ok(format!("Switched to {}", clean_branch))
}

#[tauri::command]
pub fn git_create_branch(repo_path: String, branch: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let clean_branch = branch.trim();
    if clean_branch.is_empty() || clean_branch.contains("..") || clean_branch.starts_with('-') {
        return Err("Invalid branch name".to_string());
    }
    run_git(&canonical, &["switch", "-c", clean_branch])?;
    Ok(format!("Created and switched to {}", clean_branch))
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
