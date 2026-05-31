// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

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
    pub is_valid: bool,
    pub error_message: Option<String>,
    pub modified_at: Option<String>,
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
    pub total_scanned: usize,
    pub valid_count: usize,
    pub invalid_count: usize,
    pub last_success_timestamp: Option<String>,
    pub last_failure_timestamp: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct GovernanceHealth {
    last_success_timestamp: Option<String>,
    last_failure_timestamp: Option<String>,
}

#[tauri::command]
pub fn get_governance_state() -> Result<GovernanceState, String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    let path_str = governance_dir.to_string_lossy().to_string();

    // governance_dir is ~/.more_ai/governance; parent() is ~/.more_ai — no second home_dir() call needed.
    let health_path = governance_dir
        .parent()
        .unwrap_or(&governance_dir)
        .join("governance_health.json");

    let mut health = GovernanceHealth::default();
    if let Ok(content) = fs::read_to_string(&health_path) {
        if let Ok(parsed) = serde_json::from_str::<GovernanceHealth>(&content) {
            health = parsed;
        }
    }

    if !governance_dir.exists() || !governance_dir.is_dir() {
        return Ok(GovernanceState {
            path: path_str,
            exists: false,
            is_valid: false,
            files: vec![],
            total_size: 0,
            hash: None,
            error_message: Some("Governance folder missing or invalid. Execution blocked. Please create ~/.more_ai/governance".to_string()),
            total_scanned: 0,
            valid_count: 0,
            invalid_count: 0,
            last_success_timestamp: health.last_success_timestamp,
            last_failure_timestamp: health.last_failure_timestamp,
        });
    }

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
            total_scanned: 0,
            valid_count: 0,
            invalid_count: 0,
            last_success_timestamp: health.last_success_timestamp,
            last_failure_timestamp: health.last_failure_timestamp,
        });
    }

    let mut entries: Vec<PathBuf> = read_result
        .unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
        .collect();

    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    let mut files = Vec::new();
    let mut total_size = 0;
    let mut hasher = Sha256::new();
    let mut valid_count = 0;
    let mut invalid_count = 0;

    for path in entries {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        let modified_at = fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: chrono::DateTime<chrono::Utc> = t.into();
                dt.to_rfc3339()
            });

        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                invalid_count += 1;
                files.push(GovernanceFile {
                    name,
                    path: path.to_string_lossy().to_string(),
                    size: 0,
                    content: None,
                    is_valid: false,
                    error_message: Some(format!("Unreadable file: {}", e)),
                    modified_at,
                });
                continue;
            }
        };

        if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
            invalid_count += 1;
            files.push(GovernanceFile {
                name,
                path: path.to_string_lossy().to_string(),
                size: bytes.len(),
                content: None,
                is_valid: false,
                error_message: Some("UTF-16 detected. Convert to UTF-8 without BOM.".to_string()),
                modified_at,
            });
            continue;
        }

        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            invalid_count += 1;
            files.push(GovernanceFile {
                name,
                path: path.to_string_lossy().to_string(),
                size: bytes.len(),
                content: None,
                is_valid: false,
                error_message: Some(
                    "UTF-8 BOM detected. Convert to UTF-8 without BOM.".to_string(),
                ),
                modified_at,
            });
            continue;
        }

        let content = match String::from_utf8(bytes.clone()) {
            Ok(c) => c,
            Err(_) => {
                invalid_count += 1;
                files.push(GovernanceFile {
                    name,
                    path: path.to_string_lossy().to_string(),
                    size: bytes.len(),
                    content: None,
                    is_valid: false,
                    error_message: Some("Invalid UTF-8. Convert to UTF-8 without BOM.".to_string()),
                    modified_at,
                });
                continue;
            }
        };

        valid_count += 1;
        total_size += content.len();

        hasher.update(name.as_bytes());
        hasher.update(content.as_bytes());

        files.push(GovernanceFile {
            name,
            path: path.to_string_lossy().to_string(),
            size: content.len(),
            content: Some(content),
            is_valid: true,
            error_message: None,
            modified_at,
        });
    }

    let is_valid = invalid_count == 0 && valid_count > 0;

    // M-006: Only write health file when validation outcome changes.
    // Repeated preflight calls during normal execution produce no disk I/O.
    // RFC3339 UTC strings sort lexicographically by time, so string comparison is reliable.
    let last_was_valid = match (
        &health.last_success_timestamp,
        &health.last_failure_timestamp,
    ) {
        (Some(s), Some(f)) => s > f, // most recent timestamp determines previous state
        (Some(_), None) => true,     // only success recorded → was valid
        (None, Some(_)) => false,    // only failure recorded → was invalid
        (None, None) => !is_valid,   // no history → force write on first call
    };

    if is_valid != last_was_valid {
        let now = chrono::Utc::now().to_rfc3339();
        if is_valid {
            health.last_success_timestamp = Some(now);
        } else {
            health.last_failure_timestamp = Some(now);
        }
        if let Ok(json) = serde_json::to_string(&health) {
            let _ = fs::write(&health_path, json);
        }
    }

    let total_scanned = files.len();
    let final_hash = if is_valid {
        Some(hex::encode(hasher.finalize()))
    } else {
        None
    };

    Ok(GovernanceState {
        path: path_str,
        exists: true,
        is_valid,
        files,
        total_size,
        hash: final_hash,
        error_message: if !is_valid {
            Some("Governance validation failed. See file details.".to_string())
        } else {
            None
        },
        total_scanned,
        valid_count,
        invalid_count,
        last_success_timestamp: health.last_success_timestamp,
        last_failure_timestamp: health.last_failure_timestamp,
    })
}

