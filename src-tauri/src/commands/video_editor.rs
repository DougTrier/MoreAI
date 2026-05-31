// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! video_editor.rs — Video Editor plugin slot management (Section 12-F)
//!
//! Plugin slots are persisted in video_plugin_slots (migration 0299).
//! Each slot holds a JSON manifest: { name, description, version, ffmpeg_args[]
//! (video filter strings), vf_filters[] }.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;

use crate::AppState;

#[derive(Serialize, Deserialize, Clone)]
pub struct VideoPluginSlot {
    pub slot_index: i64,
    pub name: String,
    pub description: Option<String>,
    pub version: Option<String>,
    pub ffmpeg_args: Vec<String>,
    pub manifest_json: Option<String>,
    pub updated_at: String,
}

#[derive(Deserialize)]
pub struct PluginManifest {
    pub name: String,
    pub description: Option<String>,
    pub version: Option<String>,
    #[serde(default)]
    pub vf_filters: Vec<String>,
    #[serde(default)]
    pub ffmpeg_args: Vec<String>,
}

#[tauri::command]
pub async fn list_video_plugins(
    state: State<'_, AppState>,
) -> Result<Vec<VideoPluginSlot>, String> {
    let rows = sqlx::query(
        "SELECT slot_index, name, description, version, ffmpeg_args, manifest_json, updated_at
         FROM video_plugin_slots ORDER BY slot_index",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let slots = rows
        .iter()
        .map(|r| {
            let args_str: String = r.get("ffmpeg_args");
            let args: Vec<String> = serde_json::from_str(&args_str).unwrap_or_default();
            VideoPluginSlot {
                slot_index: r.get("slot_index"),
                name: r.get("name"),
                description: r.get("description"),
                version: r.get("version"),
                ffmpeg_args: args,
                manifest_json: r.get("manifest_json"),
                updated_at: r.get("updated_at"),
            }
        })
        .collect();

    Ok(slots)
}

#[tauri::command]
pub async fn assign_video_plugin(
    state: State<'_, AppState>,
    slot_index: i64,
    manifest_json: String,
) -> Result<(), String> {
    let manifest: PluginManifest = serde_json::from_str(&manifest_json)
        .map_err(|e| format!("Invalid plugin manifest: {e}"))?;

    // Validate: must have a name
    if manifest.name.trim().is_empty() {
        return Err("Plugin manifest must have a non-empty 'name' field.".into());
    }

    // Use vf_filters as the stored ffmpeg_args (those are the video filter strings)
    let combined: Vec<String> = manifest
        .vf_filters
        .iter()
        .chain(manifest.ffmpeg_args.iter())
        .cloned()
        .collect();

    let args_json = serde_json::to_string(&combined).unwrap_or_else(|_| "[]".into());

    sqlx::query(
        "INSERT OR REPLACE INTO video_plugin_slots
            (slot_index, name, description, version, ffmpeg_args, manifest_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(slot_index)
    .bind(&manifest.name)
    .bind(&manifest.description)
    .bind(&manifest.version)
    .bind(&args_json)
    .bind(&manifest_json)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn remove_video_plugin(
    state: State<'_, AppState>,
    slot_index: i64,
) -> Result<(), String> {
    sqlx::query("DELETE FROM video_plugin_slots WHERE slot_index = ?")
        .bind(slot_index)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
