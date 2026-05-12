/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, serde::Serialize)]
pub struct HardwareDetectedEvent {
    pub vram_mb: usize,
    pub cpu_fallback: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelLoadEvent {
    pub model_id: String,
    pub vram_used_mb: usize,
}

#[derive(Debug)]
pub struct ModelHandle {
    pub model_id: String,
    pub loaded_vram_mb: usize,
    // For now, opaque marker. In Phase 3, this will hold the IPC channel/process handle.
}

#[derive(Debug)]
pub struct ModelManager {
    pub loaded_models: HashMap<String, Arc<ModelHandle>>,
    pub max_vram_mb: usize,
    pub current_vram_mb: usize,
    pub lru: VecDeque<String>,
}

impl ModelManager {
    pub fn new() -> Self {
        Self {
            loaded_models: HashMap::new(),
            max_vram_mb: 8192, // Default, will be updated by detect_available_vram_mb
            current_vram_mb: 0,
            lru: VecDeque::new(),
        }
    }

    pub fn evict_lru(&mut self, app: &AppHandle) -> Result<(), String> {
        if let Some(oldest_id) = self.lru.pop_back() {
            if let Some(handle) = self.loaded_models.remove(&oldest_id) {
                self.current_vram_mb = self.current_vram_mb.saturating_sub(handle.loaded_vram_mb);
                let _ = app.emit("threed:model_unloaded", serde_json::json!({ "model_id": oldest_id }));
                Ok(())
            } else {
                Ok(())
            }
        } else {
            Err("LRU is empty but VRAM is insufficient".to_string())
        }
    }

    pub fn get_or_load(&mut self, model_id: &str, required_vram_mb: usize, app: &AppHandle) -> Result<Arc<ModelHandle>, String> {
        if let Some(handle) = self.loaded_models.get(model_id) {
            // Update LRU: move to front
            self.lru.retain(|id| id != model_id);
            self.lru.push_front(model_id.to_string());
            return Ok(Arc::clone(handle));
        }

        // Check VRAM budget
        while self.current_vram_mb + required_vram_mb > self.max_vram_mb {
            self.evict_lru(app)?;
        }

        // Mock load
        let handle = Arc::new(ModelHandle {
            model_id: model_id.to_string(),
            loaded_vram_mb: required_vram_mb,
        });

        self.loaded_models.insert(model_id.to_string(), Arc::clone(&handle));
        self.current_vram_mb += required_vram_mb;
        self.lru.push_front(model_id.to_string());

        let _ = app.emit("threed:model_loaded", ModelLoadEvent {
            model_id: model_id.to_string(),
            vram_used_mb: required_vram_mb,
        });

        Ok(handle)
    }
}

pub fn detect_available_vram_mb() -> usize {
    #[cfg(target_os = "windows")]
    {
        let mut wmic_cmd = std::process::Command::new("wmic");
        #[cfg(windows)] { use std::os::windows::process::CommandExt; wmic_cmd.creation_flags(0x08000000); }
        if let Ok(output) = wmic_cmd
            .args(&["path", "win32_VideoController", "get", "AdapterRAM"])
            .output()
        {
            let s = String::from_utf8_lossy(&output.stdout);
            let mut max_ram: usize = 0;
            for line in s.lines().skip(1) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    if let Ok(bytes) = trimmed.parse::<usize>() {
                        max_ram = max_ram.max(bytes);
                    }
                }
            }
            if max_ram > 0 {
                return max_ram / (1024 * 1024);
            }
        }
    }
    0
}

impl Default for ModelManager {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
pub async fn check_3d_cpu_fallback() -> Result<bool, String> {
    Ok(detect_available_vram_mb() == 0)
}
