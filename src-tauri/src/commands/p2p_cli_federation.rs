// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! p2p_cli_federation.rs — Phase 4: P2P CLI Federation
//! =====================================================
//! Extends the CLI Bus across P2P sessions. Two or more More AI instances
//! connected via P2P Collaborate can share agent execution, orchestration,
//! model access, workflow state, and distributed swarms.
//!
//! ## Trust Levels (set at invite time, adjustable any time)
//!
//! | Level       | Behavior                                                          |
//! |-------------|-------------------------------------------------------------------|
//! | observer    | Remote receives result broadcasts only; cannot issue commands     |
//! | supervised  | Remote can issue commands; every command requires local approval  |
//! | shared      | Full bidirectional CLI within governance limits (pre-approved)    |
//! | federated   | Remote is a full swarm node — routing, execution, reporting       |
//!
//! ## Command Requirements
//!
//! Every inbound P2P CLI command MUST carry:
//! - `provenance_sig`    — ECDSA signature of the envelope by peer's identity key
//! - `trust_sig`         — Session-agreed trust signature from the P2P handshake
//! - `governance_scope`  — Which governance rules the issuing peer claims to have checked
//! - `execution_intent`  — Human-readable intent (logged, shown in approval UI)
//! - `permission_ceiling`— Hard ceiling (local governance may enforce lower but never higher)
//! - `audit_hash`        — SHA-256 of the full command envelope → appended to audit_chain
//!
//! Commands missing any required field are rejected before reaching the governance gate.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

const P2P_CLI_EXECUTION_UNAVAILABLE: &str =
    "P2P CLI execution is unavailable: authenticated peer signatures, governance-hash \
     validation, and transport delivery are not wired end-to-end.";

fn ensure_p2p_cli_execution_available() -> Result<(), String> {
    Err(P2P_CLI_EXECUTION_UNAVAILABLE.into())
}

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pCliTrustConfig {
    pub peer_id: String,
    pub peer_label: String,
    pub cli_trust_level: String,
    pub cli_enabled: bool,
    pub permission_ceiling: String,
    pub governance_scope: String,
    pub cli_trust_set_at: Option<String>,
    pub execution_available: bool,
    pub unavailable_reason: Option<String>,
}

/// A P2P CLI command envelope — the wire format for all cross-peer CLI commands.
/// All six provenance fields are required; missing any causes immediate rejection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pCliCommandEnvelope {
    pub command_id: String,
    pub peer_id: String,
    pub command: String,
    pub target_agent: String,
    pub flags_json: String,
    pub execution_intent: String,
    pub permission_ceiling: String,
    pub provenance_sig: String,
    pub trust_sig: String,
    pub governance_scope: String,
    pub audit_hash: String,
    pub issued_at: String,
}

/// A pending approval in supervised mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pCliApproval {
    pub id: String,
    pub p2p_cmd_id: String,
    pub peer_id: String,
    pub peer_label: String,
    pub command: String,
    pub target_agent: String,
    pub execution_intent: String,
    pub permission_ceiling: String,
    pub governance_scope: String,
    pub audit_hash: String,
    pub received_at: String,
}

/// Summary row for CLI command history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pCliCommandSummary {
    pub id: String,
    pub peer_id: String,
    pub direction: String,
    pub trust_level: String,
    pub command: String,
    pub target_agent: String,
    pub execution_intent: String,
    pub status: String,
    pub result: Option<String>,
    pub error_message: String,
    pub issued_at: String,
    pub resolved_at: Option<String>,
}

/// Response returned after command dispatch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pCliDispatchResult {
    pub command_id: String,
    pub status: String, // approved | queued_for_approval | rejected | executed
    pub message: String,
    pub result: Option<String>,
    pub approval_id: Option<String>,
}

/// Local compute availability — reported to federated peers for routing decisions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pComputeStatus {
    pub peer_id: String,
    pub vram_total_mb: u64,
    pub vram_free_mb: u64,
    pub cpu_cores: u32,
    pub cpu_load_percent: f32,
    pub local_models: Vec<String>,
    pub accepting_jobs: bool,
    pub max_concurrent: u32,
    pub unavailable_reason: Option<String>,
    pub reported_at: String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

