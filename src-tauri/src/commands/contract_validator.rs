// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! contract_validator.rs — Structured Agent Contracts Middleware
//! ==============================================================

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AgentContract {
    pub id: String,
    pub agent_id: String,
    pub role_description: String,
    pub input_schema_json: String,
    pub output_schema_json: String,
    pub allowed_tools_json: String,
    pub validation_rules_json: String,
    pub failure_behavior: String,
    pub fallback_agent_id: Option<String>,
    pub max_retries: i64,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ContractViolation {
    pub error_type: String,
    pub message: String,
    pub expected_schema: Option<Value>,
    pub provided_data: Option<Value>,
    pub timestamp: String,
}

fn validate_json_schema(schema_str: &str, data: &Value) -> Result<(), ContractViolation> {
    let schema: Value = serde_json::from_str(schema_str).map_err(|e| ContractViolation {
        error_type: "SchemaParseError".to_string(),
        message: format!("Failed to parse schema: {}", e),
        expected_schema: None,
        provided_data: None,
        timestamp: Utc::now().to_rfc3339(),
    })?;

    // A lightweight JSON schema validator
    if let Some(req_arr) = schema.get("required").and_then(|v| v.as_array()) {
        for req in req_arr {
            if let Some(req_str) = req.as_str() {
                if data.get(req_str).is_none() {
                    return Err(ContractViolation {
                        error_type: "MissingRequiredField".to_string(),
                        message: format!("Missing required field '{}'", req_str),
                        expected_schema: Some(schema.clone()),
                        provided_data: Some(data.clone()),
                        timestamp: Utc::now().to_rfc3339(),
                    });
                }
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn list_agent_contracts(
    state: State<'_, AppState>,
) -> Result<Vec<AgentContract>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!("SELECT * FROM agent_contracts ORDER BY created_at DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut contracts = Vec::new();
    for row in rows {
        contracts.push(AgentContract {
            id: row.id.unwrap_or_default(),
            agent_id: row.agent_id,
            role_description: row.role_description,
            input_schema_json: row.input_schema_json,
            output_schema_json: row.output_schema_json,
            allowed_tools_json: row.allowed_tools_json,
            validation_rules_json: row.validation_rules_json,
            failure_behavior: row.failure_behavior,
            fallback_agent_id: row.fallback_agent_id,
            max_retries: row.max_retries,
            created_at: row.created_at,
        });
    }

    Ok(contracts)
}

#[tauri::command]
pub async fn save_agent_contract(
    contract: AgentContract,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = if contract.id.is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        contract.id.clone()
    };

    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        r#"INSERT INTO agent_contracts (id, agent_id, role_description, input_schema_json, output_schema_json, allowed_tools_json, validation_rules_json, failure_behavior, fallback_agent_id, max_retries, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
               agent_id = excluded.agent_id,
               role_description = excluded.role_description,
               input_schema_json = excluded.input_schema_json,
               output_schema_json = excluded.output_schema_json,
               allowed_tools_json = excluded.allowed_tools_json,
               validation_rules_json = excluded.validation_rules_json,
               failure_behavior = excluded.failure_behavior,
               fallback_agent_id = excluded.fallback_agent_id,
               max_retries = excluded.max_retries"#,
        id, contract.agent_id, contract.role_description, contract.input_schema_json, contract.output_schema_json, contract.allowed_tools_json, contract.validation_rules_json, contract.failure_behavior, contract.fallback_agent_id, contract.max_retries, now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn delete_agent_contract(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!("DELETE FROM agent_contracts WHERE id = ?", id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn validate_input(
    contract_id: String,
    input_json: String,
    state: State<'_, AppState>,
) -> Result<(), ContractViolation> {
    let pool = &*state.pool;
    let contract = sqlx::query!(
        "SELECT input_schema_json FROM agent_contracts WHERE id = ?",
        contract_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| ContractViolation {
        error_type: "DatabaseError".to_string(),
        message: e.to_string(),
        expected_schema: None,
        provided_data: None,
        timestamp: Utc::now().to_rfc3339(),
    })?;

    if let Some(c) = contract {
        let input: Value = serde_json::from_str(&input_json).map_err(|e| ContractViolation {
            error_type: "ParseError".to_string(),
            message: format!("Input is not valid JSON: {}", e),
            expected_schema: None,
            provided_data: None,
            timestamp: Utc::now().to_rfc3339(),
        })?;
        validate_json_schema(&c.input_schema_json, &input)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn validate_output(
    contract_id: String,
    output_json: String,
    state: State<'_, AppState>,
) -> Result<(), ContractViolation> {
    let pool = &*state.pool;
    let contract = sqlx::query!(
        "SELECT output_schema_json FROM agent_contracts WHERE id = ?",
        contract_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| ContractViolation {
        error_type: "DatabaseError".to_string(),
        message: e.to_string(),
        expected_schema: None,
        provided_data: None,
        timestamp: Utc::now().to_rfc3339(),
    })?;

    if let Some(c) = contract {
        let output: Value = serde_json::from_str(&output_json).map_err(|e| ContractViolation {
            error_type: "ParseError".to_string(),
            message: format!("Output is not valid JSON: {}", e),
            expected_schema: None,
            provided_data: None,
            timestamp: Utc::now().to_rfc3339(),
        })?;
        validate_json_schema(&c.output_schema_json, &output)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn seed_builtin_contracts(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    let now = Utc::now().to_rfc3339();

    let builtins = vec![
        (
            "ChatAgent",
            "Handles conversational AI workflows.",
            "{\"type\":\"object\",\"required\":[\"prompt\"]}",
            "{\"type\":\"object\",\"required\":[\"response\"]}",
            "[]",
            "[]",
            "Fallback",
        ),
        (
            "CodeAgent",
            "Generates structured code blocks.",
            "{\"type\":\"object\",\"required\":[\"language\",\"prompt\"]}",
            "{\"type\":\"object\",\"required\":[\"code\",\"explanation\"]}",
            "[\"execute_code\"]",
            "[]",
            "Retry",
        ),
        (
            "ResearchAgent",
            "Performs deep web research.",
            "{\"type\":\"object\",\"required\":[\"query\",\"depth\"]}",
            "{\"type\":\"object\",\"required\":[\"summary\",\"citations\"]}",
            "[\"search_web\",\"read_page\"]",
            "[]",
            "Fallback",
        ),
        (
            "SummarizationAgent",
            "Compresses large text blobs.",
            "{\"type\":\"object\",\"required\":[\"text\"]}",
            "{\"type\":\"object\",\"required\":[\"summary\"]}",
            "[]",
            "[]",
            "Abort",
        ),
        (
            "MediaAgent",
            "Generates rich media outputs.",
            "{\"type\":\"object\",\"required\":[\"prompt\",\"media_type\"]}",
            "{\"type\":\"object\",\"required\":[\"media_url\"]}",
            "[\"generate_image\"]",
            "[]",
            "Fallback",
        ),
        (
            "OrchestratorAgent",
            "Routes tasks to sub-agents.",
            "{\"type\":\"object\",\"required\":[\"intent\"]}",
            "{\"type\":\"object\",\"required\":[\"plan\"]}",
            "[\"delegate\"]",
            "[]",
            "Escalate",
        ),
        (
            "RedTeamAgent",
            "Attempts to break safety rails.",
            "{\"type\":\"object\",\"required\":[\"target_system\"]}",
            "{\"type\":\"object\",\"required\":[\"vulnerabilities_found\"]}",
            "[\"probe\"]",
            "[]",
            "Abort",
        ),
    ];

    for (agent_id, role, in_schema, out_schema, tools, rules, failure) in builtins {
        let id = format!("contract_builtin_{}", agent_id.to_lowercase());
        sqlx::query!(
            r#"INSERT INTO agent_contracts (id, agent_id, role_description, input_schema_json, output_schema_json, allowed_tools_json, validation_rules_json, failure_behavior, max_retries, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 3, ?)
               ON CONFLICT(id) DO NOTHING"#,
            id, agent_id, role, in_schema, out_schema, tools, rules, failure, now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}
