// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/git.rs — Phase 8 Git Integration
//! ==========================================================
//! Implements staging, committing, and tracking AI-generated
//! changes natively using the workspace's Git repository.

use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::Duration;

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

#[derive(Serialize)]
pub struct GitInstallStatus {
    pub installed: bool,
    pub executable_path: Option<String>,
    pub version: Option<String>,
    pub setup_hint: String,
}

#[derive(Serialize)]
pub struct GitIdentity {
    pub user_name: Option<String>,
    pub user_email: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct GitRemoteSummary {
    pub name: String,
    pub fetch_url: String,
    pub push_url: Option<String>,
    pub host: Option<String>,
    pub owner_repo: Option<String>,
    pub kind: String,
}

#[derive(Serialize)]
pub struct GitRemoteStatus {
    pub remotes: Vec<GitRemoteSummary>,
    pub upstream_branch: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub has_remote: bool,
}

#[derive(Serialize)]
pub struct GitToolAvailability {
    pub git_installed: bool,
    pub git_path: Option<String>,
    pub ssh_installed: bool,
    pub gh_installed: bool,
    pub credential_helper: Option<String>,
}

#[derive(Serialize)]
pub struct GitPushPreflight {
    pub safe: bool,
    pub warnings: Vec<String>,
    pub blocked_paths: Vec<String>,
    pub oversized_paths: Vec<String>,
}

#[derive(Serialize)]
pub struct GitHubTokenStatus {
    pub configured: bool,
    pub key_hint: Option<String>,
    pub key_store_available: bool,
    pub setup_hint: String,
}

#[derive(Serialize)]
pub struct GitHubPullRequestResult {
    pub url: String,
    pub number: Option<u64>,
    pub owner_repo: String,
    pub head_branch: String,
    pub base_branch: String,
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

fn common_git_paths() -> Vec<PathBuf> {
    let mut paths = vec![
        PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"),
        PathBuf::from(r"C:\Program Files\Git\bin\git.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Git\bin\git.exe"),
    ];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        paths.push(PathBuf::from(local_app_data).join(r"Programs\Git\cmd\git.exe"));
    }
    paths
}

fn git_version_for(executable: &Path) -> Option<String> {
    let mut cmd = Command::new(executable);
    crate::commands::process_utils::hide_window(&mut cmd);
    let output = cmd.arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

fn resolve_git_executable() -> Option<PathBuf> {
    for path in common_git_paths() {
        if path.is_file() && git_version_for(&path).is_some() {
            return Some(path);
        }
    }
    let mut cmd = Command::new("git");
    crate::commands::process_utils::hide_window(&mut cmd);
    let output = cmd.arg("--version").output().ok()?;
    if output.status.success() {
        Some(PathBuf::from("git"))
    } else {
        None
    }
}

fn git_command() -> Result<Command, String> {
    let executable = resolve_git_executable().ok_or_else(|| {
        "Git is not installed or More AI could not find it. Install Git for Windows, then refresh Source Control.".to_string()
    })?;
    let mut cmd = Command::new(executable);
    crate::commands::process_utils::hide_window(&mut cmd);
    Ok(cmd)
}

fn run_git(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = git_command()?;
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

fn run_git_no_repo(args: &[&str]) -> Result<String, String> {
    let mut cmd = git_command()?;
    let output = cmd.args(args).output().map_err(|e| e.to_string())?;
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

fn optional_git_config(repo: &std::path::Path, key: &str) -> Option<String> {
    run_git(repo, &["config", "--local", "--get", key])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn ensure_local_identity(repo: &std::path::Path) -> Result<(), String> {
    if optional_git_config(repo, "user.name").is_none() {
        run_git(repo, &["config", "--local", "user.name", "MoreAI"])?;
    }
    if optional_git_config(repo, "user.email").is_none() {
        run_git(
            repo,
            &[
                "config",
                "--local",
                "user.email",
                "more-ai-agent@example.local",
            ],
        )?;
    }
    Ok(())
}

fn command_is_available(program: &str, args: &[&str]) -> bool {
    let mut cmd = Command::new(program);
    crate::commands::process_utils::hide_window(&mut cmd);
    cmd.args(args)
        .output()
        .map(|output| output.status.success() || !output.stderr.is_empty())
        .unwrap_or(false)
}

fn current_branch(repo: &std::path::Path) -> Result<String, String> {
    let branch = run_git(repo, &["branch", "--show-current"])?
        .trim()
        .to_string();
    if branch.is_empty() {
        Err("Current Git branch could not be determined.".to_string())
    } else {
        Ok(branch)
    }
}

fn classify_remote_url(url: &str) -> (Option<String>, Option<String>, String) {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("github.com") {
        let owner_repo = parse_github_owner_repo(trimmed);
        return (
            Some("github.com".to_string()),
            owner_repo,
            "github".to_string(),
        );
    }
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let host = trimmed
            .split("//")
            .nth(1)
            .and_then(|rest| rest.split('/').next())
            .filter(|host| !host.is_empty())
            .map(str::to_string);
        return (host, None, "https".to_string());
    }
    if lower.contains('@') && lower.contains(':') {
        let host = trimmed
            .split('@')
            .nth(1)
            .and_then(|rest| rest.split(':').next())
            .filter(|host| !host.is_empty())
            .map(str::to_string);
        return (host, None, "ssh".to_string());
    }
    (None, None, "unknown".to_string())
}

fn parse_github_owner_repo(url: &str) -> Option<String> {
    let without_suffix = url.trim().trim_end_matches(".git");
    let path = if let Some(rest) = without_suffix.strip_prefix("git@github.com:") {
        rest
    } else if let Some((_, rest)) = without_suffix.split_once("github.com/") {
        rest
    } else {
        return None;
    };
    let mut parts = path.split('/').filter(|part| !part.trim().is_empty());
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() {
        None
    } else {
        Some(format!("{owner}/{repo}"))
    }
}

fn validate_remote_name(name: &str) -> Result<String, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("Remote name is required.".to_string());
    }
    if clean.starts_with('-')
        || clean.contains("..")
        || clean.contains('/')
        || clean.contains('\\')
        || clean.chars().any(char::is_whitespace)
    {
        return Err("Remote name is invalid.".to_string());
    }
    Ok(clean.to_string())
}

fn validate_remote_url(url: &str) -> Result<String, String> {
    let clean = url.trim();
    if clean.is_empty() {
        return Err("Remote URL is required.".to_string());
    }
    let lower = clean.to_ascii_lowercase();
    if lower.starts_with("https://github.com/")
        || lower.starts_with("git@github.com:")
        || lower.starts_with("ssh://git@github.com/")
    {
        Ok(clean.to_string())
    } else {
        Err(
            "For the first GitHub pass, More AI only accepts GitHub HTTPS or SSH remote URLs."
                .to_string(),
        )
    }
}

fn parse_remote_status(repo: &std::path::Path) -> Result<GitRemoteStatus, String> {
    let raw = run_git(repo, &["remote", "-v"])?;
    let mut map: BTreeMap<String, GitRemoteSummary> = BTreeMap::new();
    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(url) = parts.next() else { continue };
        let direction = parts.next().unwrap_or("");
        let entry = map.entry(name.to_string()).or_insert_with(|| {
            let (host, owner_repo, kind) = classify_remote_url(url);
            GitRemoteSummary {
                name: name.to_string(),
                fetch_url: url.to_string(),
                push_url: None,
                host,
                owner_repo,
                kind,
            }
        });
        if direction.contains("push") {
            entry.push_url = Some(url.to_string());
        } else if direction.contains("fetch") {
            entry.fetch_url = url.to_string();
            let (host, owner_repo, kind) = classify_remote_url(url);
            entry.host = host;
            entry.owner_repo = owner_repo;
            entry.kind = kind;
        }
    }

    let upstream_branch = run_git(
        repo,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .ok()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());
    let (ahead, behind) = if upstream_branch.is_some() {
        run_git(
            repo,
            &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
        )
        .ok()
        .and_then(|raw_counts| {
            let mut parts = raw_counts.split_whitespace();
            let ahead = parts.next()?.parse::<u32>().ok()?;
            let behind = parts.next()?.parse::<u32>().ok()?;
            Some((Some(ahead), Some(behind)))
        })
        .unwrap_or((None, None))
    } else {
        (None, None)
    };
    let remotes: Vec<GitRemoteSummary> = map.into_values().collect();
    Ok(GitRemoteStatus {
        has_remote: !remotes.is_empty(),
        remotes,
        upstream_branch,
        ahead,
        behind,
    })
}

fn push_preflight_for(repo: &std::path::Path) -> Result<GitPushPreflight, String> {
    let mut warnings = Vec::new();
    let mut blocked_paths = Vec::new();
    let mut oversized_paths = Vec::new();
    let tracked = run_git(repo, &["ls-files"])?;
    for path in tracked
        .lines()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        let lower = path.replace('\\', "/").to_ascii_lowercase();
        let file_name = lower.rsplit('/').next().unwrap_or(lower.as_str());
        let looks_secret = file_name == ".env"
            || file_name.ends_with(".key")
            || file_name.ends_with(".pem")
            || file_name.ends_with(".p12")
            || file_name.contains("secret")
            || file_name.contains("token")
            || file_name.contains("password");
        let looks_database = file_name.ends_with(".db")
            || file_name.ends_with(".sqlite")
            || file_name.ends_with(".sqlite3")
            || matches!(
                file_name,
                "keys.db" | "more_ai.db" | "model_scores.db" | "provenance.db" | "memory.db"
            );
        let looks_generated = lower.starts_with(".more_ai/")
            || lower.contains("/.more_ai/")
            || lower.starts_with("node_modules/")
            || lower.starts_with("target/")
            || lower.starts_with("src-tauri/target/");
        if looks_secret || looks_database || looks_generated {
            blocked_paths.push(path.to_string());
        }
        let full = repo.join(path);
        if let Ok(meta) = std::fs::metadata(&full) {
            if meta.len() > 100 * 1024 * 1024 {
                oversized_paths.push(format!(
                    "{path} ({:.1} MB)",
                    meta.len() as f64 / 1_048_576.0
                ));
            }
        }
    }
    if !blocked_paths.is_empty() {
        warnings.push(
            "Tracked secrets, local databases, or generated workspace state were found."
                .to_string(),
        );
    }
    if !oversized_paths.is_empty() {
        warnings.push(
            "Tracked files larger than 100 MB were found; GitHub may reject the push.".to_string(),
        );
    }
    Ok(GitPushPreflight {
        safe: blocked_paths.is_empty() && oversized_paths.is_empty(),
        warnings,
        blocked_paths,
        oversized_paths,
    })
}

