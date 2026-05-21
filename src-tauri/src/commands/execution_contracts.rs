// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/execution_contracts.rs — Phase 6: Governed Autonomous Execution
//! =========================================================================
//! **Execution Contracts** are the mandatory gateway for FULL AUTO mode.
//! Before any autonomous session, the user declares and approves a contract
//! that specifies exactly what the agent may do, what it must never do,
//! and for how long.
//!
//! ## Contract example
//! ```
//! name:              nightly-code-review
//! scope:             ["src/"]
//! allowed_actions:   ["read_files", "run_linter", "run_tests"]
//! forbidden_actions: ["write_files", "git_push", "external_http"]
//! permission_ceiling: transactional
//! duration_s:        1800   (30 minutes)
//! ```
//!
//! ## Status lifecycle
//! ```
//! [contract_create] → draft
//!                       │
//!              [contract_approve]
//!                       │
//!                     active ──[timeout]──→ expired
//!                       │
//!              [contract_revoke / contract_stop_all]
//!                       │
//!                     revoked
//! ```
//!
//! ## FULL AUTO gate (Phase 6 + Phase 6B combined)
//! `cli_set_mode(full_auto)` in cli_bus.rs requires BOTH:
//!   1. Command Simulator has been exercised (cli_simulations row exists — Phase 6B)
//!   2. At least one active (non-expired, non-revoked) Execution Contract exists ← Phase 6
//!
//! ## Revocation paths
//! - From terminal:    `more-ai cancel <session_id>`
//! - From Settings:    "Stop All" button → `contract_stop_all`
//! - Master kill:      Mode switch to OFF instantly cancels all execution
//!
//! ## Tauri commands
//! - `contract_create`         — declare a draft contract
//! - `contract_approve`        — approve a draft (sets expires_at, status = active)
//! - `contract_get`            — fetch a contract by id
//! - `contract_list`           — list all contracts (optionally filtered by status)
//! - `contract_revoke`         — revoke one active contract
//! - `contract_stop_all`       — revoke all active contracts
//! - `contract_check_command`  — verify a CLI command falls within an active contract

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Permission tier ordering ─────────────────────────────────────────────────

/// Numeric rank for permission ceiling comparison.
/// A command is within contract scope when `tier(command) ≤ tier(contract)`.
fn tier_rank(ceiling: &str) -> u8 {
    match ceiling {
        "read_only"     => 0,
        "transactional" => 1,
        "destructive"   => 2,
        "external"      => 3,
        "autonomous"    => 4,
        _               => 5,
    }
}

// ─── Public types ─────────────────────────────────────────────────────────────

/// Input for creating a new Execution Contract.
#[derive(Debug, Deserialize)]
pub struct ContractCreate {
    /// Human-readable name — must be unique. Used in `more-ai cancel <name>`.
    pub name:                String,
    pub description:         Option<String>,
    /// Paths or glob patterns the agent may operate within. `["*"]` = no path restriction.
    pub scope:               Vec<String>,
    /// Explicit list of permitted action types (e.g. "read_files", "run_linter").
    pub allowed_actions:     Vec<String>,
    /// Explicit list of forbidden action types (e.g. "write_files", "git_push").
    pub forbidden_actions:   Vec<String>,
    /// Maximum ActionTier allowed within this contract.
    pub permission_ceiling:  Option<String>,
    /// Which CLI trust domains this contract covers.
    pub trust_domains:       Option<Vec<String>>,
    /// Maximum duration in seconds. Default 1800 (30 minutes).
    pub duration_s:          Option<i64>,
    /// Optional CLI session_id this contract is scoped to (None = standing contract).
    pub session_id:          Option<String>,
}

/// A full Execution Contract row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionContract {
    pub id:                    String,
    pub name:                  String,
    pub description:           String,
    pub scope:                 Vec<String>,
    pub allowed_actions:       Vec<String>,
    pub forbidden_actions:     Vec<String>,
    pub permission_ceiling:    String,
    pub trust_domains:         Vec<String>,
    pub duration_s:            i64,
    pub status:                String,
    pub approved_by:           String,
    pub approved_at:           Option<String>,
    pub expires_at:            Option<String>,
    pub revoked_at:            Option<String>,
    pub revoke_reason:         String,
    pub session_id:            Option<String>,
    pub created_at:            String,
}

