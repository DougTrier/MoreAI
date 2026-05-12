// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use std::fs;
use std::path::PathBuf;
use std::collections::HashMap;
use sha2::{Digest, Sha256};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RiskLevel {
    Low,
    Medium,
    High,
    Test,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AllowedAction {
    Suggest,
    Draft,
    Summarize,
    Review,
    Verify,
    MarkComplete,
    ModifyFiles,
    ParticipateInChain,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TrustPolicy {
    pub risk_level: RiskLevel,
    pub allowed_actions: Vec<AllowedAction>,
    #[serde(default)]
    pub can_mark_tasks_complete: bool,
    #[serde(default)]
    pub requires_verifier: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelTrustConfig {
    pub version: i32,
    pub default_policy: TrustPolicy,
    #[serde(default)]
    pub source_class_policies: HashMap<String, TrustPolicy>,
    #[serde(default)]
    pub model_overrides: HashMap<String, TrustPolicy>,
}

impl Default for ModelTrustConfig {
    fn default() -> Self {
        ModelTrustConfig {
            version: 1,
            default_policy: TrustPolicy {
                risk_level: RiskLevel::Medium,
                allowed_actions: vec![AllowedAction::Suggest, AllowedAction::Draft],
                can_mark_tasks_complete: false,
                requires_verifier: true,
            },
            source_class_policies: HashMap::new(),
            model_overrides: HashMap::new(),
        }
    }
}

#[derive(Serialize)]
pub struct GovernanceFile {
    pub name: String,
    pub path: String,
    pub size: usize,
    pub content: Option<String>,
}

#[derive(Serialize)]
pub struct GovernanceState {
    pub path: String,
    pub exists: bool,
    pub is_valid: bool,
    pub files: Vec<GovernanceFile>,
    pub total_size: usize,
    pub hash: Option<String>,
    pub error_message: Option<String>,
}

#[tauri::command]
pub fn get_governance_state() -> Result<GovernanceState, String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    let path_str = governance_dir.to_string_lossy().to_string();

    if !governance_dir.exists() || !governance_dir.is_dir() {
        return Ok(GovernanceState {
            path: path_str,
            exists: false,
            is_valid: false,
            files: vec![],
            total_size: 0,
            hash: None,
            error_message: Some("Governance folder missing or invalid. Execution blocked. Please create ~/.more_ai/governance".to_string()),
        });
    }

    let mut files = Vec::new();
    let mut hasher = Sha256::new();
    let mut total_size = 0;

    let read_result = fs::read_dir(&governance_dir);
    if let Err(e) = read_result {
        return Ok(GovernanceState {
            path: path_str,
            exists: true,
            is_valid: false,
            files: vec![],
            total_size: 0,
            hash: None,
            error_message: Some(format!("Failed to read governance folder: {}", e)),
        });
    }

    let mut entries: Vec<PathBuf> = read_result.unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
        .collect();

    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    for path in entries {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                return Ok(GovernanceState {
                    path: path_str,
                    exists: true,
                    is_valid: false,
                    files,
                    total_size,
                    hash: None,
                    error_message: Some(format!("Failed to read governance file {}: unreadable file ({})", name, e)),
                });
            }
        };

        if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
            return Ok(GovernanceState {
                path: path_str,
                exists: true,
                is_valid: false,
                files,
                total_size,
                hash: None,
                error_message: Some(format!("Invalid encoding in {}: UTF-16 detected. Convert to UTF-8 without BOM.", name)),
            });
        }

        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            return Ok(GovernanceState {
                path: path_str,
                exists: true,
                is_valid: false,
                files,
                total_size,
                hash: None,
                error_message: Some(format!("Invalid encoding in {}: UTF-8 BOM detected. Convert to UTF-8 without BOM.", name)),
            });
        }

        let content = match String::from_utf8(bytes) {
            Ok(c) => c,
            Err(_) => {
                return Ok(GovernanceState {
                    path: path_str,
                    exists: true,
                    is_valid: false,
                    files,
                    total_size,