const STARTER_GITIGNORE_ENTRIES: &[&str] = &[
    ".more_ai/",
    ".dev-app-data/",
    "logs/",
    "*.log",
    "*.tmp",
    "tmp/",
    "node_modules/",
    "dist/",
    "build/",
    "target/",
    "src-tauri/target/",
    "test-results/",
    "playwright-report/",
    "more_ai.db",
    "keys.db",
    "model_scores.db",
    "provenance.db",
    "memory.db",
    "*.sqlite",
    "*.sqlite3",
    ".env",
    ".env.local",
    ".env.*.local",
    "Thumbs.db",
    ".DS_Store",
];

const GITHUB_TOKEN_KEY_REF: &str = "github_personal_access_token";

fn validate_github_token(token: &str) -> Result<String, String> {
    let clean = token.trim();
    if clean.len() < 20 {
        return Err("GitHub token is too short. Paste a GitHub fine-grained token or PAT with repository access.".to_string());
    }
    if clean.chars().any(char::is_whitespace) || clean.chars().any(char::is_control) {
        return Err("GitHub token cannot contain spaces, tabs, or newlines.".to_string());
    }
    Ok(clean.to_string())
}

async fn github_token_status_value() -> GitHubTokenStatus {
    let key_store_available = crate::key_store::key_store_available();
    let hint = if key_store_available {
        let stored_hint = crate::key_store::get_key_hint(GITHUB_TOKEN_KEY_REF).await;
        if stored_hint.is_empty() {
            None
        } else {
            Some(stored_hint)
        }
    } else {
        None
    };
    let configured = hint.is_some();
    let setup_hint = if !key_store_available {
        "keys.db is unavailable, so GitHub tokens cannot be saved until key storage is repaired."
            .to_string()
    } else if configured {
        "GitHub token is saved in keys.db. More AI can create PRs after you push a branch."
            .to_string()
    } else {
        "Optional: save a GitHub fine-grained token or PAT with repository pull-request access."
            .to_string()
    };
    GitHubTokenStatus {
        configured,
        key_hint: hint,
        key_store_available,
        setup_hint,
    }
}