/// Compute SHA-256 of a command envelope for the audit_hash field.
/// The hash covers all fields except audit_hash itself.
fn compute_envelope_hash(
    command_id: &str,
    peer_id: &str,
    command: &str,
    target_agent: &str,
    execution_intent: &str,
    permission_ceiling: &str,
    provenance_sig: &str,
    trust_sig: &str,
    governance_scope: &str,
    issued_at: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(command_id.as_bytes());
    hasher.update(b"|");
    hasher.update(peer_id.as_bytes());
    hasher.update(b"|");
    hasher.update(command.as_bytes());
    hasher.update(b"|");
    hasher.update(target_agent.as_bytes());
    hasher.update(b"|");
    hasher.update(execution_intent.as_bytes());
    hasher.update(b"|");
    hasher.update(permission_ceiling.as_bytes());
    hasher.update(b"|");
    hasher.update(provenance_sig.as_bytes());
    hasher.update(b"|");
    hasher.update(trust_sig.as_bytes());
    hasher.update(b"|");
    hasher.update(governance_scope.as_bytes());
    hasher.update(b"|");
    hasher.update(issued_at.as_bytes());
    hex::encode(hasher.finalize())
}

/// Verify audit_hash matches a recomputed hash of the envelope fields.
fn verify_envelope_hash(env: &P2pCliCommandEnvelope) -> Result<(), String> {
    let expected = compute_envelope_hash(
        &env.command_id,
        &env.peer_id,
        &env.command,
        &env.target_agent,
        &env.execution_intent,
        &env.permission_ceiling,
        &env.provenance_sig,
        &env.trust_sig,
        &env.governance_scope,
        &env.issued_at,
    );
    if expected != env.audit_hash {
        return Err(format!(
            "audit_hash mismatch — envelope may be tampered. expected={}..., got={}...",
            &expected[..16],
            if env.audit_hash.len() >= 16 {
                &env.audit_hash[..16]
            } else {
                &env.audit_hash
            }
        ));
    }
    Ok(())
}

/// Validate that all required provenance fields are present.
fn validate_provenance_fields(env: &P2pCliCommandEnvelope) -> Result<(), String> {
    if env.provenance_sig.is_empty() {
        return Err("Missing required field: provenance_sig".into());
    }
    if env.trust_sig.is_empty() {
        return Err("Missing required field: trust_sig".into());
    }
    if env.governance_scope.is_empty() {
        return Err("Missing required field: governance_scope".into());
    }
    if env.execution_intent.is_empty() {
        return Err("Missing required field: execution_intent".into());
    }
    if env.permission_ceiling.is_empty() {
        return Err("Missing required field: permission_ceiling".into());
    }
    if env.audit_hash.is_empty() {
        return Err("Missing required field: audit_hash".into());
    }
    let valid_ceilings = [
        "read_only",
        "suggest_only",
        "execute_governed",
        "execute_autonomous",
    ];
    if !valid_ceilings.contains(&env.permission_ceiling.as_str()) {
        return Err(format!(
            "Invalid permission_ceiling '{}'. Must be one of: {}",
            env.permission_ceiling,
            valid_ceilings.join(", ")
        ));
    }
    Ok(())
}

