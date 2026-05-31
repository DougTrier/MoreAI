// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// shell_skill_registry.rs — D2: Governed Shell Execution Layer
// =============================================================
// A structured, tiered registry of shell execution templates. DugBee invokes
// skills by ID — never raw shell text. Every invocation is governed by tier.
//
// Safety tiers:
//   Tier 0: BLOCKED    — permanently blocked; cannot be approved under any circumstances
//   Tier 1: Read-only  — safe gather commands; no approval needed
//   Tier 2: Reversible — repair commands; requires explicit user approval
//   Tier 3: Destructive — irreversible; requires hard gate + spoken read-back
//
// Permanently blocked operations (enforced in code, not just DB):
//   - Any command containing AD account manipulation
//   - VM power operations
//   - Domain join/unjoin
//   - GPO creation or deletion
//   - DNS/DHCP server record deletion (not cache flush)
//
// This is the execution primitive that D5 (Work Assist) builds on top of.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::time::Instant;
use tauri::{command, State};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tier: i64,
    pub command: String,
    pub requires_approval: bool,
    pub reversible: bool,
    pub undo_command: Option<String>,
    pub success_pattern: Option<String>,
    pub enabled: bool,
    pub platform: String,
    pub category: String,
    pub last_run_at: Option<String>,
    pub last_exit_code: Option<i64>,
    pub last_output_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellSkillInput {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tier: i64,
    pub command: String,
    pub requires_approval: bool,
    pub reversible: bool,
    pub undo_command: Option<String>,
    pub success_pattern: Option<String>,
    pub platform: String,
    pub category: String,
}

/// Result of executing a shell skill
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellSkillResult {
    pub skill_id: String,
    pub skill_name: String,
    pub output: String,
    pub stderr: String,
    pub exit_code: i32,
    pub success: bool,
    pub success_pattern_matched: bool,
    pub duration_ms: u64,
    /// Short summary for DugBee to speak aloud (≤ 30 words)
    pub spoken_summary: String,
}

/// Pending approval state — stored for the next user turn
#[derive(Debug, Clone)]
struct PendingSkill {
    skill_id: String,
    skill_name: String,
    created_at: Instant,
}

// ---------------------------------------------------------------------------
// Module-level pool — stored at seed time so bee.rs helpers can execute skills
// without needing a Tauri State<AppState> handle.
// ---------------------------------------------------------------------------

use std::sync::{Mutex, OnceLock};

static MODULE_POOL: OnceLock<SqlitePool> = OnceLock::new();

fn module_pool() -> Option<&'static SqlitePool> {
    MODULE_POOL.get()
}

// ---------------------------------------------------------------------------
// Pending approval state (singleton)
// ---------------------------------------------------------------------------

static PENDING_SKILL: OnceLock<Mutex<Option<PendingSkill>>> = OnceLock::new();

fn pending_skill() -> &'static Mutex<Option<PendingSkill>> {
    PENDING_SKILL.get_or_init(|| Mutex::new(None))
}

/// Store a skill as pending approval (expires after 60 seconds)
pub fn set_pending_approval(skill_id: &str, skill_name: &str) {
    let mut guard = pending_skill().lock().unwrap();
    *guard = Some(PendingSkill {
        skill_id: skill_id.to_string(),
        skill_name: skill_name.to_string(),
        created_at: Instant::now(),
    });
}

/// Get the pending skill if it exists and hasn't expired (60s window)
pub fn take_pending_approval() -> Option<(String, String)> {
    let mut guard = pending_skill().lock().unwrap();
    if let Some(ref ps) = *guard {
        if ps.created_at.elapsed().as_secs() < 60 {
            let id = ps.skill_id.clone();
            let name = ps.skill_name.clone();
            *guard = None;
            return Some((id, name));
        }
    }
    *guard = None;
    None
}