/// Result of checking whether a CLI command is covered by an active contract.
#[derive(Debug, Serialize, Deserialize)]
pub struct CommandCoverageResult {
    /// True if at least one active contract permits this command.
    pub covered:         bool,
    /// Human-readable explanation of the coverage decision.
    pub reason:          String,
    /// ID of the matching contract (if covered).
    pub contract_id:     Option<String>,
    /// Name of the matching contract (if covered).
    pub contract_name:   Option<String>,
    /// The action that triggered a forbidden match (if rejected).
    pub blocking_action: Option<String>,
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/// Raw database row — 17 fields exceeds the sqlx tuple limit (16), so we use a
/// derived FromRow struct exactly as cli_simulator.rs does with SimRow.
#[derive(sqlx::FromRow)]
struct ContractDbRow {
    id:                     String,
    name:                   String,
    description:            String,
    scope_json:             String,
    allowed_actions_json:   String,
    forbidden_actions_json: String,
    permission_ceiling:     String,
    trust_domains_json:     String,
    duration_s:             i64,
    status:                 String,
    approved_by:            String,
    approved_at:            Option<String>,
    expires_at:             Option<String>,
    revoked_at:             Option<String>,
    revoke_reason:          String,
    session_id:             Option<String>,
    created_at:             String,
}

fn row_to_contract(row: ContractDbRow) -> ExecutionContract {
    ExecutionContract {
        id:                row.id,
        name:              row.name,
        description:       row.description,
        scope:             serde_json::from_str(&row.scope_json).unwrap_or_default(),
        allowed_actions:   serde_json::from_str(&row.allowed_actions_json).unwrap_or_default(),
        forbidden_actions: serde_json::from_str(&row.forbidden_actions_json).unwrap_or_default(),
        permission_ceiling: row.permission_ceiling,
        trust_domains:     serde_json::from_str(&row.trust_domains_json).unwrap_or_default(),
        duration_s:        row.duration_s,
        status:            row.status,
        approved_by:       row.approved_by,
        approved_at:       row.approved_at,
        expires_at:        row.expires_at,
        revoked_at:        row.revoked_at,
        revoke_reason:     row.revoke_reason,
        session_id:        row.session_id,
        created_at:        row.created_at,
    }
}

/// Mark expired contracts (expires_at < now, still active) as 'expired'.
/// Called lazily on list/get so the UI always sees accurate status.
async fn sweep_expired(pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE cli_execution_contracts
         SET status = 'expired'
         WHERE status = 'active'
           AND expires_at IS NOT NULL
           AND expires_at < ?",
    )
    .bind(&now)
    .execute(pool)
    .await;
}

// ─── Public gate function ─────────────────────────────────────────────────────

/// Returns true when at least one active (non-expired, non-revoked) contract exists.
/// Called by `cli_set_mode` before enabling FULL AUTO.
pub async fn has_active_contract(pool: &sqlx::SqlitePool) -> bool {
    // Sweep expired rows first so the count is accurate
    sweep_expired(pool).await;

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cli_execution_contracts WHERE status = 'active'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    count > 0
}

// ─── Tauri commands ───────────────────────────────────────────────────────────