#[tauri::command]
pub fn create_default_governance_folder() -> Result<(), String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() {
        fs::create_dir_all(&governance_dir)
            .map_err(|e| format!("Failed to create governance directory: {}", e))?;

        let initial_rule = "## Default Governance Rules\n\n\
This file governs all agent actions in More AI. Edit it to restrict or expand what agents are allowed to do.\n\n\
### Allowed\n\
- Reading files within the workspace\n\
- Writing code files (`.rs`, `.tsx`, `.ts`, `.py`, `.sql`)\n\
- Running build and test commands\n\
- Calling registered Tauri commands\n\n\
### Blocked by default\n\
- Deleting files without explicit user confirmation\n\
- Accessing files outside the project directory\n\
- Sending data to external services without API key configuration\n\
- Executing shell commands not in the approved list\n\n\
### Customization\n\
Edit `allowed_actions` and `blocked_actions` in `boundaries.json` for fine-grained control.\n";
        fs::write(governance_dir.join("default_rules.md"), initial_rule)
            .map_err(|e| format!("Failed to write default rule file: {}", e))?;
    }

    // Always ensure boundaries.json exists — execution is blocked without it.
    let boundaries_path = governance_dir.join("boundaries.json");
    if !boundaries_path.exists() {
        let default_boundaries = r#"{
  "max_context_file_size_bytes": 1048576,
  "blocked_file_patterns": [
    "*.env",
    "*.pem",
    "*.key",
    "*.pfx",
    "*.p12",
    "id_rsa",
    "id_ed25519"
  ],
  "local_only_paths": [],
  "blocked_cloud_paths": []
}
"#;
        fs::write(&boundaries_path, default_boundaries)
            .map_err(|e| format!("Failed to write default boundaries.json: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub fn open_governance_folder_in_os() -> Result<(), String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() {
        return Err("Governance folder does not exist".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(governance_dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(governance_dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(governance_dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub fn get_model_trust_state() -> Result<ModelTrustConfig, String> {
    let trust_file = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance")
        .join("model_trust.json");

    if !trust_file.exists() {
        return Ok(ModelTrustConfig::default());
    }

    let content = fs::read_to_string(&trust_file)
        .map_err(|e| format!("Failed to read model_trust.json: {}", e))?;

    let config: ModelTrustConfig =
        serde_json::from_str(&content).map_err(|e| format!("Malformed model_trust.json: {}", e))?;

    Ok(config)
}

pub async fn evaluate_trust_policy(
    pool: &sqlx::SqlitePool,
    model_id: &str,
) -> Result<TrustPolicy, String> {
    let source_class: String = sqlx::query_scalar("SELECT source_class FROM models WHERE id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error fetching model: {}", e))?
        .unwrap_or_else(|| "unknown".to_string());

    let config = get_model_trust_state()?;
    let policy = config
        .model_overrides
        .get(model_id)
        .or_else(|| config.source_class_policies.get(&source_class))
        .unwrap_or(&config.default_policy)
        .clone();

    Ok(policy)
}

pub async fn evaluate_action_permission(
    pool: &sqlx::SqlitePool,
    model_id: &str,
    action: AllowedAction,
) -> Result<(), String> {
    let policy = evaluate_trust_policy(pool, model_id).await?;
    if !policy.allowed_actions.contains(&action) {
        return Err(format!(
            "Trust policy violation: action '{:?}' is not permitted for model {}",
            action, model_id
        ));
    }
    Ok(())
}
