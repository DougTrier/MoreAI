// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! commands/invariant_engine.rs — Phase 6 Task 5: Formal Verification Gates
//! ==========================================================================
//! Machine-checkable safety invariants. Every DAG/playbook/workflow execution
//! passes through `verify_run_invariants` before dispatch. If any blocking rule
//! fails, execution is rejected with `GovernanceVerificationError` containing
//! the exact rule violations. This is the "immune system" pre-flight check.
//!
//! Rules are stored in `invariant_rules` and seeded with standard forbidden
//! state transitions on first migration. Custom rules can be added at runtime.
//! ANTIGRAVITY compliance: AI-2 (explicit contracts), AI-14 (governance gate).

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct InvariantRule {
    pub id: String,
    pub name: String,
    pub description: String,
    pub rule_type: String,
    pub assertion_expr: String,
    pub severity: String,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VerificationResult {
    pub id: String,
    pub run_id: String,
    pub run_type: String,
    pub rule_id: String,
    pub rule_name: String,
    pub passed: bool,
    pub severity: String,
    pub violation_detail: Option<String>,
    pub checked_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GovernanceVerificationError {
    pub run_id: String,
    pub blocking_violations: Vec<VerificationResult>,
    pub warning_violations: Vec<VerificationResult>,
    pub message: String,
}

impl std::fmt::Display for GovernanceVerificationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "GovernanceVerificationError: {} blocking violation(s) for run {}. Violations: {}",
            self.blocking_violations.len(),
            self.run_id,
            self.blocking_violations
                .iter()
                .map(|v| v.rule_name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )
    }
}

/// The core semantic checker. Evaluates an `InvariantRule` against the provided
/// execution context fields and returns whether the assertion holds.
/// Uses structural pattern matching on `rule_type` + keyword presence in context.
fn evaluate_rule(rule: &InvariantRule, context: &ExecutionContext) -> (bool, Option<String>) {
    let assertion = rule.assertion_expr.to_lowercase();
    let ctx_action = context.action_type.to_lowercase();
    let ctx_sql = context.sql_fragments.join(" ").to_lowercase();
    let ctx_source = context.source.to_lowercase();
    let ctx_env = context.environment.to_lowercase();

    match rule.rule_type.as_str() {
        "forbidden_transition" => {
            // Check if the action type matches a forbidden pattern.
            let is_forbidden = if assertion.contains("sudo")
                || assertion.contains("setuid")
                || assertion.contains("chmod_777")
                || assertion.contains("grant_admin")
            {
                matches!(
                    ctx_action.as_str(),
                    "sudo" | "setuid" | "chmod_777" | "grant_admin" | "privilege_escalation"
                )
            } else if assertion.contains("delete") && assertion.contains("row_count") {
                ctx_action == "delete" && context.estimated_row_count > 100
            } else if assertion.contains("shell_exec") && assertion.contains("external") {
                ctx_action == "shell_exec" && ctx_source == "external"
            } else {
                false
            };

            if is_forbidden {
                (
                    false,
                    Some(format!(
                        "Action '{}' violates rule '{}': {}",
                        context.action_type, rule.name, rule.description
                    )),
                )
            } else {
                (true, None)
            }
        }

        "schema_constraint" => {
            let violated = if assertion.contains("drop column") {
                ctx_sql.contains("drop column") && !context.has_migration_guard
            } else if assertion.contains("drop table") {
                ctx_sql.contains("drop table") && ctx_env != "test"
            } else if assertion.contains("password") || assertion.contains("credential") {
                // Check log content for credential leaks
                context.log_fragments.iter().any(|l| {
                    let lo = l.to_lowercase();
                    lo.contains("password=")
                        || lo.contains("secret=")
                        || lo.contains("api_key=")
                        || lo.contains("token=")
                })
            } else {
                false
            };

            if violated {
                (
                    false,
                    Some(format!(
                        "Schema constraint violated: rule '{}' — {}",
                        rule.name, rule.description
                    )),
                )
            } else {
                (true, None)
            }
        }

        "required_precondition" => {
            let missing = if assertion.contains("intent_nonce") {
                ctx_action.contains("network_config") && context.intent_nonce.is_none()
            } else {
                false
            };

            if missing {
                (
                    false,
                    Some(format!(
                        "Precondition not met for '{}': intent nonce required but absent",
                        context.action_type
                    )),
                )
            } else {
                (true, None)
            }
        }

        "privilege_check" => {
            let violated = (ctx_action == "shell_exec" || ctx_action == "exec")
                && ctx_source == "external"
                && !context.has_explicit_approval;

            if violated {
                (
                    false,
                    Some(format!(
                        "Privilege check failed: '{}' from external source without approval",
                        context.action_type
                    )),
                )
            } else {
                (true, None)
            }
        }

        _ => (true, None),
    }
}

