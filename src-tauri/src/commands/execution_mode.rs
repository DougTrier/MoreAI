// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

static EXECUTION_MODE: Mutex<String> = Mutex::new(String::new());

pub fn init_execution_mode() {
    let mut m = EXECUTION_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if m.is_empty() {
        *m = "private".to_string(); // Default to entirely local
    }
}

#[tauri::command]
pub fn get_execution_mode() -> String {
    let mut m = EXECUTION_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if m.is_empty() {
        *m = "private".to_string();
    }
    m.clone()
}

#[tauri::command]
pub fn set_execution_mode(mode: String) {
    let mut m = EXECUTION_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    *m = mode;
}

// ── Task 8: Clean Execution Mode ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanModeConfig {
    pub enabled: bool,
    pub context_pruning_enabled: bool,
    pub intent_routing_enabled: bool,
    pub structured_output_enforced: bool,
    pub cache_reads_enabled: bool,
    pub cache_writes_enabled: bool,
    pub max_context_tokens_override: Option<u32>,
}

impl Default for CleanModeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            context_pruning_enabled: true,
            intent_routing_enabled: true,
            structured_output_enforced: false,
            cache_reads_enabled: true,
            cache_writes_enabled: true,
            max_context_tokens_override: None,
        }
    }
}

static CLEAN_MODE: Mutex<Option<CleanModeConfig>> = Mutex::new(None);

#[tauri::command]
pub fn get_clean_mode_config() -> CleanModeConfig {
    CLEAN_MODE
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone()
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_clean_mode(enabled: bool, config_json: Option<String>) -> CleanModeConfig {
    let mut config = CLEAN_MODE
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone()
        .unwrap_or_default();
    config.enabled = enabled;
    if let Some(json) = config_json {
        if let Ok(overrides) = serde_json::from_str::<serde_json::Value>(&json) {
            if let Some(v) = overrides["context_pruning_enabled"].as_bool() {
                config.context_pruning_enabled = v;
            }
            if let Some(v) = overrides["intent_routing_enabled"].as_bool() {
                config.intent_routing_enabled = v;
            }
            if let Some(v) = overrides["structured_output_enforced"].as_bool() {
                config.structured_output_enforced = v;
            }
            if let Some(v) = overrides["cache_reads_enabled"].as_bool() {
                config.cache_reads_enabled = v;
            }
            if let Some(v) = overrides["cache_writes_enabled"].as_bool() {
                config.cache_writes_enabled = v;
            }
            if let Some(v) = overrides["max_context_tokens_override"].as_u64() {
                config.max_context_tokens_override = Some(v as u32);
            }
        }
    }
    *CLEAN_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(config.clone());
    config
}