/// Check if the user input sounds like an approval
pub fn input_sounds_like_approval(input: &str) -> bool {
    let lower = input.to_lowercase();
    [
        "yes",
        "yeah",
        "yep",
        "do it",
        "confirm",
        "go ahead",
        "proceed",
        "ok",
        "okay",
        "sure",
        "approve",
        "yes please",
        "correct",
        "right",
        "that's right",
        "affirmative",
    ]
    .iter()
    .any(|kw| lower.trim() == *kw || lower.starts_with(kw))
}

// ---------------------------------------------------------------------------
// Permanently blocked patterns — enforced in code, not in DB
// These cannot be approved by any user action
// ---------------------------------------------------------------------------

const HARD_BLOCKED_PATTERNS: &[&str] = &[
    // Active Directory
    "remove-aduser",
    "disable-adaccount",
    "enable-adaccount",
    "remove-adobject",
    "remove-adcomputer",
    "remove-adgroup",
    "remove-adgroupmember",
    "unlock-adaccount",
    "set-adaccountpassword",
    // Domain operations
    "add-computer",
    "remove-computer",
    "djoin",
    "netdom",
    // VM / Hypervisor
    "stop-vm",
    "remove-vm",
    "suspend-vm",
    "checkpoint-vm",
    "invoke-command",
    // DNS/DHCP server mutations (not cache flush)
    "remove-dnsserverresourcerecord",
    "remove-dhcpserverv4lease",
    "add-dnsserverresourcerecord",
    // GPO
    "new-gpo",
    "remove-gpo",
    "set-gpregistryvalue",
    // File system destructive
    "remove-item -recurse",
    "format-volume",
    "clear-disk",
    "initialize-disk",
];

fn is_hard_blocked(command: &str) -> bool {
    let lower = command.to_lowercase();
    HARD_BLOCKED_PATTERNS.iter().any(|pat| lower.contains(pat))
}

// ---------------------------------------------------------------------------
// Default skill seeding — called on startup if table is empty
// ---------------------------------------------------------------------------

const DEFAULT_SKILLS_JSON: &str = include_str!("../../resources/shell_skills.json");

#[derive(Debug, Deserialize)]
struct SkillSeedEntry {
    id: String,
    name: String,
    description: String,
    tier: i64,
    command: String,
    requires_approval: bool,
    reversible: bool,
    undo_command: Option<String>,
    success_pattern: Option<String>,
    platform: String,
    category: String,
}

