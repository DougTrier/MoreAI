// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use chrono::Utc;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn get_sandbox_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    Ok(data_dir.join("p2p_workspaces").join(session_id))
}

fn get_archive_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    Ok(data_dir.join("p2p_archive").join(session_id))
}

#[tauri::command]
pub async fn create_sandbox(app: AppHandle, session_id: String) -> Result<String, String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        fs::create_dir_all(&sandbox_path)
            .map_err(|e| format!("Failed to create sandbox: {}", e))?;
    }
    Ok(sandbox_path.to_string_lossy().to_string())
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        if !dst.exists() {
            fs::create_dir_all(dst).map_err(|e| format!("Failed to create directory: {}", e))?;
        }
        for entry in fs::read_dir(src).map_err(|e| format!("Failed to read dir: {}", e))? {
            let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
            let entry_path = entry.path();
            let dest_path = dst.join(entry.file_name());
            copy_recursive(&entry_path, &dest_path)?;
        }
    } else {
        fs::copy(src, dst).map_err(|e| format!("Failed to copy file: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn add_to_workspace(
    app: AppHandle,
    session_id: String,
    local_path: String,
) -> Result<(), String> {
    let src = Path::new(&local_path);
    if !src.exists() {
        return Err("Source path does not exist".to_string());
    }
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        fs::create_dir_all(&sandbox_path)
            .map_err(|e| format!("Failed to create sandbox: {}", e))?;
    }

    let file_name = src.file_name().ok_or("Invalid source path")?;
    let dst = sandbox_path.join(file_name);
    copy_recursive(src, &dst)?;

    Ok(())
}

#[derive(Serialize)]
pub struct SandboxNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Option<Vec<SandboxNode>>,
}

fn build_tree(dir: &Path, root: &Path) -> Result<Vec<SandboxNode>, String> {
    let mut nodes = Vec::new();
    let rd = fs::read_dir(dir).map_err(|e| format!("Failed to read dir: {}", e))?;
    for entry in rd {
        let entry = entry.map_err(|e| format!("Error reading entry: {}", e))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        if name.starts_with('.') {
            continue;
        }

        let meta = entry
            .metadata()
            .map_err(|e| format!("Metadata error: {}", e))?;
        let rel_path = path
            .strip_prefix(root)
            .map_err(|e| format!("Prefix error: {}", e))?
            .to_string_lossy()
            .to_string();

        if meta.is_dir() {
            let skip = matches!(
                name.as_str(),
                "node_modules" | "target" | ".git" | "dist" | "__pycache__"
            );
            if !skip {
                nodes.push(SandboxNode {
                    name,
                    path: rel_path.replace("\\", "/"),
                    is_dir: true,
                    children: Some(build_tree(&path, root)?),
                });
            }
        } else {
            nodes.push(SandboxNode {
                name,
                path: rel_path.replace("\\", "/"),
                is_dir: false,
                children: None,
            });
        }
    }

    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.cmp(&b.name),
    });

    Ok(nodes)
}

#[tauri::command]
pub async fn list_sandbox_files(
    app: AppHandle,
    session_id: String,
) -> Result<Vec<SandboxNode>, String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        return Ok(Vec::new());
    }
    build_tree(&sandbox_path, &sandbox_path)
}

#[tauri::command]
pub async fn destroy_sandbox(app: AppHandle, session_id: String) -> Result<(), String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if sandbox_path.exists() {
        fs::remove_dir_all(&sandbox_path)
            .map_err(|e| format!("Failed to delete sandbox: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn archive_sandbox(app: AppHandle, session_id: String) -> Result<String, String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist".to_string());
    }

    let archive_base = get_archive_dir(&app, &session_id)?;
    if !archive_base.exists() {
        fs::create_dir_all(&archive_base)
            .map_err(|e| format!("Failed to create archive dir: {}", e))?;
    }

    let timestamp = Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let archive_target = archive_base.join(format!("archive_{}", timestamp));

    fs::rename(&sandbox_path, &archive_target)
        .map_err(|e| format!("Failed to move sandbox to archive: {}", e))?;

    Ok(archive_target.to_string_lossy().to_string())
}
