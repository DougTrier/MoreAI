// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

pub struct WatcherState {
    pub watchers: Mutex<HashMap<String, RecommendedWatcher>>,
}

impl WatcherState {
    pub fn new() -> Self {
        Self {
            watchers: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct FolderWatcher {
    pub id: String,
    pub name: String,
    pub inbox_path: String,
    pub output_path: String,
    pub pipeline_id: Option<String>,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(serde::Serialize, Clone)]
pub struct FileDroppedPayload {
    pub watcher_id: String,
    pub file_path: String,
}

#[tauri::command]
pub async fn add_folder_watcher(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    name: String,
    inbox_path: String,
    output_path: String,
    pipeline_id: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();

    sqlx::query!(
        "INSERT INTO folder_watchers (id, name, inbox_path, output_path, pipeline_id, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        name,
        inbox_path,
        output_path,
        pipeline_id,
        true,
        created_at
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    start_watcher_for_folder(&app, id.clone(), inbox_path)?;

    Ok(id)
}

#[tauri::command]
pub async fn list_folder_watchers(
    state: State<'_, crate::AppState>,
) -> Result<Vec<FolderWatcher>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!("SELECT * FROM folder_watchers ORDER BY created_at DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(FolderWatcher {
            id: row.id.clone().unwrap_or_default(),
            name: row.name.clone(),
            inbox_path: row.inbox_path.clone(),
            output_path: row.output_path.clone(),
            pipeline_id: row.pipeline_id.clone(),
            enabled: row.enabled,
            created_at: row.created_at.clone(),
        });
    }
    Ok(result)
}

#[tauri::command]
pub async fn remove_folder_watcher(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!("DELETE FROM folder_watchers WHERE id = ?", id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    stop_watcher_for_folder(&app, &id);
    Ok(())
}

#[tauri::command]
pub async fn toggle_folder_watcher(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    let pool = &*state.pool;

    let watcher = sqlx::query!("SELECT inbox_path FROM folder_watchers WHERE id = ?", id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    sqlx::query!(
        "UPDATE folder_watchers SET enabled = ? WHERE id = ?",
        enabled,
        id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    if enabled {
        if let Some(w) = watcher {
            start_watcher_for_folder(&app, id.clone(), w.inbox_path)?;
        }
    } else {
        stop_watcher_for_folder(&app, &id);
    }

    Ok(())
}

pub fn start_watcher_for_folder(
    app: &AppHandle,
    watcher_id: String,
    path: String,
) -> Result<(), String> {
    let app_handle = app.clone();
    let id_clone = watcher_id.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| match res {
        Ok(event) => {
            if event.kind.is_create() || event.kind.is_modify() {
                for path in event.paths {
                    if path.is_file() {
                        let _ = app_handle.emit(
                            "folder:file_dropped",
                            FileDroppedPayload {
                                watcher_id: id_clone.clone(),
                                file_path: path.to_string_lossy().to_string(),
                            },
                        );
                    }
                }
            }
        }
        Err(e) => eprintln!("watch error: {:?}", e),
    })
    .map_err(|e| e.to_string())?;

    watcher
        .watch(std::path::Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;

    if let Some(state) = app.try_state::<WatcherState>() {
        let mut map = state.watchers.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        });
        map.insert(watcher_id, watcher);
    }

    Ok(())
}

pub fn stop_watcher_for_folder(app: &AppHandle, watcher_id: &str) {
    if let Some(state) = app.try_state::<WatcherState>() {
        let mut map = state.watchers.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        });
        map.remove(watcher_id);
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct WatcherLogEntry {
    pub id: String,
    pub watcher_id: String,
    pub message: String,
    pub created_at: String,
}

#[tauri::command]
pub async fn log_watcher_event(
    state: State<'_, crate::AppState>,
    id: String,
    watcher_id: String,
    message: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let created_at = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO folder_watcher_logs (id, watcher_id, message, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&watcher_id)
    .bind(&message)
    .bind(&created_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn list_watcher_logs(
    state: State<'_, crate::AppState>,
) -> Result<Vec<WatcherLogEntry>, String> {
    let pool = &*state.pool;
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, watcher_id, message, created_at FROM folder_watcher_logs ORDER BY created_at DESC LIMIT 100"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| WatcherLogEntry {
            id: r.try_get("id").unwrap_or_default(),
            watcher_id: r.try_get("watcher_id").unwrap_or_default(),
            message: r.try_get("message").unwrap_or_default(),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}
