// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! easy_swarm.rs — Easy Button / Auto-Swarm Model Registry Loader
//! ================================================================
//! Provides the ModelRegistry struct (deserialized from the bundled
//! model_registry.json resource) and the utility function to load it
//! at runtime via app_handle.path().resource_dir().
//!
//! This file is the sole reader of model_registry.json.  All other
//! Easy Button and Auto-Swarm modules import ModelRegistry from here.
//!
//! -- GOVERNANCE --
//!   AI-3:  No hardcoded endpoint URLs — registry path resolved at runtime.
//!   AI-13: All data is local; model_registry.json ships in the bundle.
//!   AI-22: No terminal instructions — all operations are in-process.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::Manager;

// ─── Data Structures ────────────────────────────────────────────────────────

/// VRAM estimates per quantization level and model size class.
/// Keys: quant string (e.g. "q4_K_M"), size string (e.g. "7b")
/// Values: estimated VRAM in MB.
pub type QuantVramMap = HashMap<String, HashMap<String, u32>>;

/// RAM estimates for BitNet models by size class.
/// Keys: size string (e.g. "7b"), Values: estimated RAM in MB.
pub type BitnetRamMap = HashMap<String, u64>;

/// Rich metadata for a single entry in the BitNet browser dropdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BitNetBrowserModel {
    pub id: String,
    pub tag: String,
    /// Clean Ollama model name used when importing via `ollama create` (e.g. "bitnet-2b-2t").
    #[serde(default)]
    pub local_name: String,
    pub label: String,
    pub description: String,
    pub size_label: String,
    pub ram_mb: u64,
    pub source: String,
    /// "chat" | "code" | "research" — used for grouping in the browser dropdown.
    #[serde(default)]
    pub category: String,
}

/// Per-intent model candidate lists.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntentCandidates {
    /// Ordered list of Ollama model tags for GPU inference (best first).
    pub gpu_candidates: Vec<String>,
    /// Ordered list of Ollama model tags for BitNet CPU/RAM inference.
    pub bitnet_candidates: Vec<String>,
}

/// Root structure of model_registry.json.
/// Loaded once at runtime from the bundled resources directory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRegistry {
    pub version: String,
    /// Full BitNet model list for the browser dropdown.
    #[serde(default)]
    pub bitnet_models: Vec<BitNetBrowserModel>,
    /// VRAM cost table: quant_name → size_class → MB
    pub quant_vram_mb: QuantVramMap,
    /// RAM cost table for BitNet models: size_class → MB
    pub bitnet_ram_mb: BitnetRamMap,
    /// Model candidates grouped by intent.
    pub intents: HashMap<String, IntentCandidates>,
}

// ─── Registry Loader ─────────────────────────────────────────────────────────

/// Load and parse model_registry.json from the Tauri bundle resources directory.
///
/// Uses `app_handle.path().resource_dir()` — never a hardcoded path (AI-3).
/// Returns `Err(String)` with a plain-English message on any failure so the
/// caller can surface it in the UI without exposing raw OS paths (AI-22).
pub fn load_model_registry(app: &tauri::AppHandle) -> Result<ModelRegistry, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Could not locate app resources directory: {e}"))?;

    let registry_path = resource_dir.join("model_registry.json");

    let raw = std::fs::read_to_string(&registry_path).map_err(|e| {
        format!(
            "Could not read model registry file. \
             Please reinstall the application if this persists. (detail: {e})"
        )
    })?;

    serde_json::from_str::<ModelRegistry>(&raw).map_err(|e| {
        format!(
            "Model registry file is malformed. \
             Please reinstall the application if this persists. (detail: {e})"
        )
    })
}

// ─── VRAM Estimation Helper ───────────────────────────────────────────────────

/// Estimate VRAM required (in MB) for a given Ollama model tag.
///
/// Parses the size class and quantization from the tag string using
/// the lookup tables in the registry.  Returns `None` if the tag
/// cannot be parsed or the combination is not in the registry.
///
/// Examples:
///   "qwen2.5-coder:14b-instruct-q6_K"  → Some(11200)
///   "llama3.1:8b-instruct-q4_K_M"      → Some(5000)
///   "unknown:tag"                        → None
pub fn estimate_vram_for_tag(registry: &ModelRegistry, tag: &str) -> Option<u32> {
    let lower = tag.to_lowercase();

    // Extract size class: look for patterns like "7b", "8b", "13b", "14b", "32b", "70b", "72b"
    let size_re = regex::Regex::new(r":(\d+)b").ok()?;
    let size_cap = size_re.captures(&lower)?;
    let size_str = format!("{}b", &size_cap[1]);

    // Extract quantization: q4_K_M, q5_K_M, q6_K, q8_0, etc.
    // Match the last quant-like segment in the tag
    let quant_re = regex::Regex::new(r"(q\d+[_k0m]*)").ok()?;
    let quant_str = quant_re
        .captures_iter(&lower)
        .last()
        .map(|c| c[1].to_string())?;

    // Normalize: q4_k_m → q4_K_M, q6_k → q6_K, q8_0 → q8_0
    let quant_normalized = normalize_quant_key(&quant_str);

    registry
        .quant_vram_mb
        .get(&quant_normalized)
        .and_then(|sizes| sizes.get(&size_str))
        .copied()
}