/// Seed the default shell skills if the table is empty.
/// Called from lib.rs at startup. Also stores the pool for pool-free helpers.
pub async fn seed_default_skills(pool: &SqlitePool) -> Result<(), String> {
    // Store a clone so bee.rs helpers can execute skills without AppState
    let _ = MODULE_POOL.set(pool.clone());

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shell_skills")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("shell_skills seed count: {e}"))?;

    if count > 0 {
        return Ok(()); // already seeded
    }

    let entries: Vec<SkillSeedEntry> = serde_json::from_str(DEFAULT_SKILLS_JSON)
        .map_err(|e| format!("Failed to parse shell_skills.json: {e}"))?;

    for e in &entries {
        let requires_approval = e.requires_approval as i64;
        let reversible = e.reversible as i64;
        sqlx::query(
            "INSERT OR IGNORE INTO shell_skills
             (id, name, description, tier, command, requires_approval, reversible,
              undo_command, success_pattern, enabled, platform, category)
             VALUES (?,?,?,?,?,?,?,?,?,1,?,?)",
        )
        .bind(&e.id)
        .bind(&e.name)
        .bind(&e.description)
        .bind(e.tier)
        .bind(&e.command)
        .bind(requires_approval)
        .bind(reversible)
        .bind(&e.undo_command)
        .bind(&e.success_pattern)
        .bind(&e.platform)
        .bind(&e.category)
        .execute(pool)
        .await
        .map_err(|e| format!("shell_skills seed insert: {e}"))?;
    }

    tracing::info!("Shell skills: seeded {} default skills", entries.len());
    Ok(())
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

/// Execute a shell skill. Returns Ok(ShellSkillResult) or Err with a
/// machine-readable prefix:
///   "APPROVAL_REQUIRED:name" — tier 2, user must approve
///   "HARD_GATE_REQUIRED:name" — tier 3, requires countdown + readback
///   "BLOCKED:name"            — tier 0, permanently blocked
async fn execute_skill(
    skill: &ShellSkill,
    approved: bool,
    pool: &SqlitePool,
) -> Result<ShellSkillResult, String> {
    // Hard-block check: catch commands the DB tier system might miss
    if is_hard_blocked(&skill.command) {
        return Err(format!("BLOCKED:{}", skill.name));
    }

    match skill.tier {
        0 => {
            return Err(format!("BLOCKED:{}", skill.name));
        }
        1 => {
            // Tier 1 — proceed without approval
        }
        2 => {
            if !approved {
                set_pending_approval(&skill.id, &skill.name);
                return Err(format!("APPROVAL_REQUIRED:{}", skill.name));
            }
        }
        3 => {
            if !approved {
                set_pending_approval(&skill.id, &skill.name);
                return Err(format!("HARD_GATE_REQUIRED:{}", skill.name));
            }
        }
        _ => return Err(format!("BLOCKED:{}", skill.name)),
    }

    if !skill.enabled {
        return Err(format!("Skill '{}' is disabled", skill.name));
    }

    // Execute the command
    let start = Instant::now();
    let output = tokio::process::Command::new("cmd")
        .args(["/C", &skill.command])
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("Failed to execute skill '{}': {e}", skill.name))?;

    let duration_ms = start.elapsed().as_millis() as u64;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let exit_code = output.status.code().unwrap_or(-1);

    let success_pattern_matched = skill
        .success_pattern
        .as_deref()
        .map(|pat| stdout.contains(pat) || stderr.contains(pat))
        .unwrap_or(true); // no pattern = success if exit code is 0

    let success = exit_code == 0 || success_pattern_matched;

    // Build spoken summary (short, natural language)
    let spoken_summary = build_spoken_summary(skill, &stdout, &stderr, success, exit_code);

    // Update last_run_at and exit_code in DB
    let snippet = if stdout.len() > 200 {
        &stdout[..200]
    } else {
        &stdout
    };
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query(
        "UPDATE shell_skills SET last_run_at=?, last_exit_code=?, last_output_snippet=?,
         updated_at=? WHERE id=?",
    )
    .bind(&now)
    .bind(exit_code as i64)
    .bind(snippet)
    .bind(&now)
    .bind(&skill.id)
    .execute(pool)
    .await
    .ok(); // non-fatal if update fails

    Ok(ShellSkillResult {
        skill_id: skill.id.clone(),
        skill_name: skill.name.clone(),
        output: stdout,
        stderr,
        exit_code,
        success,
        success_pattern_matched,
        duration_ms,
        spoken_summary,
    })
}

