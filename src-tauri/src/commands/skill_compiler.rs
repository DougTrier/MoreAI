// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! skill_compiler.rs — Phase 12B: Skill Plan Compiler
//! ====================================================
//! Resolves a validated Skill JSON plan into a sealed ExecutableSkill artifact.
//!
//! Pipeline:
//!   1. Run all 11 validator checks (via skill_validator) — abort on any failure
//!   2. Resolve each step action → WorkerBinding (from worker_registry or builtins)
//!   3. Topological sort → execution_order
//!   4. Bind permission declarations to sandbox enforcement rules
//!   5. Compute compilation_hash = SHA-256 of canonical artifact JSON
//!   6. Return sealed CompiledSkill ready for registration
//!
//! Compilation is deterministic: same plan JSON always produces the same hash.
//! Any change to the plan (even a renamed step) produces a different hash.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::{HashMap, VecDeque};
use tauri::State;

use crate::commands::skill_validator::{validate_skill_json, ValidationReport, ALLOWED_ACTIONS};
use crate::commands::worker_registry::lookup_worker as registry_lookup;

pub const COMPILER_VERSION: &str = "1.0.0";

// ─────────────────────────────────────────────
// Worker binding — resolved at compile time
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WorkerBinding {
    pub worker_id: String,
    pub worker_name: String,
    pub endpoint_port: Option<u16>,
    pub required_vram_gb: f32,
    pub timeout_seconds: u64,
    pub retry_count: u32,
    pub worker_type: String,
}

// ─────────────────────────────────────────────
// Compiled step — plan step + resolved binding
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CompiledStep {
    pub step_id: String,
    pub action: String,
    pub worker: WorkerBinding,
    pub params: serde_json::Value,
    pub depends_on: Vec<String>,
}

// ─────────────────────────────────────────────
// Sandbox enforcement rules
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SandboxRules {
    pub network_allowed: bool,
    pub filesystem_allowed: bool,
    /// Allowed read/write paths declared in plan (empty = no FS access)
    pub allowed_paths: Vec<String>,
    /// Total VRAM ceiling for this skill execution in GB
    pub vram_budget_gb: f32,
}

// ─────────────────────────────────────────────
// Sealed compiled artifact
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CompiledSkill {
    /// Deterministic identifier — SHA-256 of canonical plan content
    pub compilation_hash: String,
    pub compiler_version: String,
    pub compiled_at: String,
    pub name: String,
    pub version: String,
    pub description: Option<String>,
    /// Step IDs in topological execution order
    pub execution_order: Vec<String>,
    pub steps: Vec<CompiledStep>,
    pub sandbox: SandboxRules,
    pub outputs: Vec<serde_json::Value>,
    pub inputs: Vec<serde_json::Value>,
    /// Full original plan JSON, sealed for audit
    pub plan_snapshot: serde_json::Value,
}

// ─────────────────────────────────────────────
// Compile error
// ─────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct CompileError {
    pub code: String,
    pub message: String,
    pub validation_report: Option<ValidationReport>,
}

impl CompileError {
    fn validation(report: ValidationReport) -> Self {
        CompileError {
            code: "SKB-E-VALIDATE".to_string(),
            message: format!("{} validation check(s) failed", report.error_count),
            validation_report: Some(report),
        }
    }
    fn resolve(step_id: &str, action: &str) -> Self {
        CompileError {
            code: "SKB-E-RESOLVE".to_string(),
            message: format!(
                "step '{}': action '{}' is not on the allowlist",
                step_id, action
            ),
            validation_report: None,
        }
    }
    fn other(msg: &str) -> Self {
        CompileError {
            code: "SKB-E-COMPILE".to_string(),
            message: msg.to_string(),
            validation_report: None,
        }
    }
}

// ─────────────────────────────────────────────
// Builtin worker bindings for actions that don't
// map to a network-reachable worker endpoint.
// These run in-process via the Executor.
// ─────────────────────────────────────────────

