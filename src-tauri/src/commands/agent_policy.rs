// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_policy.rs — CRUD commands for the agent_command_policies table.
//!
//! Implements ARCH-001-E: DB-backed deny-by-default policy engine UI layer.
//!
//! Commands:
//!   list_agent_policies          → Vec<AgentPolicy>
//!   add_agent_policy             → AgentPolicy (with generated id + timestamps)
//!   update_agent_policy          → ()
//!   delete_agent_policy          → ()
//!   reset_agent_policies_to_defaults → ()

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::AppState;

// ── Data types ─────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentPolicy {
    pub id: String,
    pub command_pattern: String,
    /// "allow" | "deny" | "require_approval"
    pub action: String,
    pub actor_scope: String,
    pub reason: String,
    /// 1 = write to audit chain when matched, 0 = silent
    pub audit_chain: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
pub struct NewAgentPolicy {
    pub command_pattern: String,
    pub action: String,
    pub actor_scope: Option<String>,
    pub reason: Option<String>,
    pub audit_chain: Option<i64>,
}

#[derive(Deserialize)]
pub struct UpdateAgentPolicy {
    pub id: String,
    pub command_pattern: Option<String>,
    pub action: Option<String>,
    pub actor_scope: Option<String>,
    pub reason: Option<String>,
    pub audit_chain: Option<i64>,
}

// ── Default seed rows ──────────────────────────────────────────────────────────

