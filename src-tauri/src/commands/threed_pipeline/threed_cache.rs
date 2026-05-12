/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use std::fs;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use sha2::{Digest, Sha256};
use std::io::Read;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StepCacheMetadata {
    pub step_id: String,
    pub input_hash: String,
    pub model_id: Option<String>,
    pub model_version: Option<String>,
    pub settings_hash: String,
    pub status: String,
    pub outputs: Vec<String>,
}

pub fn job_cache_dir(app: &AppHandle, job_id: &str) -> PathBuf {
    let app_data_dir = app.path().app_data_dir().expect("Failed to resolve app data dir");
    app_data_dir.join("threed_cache").join(job_id)
}

pub fn step_cache_path(app: &AppHandle, job_id: &str, step_id: &str) -> PathBuf {
    job_cache_dir(app, job_id).join(format!("step_{}", step_id))
}

pub fn cache_exists(app: &AppHandle, job_id: &str, step_id: &str, input_hash: &str, settings_hash: &str) -> bool {
    let metadata_path = step_cache_path(app, job_id, step_id).join("metadata.json");
    if let Ok(metadata) = load_step_cache(&metadata_path) {
        if metadata.input_hash == input_hash && metadata.settings_hash == settings_hash && metadata.status == "complete" {
            // Also verify output files exist
            let step_dir = step_cache_path(app, job_id, step_id);
            for output in &metadata.outputs {
                if !step_dir.join(output).exists() {
                    return false;
                }
            }
            return true;
        }
    }
    false
}

pub fn save_step_cache(
    app: &AppHandle,
    job_id: &str,
    step_id: &str,
    metadata: &StepCacheMetadata,
) -> Result<(), String> {
    let step_dir = step_cache_path(app, job_id, step_id);
    fs::create_dir_all(&step_dir).map_err(|e| format!("Failed to create cache dir: {}", e))?;
    
    let metadata_path = step_dir.join("metadata.json");
    let json = serde_json::to_string_pretty(metadata).map_err(|e| format!("Failed to serialize metadata: {}", e))?;
    fs::write(metadata_path, json).map_err(|e| format!("Failed to write metadata: {}", e))?;
    Ok(())
}

pub fn load_step_cache(metadata_path: &Path) -> Result<StepCacheMetadata, String> {
    let json = fs::read_to_string(metadata_path).map_err(|e| format!("Failed to read metadata: {}", e))?;
    let metadata = serde_json::from_str(&json).map_err(|e| format!("Failed to parse metadata: {}", e))?;
    Ok(metadata)
}

pub fn compute_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Failed to open file for hashing: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; 8192];
    loop {
        let n = file.read(&mut buffer).map_err(|e| format!("Failed to read file for hashing: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}