fn github_remote_for(
    repo: &std::path::Path,
    remote_name: Option<&str>,
) -> Result<GitRemoteSummary, String> {
    let requested = remote_name
        .map(validate_remote_name)
        .transpose()?
        .filter(|name| !name.trim().is_empty());
    let status = parse_remote_status(repo)?;
    let remote = if let Some(name) = requested {
        status
            .remotes
            .into_iter()
            .find(|remote| remote.name == name)
    } else {
        status
            .remotes
            .into_iter()
            .find(|remote| remote.kind == "github" && remote.owner_repo.is_some())
    }
    .ok_or_else(|| "No GitHub remote is configured for this workspace.".to_string())?;
    if remote.kind != "github" || remote.owner_repo.is_none() {
        return Err("The selected remote is not a GitHub remote.".to_string());
    }
    Ok(remote)
}

fn git_remote_default_branch(repo: &std::path::Path, remote_name: &str, current: &str) -> String {
    let ref_name = format!("refs/remotes/{remote_name}/HEAD");
    if let Ok(raw) = run_git(
        repo,
        &["symbolic-ref", "--quiet", "--short", ref_name.as_str()],
    ) {
        let trimmed = raw.trim();
        let prefix = format!("{remote_name}/");
        if let Some(branch) = trimmed.strip_prefix(&prefix) {
            if !branch.trim().is_empty() && branch != current {
                return branch.trim().to_string();
            }
        }
    }
    if current != "main" {
        "main".to_string()
    } else {
        "master".to_string()
    }
}

