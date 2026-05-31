// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! policy_schema.rs — Phase 8: Governance as Data
//! ================================================
//! Loads structured JSON policy files from ~/.more_ai/governance/*.policy.json,
//! validates them against the policy schema, and caches them in SQLite.
//!
//! Two-class enforcement model (per Phase 8 spec):
//!   Static  — evaluated once at execution start (pre-flight)
//!   Dynamic — evaluated before each step dispatch (per-step boundary)
//!
//! Policy file shape:
//! {
//!   "policy": {
//!     "id": "no_cloud_for_code",
//!     "version": "1.0",
//!     "class": "static",
//!     "description": "Block cloud model access for source code files",
//!     "trigger": { "event": "context_injection", "condition": "file_extension_in",
//!                  "values": [".rs", ".ts"] },
//!     "action": "block",
//!     "message": "Code files cannot be sent to cloud models per your governance policy.",
//!     "applies_to": { "source_class": ["online_api"] }
//!   }
//! }
//!
//! On any parse failure the file is recorded as invalid — it does NOT silently default
//! to ALLOW (unlike boundaries.json which is best-effort). Invalid policy files surface
//! in Settings → Governance with the specific parse error.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::State;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PolicyTrigger {
    pub event: String,
    pub condition: Option<String>,
    pub values: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PolicyAppliesTo {
    #[serde(default)]
    pub source_class: Vec<String>,
    #[serde(default)]
    pub worker_types: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PolicyDefinition {
    pub id: String,
    pub version: Option<String>,
    pub class: String, // "static" | "dynamic"
    pub description: Option<String>,
    pub trigger: PolicyTrigger,
    pub action: String, // "block" | "warn" | "require_approval" | "reroute_to_local"
    pub message: String,
    pub applies_to: Option<PolicyAppliesTo>,
}

#[derive(Deserialize)]
struct PolicyFile {
    policy: PolicyDefinition,
}

#[derive(Serialize, Clone)]
pub struct LoadedPolicy {
    pub policy_id: String,
    pub class: String,
    pub action: String,
    pub message: String,
    pub description: Option<String>,
    pub source_file: String,
    pub is_active: bool,
    pub loaded_at: String,
}

#[derive(Serialize, Clone)]
pub struct PolicyLoadResult {
    pub loaded: Vec<LoadedPolicy>,
    pub errors: Vec<PolicyLoadError>,
}

#[derive(Serialize, Clone)]
pub struct PolicyLoadError {
    pub file: String,
    pub message: String,
}

/// Result of a preflight or dynamic policy evaluation.
#[derive(Serialize, Clone, Debug)]
pub struct PolicyCheckResult {
    pub allowed: bool,
    pub policy_id: Option<String>,
    pub action: Option<String>,
    pub message: Option<String>,
}

impl PolicyCheckResult {
    fn allow() -> Self {
        Self {
            allowed: true,
            policy_id: None,
            action: None,
            message: None,
        }
    }
    fn block(id: &str, action: &str, msg: &str) -> Self {
        Self {
            allowed: false,
            policy_id: Some(id.to_string()),
            action: Some(action.to_string()),
            message: Some(msg.to_string()),
        }
    }
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn governance_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".more_ai")
        .join("governance")
}

fn file_sha256(path: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let content = std::fs::read(path).unwrap_or_default();
    let mut h = Sha256::new();
    h.update(&content);
    hex::encode(h.finalize())
}