/// Estimate RAM required (in MB) for a given BitNet model tag.
/// Uses the bitnet_ram_mb table keyed by size class.
pub fn estimate_ram_for_bitnet_tag(registry: &ModelRegistry, tag: &str) -> Option<u64> {
    let lower = tag.to_lowercase();
    // Match `:2b` (Ollama), `_2b` or `-2b` (HuggingFace paths like bitnet_b1_58-2b_2t-gguf)
    let re = regex::Regex::new(r"[-_:](\d+)b").ok()?;
    for cap in re.captures_iter(&lower) {
        let size_str = format!("{}b", &cap[1]);
        if let Some(&mb) = registry.bitnet_ram_mb.get(&size_str) {
            return Some(mb);
        }
    }
    None
}

/// Normalize a raw quant string from a model tag to the canonical registry key format.
/// e.g. "q4_k_m" → "q4_K_M", "q6_k" → "q6_K", "q8_0" → "q8_0"
fn normalize_quant_key(raw: &str) -> String {
    match raw {
        s if s.starts_with("q4_k_m") => "q4_K_M".to_string(),
        s if s.starts_with("q5_k_m") => "q5_K_M".to_string(),
        s if s.starts_with("q6_k") => "q6_K".to_string(),
        s if s.starts_with("q8_0") => "q8_0".to_string(),
        s if s.starts_with("q4") => "q4_K_M".to_string(), // fallback
        other => other.to_string(),
    }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_registry() -> ModelRegistry {
        let mut quant_vram_mb: QuantVramMap = HashMap::new();
        let mut q4 = HashMap::new();
        q4.insert("7b".to_string(), 4500u32);
        q4.insert("8b".to_string(), 5000u32);
        q4.insert("14b".to_string(), 8500u32);
        quant_vram_mb.insert("q4_K_M".to_string(), q4);

        let mut q6 = HashMap::new();
        q6.insert("7b".to_string(), 6000u32);
        q6.insert("14b".to_string(), 11200u32);
        quant_vram_mb.insert("q6_K".to_string(), q6);

        let mut bitnet_ram_mb: BitnetRamMap = HashMap::new();
        bitnet_ram_mb.insert("7b".to_string(), 3500u64);
        bitnet_ram_mb.insert("70b".to_string(), 35000u64);

        ModelRegistry {
            version: "1.0.7".to_string(),
            quant_vram_mb,
            bitnet_ram_mb,
            bitnet_models: Vec::new(),
            intents: HashMap::new(),
        }
    }

    #[test]
    fn test_vram_estimate_q4() {
        let reg = mock_registry();
        assert_eq!(
            estimate_vram_for_tag(&reg, "llama3.1:8b-instruct-q4_K_M"),
            Some(5000)
        );
    }

    #[test]
    fn test_vram_estimate_q6() {
        let reg = mock_registry();
        assert_eq!(
            estimate_vram_for_tag(&reg, "qwen2.5-coder:14b-instruct-q6_K"),
            Some(11200)
        );
    }

    #[test]
    fn test_vram_unknown_tag_returns_none() {
        let reg = mock_registry();
        assert_eq!(estimate_vram_for_tag(&reg, "unknown:tag"), None);
    }

    #[test]
    fn test_bitnet_ram_estimate() {
        let reg = mock_registry();
        assert_eq!(
            estimate_ram_for_bitnet_tag(&reg, "qwen2.5-coder:72b-instruct-q4_K_M"),
            None // 72b not in mock
        );
        assert_eq!(
            estimate_ram_for_bitnet_tag(&reg, "llama3.1:70b-instruct-q4_K_M"),
            Some(35000)
        );
    }
}

// ── Tauri Commands (Stubs for UI integration) ──────────────────────────────────

#[tauri::command]
pub async fn check_local_swarm_config(context: String) -> Result<bool, String> {
    let _ = context;
    Ok(false)
}

#[tauri::command]
pub async fn start_local_swarm(context: String, intent: String) -> Result<(), String> {
    let _ = (context, intent);
    Ok(())
}

#[tauri::command]
pub async fn stop_local_swarm(context: String) -> Result<(), String> {
    let _ = context;
    Ok(())
}

#[tauri::command]
pub async fn resume_local_swarm(context: String) -> Result<(), String> {
    let _ = context;
    Ok(())
}

#[tauri::command]
pub async fn start_full_swarm(context: String, providers: Vec<String>) -> Result<(), String> {
    let _ = (context, providers);
    Ok(())
}

#[tauri::command]
pub async fn stop_full_swarm(context: String) -> Result<(), String> {
    let _ = context;
    Ok(())
}

#[derive(serde::Serialize)]
pub struct BitNetCandidateInfo {
    pub tag: String,
    pub name: String,
    pub ram_mb: u64,
}

/// Return the full BitNet browser model list from the registry.
/// These are the entries shown in the dropdown in BitNetModelBrowser.
#[tauri::command]
pub async fn list_bitnet_browser_models(
    app: tauri::AppHandle,
) -> Result<Vec<BitNetBrowserModel>, String> {
    let registry = load_model_registry(&app)?;
    Ok(registry.bitnet_models)
}

#[tauri::command]
pub async fn list_bitnet_candidates(
    app: tauri::AppHandle,
) -> Result<Vec<BitNetCandidateInfo>, String> {
    let registry = load_model_registry(&app)?;
    let mut deduped_tags = std::collections::HashSet::new();
    let mut candidates = Vec::new();

    for intent in registry.intents.values() {
        for tag in &intent.bitnet_candidates {
            if deduped_tags.insert(tag.clone()) {
                let name = tag.split(':').next().unwrap_or(tag).to_string();
                let ram_mb = estimate_ram_for_bitnet_tag(&registry, tag).unwrap_or(0);
                candidates.push(BitNetCandidateInfo {
                    tag: tag.clone(),
                    name,
                    ram_mb,
                });
            }
        }
    }
    Ok(candidates)
}