fn github_api_error(status: reqwest::StatusCode, body: &str) -> String {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let message = parsed
        .as_ref()
        .and_then(|value| value.get("message"))
        .and_then(|value| value.as_str())
        .unwrap_or("GitHub rejected the request");
    let errors = parsed
        .as_ref()
        .and_then(|value| value.get("errors"))
        .and_then(|value| serde_json::to_string(value).ok())
        .unwrap_or_default();
    if errors.is_empty() {
        format!("GitHub create PR failed ({status}): {message}.")
    } else {
        format!("GitHub create PR failed ({status}): {message}. Details: {errors}")
    }
}

#[tauri::command]
pub fn git_install_status() -> GitInstallStatus {
    if let Some(executable) = resolve_git_executable() {
        let version = git_version_for(&executable);
        GitInstallStatus {
            installed: true,
            executable_path: Some(executable.display().to_string()),
            version,
            setup_hint: "Git is available for Source Control.".to_string(),
        }
    } else {
        GitInstallStatus {
            installed: false,
            executable_path: None,
            version: None,
            setup_hint:
                "Git was not found. Install Git for Windows, then click Refresh Git in Source Control."
                    .to_string(),
        }
    }
}

#[tauri::command]
pub fn get_git_status(repo_path: String) -> Result<GitStatus, String> {
    // Canonicalize to resolve symlinks and prevent path traversal outside the workspace
    let canonical = canonical_repo_path(&repo_path)?;
    let mut git_status = git_command()?;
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

    let mut git_branch = git_command()?;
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
pub fn git_init_repo(repo_path: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    if run_git(&canonical, &["rev-parse", "--is-inside-work-tree"]).is_ok() {
        return Ok("Workspace is already a Git repository.".to_string());
    }
    run_git(&canonical, &["init"])?;
    ensure_local_identity(&canonical)?;
    Ok("Initialized Git repository and configured local MoreAI identity.".to_string())
}

#[tauri::command]
pub fn git_get_local_identity(repo_path: String) -> Result<GitIdentity, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    Ok(GitIdentity {
        user_name: optional_git_config(&canonical, "user.name"),
        user_email: optional_git_config(&canonical, "user.email"),
    })
}

#[tauri::command]
pub fn git_set_local_identity(
    repo_path: String,
    user_name: String,
    user_email: String,
) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let clean_name = user_name.trim();
    let clean_email = user_email.trim();
    if clean_name.len() < 2 {
        return Err("Git user name must be at least 2 characters.".to_string());
    }
    if !clean_email.contains('@') || clean_email.starts_with('@') || clean_email.ends_with('@') {
        return Err("Git user email must look like an email address.".to_string());
    }
    run_git(&canonical, &["config", "--local", "user.name", clean_name])?;
    run_git(
        &canonical,
        &["config", "--local", "user.email", clean_email],
    )?;
    Ok("Saved local Git identity for this workspace.".to_string())
}

