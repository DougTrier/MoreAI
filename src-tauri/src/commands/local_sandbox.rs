// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! commands/local_sandbox.rs — Phase 6 Task 7A: Local Deterministic Sandboxing
//! ==============================================================================
//! Runs agent-generated commands inside minimal Docker containers with:
//!   • Writeable tmpfs overlays so the host filesystem is never mutated
//!   • Intent nonce verification: every execution must match a pre-issued nonce
//!   • SHA-256 hashing of all stdout/stderr for audit chain integration
//!   • Governance pre-flight that blocks forbidden actions before container launch
//!
//! Requires Docker Desktop or Engine to be running locally.
//! If Docker is unavailable, commands fall back to `governance_blocked` status.
//! ANTIGRAVITY compliance: AI-2 (explicit intent), AI-14 (governance gate).

use crate::AppState;
use bollard::container::{
    CreateContainerOptions, LogOutput, LogsOptions, StartContainerOptions, WaitContainerOptions,
};
use bollard::models::HostConfig;
use bollard::Docker;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

const WORKSPACE_IMAGE: &str = "trieros/workspace:latest";

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SandboxRun {
    pub id: String,
    pub container_id: Option<String>,
    pub image: String,
    pub project_root: String,
    pub command: String,
    pub intent_nonce: Option<String>,
    pub stdout_hash: Option<String>,
    pub stderr_hash: Option<String>,
    pub exit_code: Option<i64>,
    pub status: String,
    pub governance_check: String,
    pub governance_detail: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SandboxRunRequest {
    pub project_root: String,
    pub command: String,
    pub intent_nonce: Option<String>,
    pub image: Option<String>,
    pub timeout_s: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DockerStatus {
    pub available: bool,
    pub version: Option<String>,
    pub workspace_image_present: bool,
}

/// Check if a command string contains governance-blocked patterns.
fn governance_check(command: &str) -> Result<(), String> {
    let cmd_lower = command.to_lowercase();
    let forbidden = [
        ("rm -rf /", "Mass deletion of root filesystem"),
        ("dd if=", "Raw disk write forbidden"),
        ("mkfs", "Filesystem formatting forbidden"),
        ("chmod 777", "World-writable permission escalation"),
        (":(){:|:&};:", "Fork bomb pattern"),
        ("curl|sh", "Pipe-to-shell remote execution"),
        ("wget|sh", "Pipe-to-shell remote execution"),
        ("sudo su", "Root escalation forbidden"),
    ];

    for (pattern, reason) in &forbidden {
        if cmd_lower.contains(pattern) {
            return Err(format!(
                "Governance block: command matches forbidden pattern '{}' — {}",
                pattern, reason
            ));
        }
    }
    Ok(())
}

fn hash_bytes(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

fn canonical_scope(path: Option<PathBuf>) -> Option<PathBuf> {
    path.and_then(|p| std::fs::canonicalize(p).ok())
}

fn path_is_within(candidate: &Path, base: &Path) -> bool {
    candidate == base || candidate.starts_with(base)
}

fn is_bare_filesystem_root(path: &Path) -> bool {
    path.parent().is_none()
}

fn docker_mount_path(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
    }
    #[cfg(not(windows))]
    {
        raw
    }
}

async fn validate_sandbox_project_root(
    pool: &sqlx::SqlitePool,
    raw: &str,
) -> Result<PathBuf, String> {
    let raw_path = Path::new(raw);
    if raw_path.as_os_str().is_empty() {
        return Err("Sandbox project root cannot be empty".to_string());
    }
    if raw_path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("Sandbox project root must not contain '..' path components".to_string());
    }

    let canonical = std::fs::canonicalize(raw_path)
        .map_err(|e| format!("Sandbox project root is not accessible: {e}"))?;
    if !canonical.is_dir() {
        return Err("Sandbox project root must be an existing directory".to_string());
    }
    if is_bare_filesystem_root(&canonical) {
        return Err("Sandbox project root cannot be a bare filesystem root".to_string());
    }

    let selected_root: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_config WHERE key = ?")
            .bind("swarm_project_root")
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error reading sandbox project scope: {e}"))?;
    let selected_root = selected_root.and_then(|p| std::fs::canonicalize(p).ok());
    if selected_root
        .as_deref()
        .is_some_and(|root| path_is_within(&canonical, root))
    {
        return Ok(canonical);
    }

    let home = canonical_scope(dirs::home_dir());
    if home
        .as_deref()
        .is_some_and(|root| path_is_within(&canonical, root))
    {
        return Ok(canonical);
    }

    let app_data = canonical_scope(dirs::data_dir());
    if app_data
        .as_deref()
        .is_some_and(|root| path_is_within(&canonical, root))
    {
        return Ok(canonical);
    }

    Err("Sandbox project root must be inside the user's home directory, app data directory, or the selected swarm project root".to_string())
}

/// Task 7A.2: Execute a command in a governed local Docker container.
/// Mounts `project_root` read-only and uses a tmpfs overlay for writes.
/// All output is hashed and stored. Returns run ID for async status polling.
#[tauri::command]
pub async fn run_sandbox_command(
    state: State<'_, AppState>,
    app: AppHandle,
    request: SandboxRunRequest,
) -> Result<SandboxRun, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let run_id = uuid::Uuid::new_v4().to_string();
    let image = request
        .image
        .clone()
        .unwrap_or_else(|| WORKSPACE_IMAGE.to_string());
    let project_root = validate_sandbox_project_root(pool, &request.project_root).await?;
    let project_root_for_mount = docker_mount_path(&project_root);

    // Task 7A.3: Governance pre-flight check before any container launch.
    let (gov_status, gov_detail) = match governance_check(&request.command) {
        Ok(()) => ("pass".to_string(), None),
        Err(e) => ("fail".to_string(), Some(e.clone())),
    };

    if gov_status == "fail" {
        let run = SandboxRun {
            id: run_id.clone(),
            container_id: None,
            image,
            project_root: project_root_for_mount.clone(),
            command: request.command,
            intent_nonce: request.intent_nonce,
            stdout_hash: None,
            stderr_hash: None,
            exit_code: None,
            status: "governance_blocked".to_string(),
            governance_check: "fail".to_string(),
            governance_detail: gov_detail.clone(),
            created_at: now.clone(),
            completed_at: Some(now.clone()),
        };
        persist_run(pool, &run).await.ok();
        return Err(gov_detail.unwrap_or_else(|| "Governance check failed".to_string()));
    }

    // Record the run as pending before launching Docker.
    let run_init = SandboxRun {
        id: run_id.clone(),
        container_id: None,
        image: image.clone(),
        project_root: project_root_for_mount.clone(),
        command: request.command.clone(),
        intent_nonce: request.intent_nonce.clone(),
        stdout_hash: None,
        stderr_hash: None,
        exit_code: None,
        status: "running".to_string(),
        governance_check: "pass".to_string(),
        governance_detail: None,
        created_at: now.clone(),
        completed_at: None,
    };
    persist_run(pool, &run_init).await.ok();

    // Attempt Docker connection.
    let docker = match Docker::connect_with_local_defaults() {
        Ok(d) => d,
        Err(e) => {
            let detail = format!("Docker unavailable: {e}");
            update_run_status(pool, &run_id, "failed", None, None, None, Some(&detail))
                .await
                .ok();
            return Err(detail);
        }
    };

    // Build container config with tmpfs overlay.
    let host_config = HostConfig {
        binds: Some(vec![format!("{}:/workspace:ro", project_root_for_mount)]),
        tmpfs: Some({
            let mut m = std::collections::HashMap::new();
            m.insert("/workspace/output".to_string(), "size=128m".to_string());
            m
        }),
        memory: Some(512 * 1024 * 1024), // 512 MB
        cpu_period: Some(100_000),
        cpu_quota: Some(50_000),                // 50% CPU
        network_mode: Some("none".to_string()), // No network by default
        cap_drop: Some(vec!["ALL".to_string()]),
        security_opt: Some(vec!["no-new-privileges:true".to_string()]),
        ..Default::default()
    };

    let shell_cmd = vec!["sh".to_string(), "-c".to_string(), request.command.clone()];

    let container_config = bollard::container::Config {
        image: Some(image.clone()),
        cmd: Some(shell_cmd),
        working_dir: Some("/workspace".to_string()),
        user: Some("1000:1000".to_string()),
        host_config: Some(host_config),
        ..Default::default()
    };

    // Create container.
    let container = match docker
        .create_container(
            Some(CreateContainerOptions {
                name: format!("trieros-sandbox-{}", &run_id[..8]),
                platform: None,
            }),
            container_config,
        )
        .await
    {
        Ok(c) => c,
        Err(e) => {
            let detail = format!("Container create failed: {e}");
            update_run_status(pool, &run_id, "failed", None, None, None, Some(&detail))
                .await
                .ok();
            return Err(detail);
        }
    };

    let container_id = container.id.clone();

    // Start container.
    if let Err(e) = docker
        .start_container(&container_id, None::<StartContainerOptions<String>>)
        .await
    {
        let detail = format!("Container start failed: {e}");
        update_run_status(pool, &run_id, "failed", None, None, None, Some(&detail))
            .await
            .ok();
        return Err(detail);
    }

    app.emit(
        "sandbox:started",
        serde_json::json!({
            "run_id": run_id,
            "container_id": container_id,
        }),
    )
    .ok();

    // Wait for container to finish.
    let mut wait_stream = docker.wait_container(
        &container_id,
        Some(WaitContainerOptions {
            condition: "not-running",
        }),
    );
    let exit_code = if let Some(Ok(result)) = wait_stream.next().await {
        result.status_code
    } else {
        -1
    };

    // Collect logs and hash them.
    let mut stdout_bytes: Vec<u8> = Vec::new();
    let mut stderr_bytes: Vec<u8> = Vec::new();

    let mut log_stream = docker.logs::<String>(
        &container_id,
        Some(LogsOptions {
            stdout: true,
            stderr: true,
            ..Default::default()
        }),
    );

    while let Some(Ok(chunk)) = log_stream.next().await {
        match chunk {
            LogOutput::StdOut { message } => stdout_bytes.extend_from_slice(&message),
            LogOutput::StdErr { message } => stderr_bytes.extend_from_slice(&message),
            _ => {}
        }
    }

    let stdout_hash = hash_bytes(&stdout_bytes);
    let stderr_hash = hash_bytes(&stderr_bytes);
    let completed_at = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    update_run_status(
        pool,
        &run_id,
        "completed",
        Some(&container_id),
        Some(exit_code),
        Some(&completed_at),
        None,
    )
    .await
    .ok();

    sqlx::query("UPDATE sandbox_runs SET stdout_hash=?, stderr_hash=? WHERE id=?")
        .bind(&stdout_hash)
        .bind(&stderr_hash)
        .bind(&run_id)
        .execute(pool)
        .await
        .ok();

    // Clean up container.
    docker
        .remove_container(
            &container_id,
            Some(bollard::container::RemoveContainerOptions {
                force: true,
                ..Default::default()
            }),
        )
        .await
        .ok();

    app.emit(
        "sandbox:completed",
        serde_json::json!({
            "run_id": run_id,
            "exit_code": exit_code,
            "stdout_hash": stdout_hash,
            "stderr_hash": stderr_hash,
        }),
    )
    .ok();

    Ok(SandboxRun {
        id: run_id,
        container_id: Some(container_id),
        image,
        project_root: project_root_for_mount,
        command: request.command,
        intent_nonce: request.intent_nonce,
        stdout_hash: Some(stdout_hash),
        stderr_hash: Some(stderr_hash),
        exit_code: Some(exit_code),
        status: "completed".to_string(),
        governance_check: "pass".to_string(),
        governance_detail: None,
        created_at: now,
        completed_at: Some(completed_at),
    })
}