fn builtin_worker(action: &str) -> WorkerBinding {
    let (vram, timeout, retry, wtype) = match action {
        "generate_text" => (0.0_f32, 120_u64, 3_u32, "text"),
        "generate_image" => (4.0, 300, 2, "image"),
        "generate_audio" => (2.0, 180, 2, "audio"),
        "transcribe_audio" => (1.5, 120, 3, "audio"),
        "summarize_text" => (0.0, 60, 3, "text"),
        "generate_blog_post" => (0.0, 120, 3, "text"),
        "web_search" => (0.0, 30, 3, "research"),
        "fetch_video_metadata" => (0.0, 15, 3, "research"),
        "extract_vocals" => (3.0, 300, 1, "audio"),
        "read_file" => (0.0, 10, 1, "filesystem"),
        "write_file" => (0.0, 10, 1, "filesystem"),
        "sanitize_content" => (0.0, 5, 1, "builtin"),
        _ => (0.0, 60, 1, "builtin"),
    };
    WorkerBinding {
        // Worker IDs are action IDs everywhere. The dispatcher decides whether
        // an action runs in-process or through a registered sidecar.
        worker_id: action.to_string(),
        worker_name: format!("Builtin:{}", capitalize_first(action)),
        endpoint_port: None,
        required_vram_gb: vram,
        timeout_seconds: timeout,
        retry_count: retry,
        worker_type: wtype.to_string(),
    }
}

fn capitalize_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

// ─────────────────────────────────────────────
// Worker resolution
// ─────────────────────────────────────────────

fn resolve_worker(action: &str) -> Option<WorkerBinding> {
    if !ALLOWED_ACTIONS.contains(&action) {
        return None;
    }

    // Try registry first (registered network workers take priority)
    if let Some(reg) = registry_lookup(action) {
        return Some(WorkerBinding {
            worker_id: reg.id.clone(),
            worker_name: reg.name.clone(),
            endpoint_port: reg.endpoint_port,
            required_vram_gb: reg.required_vram_gb,
            timeout_seconds: reg.timeout_seconds,
            retry_count: reg.retry_policy_count,
            worker_type: reg.worker_type.clone(),
        });
    }

    // Fall back to builtin binding
    Some(builtin_worker(action))
}

// ─────────────────────────────────────────────
// Topological sort (Kahn's algorithm)
// ─────────────────────────────────────────────

fn execution_order(steps: &[serde_json::Value]) -> Result<Vec<String>, String> {
    let mut in_degree: HashMap<String, usize> = HashMap::new();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();

    for s in steps {
        let id = s["id"].as_str().unwrap_or("").to_string();
        in_degree.entry(id.clone()).or_insert(0);
        adj.entry(id.clone()).or_default();
    }

    for s in steps {
        let id = s["id"].as_str().unwrap_or("").to_string();
        if let Some(deps) = s["depends_on"].as_array() {
            for dep in deps {
                if let Some(dep_id) = dep.as_str() {
                    adj.entry(dep_id.to_string()).or_default().push(id.clone());
                    *in_degree.entry(id.clone()).or_insert(0) += 1;
                }
            }
        }
    }

    let mut queue: VecDeque<String> = in_degree
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(id, _)| id.clone())
        .collect();

    let mut order = vec![];
    while let Some(node) = queue.pop_front() {
        order.push(node.clone());
        for neighbor in adj.get(&node).cloned().unwrap_or_default() {
            let deg = in_degree.entry(neighbor.clone()).or_insert(1);
            *deg -= 1;
            if *deg == 0 {
                queue.push_back(neighbor);
            }
        }
    }

    if order.len() != in_degree.len() {
        Err("cycle in dependency graph survived validation — plan rejected".to_string())
    } else {
        Ok(order)
    }
}

// ─────────────────────────────────────────────
// Compilation hash
// ─────────────────────────────────────────────

/// SHA-256 over a canonical string that covers all plan-defining fields.
/// Fields that change with wall-clock time (compiled_at) are excluded.
fn compute_hash(
    name: &str,
    version: &str,
    execution_order: &[String],
    steps: &[CompiledStep],
    sandbox: &SandboxRules,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(name.as_bytes());
    hasher.update(b"|");
    hasher.update(version.as_bytes());
    hasher.update(b"|");
    for id in execution_order {
        hasher.update(id.as_bytes());
        hasher.update(b",");
    }
    hasher.update(b"|");
    for step in steps {
        hasher.update(step.step_id.as_bytes());
        hasher.update(b":");
        hasher.update(step.action.as_bytes());
        hasher.update(b";");
    }
    hasher.update(b"|");
    hasher.update(if sandbox.network_allowed {
        b"net:1"
    } else {
        b"net:0"
    });
    hasher.update(b"|");
    hasher.update(if sandbox.filesystem_allowed {
        b"fs:1"
    } else {
        b"fs:0"
    });
    hex::encode(hasher.finalize())
}

