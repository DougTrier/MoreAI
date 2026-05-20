// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use notify::{Watcher, RecursiveMode, RecommendedWatcher, Event};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use std::fs;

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

fn get_sandbox_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    Ok(data_dir.join("p2p_workspaces").join(session_id))
}

#[tauri::command]
pub async fn set_sync_target(app: AppHandle, session_id: String, local_path: String) -> Result<(), String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist. Cannot start sync.".to_string());
    }

    // Set the sync target
    {
        let mut targets = sync_targets().lock().unwrap();
        targets.insert(session_id.clone(), local_path.clone());
    }

    // Setup watcher
    let app_clone = app.clone();
    let session_clone = session_id.clone();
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
                                let targets = sync_targets().lock().unwrap();
                                targets.get(&session_clone).cloned()
                            };
                            
                            if let Some(base) = target_base {
                                let dest_path = Path::new(&base).join(rel_path);
                                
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

    watcher.watch(&sandbox_path, RecursiveMode::Recursive).map_err(|e| format!("Failed to watch sandbox: {}", e))?;

    let mut watchers = active_watchers().lock().unwrap();
    watchers.insert(session_id, watcher);

    Ok(())
}

#[tauri::command]
pub async fn get_sync_status(session_id: String) -> Result<SyncStatus, String> {
    let targets = sync_targets().lock().unwrap();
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

fn copy_dir_all(src: impl AsRef<Path>, dst: impl AsRef<Path>) -> std::io::Result<()> {
    fs::create_dir_all(&dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_all(entry.path(), dst.as_ref().join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), dst.as_ref().join(entry.file_name()))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_sandbox_to_guest_local(
    app: AppHandle,
    session_id: String,
    local_path: String,
) -> Result<(), String> {
    let sandbox_path = get_sandbox_dir(&app, &session_id)?;
    if !sandbox_path.exists() {
        return Err("Sandbox does not exist. Cannot sync.".to_string());
    }

    let target = Path::new(&local_path);
    if !target.exists() {
        fs::create_dir_all(&target).map_err(|e| format!("Failed to create local path: {}", e))?;
    }

    // Recursively copy sandbox to local path
    copy_dir_all(&sandbox_path, &target)
        .map_err(|e| format!("Failed to copy sandbox to local folder: {}", e))?;

    // Also start watching for live sync
    set_sync_target(app, session_id, local_path).await?;
    
    Ok(())
}
