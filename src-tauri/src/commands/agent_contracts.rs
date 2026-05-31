// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_contracts.rs — Structured Agent Contracts
//! ================================================
//! Every agent has a typed I/O schema, allowed tools, validation rules,
//! and explicit failure behavior. Eliminates untyped agent handoffs.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentContract {
    pub id: String,
    pub agent_id: String,
    pub role_description: String,
    pub input_schema: serde_json::Value,
    pub output_schema: serde_json::Value,
    pub allowed_tools: Vec<String>,
    pub validation_rules: Vec<String>,
    pub failure_behavior: String, // Retry / Escalate / Abort / Fallback
    pub fallback_agent_id: Option<String>,
    pub max_retries: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ContractViolation {
    pub agent_id: String,
    pub violation_type: String, // input_schema / output_schema / tool_not_allowed / validation_rule
    pub field: Option<String>,
    pub message: String,
    pub failure_behavior: String,
}

#[tauri::command]
pub async fn get_agent_contract(
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<Option<AgentContract>, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"SELECT id, agent_id, role_description, input_schema_json, output_schema_json,
                  allowed_tools_json, validation_rules_json, failure_behavior, fallback_agent_id,
                  max_retries, created_at
           FROM agent_contracts WHERE agent_id = ?"#,
        agent_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(|r| AgentContract {
        id: r.id.unwrap_or_default(),
        agent_id: r.agent_id,
        role_description: r.role_description,
        input_schema: serde_json::from_str(&r.input_schema_json).unwrap_or_default(),
        output_schema: serde_json::from_str(&r.output_schema_json).unwrap_or_default(),
        allowed_tools: serde_json::from_str(&r.allowed_tools_json).unwrap_or_default(),
        validation_rules: serde_json::from_str(&r.validation_rules_json).unwrap_or_default(),
        failure_behavior: r.failure_behavior,
        fallback_agent_id: r.fallback_agent_id,
        max_retries: r.max_retries,
        created_at: r.created_at,
    }))
}

#[tauri::command]
pub async fn upsert_agent_contract(
    agent_id: String,
    role_description: String,
    input_schema_json: String,
    output_schema_json: String,
    allowed_tools: Vec<String>,
    validation_rules: Vec<String>,
    failure_behavior: String,
    fallback_agent_id: Option<String>,
    max_retries: i64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let tools_json = serde_json::to_string(&allowed_tools).unwrap_or_default();
    let rules_json = serde_json::to_string(&validation_rules).unwrap_or_default();

    sqlx::query!(
        r#"INSERT INTO agent_contracts
               (id, agent_id, role_description, input_schema_json, output_schema_json,
                allowed_tools_json, validation_rules_json, failure_behavior, fallback_agent_id, max_retries)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET
               role_description      = excluded.role_description,
               input_schema_json     = excluded.input_schema_json,
               output_schema_json    = excluded.output_schema_json,
               allowed_tools_json    = excluded.allowed_tools_json,
               validation_rules_json = excluded.validation_rules_json,
               failure_behavior      = excluded.failure_behavior,
               fallback_agent_id     = excluded.fallback_agent_id,
               max_retries           = excluded.max_retries"#,
        id, agent_id, role_description, input_schema_json, output_schema_json,
        tools_json, rules_json, failure_behavior, fallback_agent_id, max_retries
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Validate that an agent's proposed tool use is within its contract.
#[tauri::command]
pub async fn validate_agent_tool_use(
    agent_id: String,
    tool_name: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let contract = get_agent_contract(agent_id.clone(), state).await?;
    match contract {
        None => Ok(true), // No contract = unrestricted
        Some(c) => {
            if c.allowed_tools.is_empty() {
                return Ok(true);
            }
            Ok(c.allowed_tools.contains(&tool_name))
        }
    }
}

/// Record a contract violation for observability.
#[tauri::command]
pub async fn record_contract_violation(
    agent_id: String,
    violation_type: String,
    field: Option<String>,
    message: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let detail = serde_json::to_string(&serde_json::json!({
        "violation_type": violation_type,
        "field": field,
        "message": message
    }))
    .unwrap_or_default();

    sqlx::query!(
        r#"INSERT INTO agent_traces (id, agent_id, action_type, tool_calls, output_quality_score)
           VALUES (?, ?, 'contract_violation', ?, 0.0)"#,
        id,
        agent_id,
        detail
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