const DEFAULT_POLICIES: &[(&str, &str, &str, &str, i64)] = &[
    // (id, pattern, action, reason, audit_chain)
    (
        "policy-default-deny",
        "*",
        "require_approval",
        "Unknown command — requires user approval",
        1,
    ),
    (
        "policy-allow-git-all",
        "git *",
        "require_approval",
        "Unknown or mutating Git command — requires explicit user approval",
        1,
    ),
    (
        "policy-allow-git-st",
        "git status *",
        "allow",
        "Safe read-only git command",
        0,
    ),
    (
        "policy-allow-git-log",
        "git log *",
        "allow",
        "Safe read-only git command",
        0,
    ),
    (
        "policy-allow-git-dif",
        "git diff *",
        "allow",
        "Safe read-only git command",
        0,
    ),
    (
        "policy-allow-cargo-ch",
        "cargo check",
        "allow",
        "Safe Rust build check",
        0,
    ),
    (
        "policy-allow-cargo-cl",
        "cargo clippy",
        "allow",
        "Safe Rust lint check",
        0,
    ),
    (
        "policy-allow-cargo-test",
        "cargo test *",
        "allow",
        "Rust test runner",
        0,
    ),
    (
        "policy-allow-cargo-run",
        "cargo run *",
        "allow",
        "Rust binary runner",
        0,
    ),
    (
        "policy-allow-npm-run",
        "npm run *",
        "allow",
        "npm script runner",
        0,
    ),
    (
        "policy-allow-npx",
        "npx *",
        "allow",
        "npx command runner",
        0,
    ),
    (
        "policy-allow-ls",
        "ls *",
        "allow",
        "Safe directory listing",
        0,
    ),
    (
        "policy-allow-ls-bare",
        "ls",
        "allow",
        "Safe directory listing",
        0,
    ),
    (
        "policy-allow-dir",
        "dir *",
        "allow",
        "Windows directory listing",
        0,
    ),
    (
        "policy-allow-dir-bare",
        "dir",
        "allow",
        "Windows directory listing",
        0,
    ),
    ("policy-allow-pwd", "pwd", "allow", "Safe path query", 0),
    (
        "policy-allow-echo",
        "echo *",
        "allow",
        "Safe echo output",
        0,
    ),
    (
        "policy-approve-cat",
        "cat *",
        "require_approval",
        "File read — requires user approval",
        1,
    ),
    (
        "policy-allow-type",
        "type *",
        "allow",
        "Windows file read",
        0,
    ),
];

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// Return all rows in the agent_command_policies table, sorted by created_at.
#[tauri::command]
pub async fn list_agent_policies(state: State<'_, AppState>) -> Result<Vec<AgentPolicy>, String> {
    let rows = sqlx::query!(
        "SELECT id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at
           FROM agent_command_policies
          ORDER BY created_at ASC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("list_agent_policies: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| AgentPolicy {
            id: r.id.unwrap_or_default(),
            command_pattern: r.command_pattern,
            action: r.action,
            actor_scope: r.actor_scope,
            reason: r.reason,
            audit_chain: r.audit_chain,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
        .collect())
}

/// Add a new policy row. Generates a UUID id and timestamps automatically.
/// Returns the fully hydrated AgentPolicy record.
#[tauri::command]
pub async fn add_agent_policy(
    state: State<'_, AppState>,
    policy: NewAgentPolicy,
) -> Result<AgentPolicy, String> {
    // Validate action
    match policy.action.as_str() {
        "allow" | "deny" | "require_approval" => {}
        other => {
            return Err(format!(
                "add_agent_policy: invalid action '{other}' — must be allow|deny|require_approval"
            ))
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let actor_scope = policy.actor_scope.unwrap_or_else(|| "all".to_string());
    let reason = policy.reason.unwrap_or_default();
    let audit_chain = policy.audit_chain.unwrap_or(1);
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query!(
        "INSERT INTO agent_command_policies
             (id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        policy.command_pattern,
        policy.action,
        actor_scope,
        reason,
        audit_chain,
        now,
        now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("add_agent_policy: {e}"))?;

    Ok(AgentPolicy {
        id,
        command_pattern: policy.command_pattern,
        action: policy.action,
        actor_scope,
        reason,
        audit_chain,
        created_at: now.clone(),
        updated_at: now,
    })
}

/// Update one or more fields on an existing policy row by id.
/// Only fields present in the payload are changed; others remain as-is.
#[tauri::command]
pub async fn update_agent_policy(
    state: State<'_, AppState>,
    update: UpdateAgentPolicy,
) -> Result<(), String> {
    // Validate action if being changed
    if let Some(ref a) = update.action {
        match a.as_str() {
            "allow" | "deny" | "require_approval" => {}
            other => return Err(format!("update_agent_policy: invalid action '{other}'")),
        }
    }

    let now = chrono::Utc::now().to_rfc3339();

    // Fetch current row to apply partial update
    let current = sqlx::query!(
        "SELECT command_pattern, action, actor_scope, reason, audit_chain
           FROM agent_command_policies WHERE id = ?",
        update.id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("update_agent_policy fetch: {e}"))?
    .ok_or_else(|| format!("update_agent_policy: policy '{}' not found", update.id))?;

    let command_pattern = update.command_pattern.unwrap_or(current.command_pattern);
    let action = update.action.unwrap_or(current.action);
    let actor_scope = update.actor_scope.unwrap_or(current.actor_scope);
    let reason = update.reason.unwrap_or(current.reason);
    let audit_chain = update.audit_chain.unwrap_or(current.audit_chain);

    sqlx::query!(
        "UPDATE agent_command_policies
            SET command_pattern = ?,
                action          = ?,
                actor_scope     = ?,
                reason          = ?,
                audit_chain     = ?,
                updated_at      = ?
          WHERE id = ?",
        command_pattern,
        action,
        actor_scope,
        reason,
        audit_chain,
        now,
        update.id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("update_agent_policy: {e}"))?;

    Ok(())
}

/// Delete a policy row by id. Returns an error if the id doesn't exist.
#[tauri::command]
pub async fn delete_agent_policy(
    state: State<'_, AppState>,
    policy_id: String,
) -> Result<(), String> {
    let result = sqlx::query!("DELETE FROM agent_command_policies WHERE id = ?", policy_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("delete_agent_policy: {e}"))?;

    if result.rows_affected() == 0 {
        return Err(format!(
            "delete_agent_policy: policy '{policy_id}' not found"
        ));
    }
    Ok(())
}

/// Delete all existing policies and re-seed with the built-in defaults.
/// This is a destructive reset — any custom policies are permanently removed.
#[tauri::command]
pub async fn reset_agent_policies_to_defaults(state: State<'_, AppState>) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();

    // Remove all custom and default rows
    sqlx::query!("DELETE FROM agent_command_policies")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("reset_agent_policies: DELETE failed: {e}"))?;

    // Re-insert all default rows
    for (id, pattern, action, reason, audit_chain) in DEFAULT_POLICIES {
        sqlx::query!(
            "INSERT INTO agent_command_policies
                 (id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at)
             VALUES (?, ?, ?, 'all', ?, ?, ?, ?)",
            id, pattern, action, reason, audit_chain, now, now
        )
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("reset_agent_policies: INSERT {id} failed: {e}"))?;
    }

    Ok(())
}