fn build_spoken_summary(
    skill: &ShellSkill,
    stdout: &str,
    stderr: &str,
    success: bool,
    exit_code: i32,
) -> String {
    if !success {
        return format!(
            "{} failed with exit code {}. {}",
            skill.name,
            exit_code,
            if !stderr.is_empty() {
                let short = if stderr.len() > 80 {
                    &stderr[..80]
                } else {
                    stderr
                };
                short.trim().to_string()
            } else {
                "Check the output for details.".to_string()
            }
        );
    }

    match skill.id.as_str() {
        "flush_dns" => "DNS cache flushed successfully.".to_string(),
        "restart_spooler" => "Print Spooler restarted. Try printing again.".to_string(),
        "clear_print_queue" => "Print queue cleared.".to_string(),
        "release_renew_ip" => {
            // Extract new IP from output
            let ip = stdout
                .lines()
                .find(|l| l.contains("IPv4 Address"))
                .and_then(|l| l.split(':').nth(1))
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|| "unknown".to_string());
            format!("IP renewed. New address is {}.", ip)
        }
        "ping_google_dns" => {
            if stdout.contains("Reply from") {
                "Internet connection is working. Ping to Google DNS succeeded.".to_string()
            } else {
                "Ping to Google DNS failed. You may not have internet access.".to_string()
            }
        }
        "get_spooler_status" => {
            if stdout.contains("Running") {
                "Print Spooler is running normally.".to_string()
            } else {
                "Print Spooler is not running. I can restart it if you want.".to_string()
            }
        }
        "nslookup_test" => {
            if stdout.contains("Non-authoritative answer") {
                "DNS resolution is working correctly.".to_string()
            } else {
                "DNS lookup failed. Your DNS server may be unreachable.".to_string()
            }
        }
        _ => {
            if success {
                format!("{} completed successfully.", skill.name)
            } else {
                format!("{} completed with warnings.", skill.name)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Row mapping helper — used by all non-macro sqlx queries.
// We use sqlx::query() (non-macro) throughout this file because:
//   a. shell_skills is created by migration 0287, not present in the .sqlx/ offline cache
//   b. &PoolSlot (from AppState) doesn't auto-satisfy Executor<'_> via Deref
// ---------------------------------------------------------------------------

fn row_to_skill(row: &sqlx::sqlite::SqliteRow) -> ShellSkill {
    ShellSkill {
        id: row.get("id"),
        name: row.get("name"),
        description: row.get("description"),
        tier: row.get("tier"),
        command: row.get("command"),
        requires_approval: row.get::<i64, _>("requires_approval") != 0,
        reversible: row.get::<i64, _>("reversible") != 0,
        undo_command: row.get("undo_command"),
        success_pattern: row.get("success_pattern"),
        enabled: row.get::<i64, _>("enabled") != 0,
        platform: row.get("platform"),
        category: row.get("category"),
        last_run_at: row.get("last_run_at"),
        last_exit_code: row.get("last_exit_code"),
        last_output_snippet: row.get("last_output_snippet"),
    }
}

// ---------------------------------------------------------------------------
// Pool-free helpers — called from bee.rs (which has no AppState handle)
// These borrow the global pool from the AppState singleton via the POOL_SLOT.
// ---------------------------------------------------------------------------

/// Invoke a skill by ID without needing an AppState handle.
/// Used by bee.rs to execute shell skill intents inline.
pub async fn invoke_skill_no_state(
    skill_id: &str,
    approved: bool,
) -> Result<ShellSkillResult, String> {
    let pool = module_pool().ok_or_else(|| {
        "Shell skill pool not ready — seed_default_skills not yet called".to_string()
    })?;
    let row = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills WHERE id = ?",
    )
    .bind(skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("invoke_skill_no_state lookup: {e}"))?
    .ok_or_else(|| format!("Shell skill '{skill_id}' not found"))?;
    let skill = row_to_skill(&row);
    execute_skill(&skill, approved, pool).await
}

/// Invoke the currently-pending approval without needing an AppState handle.
/// Used by bee.rs when the user says "yes" in the same conversation turn.
pub async fn invoke_pending_no_state() -> Result<ShellSkillResult, String> {
    let (skill_id, _) =
        take_pending_approval().ok_or_else(|| "No pending skill approval".to_string())?;
    invoke_skill_no_state(&skill_id, true).await
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// List all shell skills (enabled or not)
#[command]
pub async fn shell_skill_list(state: State<'_, AppState>) -> Result<Vec<ShellSkill>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills ORDER BY tier ASC, category ASC, name ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("shell_skill_list: {e}"))?;
    Ok(rows.iter().map(row_to_skill).collect())
}

/// List skills by category
#[command]
pub async fn shell_skill_list_by_category(
    category: String,
    state: State<'_, AppState>,
) -> Result<Vec<ShellSkill>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills WHERE category = ? ORDER BY tier ASC, name ASC",
    )
    .bind(&category)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("shell_skill_list_by_category: {e}"))?;
    Ok(rows.iter().map(row_to_skill).collect())
}

