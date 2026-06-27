// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

// Global state for sync targets: session_id -> target_path
fn sync_targets() -> &'static Arc<Mutex<HashMap<String, String>>> {
    static TARGETS: OnceLock<Arc<Mutex<HashMap<String, String>>>> = OnceLock::new();
    TARGETS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

// Global state for watchers: session_id -> RecommendedWatcher
fn active_watchers() -> &'static Arc<Mutex<HashMap<String, RecommendedWatcher>>> {
    static WATCHERS: OnceLock<Arc<Mutex<HashMap<String, RecommendedWatcher>>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

#[derive(serde::Serialize, Clone)]
pub struct SyncStatus {
    pub status: String,
    pub target_path: Option<String>,
}

#[derive(serde::Serialize, Clone)]
pub struct SyncAppliedPayload {
    pub session_id: String,
    pub file_path: String,
}

#[derive(serde::Serialize, Clone)]
pub struct SyncErrorPayload {
    pub session_id: String,
    pub file_path: String,
    pub reason: String,
}

fn canonical_target_root(path: &Path) -> Result<PathBuf, String> {
    let root = fs::canonicalize(path)
        .map_err(|e| format!("Sync target must be an existing folder: {}", e))?;
    if !root.is_dir() {
        return Err("Sync target must be a folder".to_string());
    }
    Ok(root)
}

fn safe_relative_destination(target_root: &Path, relative_path: &Path) -> Result<PathBuf, String> {
    let mut destination = target_root.to_path_buf();
    for component in relative_path.components() {
        match component {
            Component::Normal(part) => destination.push(part),
            _ => return Err("Sync path escaped its approved destination".to_string()),
        }

        if destination.exists() {
            destination = fs::canonicalize(&destination)
                .map_err(|e| format!("Failed to resolve sync destination: {}", e))?;
            if !destination.starts_with(target_root) {
                return Err("Sync path escaped its approved destination".to_string());
            }
        }
    }

    if !destination.starts_with(target_root) {
        return Err("Sync path escaped its approved destination".to_string());
    }
    Ok(destination)
}

fn copy_dir_all(src: &Path, target_root: &Path, relative_path: &Path) -> std::io::Result<()> {
    let dst =
        safe_relative_destination(target_root, relative_path).map_err(std::io::Error::other)?;
    fs::create_dir_all(&dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_symlink() {
            return Err(std::io::Error::other(
                "Symbolic links are not allowed in P2P sandbox sync",
            ));
        }
        let child_relative = relative_path.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_all(&entry.path(), target_root, &child_relative)?;
        } else {
            let child_destination = safe_relative_destination(target_root, &child_relative)
                .map_err(std::io::Error::other)?;
            fs::copy(entry.path(), child_destination)?;
        }
    }
    Ok(())
}