/// Declare a new Execution Contract in 'draft' status.
/// The contract must be approved before it gates FULL AUTO.
#[tauri::command]
pub async fn contract_create(
    input: ContractCreate,
    state: State<'_, AppState>,
) -> Result<ExecutionContract, String> {
    let pool = &*state.pool;

    if input.name.trim().is_empty() {
        return Err("Contract name must not be empty".into());
    }

    let id          = Uuid::new_v4().to_string();
    let now         = chrono::Utc::now().to_rfc3339();
    let description = input.description.unwrap_or_default();
    let ceiling     = input.permission_ceiling
        .unwrap_or_else(|| "transactional".into());
    let duration_s  = input.duration_s.unwrap_or(1800).max(60);
    let trust_json  = serde_json::to_string(
        &input.trust_domains.unwrap_or_else(|| vec!["internal".into()])
    ).unwrap_or_else(|_| r#"["internal"]"#.into());
    let scope_json     = serde_json::to_string(&input.scope)
        .unwrap_or_else(|_| r#"["*"]"#.into());
    let allowed_json   = serde_json::to_string(&input.allowed_actions)
        .unwrap_or_else(|_| "[]".into());
    let forbidden_json = serde_json::to_string(&input.forbidden_actions)
        .unwrap_or_else(|_| "[]".into());

    let valid_ceilings = ["read_only", "transactional", "destructive", "external", "autonomous"];
    if !valid_ceilings.contains(&ceiling.as_str()) {
        return Err(format!(
            "Invalid permission_ceiling '{}'. Must be one of: {}",
            ceiling, valid_ceilings.join(", ")
        ));
    }

    sqlx::query(
        "INSERT INTO cli_execution_contracts
           (id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
            permission_ceiling, trust_domains_json, duration_s, status, approved_by,
            session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'user', ?, ?)",
    )
    .bind(&id)
    .bind(&input.name)
    .bind(&description)
    .bind(&scope_json)
    .bind(&allowed_json)
    .bind(&forbidden_json)
    .bind(&ceiling)
    .bind(&trust_json)
    .bind(duration_s)
    .bind(&input.session_id)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE constraint failed") {
            format!("A contract named '{}' already exists", input.name)
        } else {
            e.to_string()
        }
    })?;

    let row: ContractDbRow = sqlx::query_as(
        "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
         FROM cli_execution_contracts WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row_to_contract(row))
}

/// Approve a draft contract — sets approved_at, computes expires_at, promotes to 'active'.
/// Only draft contracts can be approved.
#[tauri::command]
pub async fn contract_approve(
    id:    String,
    state: State<'_, AppState>,
) -> Result<ExecutionContract, String> {
    let pool = &*state.pool;

    // Verify it exists and is in draft
    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT status, duration_s FROM cli_execution_contracts WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let (status, duration_s) = row
        .ok_or_else(|| format!("No contract found with id '{}'", id))?;

    if status != "draft" {
        return Err(format!(
            "Contract '{}' is in status '{}' — only 'draft' contracts can be approved",
            id, status
        ));
    }

    let now        = chrono::Utc::now();
    let approved_at = now.to_rfc3339();
    let expires_at  = (now + chrono::Duration::seconds(duration_s)).to_rfc3339();

    sqlx::query(
        "UPDATE cli_execution_contracts
         SET status = 'active', approved_at = ?, expires_at = ?
         WHERE id = ?",
    )
    .bind(&approved_at)
    .bind(&expires_at)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let updated: ContractDbRow = sqlx::query_as(
        "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
         FROM cli_execution_contracts WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row_to_contract(updated))
}

/// Fetch a single contract by its ID.
#[tauri::command]
pub async fn contract_get(
    id:    String,
    state: State<'_, AppState>,
) -> Result<Option<ExecutionContract>, String> {
    let pool = &*state.pool;
    sweep_expired(pool).await;

    let row: Option<ContractDbRow> = sqlx::query_as(
        "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
         FROM cli_execution_contracts WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(row_to_contract))
}

