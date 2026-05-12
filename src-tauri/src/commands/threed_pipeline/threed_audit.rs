/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use std::fs;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use super::threed_job::ThreeDJob;
use super::threed_runner::PipelineStep;
use super::threed_cache::{compute_sha256, job_cache_dir};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditModelChainEntry {
    pub step: String,
    pub model_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditOutputEntry {
    pub path: String,
    pub sha256: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditHardware {
    pub gpu_vram_mb: Option<usize>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditManifest {
    pub run_id: String,
    pub offline: bool,
    pub network_access: bool,
    pub input_sha256: String,
    pub model_chain: Vec<AuditModelChainEntry>,
    pub outputs: Vec<AuditOutputEntry>,
    pub hardware: AuditHardware,
    pub settings: String,
}

pub fn write_audit_manifest(
    app: &AppHandle,
    job_id: &str,
    job: &ThreeDJob,
    steps: &[PipelineStep],
    output_paths: &[String],
    vram_mb: Option<usize>,
) -> Result<(), String> {
    let final_dir = job_cache_dir(app, job_id).join("final");
    fs::create_dir_all(&final_dir).map_err(|e| format!("Failed to create final dir: {}", e))?;

    let mut input_sha256 = "none".to_string();
    if let Ok(images) = serde_json::from_str::<Vec<String>>(&job.input_images) {
        if let Some(first) = images.first() {
            if let Ok(hash) = compute_sha256(&std::path::PathBuf::from(first)) {
                input_sha256 = hash;
            }
        }
    }

    let model_chain = steps.iter().map(|s| AuditModelChainEntry {
        step: s.name.clone(),
        model_id: s.model_id.clone(),
    }).collect();

    let mut outputs = Vec::new();
    for p in output_paths {
        let hash = compute_sha256(&std::path::PathBuf::from(p)).unwrap_or_else(|_| "hash_failed".to_string());
        outputs.push(AuditOutputEntry {
            path: p.clone(),
            sha256: hash,
        });
    }

    let manifest = AuditManifest {
        run_id: job_id.to_string(),
        offline: true,
        network_access: false,
        input_sha256,
        model_chain,
        outputs,
        hardware: AuditHardware { gpu_vram_mb: vram_mb },
        settings: format!("{:?}", job.quality),
    };

    let manifest_path = final_dir.join("manifest.json");
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| format!("Serialization error: {}", e))?;
    fs::write(&manifest_path, json).map_err(|e| format!("Failed to write manifest: {}", e))?;

    Ok(())
}
