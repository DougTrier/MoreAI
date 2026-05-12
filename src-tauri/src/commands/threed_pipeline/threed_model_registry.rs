/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThreeDModelManifest {
    pub model_id: String,
    pub name: String,
    pub version: String,
    pub sha256: String,
    pub license: String,
    pub offline_only: bool,
    pub input_types: Vec<String>,
    pub output_types: Vec<String>,
    pub required_vram_gb: f32,
    pub recommended_vram_gb: f32,
    pub precision: String,
    pub disk_path: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ThreeDModelRegistry {
    pub models: Vec<ThreeDModelManifest>,
}

pub fn load_registry(app: &AppHandle) -> Result<ThreeDModelRegistry, String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let registry_path = app_data.join("models").join("3d").join("registry.json");

    if !registry_path.exists() {
        return Ok(ThreeDModelRegistry { models: Vec::new() });
    }

    let data = std::fs::read_to_string(registry_path).map_err(|e| e.to_string())?;
    let registry: ThreeDModelRegistry = serde_json::from_str(&data).map_err(|e| e.to_string())?;
    Ok(registry)
}