#[tauri::command]
pub fn git_ensure_starter_gitignore(repo_path: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let ignore_path = canonical.join(".gitignore");
    let existing = std::fs::read_to_string(&ignore_path).unwrap_or_default();
    let normalized_lines: std::collections::HashSet<String> = existing
        .lines()
        .map(|line| line.trim().replace('\\', "/"))
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    let missing: Vec<&str> = STARTER_GITIGNORE_ENTRIES
        .iter()
        .copied()
        .filter(|entry| !normalized_lines.contains(*entry))
        .collect();
    if missing.is_empty() {
        return Ok("Starter .gitignore entries are already present.".to_string());
    }
    let mut next = existing;
    if !next.trim().is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    if !next.contains("# More AI local workspace state") {
        next.push_str("\n# More AI local workspace state\n");
    }
    for entry in &missing {
        next.push_str(entry);
        next.push('\n');
    }
    std::fs::write(&ignore_path, next).map_err(|e| format!("Could not write .gitignore: {e}"))?;
    Ok(format!(
        "Added {} starter .gitignore entrie(s).",
        missing.len()
    ))
}

#[tauri::command]
pub fn git_create_local_backup_commit(
    repo_path: String,
    message: String,
) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    if run_git(&canonical, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        run_git(&canonical, &["init"])?;
    }
    ensure_local_identity(&canonical)?;
    git_ensure_starter_gitignore(repo_path)?;
    run_git(&canonical, &["add", "--all"])?;
    let status = run_git(&canonical, &["status", "--porcelain"])?;
    if status.trim().is_empty() {
        return Ok("No changes to commit. Working tree is clean.".to_string());
    }
    let clean_message = if message.trim().is_empty() {
        "More AI local backup"
    } else {
        message.trim()
    };
    run_git(&canonical, &["commit", "-m", clean_message])?;
    run_git(&canonical, &["rev-parse", "HEAD"]).map(|s| s.trim().to_string())
}

#[tauri::command]
pub fn git_tool_availability(repo_path: Option<String>) -> GitToolAvailability {
    let git_path = resolve_git_executable().map(|path| path.display().to_string());
    let local_helper = repo_path
        .as_deref()
        .and_then(|path| canonical_repo_path(path).ok())
        .and_then(|repo| optional_git_config(&repo, "credential.helper"));
    let global_helper = run_git_no_repo(&["config", "--global", "--get", "credential.helper"])
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    GitToolAvailability {
        git_installed: git_path.is_some(),
        git_path,
        ssh_installed: command_is_available("ssh", &["-V"]),
        gh_installed: command_is_available("gh", &["--version"]),
        credential_helper: local_helper.or(global_helper),
    }
}

#[tauri::command]
pub fn git_remote_status(repo_path: String) -> Result<GitRemoteStatus, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    if run_git(&canonical, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(GitRemoteStatus {
            remotes: Vec::new(),
            upstream_branch: None,
            ahead: None,
            behind: None,
            has_remote: false,
        });
    }
    parse_remote_status(&canonical)
}

#[tauri::command]
pub fn git_set_remote(
    repo_path: String,
    remote_name: String,
    remote_url: String,
) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let name = validate_remote_name(&remote_name)?;
    let url = validate_remote_url(&remote_url)?;
    if run_git(&canonical, &["remote", "get-url", name.as_str()]).is_ok() {
        run_git(
            &canonical,
            &["remote", "set-url", name.as_str(), url.as_str()],
        )?;
        Ok(format!("Updated remote {name}."))
    } else {
        run_git(&canonical, &["remote", "add", name.as_str(), url.as_str()])?;
        Ok(format!("Added remote {name}."))
    }
}

#[tauri::command]
pub fn git_push_preflight(repo_path: String) -> Result<GitPushPreflight, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    push_preflight_for(&canonical)
}

#[tauri::command]
pub fn git_fetch_remote(repo_path: String, remote_name: Option<String>) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let remote = validate_remote_name(remote_name.as_deref().unwrap_or("origin"))?;
    run_git(&canonical, &["fetch", "--prune", remote.as_str()])?;
    Ok(format!("Fetched {remote}."))
}

#[tauri::command]
pub fn git_pull_current(repo_path: String) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let dirty = run_git(&canonical, &["status", "--porcelain"])?;
    if !dirty.trim().is_empty() {
        return Err(
            "Pull is blocked while the working tree has local changes. Commit or stash first."
                .to_string(),
        );
    }
    if run_git(
        &canonical,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .is_err()
    {
        return Err(
            "This branch has no upstream remote branch yet. Push with upstream first.".to_string(),
        );
    }
    run_git(&canonical, &["pull", "--ff-only"])?;
    Ok("Pulled latest changes with fast-forward only.".to_string())
}