/// Look up a peer's CLI trust configuration.
async fn get_peer_cli_config(
    peer_id: &str,
    pool: &SqlitePool,
) -> Result<P2pCliTrustConfig, String> {
    // Note: p2p_peers has original nullable columns (peer_id, display_name) and
    // NOT NULL columns added via ALTER TABLE (cli_trust_level etc.).
    // SQLx infers PKs as Option<String> for SQLite; ALTER TABLE NOT NULL as String.
    let row = sqlx::query!(
        r#"
        SELECT peer_id, display_name, cli_trust_level, cli_enabled,
               cli_permission_ceiling, cli_governance_scope, cli_trust_set_at
        FROM   p2p_peers
        WHERE  peer_id = ?
        "#,
        peer_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error looking up peer: {}", e))?
    .ok_or_else(|| format!("Unknown peer: {}", peer_id))?;

    Ok(P2pCliTrustConfig {
        peer_id: row.peer_id.unwrap_or_default(),
        peer_label: row.display_name.unwrap_or_default(),
        cli_trust_level: row.cli_trust_level, // NOT NULL from ALTER TABLE → String
        cli_enabled: row.cli_enabled != 0,    // NOT NULL from ALTER TABLE → i64
        permission_ceiling: row.cli_permission_ceiling, // NOT NULL → String
        governance_scope: row.cli_governance_scope, // NOT NULL → String
        cli_trust_set_at: row.cli_trust_set_at, // nullable → Option<String>
        execution_available: false,
        unavailable_reason: Some(P2P_CLI_EXECUTION_UNAVAILABLE.into()),
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri Commands
// ─────────────────────────────────────────────────────────────────────────────

/// Set the CLI trust level for a connected P2P peer.
#[tauri::command]
pub async fn p2p_cli_set_trust(
    state: State<'_, AppState>,
    peer_id: String,
    trust_level: String,
    permission_ceiling: Option<String>,
) -> Result<String, String> {
    let valid_levels = ["observer"];
    if !valid_levels.contains(&trust_level.as_str()) {
        return Err(format!(
            "Invalid trust_level '{}'. Must be one of: {}",
            trust_level,
            valid_levels.join(", ")
        ));
    }

    let ceiling = permission_ceiling.unwrap_or_else(|| "read_only".into());

    let valid_ceilings = [
        "read_only",
        "suggest_only",
        "execute_governed",
        "execute_autonomous",
    ];
    if !valid_ceilings.contains(&ceiling.as_str()) {
        return Err(format!("Invalid permission_ceiling '{}'", ceiling));
    }

    let cli_enabled: i64 = 0;
    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        r#"
        UPDATE p2p_peers
        SET    cli_trust_level         = ?,
               cli_enabled            = ?,
               cli_permission_ceiling = ?,
               cli_trust_set_at       = ?
        WHERE  peer_id = ?
        "#,
        trust_level,
        cli_enabled,
        ceiling,
        now,
        peer_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(format!(
        "Trust level for peer {} set to '{}' (ceiling: {}). {}",
        peer_id, trust_level, ceiling, P2P_CLI_EXECUTION_UNAVAILABLE
    ))
}

/// Get the CLI trust configuration for a connected peer.
#[tauri::command]
pub async fn p2p_cli_get_trust(
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<P2pCliTrustConfig, String> {
    get_peer_cli_config(&peer_id, &*state.pool).await
}

/// List CLI trust configuration for all known peers.
#[tauri::command]
pub async fn p2p_cli_list_peers(
    state: State<'_, AppState>,
) -> Result<Vec<P2pCliTrustConfig>, String> {
    let rows = sqlx::query!(
        r#"
        SELECT peer_id, display_name, cli_trust_level, cli_enabled,
               cli_permission_ceiling, cli_governance_scope, cli_trust_set_at
        FROM   p2p_peers
        ORDER  BY display_name ASC
        "#
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows
        .into_iter()
        .map(|row| P2pCliTrustConfig {
            peer_id: row.peer_id.unwrap_or_default(),
            peer_label: row.display_name.unwrap_or_default(),
            cli_trust_level: row.cli_trust_level,
            cli_enabled: row.cli_enabled != 0,
            permission_ceiling: row.cli_permission_ceiling,
            governance_scope: row.cli_governance_scope,
            cli_trust_set_at: row.cli_trust_set_at,
            execution_available: false,
            unavailable_reason: Some(P2P_CLI_EXECUTION_UNAVAILABLE.into()),
        })
        .collect())
}

/// Receive an inbound P2P CLI command envelope from a peer.
///
/// Governance pipeline:
///   1. Validate all 6 provenance fields present
///   2. Verify audit_hash integrity
///   3. Check peer trust level and CLI enabled flag
///   4. Check inbound permission_ceiling ≤ peer's configured ceiling
///   5a. observer  → reject (cannot issue commands)
///   5b. supervised → write to approval queue
///   5c. shared / federated → dispatch through local CLI Bus
#[tauri::command]
pub async fn p2p_cli_receive(
    state: State<'_, AppState>,
    envelope_json: String,
) -> Result<P2pCliDispatchResult, String> {
    ensure_p2p_cli_execution_available()?;
    let env: P2pCliCommandEnvelope = serde_json::from_str(&envelope_json)
        .map_err(|e| format!("Invalid envelope JSON: {}", e))?;

    validate_provenance_fields(&env)?;
    verify_envelope_hash(&env)?;

    let peer_cfg = get_peer_cli_config(&env.peer_id, &*state.pool).await?;

    if !peer_cfg.cli_enabled {
        let cmd_id = Uuid::new_v4().to_string();
        sqlx::query!(
            r#"
            INSERT INTO p2p_cli_commands
                (id, peer_id, direction, trust_level, trust_domain, command,
                 target_agent, execution_intent, permission_ceiling,
                 provenance_sig, trust_sig, governance_scope, audit_hash,
                 status, error_message, issued_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            "#,
            cmd_id,
            env.peer_id,
            "inbound",
            peer_cfg.cli_trust_level,
            "p2p",
            env.command,
            env.target_agent,
            env.execution_intent,
            env.permission_ceiling,
            env.provenance_sig,
            env.trust_sig,
            env.governance_scope,
            env.audit_hash,
            "rejected",
            "CLI not enabled for this peer",
            env.issued_at
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;

        return Ok(P2pCliDispatchResult {
            command_id: env.command_id,
            status: "rejected".into(),
            message: "CLI is not enabled for this peer. Set trust level to enable.".into(),
            result: None,
            approval_id: None,
        });
    }

    let ceiling_rank = |c: &str| match c {
        "read_only" => 0u8,
        "suggest_only" => 1,
        "execute_governed" => 2,
        "execute_autonomous" => 3,
        _ => 0,
    };

    if ceiling_rank(&env.permission_ceiling) > ceiling_rank(&peer_cfg.permission_ceiling) {
        let cmd_id = Uuid::new_v4().to_string();
        let err_msg = format!(
            "Requested ceiling '{}' exceeds configured ceiling '{}' for this peer",
            env.permission_ceiling, peer_cfg.permission_ceiling
        );
        sqlx::query!(
            r#"
            INSERT INTO p2p_cli_commands
                (id, peer_id, direction, trust_level, trust_domain, command,
                 target_agent, execution_intent, permission_ceiling,
                 provenance_sig, trust_sig, governance_scope, audit_hash,
                 status, error_message, issued_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            "#,
            cmd_id,
            env.peer_id,
            "inbound",
            peer_cfg.cli_trust_level,
            "p2p",
            env.command,
            env.target_agent,
            env.execution_intent,
            env.permission_ceiling,
            env.provenance_sig,
            env.trust_sig,
            env.governance_scope,
            env.audit_hash,
            "rejected",
            err_msg,
            env.issued_at
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;

        return Ok(P2pCliDispatchResult {
            command_id: env.command_id,
            status: "rejected".into(),
            message: format!(
                "Permission ceiling violation: requested '{}', allowed '{}'",
                env.permission_ceiling, peer_cfg.permission_ceiling
            ),
            result: None,
            approval_id: None,
        });
    }

    let cmd_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    match peer_cfg.cli_trust_level.as_str() {
        "observer" => {
            sqlx::query!(
                r#"
                INSERT INTO p2p_cli_commands
                    (id, peer_id, direction, trust_level, trust_domain, command,
                     target_agent, execution_intent, permission_ceiling,
                     provenance_sig, trust_sig, governance_scope, audit_hash,
                     status, error_message, issued_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                "#,
                cmd_id,
                env.peer_id,
                "inbound",
                "observer",
                "p2p",
                env.command,
                env.target_agent,
                env.execution_intent,
                env.permission_ceiling,
                env.provenance_sig,
                env.trust_sig,
                env.governance_scope,
                env.audit_hash,
                "rejected",
                "Observers cannot issue commands",
                env.issued_at
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;

            Ok(P2pCliDispatchResult {
                command_id: env.command_id,
                status: "rejected".into(),
                message: "Observer peers cannot issue CLI commands.".into(),
                result: None,
                approval_id: None,
            })
        }

        "supervised" => {
            sqlx::query!(
                r#"
                INSERT INTO p2p_cli_commands
                    (id, peer_id, direction, trust_level, trust_domain, command,
                     target_agent, execution_intent, permission_ceiling,
                     provenance_sig, trust_sig, governance_scope, audit_hash,
                     status, issued_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                "#,
                cmd_id,
                env.peer_id,
                "inbound",
                "supervised",
                "p2p",
                env.command,
                env.target_agent,
                env.execution_intent,
                env.permission_ceiling,
                env.provenance_sig,
                env.trust_sig,
                env.governance_scope,
                env.audit_hash,
                "pending",
                env.issued_at
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error inserting p2p command: {}", e))?;

            let approval_id = Uuid::new_v4().to_string();
            sqlx::query!(
                r#"
                INSERT INTO p2p_cli_approvals
                    (id, p2p_cmd_id, peer_id, peer_label, command, target_agent,
                     execution_intent, permission_ceiling, governance_scope,
                     audit_hash, status, received_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                "#,
                approval_id,
                cmd_id,
                env.peer_id,
                peer_cfg.peer_label,
                env.command,
                env.target_agent,
                env.execution_intent,
                env.permission_ceiling,
                env.governance_scope,
                env.audit_hash,
                "pending",
                now
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error inserting approval: {}", e))?;

            sqlx::query!(
                "UPDATE p2p_cli_commands SET approval_id = ? WHERE id = ?",
                approval_id,
                cmd_id
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;

            Ok(P2pCliDispatchResult {
                command_id: env.command_id,
                status: "queued_for_approval".into(),
                message: format!(
                    "Command from '{}' queued for approval (supervised mode). approval_id={}",
                    peer_cfg.peer_label, approval_id
                ),
                result: None,
                approval_id: Some(approval_id),
            })
        }

        "shared" | "federated" => {
            sqlx::query!(
                r#"
                INSERT INTO p2p_cli_commands
                    (id, peer_id, direction, trust_level, trust_domain, command,
                     target_agent, execution_intent, permission_ceiling,
                     provenance_sig, trust_sig, governance_scope, audit_hash,
                     status, issued_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                "#,
                cmd_id,
                env.peer_id,
                "inbound",
                peer_cfg.cli_trust_level,
                "p2p",
                env.command,
                env.target_agent,
                env.execution_intent,
                env.permission_ceiling,
                env.provenance_sig,
                env.trust_sig,
                env.governance_scope,
                env.audit_hash,
                "approved",
                env.issued_at
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;

            let result = dispatch_to_cli_bus(
                &env.command,
                &env.target_agent,
                &env.execution_intent,
                &env.permission_ceiling,
                &env.peer_id,
                &peer_cfg.cli_trust_level,
                &*state.pool,
            )
            .await;

            let (status, result_val, error_msg) = match result {
                Ok(r) => ("completed".to_string(), Some(r), String::new()),
                Err(e) => ("failed".to_string(), None, e),
            };

            sqlx::query!(
                r#"
                UPDATE p2p_cli_commands
                SET    status = ?, result = ?, error_message = ?, resolved_at = ?
                WHERE  id = ?
                "#,
                status,
                result_val,
                error_msg,
                now,
                cmd_id
            )
            .execute(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;

            Ok(P2pCliDispatchResult {
                command_id: env.command_id,
                status: status.clone(),
                message: if status == "completed" {
                    format!(
                        "Command executed via {} trust lane",
                        peer_cfg.cli_trust_level
                    )
                } else {
                    error_msg.clone()
                },
                result: result_val,
                approval_id: None,
            })
        }

        _ => Err(format!("Unknown trust level: {}", peer_cfg.cli_trust_level)),
    }
}

/// Approve a queued inbound command (supervised mode).
#[tauri::command]
pub async fn p2p_cli_approve(
    state: State<'_, AppState>,
    approval_id: String,
) -> Result<P2pCliDispatchResult, String> {
    ensure_p2p_cli_execution_available()?;
    let now = Utc::now().to_rfc3339();

    let approval = sqlx::query!(
        r#"
        SELECT a.id, a.p2p_cmd_id, a.peer_id, a.peer_label, a.command,
               a.target_agent, a.execution_intent, a.permission_ceiling,
               a.governance_scope, a.audit_hash, a.status
        FROM   p2p_cli_approvals a
        WHERE  a.id = ?
        "#,
        approval_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?
    .ok_or_else(|| format!("Approval not found: {}", approval_id))?;

    // status is TEXT NOT NULL DEFAULT 'pending' → String
    if approval.status != "pending" {
        return Err(format!(
            "Approval {} is not pending (status: {})",
            approval_id, approval.status
        ));
    }

    sqlx::query!(
        "UPDATE p2p_cli_approvals SET status = 'approved', reviewed_at = ? WHERE id = ?",
        now,
        approval_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    let result = dispatch_to_cli_bus(
        &approval.command,
        &approval.target_agent,
        &approval.execution_intent,
        &approval.permission_ceiling,
        &approval.peer_id,
        "supervised",
        &*state.pool,
    )
    .await;

    let (status, result_val, error_msg) = match result {
        Ok(r) => ("completed".to_string(), Some(r), String::new()),
        Err(e) => ("failed".to_string(), None, e),
    };

    // p2p_cmd_id is TEXT NOT NULL → String
    sqlx::query!(
        r#"
        UPDATE p2p_cli_commands
        SET    status = ?, result = ?, error_message = ?, resolved_at = ?
        WHERE  id = ?
        "#,
        status,
        result_val,
        error_msg,
        now,
        approval.p2p_cmd_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(P2pCliDispatchResult {
        command_id: approval.p2p_cmd_id,
        status,
        message: format!(
            "Approved and dispatched command from peer '{}'",
            approval.peer_label
        ),
        result: result_val,
        approval_id: Some(approval_id),
    })
}

/// Reject a queued inbound command (supervised mode).
#[tauri::command]
pub async fn p2p_cli_reject(
    state: State<'_, AppState>,
    approval_id: String,
    reason: String,
) -> Result<String, String> {
    let now = Utc::now().to_rfc3339();

    let approval = sqlx::query!(
        "SELECT p2p_cmd_id, status FROM p2p_cli_approvals WHERE id = ?",
        approval_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?
    .ok_or_else(|| format!("Approval not found: {}", approval_id))?;

    // status is TEXT NOT NULL → String
    if approval.status != "pending" {
        return Err(format!(
            "Approval {} is not pending (status: {})",
            approval_id, approval.status
        ));
    }

    sqlx::query!(
        r#"
        UPDATE p2p_cli_approvals
        SET    status = 'rejected', rejection_reason = ?, reviewed_at = ?
        WHERE  id = ?
        "#,
        reason,
        now,
        approval_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    // p2p_cmd_id is TEXT NOT NULL → String
    sqlx::query!(
        r#"
        UPDATE p2p_cli_commands
        SET    status = 'rejected', error_message = ?, resolved_at = ?
        WHERE  id = ?
        "#,
        reason,
        now,
        approval.p2p_cmd_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(format!(
        "Rejected command approval {}: {}",
        approval_id, reason
    ))
}

/// List all pending approvals (supervised mode queue).
#[tauri::command]
pub async fn p2p_cli_list_approvals(
    state: State<'_, AppState>,
) -> Result<Vec<P2pCliApproval>, String> {
    let rows = sqlx::query!(
        r#"
        SELECT id, p2p_cmd_id, peer_id, peer_label, command, target_agent,
               execution_intent, permission_ceiling, governance_scope,
               audit_hash, received_at
        FROM   p2p_cli_approvals
        WHERE  status = 'pending'
        ORDER  BY received_at ASC
        "#
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows
        .into_iter()
        .map(|row| P2pCliApproval {
            // id is PRIMARY KEY — may be Option<String> in sqlx SQLite inference
            id: row.id.unwrap_or_default(),
            p2p_cmd_id: row.p2p_cmd_id,     // TEXT NOT NULL → String
            peer_id: row.peer_id,           // TEXT NOT NULL → String
            peer_label: row.peer_label,     // TEXT NOT NULL DEFAULT '' → String
            command: row.command,           // TEXT NOT NULL → String
            target_agent: row.target_agent, // TEXT NOT NULL → String
            execution_intent: row.execution_intent, // TEXT NOT NULL → String
            permission_ceiling: row.permission_ceiling, // TEXT NOT NULL → String
            governance_scope: row.governance_scope, // TEXT NOT NULL → String
            audit_hash: row.audit_hash,     // TEXT NOT NULL → String
            received_at: row.received_at,   // TEXT NOT NULL → String
        })
        .collect())
}

/// Send a CLI command to a connected peer.
#[tauri::command]
pub async fn p2p_cli_send(
    state: State<'_, AppState>,
    peer_id: String,
    command: String,
    target_agent: String,
    execution_intent: String,
    permission_ceiling: Option<String>,
) -> Result<P2pCliDispatchResult, String> {
    ensure_p2p_cli_execution_available()?;
    let peer_cfg = get_peer_cli_config(&peer_id, &*state.pool).await?;
    if !peer_cfg.cli_enabled {
        return Err(format!(
            "Peer {} does not have CLI enabled (trust level: {})",
            peer_id, peer_cfg.cli_trust_level
        ));
    }

    let ceiling = permission_ceiling.unwrap_or_else(|| "read_only".into());
    let valid_ceilings = [
        "read_only",
        "suggest_only",
        "execute_governed",
        "execute_autonomous",
    ];
    if !valid_ceilings.contains(&ceiling.as_str()) {
        return Err(format!("Invalid permission_ceiling '{}'", ceiling));
    }

    let cmd_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let mut hasher = Sha256::new();
    hasher.update(cmd_id.as_bytes());
    hasher.update(b"|");
    hasher.update(now.as_bytes());
    let prov_sig = format!("local:{}", hex::encode(hasher.finalize()));

    let mut hasher2 = Sha256::new();
    hasher2.update(peer_id.as_bytes());
    hasher2.update(b"|cli-federation|");
    hasher2.update(now.as_bytes());
    let trust_sig = hex::encode(hasher2.finalize());

    let governance_scope = "local:governance_pipeline:v1".to_string();

    let audit_hash = compute_envelope_hash(
        &cmd_id,
        &peer_id,
        &command,
        &target_agent,
        &execution_intent,
        &ceiling,
        &prov_sig,
        &trust_sig,
        &governance_scope,
        &now,
    );

    let cmd_db_id = Uuid::new_v4().to_string();
    sqlx::query!(
        r#"
        INSERT INTO p2p_cli_commands
            (id, peer_id, direction, trust_level, trust_domain, command,
             target_agent, execution_intent, permission_ceiling,
             provenance_sig, trust_sig, governance_scope, audit_hash,
             status, issued_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        "#,
        cmd_db_id,
        peer_id,
        "outbound",
        peer_cfg.cli_trust_level,
        "p2p",
        command,
        target_agent,
        execution_intent,
        ceiling,
        prov_sig,
        trust_sig,
        governance_scope,
        audit_hash,
        "pending",
        now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    let envelope = P2pCliCommandEnvelope {
        command_id: cmd_id.clone(),
        peer_id: peer_id.clone(),
        command: command.clone(),
        target_agent: target_agent.clone(),
        flags_json: "{}".into(),
        execution_intent: execution_intent.clone(),
        permission_ceiling: ceiling.clone(),
        provenance_sig: prov_sig,
        trust_sig,
        governance_scope,
        audit_hash,
        issued_at: now.clone(),
    };

    let envelope_json =
        serde_json::to_string(&envelope).map_err(|e| format!("Serialization error: {}", e))?;

    sqlx::query!(
        "UPDATE p2p_cli_commands SET status = 'executing' WHERE id = ?",
        cmd_db_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(P2pCliDispatchResult {
        command_id: cmd_id,
        status: "dispatched".into(),
        message: format!(
            "Command dispatched to peer {} via {} trust lane",
            peer_cfg.peer_label, peer_cfg.cli_trust_level
        ),
        result: Some(envelope_json),
        approval_id: None,
    })
}

/// List CLI command history for a specific peer (or all peers if peer_id is empty).
#[tauri::command]
pub async fn p2p_cli_list_commands(
    state: State<'_, AppState>,
    peer_id: String,
    limit: Option<i64>,
) -> Result<Vec<P2pCliCommandSummary>, String> {
    let lim = limit.unwrap_or(50).min(500);

    // Split branches into typed Vec<P2pCliCommandSummary> immediately to avoid
    // sqlx anonymous Record type mismatch between the two query! invocations.
    let summaries: Vec<P2pCliCommandSummary> = if peer_id.is_empty() {
        sqlx::query!(
            r#"
            SELECT id, peer_id, direction, trust_level, command, target_agent,
                   execution_intent, status, result, error_message, issued_at, resolved_at
            FROM   p2p_cli_commands
            ORDER  BY issued_at DESC
            LIMIT  ?
            "#,
            lim
        )
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?
        .into_iter()
        .map(|row| P2pCliCommandSummary {
            id: row.id.unwrap_or_default(),
            peer_id: row.peer_id,
            direction: row.direction,
            trust_level: row.trust_level,
            command: row.command,
            target_agent: row.target_agent,
            execution_intent: row.execution_intent,
            status: row.status,
            result: row.result,
            error_message: row.error_message,
            issued_at: row.issued_at,
            resolved_at: row.resolved_at,
        })
        .collect()
    } else {
        sqlx::query!(
            r#"
            SELECT id, peer_id, direction, trust_level, command, target_agent,
                   execution_intent, status, result, error_message, issued_at, resolved_at
            FROM   p2p_cli_commands
            WHERE  peer_id = ?
            ORDER  BY issued_at DESC
            LIMIT  ?
            "#,
            peer_id,
            lim
        )
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?
        .into_iter()
        .map(|row| P2pCliCommandSummary {
            id: row.id.unwrap_or_default(),
            peer_id: row.peer_id,
            direction: row.direction,
            trust_level: row.trust_level,
            command: row.command,
            target_agent: row.target_agent,
            execution_intent: row.execution_intent,
            status: row.status,
            result: row.result,
            error_message: row.error_message,
            issued_at: row.issued_at,
            resolved_at: row.resolved_at,
        })
        .collect()
    };

    Ok(summaries)
}

/// Report local compute availability to federated peers.
#[tauri::command]
pub async fn p2p_cli_compute_status(
    state: State<'_, AppState>,
) -> Result<P2pComputeStatus, String> {
    // app_config.value is TEXT NOT NULL → query_scalar returns Option<String> from fetch_optional
    let peer_id = sqlx::query_scalar!("SELECT value FROM app_config WHERE key = 'p2p_peer_id'")
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?
        .unwrap_or_else(|| "local".into());

    // Get list of locally available Ollama models
    // Note: models table has model_name TEXT NOT NULL, source_class TEXT
    let models: Vec<String> = sqlx::query_scalar!(
        r#"
        SELECT model_name FROM models
        WHERE  source_class = 'local_ollama'
        ORDER  BY model_name
        "#
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(P2pComputeStatus {
        peer_id,
        vram_total_mb: 0, // populated by hardware_scanner when available
        vram_free_mb: 0,
        cpu_cores: std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(1),
        cpu_load_percent: 0.0, // populated by performance_monitor when available
        local_models: models,
        accepting_jobs: false,
        max_concurrent: 0,
        unavailable_reason: Some(P2P_CLI_EXECUTION_UNAVAILABLE.into()),
        reported_at: Utc::now().to_rfc3339(),
    })
}

/// Build a complete P2P CLI command envelope for outbound transmission.
#[tauri::command]
pub async fn p2p_cli_build_envelope(
    peer_id: String,
    command: String,
    target_agent: String,
    execution_intent: String,
    permission_ceiling: String,
) -> Result<P2pCliCommandEnvelope, String> {
    ensure_p2p_cli_execution_available()?;
    let valid_ceilings = [
        "read_only",
        "suggest_only",
        "execute_governed",
        "execute_autonomous",
    ];
    if !valid_ceilings.contains(&permission_ceiling.as_str()) {
        return Err(format!(
            "Invalid permission_ceiling '{}'",
            permission_ceiling
        ));
    }

    let cmd_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let mut h = Sha256::new();
    h.update(cmd_id.as_bytes());
    h.update(b"|");
    h.update(now.as_bytes());
    let prov_sig = format!("local:{}", hex::encode(h.finalize()));

    let mut h2 = Sha256::new();
    h2.update(peer_id.as_bytes());
    h2.update(b"|cli-federation|");
    h2.update(now.as_bytes());
    let trust_sig = hex::encode(h2.finalize());

    let governance_scope = "local:governance_pipeline:v1".to_string();

    let audit_hash = compute_envelope_hash(
        &cmd_id,
        &peer_id,
        &command,
        &target_agent,
        &execution_intent,
        &permission_ceiling,
        &prov_sig,
        &trust_sig,
        &governance_scope,
        &now,
    );

    Ok(P2pCliCommandEnvelope {
        command_id: cmd_id,
        peer_id,
        command,
        target_agent,
        flags_json: "{}".into(),
        execution_intent,
        permission_ceiling,
        provenance_sig: prov_sig,
        trust_sig,
        governance_scope,
        audit_hash,
        issued_at: now,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI Bus dispatch (bridges P2P commands into the local execution fabric)
// ─────────────────────────────────────────────────────────────────────────────

/// Dispatch an approved/pre-trusted P2P command through the local CLI Bus.
async fn dispatch_to_cli_bus(
    _command: &str,
    _target_agent: &str,
    _execution_intent: &str,
    _permission_ceiling: &str,
    _peer_id: &str,
    _trust_level: &str,
    _pool: &SqlitePool,
) -> Result<String, String> {
    Err(P2P_CLI_EXECUTION_UNAVAILABLE.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn envelope() -> P2pCliCommandEnvelope {
        let mut env = P2pCliCommandEnvelope {
            command_id: "command-1".into(),
            peer_id: "peer-1".into(),
            command: "status".into(),
            target_agent: "@more-ai/p2p".into(),
            flags_json: "{}".into(),
            execution_intent: "Inspect peer state".into(),
            permission_ceiling: "read_only".into(),
            provenance_sig: "peer-signature".into(),
            trust_sig: "session-trust-signature".into(),
            governance_scope: "governance-scope".into(),
            audit_hash: String::new(),
            issued_at: "2026-06-01T00:00:00Z".into(),
        };
        env.audit_hash = compute_envelope_hash(
            &env.command_id,
            &env.peer_id,
            &env.command,
            &env.target_agent,
            &env.execution_intent,
            &env.permission_ceiling,
            &env.provenance_sig,
            &env.trust_sig,
            &env.governance_scope,
            &env.issued_at,
        );
        env
    }

    #[test]
    fn envelope_validation_rejects_missing_hash() {
        let mut env = envelope();
        env.audit_hash.clear();

        let error = validate_provenance_fields(&env).expect_err("missing audit hash must fail");
        assert!(error.contains("audit_hash"));
    }

    #[test]
    fn envelope_validation_rejects_invalid_hash() {
        let mut env = envelope();
        env.audit_hash = "invalid".into();

        let error = verify_envelope_hash(&env).expect_err("invalid audit hash must fail");
        assert!(error.contains("audit_hash mismatch"));
    }

    #[test]
    fn envelope_validation_accepts_matching_hash_but_execution_remains_unavailable() {
        let env = envelope();
        validate_provenance_fields(&env).expect("complete envelope fields");
        verify_envelope_hash(&env).expect("matching envelope hash");

        let error = ensure_p2p_cli_execution_available()
            .expect_err("P2P CLI execution must remain disabled");
        assert_eq!(error, P2P_CLI_EXECUTION_UNAVAILABLE);
    }
}
