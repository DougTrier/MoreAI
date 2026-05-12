/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use tauri::{AppHandle, Manager, Emitter};
use std::collections::HashMap;
use crate::commands::threed_pipeline::threed_cache::compute_sha256;

#[derive(serde::Serialize, Clone)]
pub struct InstallProgressEvent {
    pub pack_id: String,
    pub status: String,
    pub progress: f32,
    pub current_file: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct ModelManifest {
    files: HashMap<String, String>,
}

#[tauri::command]
pub async fn install_threed_model_pack(app: AppHandle, _state: tauri::State<'_, crate::AppState>, pack_id: String) -> Result<(), String> {
    let app_data_dir = app.path().app_data_dir().map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let model_dir = app_data_dir.join("models").join("3d").join(&pack_id);

    let manifest_path = model_dir.join("manifest.json");
    if !manifest_path.exists() {
        return Err(format!(
            "Model pack '{}' not found. Place the model pack directory at: {}",
            pack_id,
            model_dir.display()
        ));
    }

    let manifest_str = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: ModelManifest = serde_json::from_str(&manifest_str)
        .map_err(|e| format!("Invalid manifest format: {}", e))?;

    let files: Vec<String> = manifest.files.keys()
        .filter(|f| f.as_str() != "manifest.json")
        .cloned()
        .collect();

    let _ = app.emit("threed:install_progress", InstallProgressEvent {
        pack_id: pack_id.clone(),
        status: "verifying".to_string(),
        progress: 0.0,
        current_file: "Checking model files...".to_string(),
    });

    for (i, file) in files.iter().enumerate() {
        let _ = app.emit("threed:install_progress", InstallProgressEvent {
            pack_id: pack_id.clone(),
            status: "verifying".to_string(),
            progress: (i as f32 / files.len() as f32) * 95.0,
            current_file: file.clone(),
        });

        let file_path = model_dir.join(file);
        if !file_path.exists() {
            return Err(format!(
                "Missing model file: {}. Re-install the model pack at: {}",
                file,
                model_dir.display()
            ));
        }

        let actual_hash = compute_sha256(&file_path)?;
        let expected_hash = manifest.files.get(file)
            .ok_or_else(|| format!("Missing expected hash for {}", file))?;
        if actual_hash != *expected_hash {
            return Err(format!(
                "Integrity check failed for {}: expected {}, got {}",
                file, expected_hash, actual_hash
            ));
        }
    }

    let _ = app.emit("threed:install_progress", InstallProgressEvent {
        pack_id: pack_id.clone(),
        status: "complete".to_string(),
        progress: 100.0,
        current_file: "".to_string(),
    });

    Ok(())
}

#[tauri::command]
pub async fn verify_model_integrity(app: AppHandle, _state: tauri::State<'_, crate::AppState>, model_id: String) -> Result<bool, String> {
    let app_data_dir = app.path().app_data_dir().map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let model_dir = app_data_dir.join("models").join("3d").join(&model_id);
    let manifest_path = model_dir.join("manifest.json");
    if !manifest_path.exists() {
        return Err("Manifest not found".to_string());
    }
    let manifest_str = std::fs::read_to_string(&manifest_path).map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: ModelManifest = serde_json::from_str(&manifest_str).map_err(|e| format!("Invalid manifest: {}", e))?;
    
    for (file, expected_hash) in manifest.files {
        if file == "manifest.json" { continue; }
        let file_path = model_dir.join(&file);
        if !file_path.exists() {
            return Ok(false);
        }
        let actual_hash = compute_sha256(&file_path)?;
        if actual_hash != expected_hash {
            return Ok(false);
        }
    }
    
    Ok(true)
}
