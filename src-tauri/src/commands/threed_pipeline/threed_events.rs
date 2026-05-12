/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineProgressEvent {
    pub job_id: String,
    pub step_id: String,
    pub step_name: String,
    pub status: String, // "queued"|"loading_model"|"cache_hit"|"running"|"unloading_model"|"complete"|"failed"
    pub progress: f32,
    pub message: String,
    pub estimated_seconds_remaining: Option<u64>,
    pub gpu_memory_used_mb: Option<u64>,
    pub gpu_memory_total_mb: Option<u64>,
    pub output_path: Option<String>,
}

pub fn emit_pipeline_progress(app: &AppHandle, payload: PipelineProgressEvent) {
    let event_name = format!("threed:progress:{}", payload.job_id);
    let _ = app.emit(&event_name, payload.clone());
    let _ = app.emit("threed:pipeline_progress", payload);
}