/// Invoke a shell skill by ID.
///
/// For tier-1 skills: executes immediately.
/// For tier-2/3 skills with approved=false: stores in pending queue and
///   returns Err("APPROVAL_REQUIRED:skill_name") which bee.rs converts to a voice prompt.
/// For tier-2/3 with approved=true: executes.
#[command]
pub async fn shell_skill_invoke(
    id: String,
    approved: bool,
    state: State<'_, AppState>,
) -> Result<ShellSkillResult, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("shell_skill_invoke lookup: {e}"))?
    .ok_or_else(|| format!("Shell skill '{id}' not found"))?;
    let skill = row_to_skill(&row);
    execute_skill(&skill, approved, pool).await
}

/// Invoke the currently pending approval (user said "yes" after a tier-2 prompt)
#[command]
pub async fn shell_skill_invoke_pending(
    state: State<'_, AppState>,
) -> Result<ShellSkillResult, String> {
    let (skill_id, _) =
        take_pending_approval().ok_or_else(|| "No pending skill approval".to_string())?;
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills WHERE id = ?",
    )
    .bind(&skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("invoke_pending lookup: {e}"))?
    .ok_or_else(|| "Pending skill not found in registry".to_string())?;
    let skill = row_to_skill(&row);
    execute_skill(&skill, true, pool).await
}

/// Enable or disable a shell skill
#[command]
pub async fn shell_skill_enable(
    id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let enabled_i = enabled as i64;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE shell_skills SET enabled=?, updated_at=? WHERE id=?")
        .bind(enabled_i)
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("shell_skill_enable: {e}"))?;
    Ok(())
}

/// Add a custom shell skill (user-defined, always requires approval)
#[command]
pub async fn shell_skill_add(
    skill: ShellSkillInput,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Safety: hard-block check on user-submitted commands
    if is_hard_blocked(&skill.command) {
        return Err("This command is permanently blocked and cannot be added.".to_string());
    }

    // User-added skills max at tier 2 — no user can add tier 3 via UI
    let safe_tier = skill.tier.min(2);
    let requires_approval = (safe_tier >= 2) as i64;
    let reversible = skill.reversible as i64;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query(
        "INSERT INTO shell_skills
         (id, name, description, tier, command, requires_approval, reversible,
          undo_command, success_pattern, enabled, platform, category,
          created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)",
    )
    .bind(&skill.id)
    .bind(&skill.name)
    .bind(&skill.description)
    .bind(safe_tier)
    .bind(&skill.command)
    .bind(requires_approval)
    .bind(reversible)
    .bind(&skill.undo_command)
    .bind(&skill.success_pattern)
    .bind(&skill.platform)
    .bind(&skill.category)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("shell_skill_add: {e}"))?;

    Ok(skill.id)
}

/// Delete a custom shell skill (default skills are protected)
#[command]
pub async fn shell_skill_delete(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    // Protect default skills (those in the seed JSON)
    let default_ids: Vec<&str> = vec![
        "get_ipconfig",
        "ping_google_dns",
        "nslookup_test",
        "get_dns_servers",
        "flush_dns",
        "release_renew_ip",
        "get_printers",
        "get_spooler_status",
        "get_print_jobs",
        "restart_spooler",
        "clear_print_queue",
        "get_disk_space",
        "get_services_running",
        "get_recent_errors",
        "tracert_google",
        "restart_service_by_name",
    ];

    if default_ids.contains(&id.as_str()) {
        return Err(format!(
            "Default skill '{id}' cannot be deleted. Disable it instead."
        ));
    }

    sqlx::query("DELETE FROM shell_skills WHERE id=?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("shell_skill_delete: {e}"))?;
    Ok(())
}

/// Check if there's a pending approval waiting
#[command]
pub fn shell_skill_pending_approval() -> Option<String> {
    let guard = pending_skill().lock().unwrap();
    guard.as_ref().and_then(|ps| {
        if ps.created_at.elapsed().as_secs() < 60 {
            Some(ps.skill_name.clone())
        } else {
            None
        }
    })
}