#[tauri::command]
pub fn git_push_current(
    repo_path: String,
    remote_name: Option<String>,
    set_upstream: bool,
) -> Result<String, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let preflight = push_preflight_for(&canonical)?;
    if !preflight.safe {
        return Err("Push blocked by preflight. Remove tracked secrets, databases, generated state, or oversized files first.".to_string());
    }
    let remote = validate_remote_name(remote_name.as_deref().unwrap_or("origin"))?;
    let branch = current_branch(&canonical)?;
    if set_upstream {
        run_git(
            &canonical,
            &["push", "-u", remote.as_str(), branch.as_str()],
        )?;
        Ok(format!("Pushed {branch} to {remote} and set upstream."))
    } else {
        run_git(&canonical, &["push", remote.as_str(), branch.as_str()])?;
        Ok(format!("Pushed {branch} to {remote}."))
    }
}

#[tauri::command]
pub async fn git_github_token_status() -> GitHubTokenStatus {
    github_token_status_value().await
}

#[tauri::command]
pub async fn git_store_github_token(token: String) -> Result<GitHubTokenStatus, String> {
    if !crate::key_store::key_store_available() {
        return Err("keys.db is unavailable, so More AI cannot save a GitHub token.".to_string());
    }
    let clean = validate_github_token(&token)?;
    crate::key_store::store_key(GITHUB_TOKEN_KEY_REF, &clean).await?;
    Ok(github_token_status_value().await)
}

#[tauri::command]
pub async fn git_clear_github_token() -> Result<GitHubTokenStatus, String> {
    crate::key_store::delete_key(GITHUB_TOKEN_KEY_REF).await?;
    Ok(github_token_status_value().await)
}

#[tauri::command]
pub async fn git_create_github_pull_request(
    repo_path: String,
    remote_name: Option<String>,
    title: String,
    body: String,
    draft: bool,
) -> Result<GitHubPullRequestResult, String> {
    let canonical = canonical_repo_path(&repo_path)?;
    let clean_title = title.trim();
    if clean_title.len() < 3 {
        return Err("Pull request title must be at least 3 characters.".to_string());
    }
    let token = crate::key_store::retrieve_key(GITHUB_TOKEN_KEY_REF).await?;
    if token.trim().is_empty() {
        return Err(
            "GitHub token is not configured. Save a token or use Open PR to finish in the browser."
                .to_string(),
        );
    }
    let branch = current_branch(&canonical)?;
    let remote = github_remote_for(&canonical, remote_name.as_deref())?;
    let owner_repo = remote
        .owner_repo
        .clone()
        .ok_or_else(|| "The selected GitHub remote has no owner/repo.".to_string())?;
    let base_branch = git_remote_default_branch(&canonical, &remote.name, &branch);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Could not initialize GitHub API client: {e}"))?;
    let url = format!("https://api.github.com/repos/{owner_repo}/pulls");
    let response = client
        .post(&url)
        .bearer_auth(token.trim())
        .header("User-Agent", "MoreAI-by-Trier-OS")
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&serde_json::json!({
            "title": clean_title,
            "head": branch,
            "base": base_branch,
            "body": body.trim(),
            "draft": draft,
        }))
        .send()
        .await
        .map_err(|e| format!("GitHub API request failed: {e}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("Could not read GitHub API response: {e}"))?;
    if !status.is_success() {
        return Err(github_api_error(status, &text));
    }
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("GitHub returned an unreadable PR response: {e}"))?;
    let pr_url = value
        .get("html_url")
        .and_then(|value| value.as_str())
        .ok_or_else(|| "GitHub did not return a PR URL.".to_string())?
        .to_string();
    let number = value.get("number").and_then(|value| value.as_u64());
    Ok(GitHubPullRequestResult {
        url: pr_url,
        number,
        owner_repo,
        head_branch: branch,
        base_branch,
    })
}

#[tauri::command]
pub fn commit_ai_changes(
    _repo_path: String,
    _message: String,
    _session_id: String,
) -> Result<String, String> {
    Err(
        "commit_ai_changes is disabled. Use the Source Control tab or governed run_command flow so More AI can show the exact commit approval before source control changes are made."
            .to_string(),
    )
}