fn validate_policy(def: &PolicyDefinition) -> Result<(), String> {
    let valid_classes = ["static", "dynamic"];
    let valid_actions = ["block", "warn", "require_approval", "reroute_to_local"];

    if !valid_classes.contains(&def.class.as_str()) {
        return Err(format!(
            "invalid class '{}'. Must be: static | dynamic",
            def.class
        ));
    }
    if !valid_actions.contains(&def.action.as_str()) {
        return Err(format!(
            "invalid action '{}'. Must be: block | warn | require_approval | reroute_to_local",
            def.action
        ));
    }
    if def.id.is_empty() {
        return Err("policy id must not be empty".to_string());
    }
    if def.message.is_empty() {
        return Err("policy message must not be empty".to_string());
    }
    Ok(())
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Scan the governance folder for *.policy.json files, validate each, and
/// cache them in governance_policies. Returns load results for the UI.
#[tauri::command]
pub async fn load_governance_policies(
    state: State<'_, AppState>,
) -> Result<PolicyLoadResult, String> {
    let pool = &*state.pool;
    let dir = governance_dir();

    if !dir.exists() {
        return Ok(PolicyLoadResult {
            loaded: vec![],
            errors: vec![],
        });
    }

    let entries =
        std::fs::read_dir(&dir).map_err(|e| format!("Cannot read governance dir: {e}"))?;

    let mut loaded = vec![];
    let mut errors = vec![];
    let now = chrono::Utc::now().to_rfc3339();

    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let fname = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        if !fname.ends_with(".policy.json") {
            continue;
        }

        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(e) => {
                errors.push(PolicyLoadError {
                    file: fname,
                    message: e.to_string(),
                });
                continue;
            }
        };

        let pf: PolicyFile = match serde_json::from_str(&content) {
            Ok(p) => p,
            Err(e) => {
                errors.push(PolicyLoadError {
                    file: fname,
                    message: format!("JSON parse: {e}"),
                });
                continue;
            }
        };

        if let Err(e) = validate_policy(&pf.policy) {
            errors.push(PolicyLoadError {
                file: fname.clone(),
                message: e,
            });
            continue;
        }

        let def = &pf.policy;
        let hash = file_sha256(&path);
        let trigger_json = serde_json::to_string(&def.trigger).unwrap_or_default();
        let applies_json = def
            .applies_to
            .as_ref()
            .and_then(|a| serde_json::to_string(a).ok());
        let path_str = path.to_string_lossy().to_string();

        // Upsert into cache
        sqlx::query(
            "INSERT INTO governance_policies
             (policy_id, version, class, trigger_json, action, message, applies_to_json,
              description, source_file, file_hash, loaded_at, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
             ON CONFLICT(policy_id) DO UPDATE SET
               version=excluded.version, class=excluded.class,
               trigger_json=excluded.trigger_json, action=excluded.action,
               message=excluded.message, applies_to_json=excluded.applies_to_json,
               description=excluded.description, source_file=excluded.source_file,
               file_hash=excluded.file_hash, loaded_at=excluded.loaded_at",
        )
        .bind(&def.id)
        .bind(def.version.as_deref().unwrap_or("1.0"))
        .bind(&def.class)
        .bind(&trigger_json)
        .bind(&def.action)
        .bind(&def.message)
        .bind(&applies_json)
        .bind(&def.description)
        .bind(&path_str)
        .bind(&hash)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error caching policy: {e}"))?;

        loaded.push(LoadedPolicy {
            policy_id: def.id.clone(),
            class: def.class.clone(),
            action: def.action.clone(),
            message: def.message.clone(),
            description: def.description.clone(),
            source_file: fname,
            is_active: true,
            loaded_at: now.clone(),
        });
    }

    Ok(PolicyLoadResult { loaded, errors })
}

/// List all currently active policies from the cache.
#[tauri::command]
pub async fn list_active_policies(
    state: State<'_, AppState>,
    class: Option<String>,
) -> Result<Vec<LoadedPolicy>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let rows = match &class {
        Some(c) => sqlx::query(
            "SELECT policy_id, class, action, message, description, source_file, is_active, loaded_at
             FROM governance_policies WHERE is_active=1 AND class=? ORDER BY loaded_at"
        ).bind(c).fetch_all(pool).await,
        None => sqlx::query(
            "SELECT policy_id, class, action, message, description, source_file, is_active, loaded_at
             FROM governance_policies WHERE is_active=1 ORDER BY class, loaded_at"
        ).fetch_all(pool).await,
    }
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| LoadedPolicy {
            policy_id: r.try_get("policy_id").unwrap_or_default(),
            class: r.try_get("class").unwrap_or_default(),
            action: r.try_get("action").unwrap_or_default(),
            message: r.try_get("message").unwrap_or_default(),
            description: r.try_get("description").ok().flatten(),
            source_file: r.try_get("source_file").unwrap_or_default(),
            is_active: r.try_get::<i64, _>("is_active").unwrap_or(0) != 0,
            loaded_at: r.try_get("loaded_at").unwrap_or_default(),
        })
        .collect())
}