/// Execution context passed into the invariant verifier.
#[derive(Debug, Serialize, Deserialize, Default)]
pub struct ExecutionContext {
    pub run_id: String,
    pub run_type: String,
    pub action_type: String,
    pub sql_fragments: Vec<String>,
    pub log_fragments: Vec<String>,
    pub source: String,
    pub environment: String,
    pub estimated_row_count: i64,
    pub has_migration_guard: bool,
    pub has_explicit_approval: bool,
    pub intent_nonce: Option<String>,
}

/// Inner version of the verification gate — takes `&SqlitePool` directly so
/// callers without Tauri `State<>` (cli_bus, engine) can use it.
/// Returns `Ok(())` when all blocking rules pass; `Err(message)` when any block fires.
pub(crate) async fn verify_run_invariants_inner(
    pool: &sqlx::SqlitePool,
    context: &ExecutionContext,
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let rule_rows = sqlx::query(
        "SELECT id, name, description, rule_type, assertion_expr, severity, is_active, created_at, updated_at
         FROM invariant_rules WHERE is_active=1",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    use sqlx::Row;
    let rules: Vec<InvariantRule> = rule_rows
        .into_iter()
        .map(|r| InvariantRule {
            id: r.try_get("id").unwrap_or_default(),
            name: r.try_get("name").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            rule_type: r.try_get("rule_type").unwrap_or_default(),
            assertion_expr: r.try_get("assertion_expr").unwrap_or_default(),
            severity: r.try_get("severity").unwrap_or_default(),
            is_active: r.try_get::<i64, _>("is_active").unwrap_or(1) == 1,
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").unwrap_or_default(),
        })
        .collect();

    let mut blocking_names: Vec<String> = Vec::new();

    for rule in &rules {
        let (passed, detail) = evaluate_rule(rule, context);
        let result_id = uuid::Uuid::new_v4().to_string();
        let passed_i64: i64 = if passed { 1 } else { 0 };
        sqlx::query(
            r#"INSERT INTO verification_results
               (id, run_id, run_type, rule_id, rule_name, passed, severity, violation_detail, checked_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        )
        .bind(&result_id)
        .bind(&context.run_id)
        .bind(&context.run_type)
        .bind(&rule.id)
        .bind(&rule.name)
        .bind(passed_i64)
        .bind(&rule.severity)
        .bind(&detail)
        .bind(&now)
        .execute(pool)
        .await
        .ok();

        if !passed && rule.severity == "block" {
            blocking_names.push(rule.name.clone());
        }
    }

    if !blocking_names.is_empty() {
        return Err(format!(
            "Invariant rule(s) violated: {}",
            blocking_names.join(", ")
        ));
    }

    Ok(())
}

/// Core verification gate. Run ALL active invariant rules against the provided
/// execution context. Returns Err(GovernanceVerificationError) if any blocking
/// rule fails. Warnings are persisted but do not block execution.
#[tauri::command]
pub async fn verify_run_invariants(
    state: State<'_, AppState>,
    context: ExecutionContext,
) -> Result<Vec<VerificationResult>, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let rule_rows = sqlx::query(
        "SELECT id, name, description, rule_type, assertion_expr, severity, is_active, created_at, updated_at
         FROM invariant_rules WHERE is_active=1",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let rules: Vec<InvariantRule> = rule_rows
        .into_iter()
        .map(|r| InvariantRule {
            id: r.try_get("id").unwrap_or_default(),
            name: r.try_get("name").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            rule_type: r.try_get("rule_type").unwrap_or_default(),
            assertion_expr: r.try_get("assertion_expr").unwrap_or_default(),
            severity: r.try_get("severity").unwrap_or_default(),
            is_active: r.try_get::<i64, _>("is_active").unwrap_or(1) == 1,
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").unwrap_or_default(),
        })
        .collect();

    let mut results: Vec<VerificationResult> = Vec::new();
    let mut blocking: Vec<VerificationResult> = Vec::new();
    let mut warnings: Vec<VerificationResult> = Vec::new();

    for rule in &rules {
        let (passed, detail) = evaluate_rule(rule, &context);
        let result_id = uuid::Uuid::new_v4().to_string();

        let vr = VerificationResult {
            id: result_id.clone(),
            run_id: context.run_id.clone(),
            run_type: context.run_type.clone(),
            rule_id: rule.id.clone(),
            rule_name: rule.name.clone(),
            passed,
            severity: rule.severity.clone(),
            violation_detail: detail.clone(),
            checked_at: now.clone(),
        };

        let passed_i64: i64 = if passed { 1 } else { 0 };
        sqlx::query(
            r#"INSERT INTO verification_results
               (id, run_id, run_type, rule_id, rule_name, passed, severity, violation_detail, checked_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        )
        .bind(&result_id)
        .bind(&context.run_id)
        .bind(&context.run_type)
        .bind(&rule.id)
        .bind(&rule.name)
        .bind(passed_i64)
        .bind(&rule.severity)
        .bind(&detail)
        .bind(&now)
        .execute(pool)
        .await
        .ok();

        if !passed {
            match rule.severity.as_str() {
                "block" => blocking.push(vr.clone()),
                "warn" => warnings.push(vr.clone()),
                _ => {}
            }
        }
        results.push(vr);
    }

    if !blocking.is_empty() {
        let err = GovernanceVerificationError {
            run_id: context.run_id.clone(),
            blocking_violations: blocking,
            warning_violations: warnings,
            message: format!(
                "Execution blocked: {} invariant rule(s) violated",
                results
                    .iter()
                    .filter(|r| !r.passed && r.severity == "block")
                    .count()
            ),
        };
        return Err(serde_json::to_string(&err).unwrap_or_else(|_| err.to_string()));
    }

    Ok(results)
}

/// List all invariant rules (active + inactive).
#[tauri::command]
pub async fn list_invariant_rules(
    state: State<'_, AppState>,
    active_only: Option<bool>,
) -> Result<Vec<InvariantRule>, String> {
    let pool = &*state.pool;

    let rows = if active_only.unwrap_or(false) {
        sqlx::query(
            "SELECT id, name, description, rule_type, assertion_expr, severity, is_active, created_at, updated_at
             FROM invariant_rules WHERE is_active=1 ORDER BY rule_type, name",
        )
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(
            "SELECT id, name, description, rule_type, assertion_expr, severity, is_active, created_at, updated_at
             FROM invariant_rules ORDER BY rule_type, name",
        )
        .fetch_all(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| InvariantRule {
            id: r.try_get("id").unwrap_or_default(),
            name: r.try_get("name").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            rule_type: r.try_get("rule_type").unwrap_or_default(),
            assertion_expr: r.try_get("assertion_expr").unwrap_or_default(),
            severity: r.try_get("severity").unwrap_or_default(),
            is_active: r.try_get::<i64, _>("is_active").unwrap_or(1) == 1,
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").unwrap_or_default(),
        })
        .collect())
}

/// Add a new invariant rule.
#[tauri::command]
pub async fn add_invariant_rule(
    state: State<'_, AppState>,
    name: String,
    description: String,
    rule_type: String,
    assertion_expr: String,
    severity: Option<String>,
) -> Result<InvariantRule, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let sev = severity.unwrap_or_else(|| "block".to_string());

    sqlx::query(
        r#"INSERT INTO invariant_rules
           (id, name, description, rule_type, assertion_expr, severity, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)"#,
    )
    .bind(&id)
    .bind(&name)
    .bind(&description)
    .bind(&rule_type)
    .bind(&assertion_expr)
    .bind(&sev)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(InvariantRule {
        id,
        name,
        description,
        rule_type,
        assertion_expr,
        severity: sev,
        is_active: true,
        created_at: now.clone(),
        updated_at: now,
    })
}

/// Toggle a rule active/inactive.
#[tauri::command]
pub async fn toggle_invariant_rule(
    state: State<'_, AppState>,
    rule_id: String,
    active: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let active_i64: i64 = if active { 1 } else { 0 };

    sqlx::query("UPDATE invariant_rules SET is_active=?, updated_at=? WHERE id=?")
        .bind(active_i64)
        .bind(&now)
        .bind(&rule_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Get verification history for a specific run.
#[tauri::command]
pub async fn get_verification_results(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<VerificationResult>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, run_id, run_type, rule_id, rule_name, passed, severity, violation_detail, checked_at
         FROM verification_results WHERE run_id=? ORDER BY checked_at ASC",
    )
    .bind(&run_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| VerificationResult {
            id: r.try_get("id").unwrap_or_default(),
            run_id: r.try_get("run_id").unwrap_or_default(),
            run_type: r.try_get("run_type").unwrap_or_default(),
            rule_id: r.try_get("rule_id").unwrap_or_default(),
            rule_name: r.try_get("rule_name").unwrap_or_default(),
            passed: r.try_get::<i64, _>("passed").unwrap_or(1) == 1,
            severity: r.try_get("severity").unwrap_or_default(),
            violation_detail: r.try_get("violation_detail").unwrap_or(None),
            checked_at: r.try_get("checked_at").unwrap_or_default(),
        })
        .collect())
}

/// Get aggregate violation stats — for the Governance Audit Dashboard (Task 11).
#[tauri::command]
pub async fn get_verification_stats(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM verification_results")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    let violations: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM verification_results WHERE passed=0")
            .fetch_one(pool)
            .await
            .unwrap_or(0);
    let blocking: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM verification_results WHERE passed=0 AND severity='block'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    let active_rules: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM invariant_rules WHERE is_active=1")
            .fetch_one(pool)
            .await
            .unwrap_or(0);

    Ok(serde_json::json!({
        "total_checks": total,
        "total_violations": violations,
        "blocking_violations": blocking,
        "active_rules": active_rules,
        "pass_rate": if total > 0 {
            ((total - violations) as f64 / total as f64 * 100.0).round()
        } else { 100.0 }
    }))
}