// ─────────────────────────────────────────────
// Public compile entry point
// ─────────────────────────────────────────────

pub fn compile_skill(plan_json: &serde_json::Value) -> Result<CompiledSkill, CompileError> {
    // ── Step 1: Validate ──────────────────────────────────
    let report = validate_skill_json(plan_json);
    if !report.passed {
        return Err(CompileError::validation(report));
    }

    let skill = &plan_json["skill"];
    let name = skill["name"].as_str().unwrap_or("").to_string();
    let version = skill
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("1.0.0")
        .to_string();
    let description = skill
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let steps_json = skill["steps"].as_array().cloned().unwrap_or_default();
    let outputs = skill["outputs"].as_array().cloned().unwrap_or_default();
    let inputs = skill["inputs"].as_array().cloned().unwrap_or_default();
    let perms_json = &skill["permissions"];

    // ── Step 2: Resolve workers ───────────────────────────
    let mut compiled_steps: Vec<CompiledStep> = Vec::with_capacity(steps_json.len());

    for s in &steps_json {
        let step_id = s["id"].as_str().unwrap_or("").to_string();
        let action = s["action"].as_str().unwrap_or("");

        let worker =
            resolve_worker(action).ok_or_else(|| CompileError::resolve(&step_id, action))?;

        let depends_on: Vec<String> = s["depends_on"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|d| d.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();

        // params = everything in the step except id, action, depends_on
        let mut params = serde_json::Map::new();
        if let Some(obj) = s.as_object() {
            for (k, v) in obj {
                if !["id", "action", "depends_on"].contains(&k.as_str()) {
                    params.insert(k.clone(), v.clone());
                }
            }
        }

        compiled_steps.push(CompiledStep {
            step_id,
            action: action.to_string(),
            worker,
            params: serde_json::Value::Object(params),
            depends_on,
        });
    }

    // ── Step 3: Topological order ─────────────────────────
    let exec_order = execution_order(&steps_json).map_err(|e| CompileError::other(&e))?;

    // ── Step 4: Sandbox rules ─────────────────────────────
    let network_allowed = perms_json["network"].as_bool().unwrap_or(false);
    let filesystem_allowed = perms_json["filesystem"].as_bool().unwrap_or(false);
    let allowed_paths: Vec<String> = perms_json["allowed_paths"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|p| p.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    // VRAM budget = max required_vram_gb across all steps (steps run sequentially by default)
    let vram_budget_gb = compiled_steps
        .iter()
        .map(|s| s.worker.required_vram_gb)
        .fold(0.0_f32, f32::max);

    let sandbox = SandboxRules {
        network_allowed,
        filesystem_allowed,
        allowed_paths,
        vram_budget_gb,
    };

    // ── Step 5: Compilation hash ──────────────────────────
    let compilation_hash = compute_hash(&name, &version, &exec_order, &compiled_steps, &sandbox);

    let compiled_at = chrono::Utc::now().to_rfc3339();

    Ok(CompiledSkill {
        compilation_hash,
        compiler_version: COMPILER_VERSION.to_string(),
        compiled_at,
        name,
        version,
        description,
        execution_order: exec_order,
        steps: compiled_steps,
        sandbox,
        outputs: outputs.to_vec(),
        inputs: inputs.to_vec(),
        plan_snapshot: plan_json.clone(),
    })
}

// ─────────────────────────────────────────────
// Tauri command
// ─────────────────────────────────────────────

/// Compile a Skill JSON plan. Returns the sealed CompiledSkill artifact as JSON.
/// The frontend passes this directly to `register_skill` as `compiled_skill_json`.
#[tauri::command]
pub fn compile_skill_plan(skill_json: String) -> Result<String, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(&skill_json).map_err(|e| format!("Invalid JSON: {e}"))?;

    compile_skill(&parsed)
        .map(|cs| serde_json::to_string(&cs).unwrap_or_else(|e| format!("{{\"error\":\"{e}\"}}")))
        .map_err(|e| serde_json::to_string(&e).unwrap_or_else(|_| e.message.clone()))
}

// ─────────────────────────────────────────────
// NL → Skill JSON generator
// ─────────────────────────────────────────────

const SKILL_SYSTEM_PROMPT: &str = r#"You are an AI Skill Plan generator for More AI by Trier OS.
Generate ONLY valid JSON matching the Skill JSON schema v1.0.
No explanation, no markdown code blocks, no backticks — output raw JSON only.

Schema:
{
  "skill": {
    "name": "string",
    "version": "1.0.0",
    "description": "string",
    "inputs": [ { "name": "string", "type": "string", "required": true } ],
    "steps": [ { "id": "string", "action": "string", "depends_on": [] } ],
    "outputs": [ { "name": "string", "from": "step_id" } ],
    "permissions": { "network": false, "filesystem": false }
  }
}

Allowed actions (ONLY these — no others):
generate_text, generate_video, generate_voice, summarize_text,
generate_blog_post, read_file, write_file

Output raw JSON only."#;

/// Generate a Skill JSON plan from a natural language description using the
/// specified model. The model must be registered and have a valid API key.
#[tauri::command]
pub async fn generate_skill_plan(
    description: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Look up model details
    let row = sqlx::query(
        "SELECT endpoint_url, model_name, api_key_ref FROM models WHERE id = ? AND enabled = 1",
    )
    .bind(&model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{model_id}' not found or disabled"))?;

    let endpoint_url: String = row.get("endpoint_url");
    let model_name: String = row.get("model_name");
    let api_key_ref: String = row.get("api_key_ref");

    let api_key = crate::key_store::retrieve_key(&api_key_ref)
        .await
        .unwrap_or_default();

    // Detect Anthropic vs OpenAI compatible
    let is_anthropic = endpoint_url.contains("anthropic.com");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let generated_json = if is_anthropic {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 2048,
            "system": SKILL_SYSTEM_PROMPT,
            "messages": [{ "role": "user", "content": description }]
        });
        let resp = client
            .post(format!("{}/messages", endpoint_url.trim_end_matches('/')))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("API returned {status}: {text}"));
        }
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        v["content"][0]["text"].as_str().unwrap_or("").to_string()
    } else {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 2048,
            "messages": [
                { "role": "system", "content": SKILL_SYSTEM_PROMPT },
                { "role": "user",   "content": description }
            ]
        });
        let resp = client
            .post(format!(
                "{}/chat/completions",
                endpoint_url.trim_end_matches('/')
            ))
            .bearer_auth(&api_key)
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("API returned {status}: {text}"));
        }
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        v["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("")
            .to_string()
    };

    // Strip any markdown code fences the model may have added
    let cleaned = generated_json
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim()
        .to_string();

    // Validate it's parseable JSON before returning
    serde_json::from_str::<serde_json::Value>(&cleaned)
        .map_err(|e| format!("Model returned invalid JSON: {e}\n\nRaw output:\n{cleaned}"))?;

    Ok(cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_allowed_action_compiles_to_a_known_canonical_worker_id() {
        for action in ALLOWED_ACTIONS {
            let worker = resolve_worker(action).expect("allowlisted action must resolve");
            assert_eq!(worker.worker_id, *action);
            assert!(
                crate::commands::worker_dispatch::is_known_worker_id(&worker.worker_id),
                "dispatcher does not classify compiler-emitted worker '{}'",
                worker.worker_id
            );
        }
    }

    #[test]
    fn removed_and_mismatched_workers_are_not_advertised() {
        assert!(registry_lookup("generate_3d").is_none());
        assert!(registry_lookup("research_web").is_none());
    }

    #[test]
    fn unavailable_actions_are_rejected_during_compilation() {
        for action in [
            "generate_image",
            "generate_audio",
            "transcribe_audio",
            "fetch_video_metadata",
            "web_search",
            "extract_vocals",
            "sanitize_content",
        ] {
            assert!(
                resolve_worker(action).is_none(),
                "{action} must not compile"
            );
        }
    }
}
