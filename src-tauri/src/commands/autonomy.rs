// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/autonomy.rs — Phase 20B Bounded Autonomy Guardrails
//! ==============================================================
//! Execution Profiles (Full Auto / Supervised / Manual Gate / Time-Boxed),
//! RBAC-Lite user roles, P2P sharing policy, and EU AI Act compliance mode.
//!
//! Profiles are queried by the executor, hardware phases (41/42), and any
//! phase that must respect the human-approval invariant before acting.

use serde::{Deserialize, Serialize};

use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ExecutionProfile {
    pub id: String,
    pub name: String,
    pub profile_type: String,
    pub timeout_secs: i64,
    pub applies_to: String,
    pub active: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserRow {
    pub id: String,
    pub username: String,
    pub role: String,
    pub display_name: Option<String>,
    pub created_at: String,
    pub last_active: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SharingPolicy {
    pub allow_local_llm: bool,
    pub allow_paid_api: bool,
    pub allow_cloud_relay: bool,
    pub eu_ai_act_mode: bool,
    pub updated_at: String,
}

#[derive(Serialize)]
pub struct ComplianceReport {
    pub generated_at: String,
    pub eu_ai_act_mode: bool,
    pub active_profiles: Vec<ExecutionProfile>,
    pub user_count: usize,
    pub sharing_policy: SharingPolicy,
    pub markdown: String,
}

// ── Execution Profile Commands ────────────────────────────────────────────────

#[tauri::command]
pub async fn list_execution_profiles(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ExecutionProfile>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, profile_type, timeout_secs, applies_to, active FROM execution_profiles ORDER BY applies_to, name"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            use sqlx::Row;
            ExecutionProfile {
                id: r.get("id"),
                name: r.get("name"),
                profile_type: r.get("profile_type"),
                timeout_secs: r.get("timeout_secs"),
                applies_to: r.get("applies_to"),
                active: r.get::<i64, _>("active") != 0,
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_active_profile(
    state: tauri::State<'_, AppState>,
    applies_to: String,
) -> Result<ExecutionProfile, String> {
    let pool = &*state.pool;

    // Check applies_to-specific profile first, then fall back to 'all'
    let row = sqlx::query(
        "SELECT id, name, profile_type, timeout_secs, applies_to, active
         FROM execution_profiles
         WHERE active = 1 AND (applies_to = ? OR applies_to = 'all')
         ORDER BY CASE applies_to WHEN ? THEN 0 ELSE 1 END
         LIMIT 1",
    )
    .bind(&applies_to)
    .bind(&applies_to)
    .fetch_one(pool)
    .await
    .map_err(|_| format!("No active profile found for '{applies_to}'"))?;

    use sqlx::Row;
    Ok(ExecutionProfile {
        id: row.get("id"),
        name: row.get("name"),
        profile_type: row.get("profile_type"),
        timeout_secs: row.get("timeout_secs"),
        applies_to: row.get("applies_to"),
        active: true,
    })
}

#[tauri::command]
pub async fn set_active_profile(
    state: tauri::State<'_, AppState>,
    applies_to: String,
    profile_type: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Deactivate all profiles for this applies_to scope
    sqlx::query("UPDATE execution_profiles SET active = 0 WHERE applies_to = ?")
        .bind(&applies_to)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    // Activate the chosen profile_type for this scope
    let updated = sqlx::query(
        "UPDATE execution_profiles SET active = 1 WHERE applies_to = ? AND profile_type = ?",
    )
    .bind(&applies_to)
    .bind(&profile_type)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    if updated.rows_affected() == 0 {
        return Err(format!(
            "No profile '{profile_type}' found for scope '{applies_to}'"
        ));
    }

    Ok(())
}

#[tauri::command]
pub async fn update_profile_timeout(
    state: tauri::State<'_, AppState>,
    applies_to: String,
    timeout_secs: i64,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE execution_profiles SET timeout_secs = ? WHERE applies_to = ? AND profile_type = 'time_boxed'"
    )
    .bind(timeout_secs)
    .bind(&applies_to)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── RBAC Commands ─────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_users(state: tauri::State<'_, AppState>) -> Result<Vec<UserRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, username, role, display_name, created_at, last_active FROM users ORDER BY created_at"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            use sqlx::Row;
            UserRow {
                id: r.get("id"),
                username: r.get("username"),
                role: r.get("role"),
                display_name: r.get("display_name"),
                created_at: r.get("created_at"),
                last_active: r.get("last_active"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn add_user(
    state: tauri::State<'_, AppState>,
    username: String,
    role: String,
    display_name: Option<String>,
) -> Result<UserRow, String> {
    let valid_roles = ["admin", "builder", "operator", "auditor"];
    if !valid_roles.contains(&role.as_str()) {
        return Err(format!(
            "Invalid role '{role}'. Must be: {}",
            valid_roles.join(", ")
        ));
    }

    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query(
        "INSERT INTO users (id, username, role, display_name, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&username)
    .bind(&role)
    .bind(&display_name)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            "Username already exists".to_string()
        } else {
            e.to_string()
        }
    })?;

    Ok(UserRow {
        id,
        username,
        role,
        display_name,
        created_at: now,
        last_active: None,
    })
}

#[tauri::command]
pub async fn update_user_role(
    state: tauri::State<'_, AppState>,
    id: String,
    role: String,
) -> Result<(), String> {
    let valid_roles = ["admin", "builder", "operator", "auditor"];
    if !valid_roles.contains(&role.as_str()) {
        return Err(format!("Invalid role '{role}'"));
    }
    sqlx::query("UPDATE users SET role = ? WHERE id = ?")
        .bind(&role)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn remove_user(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    // Cannot remove the default admin
    if id == "00000000-0000-0000-0000-000000000001" {
        return Err("Cannot remove the default administrator account".to_string());
    }
    sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Sharing Policy Commands ───────────────────────────────────────────────────

#[tauri::command]
pub async fn get_sharing_policy(
    state: tauri::State<'_, AppState>,
) -> Result<SharingPolicy, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT allow_local_llm, allow_paid_api, allow_cloud_relay, eu_ai_act_mode, updated_at
         FROM sharing_policy WHERE id = 'singleton'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(SharingPolicy {
        allow_local_llm: row.get::<i64, _>("allow_local_llm") != 0,
        allow_paid_api: row.get::<i64, _>("allow_paid_api") != 0,
        allow_cloud_relay: row.get::<i64, _>("allow_cloud_relay") != 0,
        eu_ai_act_mode: row.get::<i64, _>("eu_ai_act_mode") != 0,
        updated_at: row.get("updated_at"),
    })
}

#[tauri::command]
pub async fn update_sharing_policy(
    state: tauri::State<'_, AppState>,
    allow_local_llm: bool,
    allow_paid_api: bool,
    allow_cloud_relay: bool,
    eu_ai_act_mode: bool,
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "UPDATE sharing_policy SET allow_local_llm = ?, allow_paid_api = ?, allow_cloud_relay = ?, eu_ai_act_mode = ?, updated_at = ? WHERE id = 'singleton'"
    )
    .bind(if allow_local_llm   { 1i64 } else { 0 })
    .bind(if allow_paid_api    { 1i64 } else { 0 })
    .bind(if allow_cloud_relay { 1i64 } else { 0 })
    .bind(if eu_ai_act_mode    { 1i64 } else { 0 })
    .bind(&now)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── Compliance Report ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn generate_compliance_report(
    state: tauri::State<'_, AppState>,
) -> Result<ComplianceReport, String> {
    let profiles = list_execution_profiles(state.clone()).await?;
    let users = list_users(state.clone()).await?;
    let policy = get_sharing_policy(state.clone()).await?;
    let active = profiles
        .iter()
        .filter(|p| p.active)
        .cloned()
        .collect::<Vec<_>>();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let profile_lines: String = active
        .iter()
        .map(|p| {
            format!(
                "- **{}** (scope: `{}`, type: `{}`{})\n",
                p.name,
                p.applies_to,
                p.profile_type,
                if p.timeout_secs > 0 {
                    format!(", timeout: {}s", p.timeout_secs)
                } else {
                    String::new()
                }
            )
        })
        .collect();

    let user_lines: String = users
        .iter()
        .map(|u| format!("- `{}` — role: **{}**\n", u.username, u.role))
        .collect();

    let markdown = format!(
        r#"# More AI — Compliance Report
Generated: {now}

## EU AI Act Compliance Mode
{eu_mode}

## Active Execution Profiles
{profile_lines}
## RBAC Users ({user_count})
{user_lines}
## Sharing Policy
- Local LLM sharing: {local_llm}
- Paid API sharing: {paid}
- Cloud relay: {cloud}

## Invariants
- Supervised/Manual Gate profiles cannot self-promote to Full Auto
- All hardware operations require Manual Gate or stricter
- Governance folder hash recorded in every session
- All escalations logged with agent proposed action + user decision
"#,
        now = now,
        eu_mode = if policy.eu_ai_act_mode {
            "**Enabled** — high-risk tasks require human oversight per Art. 13/14"
        } else {
            "Disabled"
        },
        profile_lines = profile_lines,
        user_count = users.len(),
        user_lines = user_lines,
        local_llm = if policy.allow_local_llm {
            "Allowed"
        } else {
            "Blocked"
        },
        paid = if policy.allow_paid_api {
            "Allowed (override)"
        } else {
            "Blocked (default)"
        },
        cloud = if policy.allow_cloud_relay {
            "Allowed"
        } else {
            "Blocked (default)"
        },
    );

    Ok(ComplianceReport {
        generated_at: now,
        eu_ai_act_mode: policy.eu_ai_act_mode,
        active_profiles: active,
        user_count: users.len(),
        sharing_policy: policy,
        markdown,
    })
}