/// Run all static policies against a skill/workflow before execution begins.
/// `context` is a JSON object describing the execution context:
///   { "source_class": "online_api", "worker_types": [...], "has_network": bool, ... }
#[tauri::command]
pub async fn apply_static_preflight(
    state: State<'_, AppState>,
    context_json: String,
) -> Result<PolicyCheckResult, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let context: serde_json::Value =
        serde_json::from_str(&context_json).map_err(|e| format!("Invalid context JSON: {e}"))?;

    let rows = sqlx::query(
        "SELECT policy_id, action, message, trigger_json, applies_to_json
         FROM governance_policies WHERE is_active=1 AND class='static'",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    for row in &rows {
        let policy_id: String = row.try_get("policy_id").unwrap_or_default();
        let action: String = row.try_get("action").unwrap_or_default();
        let message: String = row.try_get("message").unwrap_or_default();
        let trigger_str: String = row.try_get("trigger_json").unwrap_or_default();
        let applies_str: Option<String> = row.try_get("applies_to_json").ok().flatten();

        let trigger: PolicyTrigger = match serde_json::from_str(&trigger_str) {
            Ok(t) => t,
            Err(_) => continue,
        };

        // Check applies_to scope — if policy specifies source_class, only fire if it matches
        if let Some(ref astr) = applies_str {
            if let Ok(applies) = serde_json::from_str::<PolicyAppliesTo>(astr) {
                if !applies.source_class.is_empty() {
                    let ctx_class = context["source_class"].as_str().unwrap_or("");
                    if !applies.source_class.iter().any(|c| c == ctx_class) {
                        continue; // policy doesn't apply to this source class
                    }
                }
            }
        }

        // Evaluate trigger condition
        let triggered = match trigger.event.as_str() {
            "source_class_restriction" => {
                let ctx_class = context["source_class"].as_str().unwrap_or("");
                trigger
                    .values
                    .as_ref()
                    .map(|vs| vs.iter().any(|v| v == ctx_class))
                    .unwrap_or(false)
            }
            "budget_cap" => {
                let estimated = context["estimated_cost_cents"].as_i64().unwrap_or(0);
                let cap = trigger
                    .values
                    .as_ref()
                    .and_then(|vs| vs.first())
                    .and_then(|v| v.parse::<i64>().ok())
                    .unwrap_or(i64::MAX);
                estimated > cap
            }
            "network_permission" => {
                context["has_network"].as_bool().unwrap_or(false)
                    && !context["network_declared"].as_bool().unwrap_or(false)
            }
            _ => false, // unknown trigger events don't fire by default
        };

        if triggered && action == "block" {
            return Ok(PolicyCheckResult::block(&policy_id, &action, &message));
        }
    }

    Ok(PolicyCheckResult::allow())
}

/// Run all dynamic policies at step dispatch time.
/// `step_context` includes the step's inputs, execution_context, worker, file extensions, etc.
#[tauri::command]
pub async fn apply_dynamic_check(
    state: State<'_, AppState>,
    step_context_json: String,
) -> Result<PolicyCheckResult, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let ctx: serde_json::Value = serde_json::from_str(&step_context_json)
        .map_err(|e| format!("Invalid step context JSON: {e}"))?;

    let rows = sqlx::query(
        "SELECT policy_id, action, message, trigger_json
         FROM governance_policies WHERE is_active=1 AND class='dynamic'",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    for row in &rows {
        let policy_id: String = row.try_get("policy_id").unwrap_or_default();
        let action: String = row.try_get("action").unwrap_or_default();
        let message: String = row.try_get("message").unwrap_or_default();
        let trigger_str: String = row.try_get("trigger_json").unwrap_or_default();

        let trigger: PolicyTrigger = match serde_json::from_str(&trigger_str) {
            Ok(t) => t,
            Err(_) => continue,
        };

        let triggered = match trigger.event.as_str() {
            "context_injection" => {
                // Check if any injected file extension is in the trigger values
                if let Some(cond) = &trigger.condition {
                    if cond == "file_extension_in" {
                        let ext = ctx["file_extension"].as_str().unwrap_or("");
                        let source_class = ctx["source_class"].as_str().unwrap_or("");
                        let values = trigger.values.as_deref().unwrap_or(&[]);
                        !ext.is_empty()
                            && source_class.contains("cloud")
                            && values.iter().any(|v| v == ext)
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            "secret_detection" => {
                let content = ctx["content"].as_str().unwrap_or("");
                // Heuristic: common secret patterns
                let patterns = ["sk-", "AKIA", "ghp_", "Bearer ", "-----BEGIN ", "api_key="];
                patterns.iter().any(|p| content.contains(p))
            }
            "sanitization_verification" => {
                // Block generate_* that receives external data without a prior sanitize step
                let action_str = ctx["action"].as_str().unwrap_or("");
                let sanitized = ctx["prior_sanitize_ran"].as_bool().unwrap_or(true);
                let has_external = ctx["has_external_input"].as_bool().unwrap_or(false);
                action_str.starts_with("generate_") && has_external && !sanitized
            }
            _ => false,
        };

        if triggered && action == "block" {
            return Ok(PolicyCheckResult::block(&policy_id, &action, &message));
        }
    }

    Ok(PolicyCheckResult::allow())
}

/// Toggle a policy's active state without deleting it from the cache.
#[tauri::command]
pub async fn set_policy_active(
    state: State<'_, AppState>,
    policy_id: String,
    active: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE governance_policies SET is_active=? WHERE policy_id=?")
        .bind(if active { 1i64 } else { 0i64 })
        .bind(&policy_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}
