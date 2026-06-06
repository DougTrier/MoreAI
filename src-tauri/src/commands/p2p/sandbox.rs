// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use chrono::Utc;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

fn validated_session_child(root: &Path, session_id: &str) -> Result<PathBuf, String> {
    let parsed = Uuid::parse_str(session_id).map_err(|_| "Invalid P2P session ID".to_string())?;
    let normalized = parsed.to_string();
    if normalized != session_id {
        return Err("Invalid P2P session ID".to_string());
    }

    let child = root.join(&normalized);
    if child.parent() != Some(root) {
        return Err("P2P session path escaped its storage root".to_string());
    }
    Ok(child)
}

fn sandbox_dir_from_data_root(data_dir: &Path, session_id: &str) -> Result<PathBuf, String> {
    validated_session_child(&data_dir.join("p2p_workspaces"), session_id)
}

fn archive_dir_from_data_root(data_dir: &Path, session_id: &str) -> Result<PathBuf, String> {
    validated_session_child(&data_dir.join("p2p_archive"), session_id)
}

pub(super) fn get_sandbox_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    sandbox_dir_from_data_root(&data_dir, session_id)
}

fn get_archive_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    archive_dir_from_data_root(&data_dir, session_id)
}

fn remove_sandbox_at_data_root(data_dir: &Path, session_id: &str) -> Result<(), String> {
    let sandbox_path = sandbox_dir_from_data_root(data_dir, session_id)?;
    if sandbox_path.exists() {
        fs::remove_dir_all(&sandbox_path)
            .map_err(|e| format!("Failed to delete sandbox: {}", e))?;
    }
    Ok(())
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
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    remove_sandbox_at_data_root(&data_dir, &session_id)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_path_accepts_only_canonical_uuid_children() {
        let root = std::env::temp_dir().join(format!("more-ai-p2p-path-test-{}", Uuid::new_v4()));
        let session_id = Uuid::new_v4().to_string();
        let path = sandbox_dir_from_data_root(&root, &session_id).unwrap();

        assert_eq!(path, root.join("p2p_workspaces").join(&session_id));
        assert!(sandbox_dir_from_data_root(&root, "../escape").is_err());
        assert!(sandbox_dir_from_data_root(&root, r"C:\escape").is_err());
        assert!(sandbox_dir_from_data_root(&root, "not-a-uuid").is_err());
        assert!(sandbox_dir_from_data_root(&root, &session_id.to_uppercase()).is_err());
    }

    #[test]
    fn sandbox_removal_cannot_delete_its_storage_root() {
        let root = std::env::temp_dir().join(format!("more-ai-p2p-delete-test-{}", Uuid::new_v4()));
        let session_id = Uuid::new_v4().to_string();
        let sandbox = root.join("p2p_workspaces").join(&session_id);
        fs::create_dir_all(&sandbox).unwrap();
        fs::write(sandbox.join("fixture.txt"), b"fixture").unwrap();
        fs::write(root.join("sentinel.txt"), b"keep").unwrap();

        remove_sandbox_at_data_root(&root, &session_id).unwrap();

        assert!(!sandbox.exists());
        assert!(root.join("sentinel.txt").exists());
        assert!(remove_sandbox_at_data_root(&root, "../escape").is_err());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn archive_path_rejects_traversal_and_absolute_paths() {
        let root =
            std::env::temp_dir().join(format!("more-ai-p2p-archive-test-{}", Uuid::new_v4()));
        let session_id = Uuid::new_v4().to_string();

        assert_eq!(
            archive_dir_from_data_root(&root, &session_id).unwrap(),
            root.join("p2p_archive").join(session_id)
        );
        assert!(archive_dir_from_data_root(&root, "../../escape").is_err());
        assert!(archive_dir_from_data_root(&root, r"C:\escape").is_err());
    }
}