async fn set_sync_target_internal(
    app: AppHandle,
    session_id: &str,
    local_path: &Path,
) -> Result<(), String> {
    let sandbox_path = super::sandbox::get_sandbox_dir(&app, session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist. Cannot start sync.".to_string());
    }
    let target_root = canonical_target_root(local_path)?;
    let target_root_string = target_root.to_string_lossy().to_string();

    // Set the sync target
    {
        let mut targets = sync_targets()
            .lock()
            .map_err(|e| format!("sync_targets lock poisoned: {e}"))?;
        targets.insert(session_id.to_string(), target_root_string);
    }

    // Setup watcher
    let app_clone = app.clone();
    let session_clone = session_id.to_string();
    let sandbox_clone = sandbox_path.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        match res {
            Ok(event) => {
                if event.kind.is_modify() || event.kind.is_create() {
                    for path in event.paths {
                        if path.is_file() {
                            let rel_path = match path.strip_prefix(&sandbox_clone) {
                                Ok(p) => p,
                                Err(_) => continue,
                            };

                            // Look up target path
                            let target_base = {
                                sync_targets().lock().ok().and_then(|t| t.get(&session_clone).cloned())
                            };

                            if let Some(base) = target_base {
                                let target_root = Path::new(&base);
                                let dest_path =
                                    match safe_relative_destination(target_root, rel_path) {
                                        Ok(path) => path,
                                        Err(e) => {
                                            let _ = app_clone.emit(
                                                "p2p:sync_error",
                                                SyncErrorPayload {
                                                    session_id: session_clone.clone(),
                                                    file_path: rel_path
                                                        .to_string_lossy()
                                                        .to_string(),
                                                    reason: e,
                                                },
                                            );
                                            continue;
                                        }
                                    };

                                if let Some(parent) = dest_path.parent() {
                                    if let Err(e) = fs::create_dir_all(parent) {
                                        let _ = app_clone.emit("p2p:sync_error", SyncErrorPayload {
                                            session_id: session_clone.clone(),
                                            file_path: dest_path.to_string_lossy().to_string(),
                                            reason: format!("Failed to create parent directories: {}", e),
                                        });
                                        continue;
                                    }
                                }

                                match fs::copy(&path, &dest_path) {
                                    Ok(_) => {
                                        let _ = app_clone.emit("p2p:sync_applied", SyncAppliedPayload {
                                            session_id: session_clone.clone(),
                                            file_path: dest_path.to_string_lossy().to_string(),
                                        });
                                    }
                                    Err(e) => {
                                        let _ = app_clone.emit("p2p:sync_error", SyncErrorPayload {
                                            session_id: session_clone.clone(),
                                            file_path: dest_path.to_string_lossy().to_string(),
                                            reason: format!("Failed to copy file from sandbox to local project: {}", e),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            },
            Err(e) => {
                let _ = app_clone.emit("p2p:sync_error", SyncErrorPayload {
                    session_id: session_clone.clone(),
                    file_path: "Watcher".to_string(),
                    reason: format!("File watcher error: {:?}", e),
                });
            }
        }
    }).map_err(|e| format!("Failed to create file watcher: {}", e))?;

    watcher
        .watch(&sandbox_path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch sandbox: {}", e))?;

    let mut watchers = active_watchers()
        .lock()
        .map_err(|e| format!("active_watchers lock poisoned: {e}"))?;
    watchers.insert(session_id.to_string(), watcher);

    Ok(())
}

#[tauri::command]
pub async fn get_sync_status(session_id: String) -> Result<SyncStatus, String> {
    let targets = sync_targets()
        .lock()
        .map_err(|e| format!("sync_targets lock poisoned: {e}"))?;
    if let Some(target) = targets.get(&session_id) {
        Ok(SyncStatus {
            status: "in sync".to_string(),
            target_path: Some(target.clone()),
        })
    } else {
        Ok(SyncStatus {
            status: "not syncing".to_string(),
            target_path: None,
        })
    }
}

async fn sync_sandbox_to_guest_local_internal(
    app: AppHandle,
    session_id: &str,
    local_path: &Path,
) -> Result<(), String> {
    let sandbox_path = super::sandbox::get_sandbox_dir(&app, session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist. Cannot sync.".to_string());
    }

    let target_root = canonical_target_root(local_path)?;

    // Recursively copy sandbox to local path
    copy_dir_all(&sandbox_path, &target_root, Path::new(""))
        .map_err(|e| format!("Failed to copy sandbox to local folder: {}", e))?;

    // Also start watching for live sync
    set_sync_target_internal(app, session_id, &target_root).await?;

    Ok(())
}

#[cfg(not(test))]
async fn pick_sync_target_folder(app: AppHandle) -> Result<Option<PathBuf>, String> {
    use tauri_plugin_dialog::DialogExt;

    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select Destination Folder for P2P Sync")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("Failed to open sync folder picker: {}", e))?;

    selected
        .map(|path| {
            path.into_path()
                .map_err(|_| "Selected sync target is not a filesystem path".to_string())
        })
        .transpose()
}

#[cfg(test)]
async fn pick_sync_target_folder(_app: AppHandle) -> Result<Option<PathBuf>, String> {
    Err("Sync folder picker is unavailable in unit tests".to_string())
}

#[tauri::command]
pub async fn pick_sync_target(
    app: AppHandle,
    session_id: String,
    copy_existing: bool,
) -> Result<Option<String>, String> {
    let sandbox_path = super::sandbox::get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist. Cannot start sync.".to_string());
    }

    let Some(selected_path) = pick_sync_target_folder(app.clone()).await? else {
        return Ok(None);
    };
    let target_root = canonical_target_root(&selected_path)?;

    if copy_existing {
        sync_sandbox_to_guest_local_internal(app, &session_id, &target_root).await?;
    } else {
        set_sync_target_internal(app, &session_id, &target_root).await?;
    }

    Ok(Some(target_root.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn test_root(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("more-ai-sync-{}-{}", label, Uuid::new_v4()))
    }

    #[test]
    fn sync_destination_rejects_escape_components() {
        let root = test_root("paths");
        fs::create_dir_all(&root).unwrap();
        let canonical = canonical_target_root(&root).unwrap();

        assert_eq!(
            safe_relative_destination(&canonical, Path::new("nested/file.txt")).unwrap(),
            canonical.join("nested").join("file.txt")
        );
        assert!(safe_relative_destination(&canonical, Path::new("../escape.txt")).is_err());
        assert!(safe_relative_destination(&canonical, Path::new(r"C:\escape.txt")).is_err());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn sync_copy_stays_inside_approved_target() {
        let root = test_root("copy");
        let source = root.join("sandbox");
        let target = root.join("approved");
        let outside = root.join("outside");
        fs::create_dir_all(source.join("nested")).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(source.join("nested").join("fixture.txt"), b"fixture").unwrap();
        fs::write(outside.join("sentinel.txt"), b"keep").unwrap();
        let canonical_target = canonical_target_root(&target).unwrap();

        copy_dir_all(&source, &canonical_target, Path::new("")).unwrap();

        assert_eq!(
            fs::read(target.join("nested").join("fixture.txt")).unwrap(),
            b"fixture"
        );
        assert_eq!(fs::read(outside.join("sentinel.txt")).unwrap(), b"keep");

        fs::remove_dir_all(&root).unwrap();
    }
}