/// List all contracts.
/// Pass `status_filter = Some("active")` to show only active contracts.
/// Pass `None` to list all statuses.
#[tauri::command]
pub async fn contract_list(
    status_filter: Option<String>,
    state:         State<'_, AppState>,
) -> Result<Vec<ExecutionContract>, String> {
    let pool = &*state.pool;
    sweep_expired(pool).await;

    let rows: Vec<ContractDbRow> = if let Some(ref s) = status_filter {
        sqlx::query_as(
            "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                    permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                    approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
             FROM cli_execution_contracts WHERE status = ?
             ORDER BY created_at DESC",
        )
        .bind(s.as_str())
        .fetch_all(pool)
        .await
    } else {
        sqlx::query_as(
            "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                    permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                    approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
             FROM cli_execution_contracts
             ORDER BY created_at DESC",
        )
        .fetch_all(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(row_to_contract).collect())
}

/// Revoke one active contract immediately.
/// `reason` is logged in `revoke_reason` for the audit trail.
#[tauri::command]
pub async fn contract_revoke(
    id:     String,
    reason: Option<String>,
    state:  State<'_, AppState>,
) -> Result<(), String> {
    let pool   = &*state.pool;
    let now    = chrono::Utc::now().to_rfc3339();
    let reason = reason.unwrap_or_else(|| "User revoked".into());

    let affected = sqlx::query(
        "UPDATE cli_execution_contracts
         SET status = 'revoked', revoked_at = ?, revoke_reason = ?
         WHERE id = ? AND status IN ('draft', 'active')",
    )
    .bind(&now)
    .bind(&reason)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?
    .rows_affected();

    if affected == 0 {
        return Err(format!(
            "No draft or active contract found with id '{}' (may already be revoked/expired)",
            id
        ));
    }

    Ok(())
}

/// Revoke all active and draft contracts — the "Stop All" master kill.
/// Returns the count of contracts revoked.
#[tauri::command]
pub async fn contract_stop_all(
    reason: Option<String>,
    state:  State<'_, AppState>,
) -> Result<usize, String> {
    let pool   = &*state.pool;
    let now    = chrono::Utc::now().to_rfc3339();
    let reason = reason.unwrap_or_else(|| "Stop All — user master kill".into());

    let affected = sqlx::query(
        "UPDATE cli_execution_contracts
         SET status = 'revoked', revoked_at = ?, revoke_reason = ?
         WHERE status IN ('draft', 'active')",
    )
    .bind(&now)
    .bind(&reason)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?
    .rows_affected();

    Ok(affected as usize)
}

/// Check whether a proposed CLI command is covered by any active Execution Contract.
///
/// A command is covered when ALL of the following hold for at least one active contract:
///   1. The command's `trust_domain` is listed in `trust_domains_json`
///   2. The command's `permission_ceiling` ≤ the contract's `permission_ceiling`
///   3. The command's `command_type` is NOT in `forbidden_actions_json`
///
/// If no active contract exists, the command is not covered — FULL AUTO would block it.
#[tauri::command]
pub async fn contract_check_command(
    command_type:       String,
    trust_domain:       String,
    permission_ceiling: String,
    state:              State<'_, AppState>,
) -> Result<CommandCoverageResult, String> {
    let pool = &*state.pool;
    sweep_expired(pool).await;

    let rows: Vec<ContractDbRow> = sqlx::query_as(
        "SELECT id, name, description, scope_json, allowed_actions_json, forbidden_actions_json,
                permission_ceiling, trust_domains_json, duration_s, status, approved_by,
                approved_at, expires_at, revoked_at, revoke_reason, session_id, created_at
         FROM cli_execution_contracts WHERE status = 'active'",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if rows.is_empty() {
        return Ok(CommandCoverageResult {
            covered:         false,
            reason:          "No active Execution Contract exists. \
                              Create and approve a contract before enabling FULL AUTO.".into(),
            contract_id:     None,
            contract_name:   None,
            blocking_action: None,
        });
    }

    let cmd_tier = tier_rank(&permission_ceiling);

    for row in rows {
        let contract = row_to_contract(row);

        // Check 1: trust domain covered
        if !contract.trust_domains.contains(&trust_domain) {
            continue;
        }

        // Check 2: permission ceiling within bounds
        let contract_tier = tier_rank(&contract.permission_ceiling);
        if cmd_tier > contract_tier {
            continue;
        }

        // Check 3: command type not explicitly forbidden
        let blocked = contract.forbidden_actions.iter().any(|f| {
            f.to_lowercase() == command_type.to_lowercase()
        });
        if blocked {
            return Ok(CommandCoverageResult {
                covered:         false,
                reason:          format!(
                    "Command type '{}' is explicitly forbidden by contract '{}'",
                    command_type, contract.name
                ),
                contract_id:     Some(contract.id),
                contract_name:   Some(contract.name),
                blocking_action: Some(command_type),
            });
        }

        // All checks passed — this contract covers the command
        return Ok(CommandCoverageResult {
            covered:         true,
            reason:          format!(
                "Covered by contract '{}' (ceiling: {}, trust: {})",
                contract.name, contract.permission_ceiling, trust_domain
            ),
            contract_id:     Some(contract.id),
            contract_name:   Some(contract.name.clone()),
            blocking_action: None,
        });
    }

    // Iterated all contracts — none matched
    Ok(CommandCoverageResult {
        covered:         false,
        reason:          format!(
            "No active contract covers trust_domain='{}', ceiling='{}', command='{}'",
            trust_domain, permission_ceiling, command_type
        ),
        contract_id:     None,
        contract_name:   None,
        blocking_action: None,
    })
}
