// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! session_skills.rs — Task 7: "Turn Into Skill" Converter
//! =========================================================
//! After any successful session, extracts the prompt template, model
//! selection, and parameters and creates a reusable Skill Builder entry.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
pub struct SkillFromSession {
    pub skill_id: String,
    pub name: String,
    pub prompt_template: String,
    pub preferred_model_id: String,
}

/// Converts a session prompt to a reusable template by replacing long
/// specific values with `{{input}}` placeholder slots.
fn templatize_prompt(prompt: &str) -> String {
    // If the prompt is under 200 chars, use it verbatim with a trailing slot
    if prompt.len() < 200 {
        return format!("{}\n\n{{{{input}}}}", prompt.trim());
    }
    // Otherwise: take the first sentence/line as the instruction, replace the rest
    let first_break = prompt.find('\n').unwrap_or_else(|| prompt.len().min(150));
    let instruction = &prompt[..first_break];
    format!("{}\n\n{{{{input}}}}", instruction.trim())
}

/// Creates a minimal valid Skill Builder plan JSON from session data.
fn build_skill_plan(
    skill_id: &str,
    name: &str,
    prompt_template: &str,
    model_id: &str,
    session_prompt_sample: &str,
) -> serde_json::Value {
    serde_json::json!({
        "skill_id": skill_id,
        "name": name,
        "version": "1.0.0",
        "description": format!("Auto-generated skill from session. Prompt: {}", &session_prompt_sample[..session_prompt_sample.len().min(80)]),
        "inputs": [
            { "name": "input", "type": "string", "description": "The main input content" }
        ],
        "outputs": [
            { "name": "result", "type": "string" }
        ],
        "steps": [
            {
                "step_id": "step_1",
                "action": "call_model",
                "params": {
                    "model_id": model_id,
                    "prompt_template": prompt_template,
                    "temperature": 0.7
                },
                "depends_on": []
            }
        ],
        "permissions": { "network": false, "filesystem": false },
        "test_cases": [
            {
                "input": { "input": session_prompt_sample },
                "expected_output_contains": [],
                "label": "Original session input"
            }
        ],
        "validation_status": "pending"
    })
}

/// Converts a completed session into a Skill Builder entry.
/// Returns the new skill_id.
#[tauri::command]
pub async fn convert_session_to_skill(
    session_id: String,
    skill_name: String,
    state: State<'_, AppState>,
) -> Result<SkillFromSession, String> {
    let pool = &*state.pool;

    let session = sqlx::query!(
        "SELECT prompt, selected_models FROM sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Session {} not found", session_id))?;

    // Pick the first model from selected_models as preferred
    let preferred_model_id: String = serde_json::from_str::<Vec<String>>(&session.selected_models)
        .ok()
        .and_then(|v| v.into_iter().next())
        .unwrap_or_else(|| "local".to_string());

    let prompt_template = templatize_prompt(&session.prompt);
    let skill_id = Uuid::new_v4().to_string();
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    let plan = build_skill_plan(
        &skill_id,
        &skill_name,
        &prompt_template,
        &preferred_model_id,
        &session.prompt,
    );
    let plan_json = serde_json::to_string(&plan).unwrap();

    // Compute compilation hash
    let mut hasher = Sha256::new();
    hasher.update(plan_json.as_bytes());
    let compilation_hash = hex::encode(hasher.finalize());

    let skill_desc = format!("Auto-generated from session {}", &session_id[..8]);
    sqlx::query!(
        r#"INSERT OR IGNORE INTO skill_registry
           (skill_id, name, description, version, status, compiled_skill_json,
            compilation_hash, policy_snapshot_id, worker_registry_version, created_at)
           VALUES (?, ?, ?, '1.0.0', 'registered', ?, ?, 'auto', 'auto', ?)"#,
        skill_id,
        skill_name,
        skill_desc,
        plan_json,
        compilation_hash,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(SkillFromSession {
        skill_id,
        name: skill_name,
        prompt_template,
        preferred_model_id,
    })
}

/// Gets a list of recently created session-derived skills.
#[tauri::command]
pub async fn list_session_derived_skills(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"SELECT skill_id, name, description, created_at
           FROM skill_registry
           WHERE policy_snapshot_id = 'auto'
           ORDER BY created_at DESC LIMIT 50"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "skill_id": r.skill_id,
                "name": r.name,
                "description": r.description,
                "created_at": r.created_at
            })
        })
        .collect())
}