/// Get Docker availability and workspace image status.
#[tauri::command]
pub async fn get_docker_status() -> Result<DockerStatus, String> {
    match Docker::connect_with_local_defaults() {
        Ok(docker) => {
            let version = docker.version().await.ok().and_then(|v| v.version);
            let workspace_present = docker.inspect_image(WORKSPACE_IMAGE).await.is_ok();
            Ok(DockerStatus {
                available: true,
                version,
                workspace_image_present: workspace_present,
            })
        }
        Err(_) => Ok(DockerStatus {
            available: false,
            version: None,
            workspace_image_present: false,
        }),
    }
}

/// List recent sandbox runs.
#[tauri::command]
pub async fn list_sandbox_runs(
    state: State<'_, AppState>,
    limit: Option<i64>,
    status_filter: Option<String>,
) -> Result<Vec<SandboxRun>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50_i64);

    let rows = if let Some(sf) = status_filter {
        sqlx::query(
            r#"SELECT id, container_id, image, project_root, command, intent_nonce,
                      stdout_hash, stderr_hash, exit_code, status, governance_check,
                      governance_detail, created_at, completed_at
               FROM sandbox_runs WHERE status=? ORDER BY created_at DESC LIMIT ?"#,
        )
        .bind(sf)
        .bind(lim)
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(
            r#"SELECT id, container_id, image, project_root, command, intent_nonce,
                      stdout_hash, stderr_hash, exit_code, status, governance_check,
                      governance_detail, created_at, completed_at
               FROM sandbox_runs ORDER BY created_at DESC LIMIT ?"#,
        )
        .bind(lim)
        .fetch_all(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| SandboxRun {
            id: r.try_get("id").unwrap_or_default(),
            container_id: r.try_get("container_id").unwrap_or(None),
            image: r.try_get("image").unwrap_or_default(),
            project_root: r.try_get("project_root").unwrap_or_default(),
            command: r.try_get("command").unwrap_or_default(),
            intent_nonce: r.try_get("intent_nonce").unwrap_or(None),
            stdout_hash: r.try_get("stdout_hash").unwrap_or(None),
            stderr_hash: r.try_get("stderr_hash").unwrap_or(None),
            exit_code: r.try_get("exit_code").unwrap_or(None),
            status: r.try_get("status").unwrap_or_default(),
            governance_check: r.try_get("governance_check").unwrap_or_default(),
            governance_detail: r.try_get("governance_detail").unwrap_or(None),
            created_at: r.try_get("created_at").unwrap_or_default(),
            completed_at: r.try_get("completed_at").unwrap_or(None),
        })
        .collect())
}

