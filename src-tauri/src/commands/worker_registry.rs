// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/worker_registry.rs — Phase 9 Worker Registry
//! ==========================================================
//! Central registry for execution workers defining endpoints,
//! VRAM requirements, and retry policies for pipeline steps.

use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone)]
pub struct WorkerRegistration {
    pub id: String,
    pub name: String,
    pub endpoint_port: Option<u16>,
    pub required_vram_gb: f32,
    pub timeout_seconds: u64,
    pub retry_policy_count: u32,
    pub worker_type: String, // "video", "voice", "music", "3d", "text", "research"
}

lazy_static! {
    static ref WORKER_REGISTRY: Mutex<HashMap<String, WorkerRegistration>> = Mutex::new({
        let mut m = HashMap::new();
        m.insert(
            "generate_video".to_string(),
            WorkerRegistration {
                id: "generate_video".to_string(),
                name: "VideoWorker".to_string(),
                endpoint_port: Some(7862),
                required_vram_gb: 6.0,
                timeout_seconds: 600,
                retry_policy_count: 2,
                worker_type: "video".to_string(),
            },
        );
        m.insert(
            "generate_voice".to_string(),
            WorkerRegistration {
                id: "generate_voice".to_string(),
                name: "TtsWorker".to_string(),
                endpoint_port: Some(7864),
                required_vram_gb: 2.0,
                timeout_seconds: 120,
                retry_policy_count: 3,
                worker_type: "voice".to_string(),
            },
        );
        m.insert(
            "generate_music".to_string(),
            WorkerRegistration {
                id: "generate_music".to_string(),
                name: "MusicWorker".to_string(),
                endpoint_port: Some(7861),
                required_vram_gb: 4.0,
                timeout_seconds: 300,
                retry_policy_count: 2,
                worker_type: "music".to_string(),
            },
        );
        m.insert(
            "generate_3d".to_string(),
            WorkerRegistration {
                id: "generate_3d".to_string(),
                name: "ThreeDWorker".to_string(),
                endpoint_port: Some(7865),
                required_vram_gb: 8.0,
                timeout_seconds: 300,
                retry_policy_count: 1,
                worker_type: "3d".to_string(),
            },
        );
        m.insert(
            "generate_text".to_string(),
            WorkerRegistration {
                id: "generate_text".to_string(),
                name: "TextWorker".to_string(),
                endpoint_port: None,
                required_vram_gb: 0.0,
                timeout_seconds: 60,
                retry_policy_count: 3,
                worker_type: "text".to_string(),
            },
        );
        m.insert(
            "research_web".to_string(),
            WorkerRegistration {
                id: "research_web".to_string(),
                name: "ResearchWorker".to_string(),
                endpoint_port: None,
                required_vram_gb: 0.0,
                timeout_seconds: 30,
                retry_policy_count: 3,
                worker_type: "research".to_string(),
            },
        );
        m
    });
}

/// Look up a single worker by its action key. Used by the skill compiler.
pub fn lookup_worker(action: &str) -> Option<WorkerRegistration> {
    let registry = WORKER_REGISTRY.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    registry.get(action).cloned()
}

#[tauri::command]
pub fn get_worker_registry() -> Vec<WorkerRegistration> {
    let registry = WORKER_REGISTRY.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    registry.values().cloned().collect()
}

#[tauri::command]
pub fn register_worker(worker: WorkerRegistration) -> Result<(), String> {
    let mut registry = WORKER_REGISTRY.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    registry.insert(worker.id.clone(), worker);
    Ok(())
}