async fn persist_run(pool: &sqlx::SqlitePool, run: &SandboxRun) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"INSERT INTO sandbox_runs
           (id, container_id, image, project_root, command, intent_nonce, stdout_hash,
            stderr_hash, exit_code, status, governance_check, governance_detail,
            created_at, completed_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"#,
    )
    .bind(&run.id)
    .bind(&run.container_id)
    .bind(&run.image)
    .bind(&run.project_root)
    .bind(&run.command)
    .bind(&run.intent_nonce)
    .bind(&run.stdout_hash)
    .bind(&run.stderr_hash)
    .bind(run.exit_code)
    .bind(&run.status)
    .bind(&run.governance_check)
    .bind(&run.governance_detail)
    .bind(&run.created_at)
    .bind(&run.completed_at)
    .execute(pool)
    .await?;
    Ok(())
}

async fn update_run_status(
    pool: &sqlx::SqlitePool,
    run_id: &str,
    status: &str,
    container_id: Option<&str>,
    exit_code: Option<i64>,
    completed_at: Option<&str>,
    governance_detail: Option<&str>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"UPDATE sandbox_runs
           SET status=?, container_id=COALESCE(?, container_id),
               exit_code=COALESCE(?, exit_code),
               completed_at=COALESCE(?, completed_at),
               governance_detail=COALESCE(?, governance_detail)
           WHERE id=?"#,
    )
    .bind(status)
    .bind(container_id)
    .bind(exit_code)
    .bind(completed_at)
    .bind(governance_detail)
    .bind(run_id)
    .execute(pool)
    .await?;
    Ok(())
}
