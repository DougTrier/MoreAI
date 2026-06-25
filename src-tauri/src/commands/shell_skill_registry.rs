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
use std::collections::{HashSet, VecDeque};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::{command, State};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use uuid::Uuid;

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
    approval_id: String,
    skill_id: String,
    skill_name: String,
    created_at: Instant,
}

#[derive(Debug)]
struct SkillApprovalPermit {
    skill_id: String,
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
// Pending approval state
// ---------------------------------------------------------------------------

static PENDING_SKILLS: OnceLock<Mutex<VecDeque<PendingSkill>>> = OnceLock::new();
const APPROVAL_WINDOW: Duration = Duration::from_secs(60);
const SHELL_SKILL_TIMEOUT: Duration = Duration::from_secs(30);

fn pending_skills() -> &'static Mutex<VecDeque<PendingSkill>> {
    PENDING_SKILLS.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// Store a skill as pending approval (expires after 60 seconds)
pub fn set_pending_approval(skill_id: &str, skill_name: &str) -> String {
    match pending_skills().lock() {
        Ok(mut guard) => enqueue_pending(&mut guard, skill_id, skill_name),
        Err(e) => {
            eprintln!("[shell_skill_registry] pending_skills lock poisoned: {e}");
            String::new()
        }
    }
}

fn prune_expired_pending(queue: &mut VecDeque<PendingSkill>) {
    queue.retain(|pending| pending.created_at.elapsed() < APPROVAL_WINDOW);
}

fn enqueue_pending(queue: &mut VecDeque<PendingSkill>, skill_id: &str, skill_name: &str) -> String {
    prune_expired_pending(queue);
    if let Some(existing) = queue.iter().find(|pending| pending.skill_id == skill_id) {
        return existing.approval_id.clone();
    }

    let approval_id = Uuid::new_v4().to_string();
    queue.push_back(PendingSkill {
        approval_id: approval_id.clone(),
        skill_id: skill_id.to_string(),
        skill_name: skill_name.to_string(),
        created_at: Instant::now(),
    });
    approval_id
}

fn approval_matches(permit: Option<&SkillApprovalPermit>, skill_id: &str) -> bool {
    permit.is_some_and(|permit| permit.skill_id == skill_id)
}

fn take_valid_pending(
    queue: &mut VecDeque<PendingSkill>,
    approval_id: &str,
) -> Option<(SkillApprovalPermit, String)> {
    prune_expired_pending(queue);
    let position = queue
        .iter()
        .position(|pending| pending.approval_id == approval_id)?;
    let pending = queue.remove(position)?;
    let permit = SkillApprovalPermit {
        skill_id: pending.skill_id,
    };
    Some((permit, pending.skill_name))
}

fn peek_valid_pending(queue: &mut VecDeque<PendingSkill>) -> Option<(String, String, String)> {
    prune_expired_pending(queue);
    let pending = queue.front()?;
    Some((
        pending.approval_id.clone(),
        pending.skill_id.clone(),
        pending.skill_name.clone(),
    ))
}

/// Consume the pending skill if it exists and hasn't expired (60s window).
fn take_pending_approval(approval_id: &str) -> Option<(SkillApprovalPermit, String)> {
    let mut guard = pending_skills().lock().ok()?;
    take_valid_pending(&mut guard, approval_id)
}

/// Inspect the pending skill without consuming its one-time permit.
pub fn peek_pending_approval() -> Option<(String, String, String)> {
    let mut guard = pending_skills().lock().ok()?;
    peek_valid_pending(&mut guard)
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
    // Encoded PowerShell and Invoke-Expression patterns.
    "-enc",
    "-encodedcommand",
    "frombase64string",
    "iex(",
    "invoke-expression",
    "powershell.exe -enc",
    "powershell.exe -encodedcommand",
    "pwsh.exe -enc",
    "pwsh.exe -encodedcommand",
    "pwsh.*-enc",
    "pwsh.*-encodedcommand",
    "pwsh.*frombase64string",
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

    let entries: Vec<SkillSeedEntry> = serde_json::from_str(DEFAULT_SKILLS_JSON)
        .map_err(|e| format!("Failed to parse shell_skills.json: {e}"))?;
    let default_ids: HashSet<String> = entries.iter().map(|entry| entry.id.clone()).collect();

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shell_skills")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("shell_skills seed count: {e}"))?;

    if count > 0 {
        harden_existing_custom_skills(pool, &default_ids).await?;
        return Ok(()); // already seeded
    }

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

    harden_existing_custom_skills(pool, &default_ids).await?;
    tracing::info!("Shell skills: seeded {} default skills", entries.len());
    Ok(())
}

fn normalize_custom_skill_tier(_requested_tier: i64) -> i64 {
    2
}

async fn harden_existing_custom_skills(
    pool: &SqlitePool,
    default_ids: &HashSet<String>,
) -> Result<(), String> {
    let rows = sqlx::query("SELECT id, tier, requires_approval FROM shell_skills")
        .fetch_all(pool)
        .await
        .map_err(|e| format!("shell_skills custom hardening lookup: {e}"))?;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    for row in rows {
        let id: String = row.get("id");
        let tier: i64 = row.get("tier");
        let requires_approval: i64 = row.get("requires_approval");
        if !default_ids.contains(&id) && (tier != 2 || requires_approval != 1) {
            sqlx::query(
                "UPDATE shell_skills
                 SET tier=2, requires_approval=1, updated_at=?
                 WHERE id=?",
            )
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .map_err(|e| format!("shell_skills custom hardening update: {e}"))?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

#[derive(Debug)]
struct ShellCommandOutput {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    exit_code: i32,
}

async fn collect_output(
    handle: tokio::task::JoinHandle<std::io::Result<Vec<u8>>>,
    stream_name: &str,
) -> Result<Vec<u8>, String> {
    handle
        .await
        .map_err(|e| format!("Failed to join shell skill {stream_name} reader: {e}"))?
        .map_err(|e| format!("Failed to read shell skill {stream_name}: {e}"))
}

#[cfg(target_os = "windows")]
async fn terminate_process_tree(pid: u32) {
    let pid = pid.to_string();
    let mut taskkill_cmd = Command::new("taskkill");
    crate::commands::process_utils::hide_window_tokio(&mut taskkill_cmd);
    taskkill_cmd.args(["/PID", &pid, "/T", "/F"]);
    let _ = tokio::time::timeout(Duration::from_secs(5), taskkill_cmd.output()).await;
}

#[cfg(not(target_os = "windows"))]
async fn terminate_process_tree(_pid: u32) {}

async fn run_shell_command(
    command: &str,
    max_duration: Duration,
) -> Result<ShellCommandOutput, String> {
    let mut cmd_builder = Command::new("cmd");
    crate::commands::process_utils::hide_window_tokio(&mut cmd_builder);
    let mut child = cmd_builder
        .args(["/C", command])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn shell skill: {e}"))?;
    let pid = child.id();
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Shell skill stdout pipe was unavailable".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Shell skill stderr pipe was unavailable".to_string())?;
    let stdout_reader = tokio::spawn(async move {
        let mut output = Vec::new();
        stdout.read_to_end(&mut output).await?;
        Ok(output)
    });
    let stderr_reader = tokio::spawn(async move {
        let mut output = Vec::new();
        stderr.read_to_end(&mut output).await?;
        Ok(output)
    });

    let status = match tokio::time::timeout(max_duration, child.wait()).await {
        Ok(status) => status.map_err(|e| format!("Failed to wait for shell skill: {e}"))?,
        Err(_) => {
            if let Some(pid) = pid {
                terminate_process_tree(pid).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = collect_output(stdout_reader, "stdout").await;
            let _ = collect_output(stderr_reader, "stderr").await;
            return Err(format!(
                "TIMEOUT: shell skill exceeded {} seconds",
                max_duration.as_secs_f64()
            ));
        }
    };

    Ok(ShellCommandOutput {
        stdout: collect_output(stdout_reader, "stdout").await?,
        stderr: collect_output(stderr_reader, "stderr").await?,
        exit_code: status.code().unwrap_or(-1),
    })
}

/// Execute a shell skill. Returns Ok(ShellSkillResult) or Err with a
/// machine-readable prefix:
///   "APPROVAL_REQUIRED:name" — tier 2, user must approve
///   "HARD_GATE_REQUIRED:name" — tier 3, requires countdown + readback
///   "BLOCKED:name"            — tier 0, permanently blocked
async fn execute_skill(
    skill: &ShellSkill,
    approval_permit: Option<SkillApprovalPermit>,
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
            if !approval_matches(approval_permit.as_ref(), &skill.id) {
                let approval_id = set_pending_approval(&skill.id, &skill.name);
                return Err(format!("APPROVAL_REQUIRED:{approval_id}:{}", skill.name));
            }
        }
        3 => {
            if !approval_matches(approval_permit.as_ref(), &skill.id) {
                let approval_id = set_pending_approval(&skill.id, &skill.name);
                return Err(format!("HARD_GATE_REQUIRED:{approval_id}:{}", skill.name));
            }
        }
        _ => return Err(format!("BLOCKED:{}", skill.name)),
    }

    if !skill.enabled {
        return Err(format!("Skill '{}' is disabled", skill.name));
    }

    // Execute the command
    let start = Instant::now();
    let output = run_shell_command(&skill.command, SHELL_SKILL_TIMEOUT)
        .await
        .map_err(|e| format!("Failed to execute skill '{}': {e}", skill.name))?;

    let duration_ms = start.elapsed().as_millis() as u64;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let exit_code = output.exit_code;

    let (success, success_pattern_matched) = evaluate_skill_success(
        exit_code,
        skill.success_pattern.as_deref(),
        &stdout,
        &stderr,
    );

    // Build spoken summary (short, natural language)
    let spoken_summary = build_spoken_summary(skill, &stdout, &stderr, success, exit_code);

    // Update last_run_at and exit_code in DB
    let snippet = truncate_utf8(&stdout, 200);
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

fn truncate_utf8(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }

    let mut end = max_bytes;
    while !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

fn evaluate_skill_success(
    exit_code: i32,
    success_pattern: Option<&str>,
    stdout: &str,
    stderr: &str,
) -> (bool, bool) {
    let success_pattern_matched =
        success_pattern.is_some_and(|pattern| stdout.contains(pattern) || stderr.contains(pattern));
    let pattern_requirement_met = success_pattern.is_none() || success_pattern_matched;
    (
        exit_code == 0 && pattern_requirement_met,
        success_pattern_matched,
    )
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
                let short = truncate_utf8(stderr, 80);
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
pub async fn invoke_skill_no_state(skill_id: &str) -> Result<ShellSkillResult, String> {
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
    execute_skill(&skill, None, pool).await
}

/// Execute a repair skill after a server-side Work Assist approval transition.
pub(super) async fn invoke_work_assist_approved_skill_no_state(
    skill_id: &str,
) -> Result<ShellSkillResult, String> {
    let pool = module_pool().ok_or_else(|| {
        "Shell skill pool not ready - seed_default_skills not yet called".to_string()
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
    .map_err(|e| format!("invoke_work_assist_approved_skill_no_state lookup: {e}"))?
    .ok_or_else(|| format!("Shell skill '{skill_id}' not found"))?;
    let skill = row_to_skill(&row);
    let permit = SkillApprovalPermit {
        skill_id: skill_id.to_string(),
    };
    execute_skill(&skill, Some(permit), pool).await
}

/// Invoke the currently-pending approval without needing an AppState handle.
/// Used by bee.rs when the user says "yes" in the same conversation turn.
pub async fn invoke_pending_no_state(approval_id: &str) -> Result<ShellSkillResult, String> {
    let (permit, _) = take_pending_approval(approval_id)
        .ok_or_else(|| "No pending skill approval".to_string())?;
    let skill_id = permit.skill_id.clone();
    let pool = module_pool().ok_or_else(|| {
        "Shell skill pool not ready - seed_default_skills not yet called".to_string()
    })?;
    let row = sqlx::query(
        "SELECT id, name, description, tier, command, requires_approval, reversible,
                undo_command, success_pattern, enabled, platform, category,
                last_run_at, last_exit_code, last_output_snippet
         FROM shell_skills WHERE id = ?",
    )
    .bind(&skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("invoke_pending_no_state lookup: {e}"))?
    .ok_or_else(|| "Pending skill not found in registry".to_string())?;
    let skill = row_to_skill(&row);
    execute_skill(&skill, Some(permit), pool).await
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
/// For tier-2/3 skills: stores in pending queue and
///   returns Err("APPROVAL_REQUIRED:skill_name") which bee.rs converts to a voice prompt.
#[command]
pub async fn shell_skill_invoke(
    id: String,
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
    execute_skill(&skill, None, pool).await
}

/// Invoke the currently pending approval (user said "yes" after a tier-2 prompt)
#[command]
pub async fn shell_skill_invoke_pending(
    approval_id: String,
    state: State<'_, AppState>,
) -> Result<ShellSkillResult, String> {
    let (permit, _) = take_pending_approval(&approval_id)
        .ok_or_else(|| "No pending skill approval".to_string())?;
    let skill_id = permit.skill_id.clone();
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
    execute_skill(&skill, Some(permit), pool).await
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

    // User-added arbitrary commands always require the reversible repair gate.
    let safe_tier = normalize_custom_skill_tier(skill.tier);
    let requires_approval = 1_i64;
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
    peek_pending_approval().map(|(_, _, name)| name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending_skill_at(approval_id: &str, skill_id: &str, elapsed: Duration) -> PendingSkill {
        PendingSkill {
            approval_id: approval_id.to_string(),
            skill_id: skill_id.to_string(),
            skill_name: "Fixture skill".to_string(),
            created_at: Instant::now() - elapsed,
        }
    }

    #[test]
    fn pending_approval_is_bound_to_requested_skill_and_consumed_once() {
        let mut queue = VecDeque::from([pending_skill_at(
            "approval-1",
            "fixture-skill",
            Duration::ZERO,
        )]);
        let (permit, _) = take_valid_pending(&mut queue, "approval-1").expect("permit");

        assert!(!approval_matches(None, "fixture-skill"));
        assert!(approval_matches(Some(&permit), "fixture-skill"));
        assert!(!approval_matches(Some(&permit), "different-skill"));
        assert!(take_valid_pending(&mut queue, "approval-1").is_none());
    }

    #[test]
    fn expired_pending_approval_cannot_be_consumed() {
        let mut queue = VecDeque::from([pending_skill_at(
            "approval-1",
            "fixture-skill",
            APPROVAL_WINDOW + Duration::from_secs(1),
        )]);

        assert!(take_valid_pending(&mut queue, "approval-1").is_none());
        assert!(queue.is_empty());
    }

    #[test]
    fn pending_approval_peek_does_not_consume_permit() {
        let mut queue = VecDeque::from([pending_skill_at(
            "approval-1",
            "fixture-skill",
            Duration::ZERO,
        )]);

        assert_eq!(
            peek_valid_pending(&mut queue),
            Some((
                "approval-1".to_string(),
                "fixture-skill".to_string(),
                "Fixture skill".to_string(),
            ))
        );
        assert!(take_valid_pending(&mut queue, "approval-1").is_some());
    }

    #[test]
    fn pending_approvals_are_token_addressed_and_cannot_overwrite_each_other() {
        let mut queue = VecDeque::new();
        let first = enqueue_pending(&mut queue, "first-skill", "First skill");
        let second = enqueue_pending(&mut queue, "second-skill", "Second skill");

        assert_ne!(first, second);
        let (second_permit, _) = take_valid_pending(&mut queue, &second).expect("second permit");
        assert!(approval_matches(Some(&second_permit), "second-skill"));
        assert!(!approval_matches(Some(&second_permit), "first-skill"));
        assert_eq!(
            peek_valid_pending(&mut queue).map(|(_, id, _)| id),
            Some("first-skill".to_string())
        );
        assert!(take_valid_pending(&mut queue, &second).is_none());
        assert!(take_valid_pending(&mut queue, &first).is_some());
    }

    #[test]
    fn repeated_pending_request_reuses_its_existing_token() {
        let mut queue = VecDeque::new();
        let first = enqueue_pending(&mut queue, "fixture-skill", "Fixture skill");
        let repeated = enqueue_pending(&mut queue, "fixture-skill", "Fixture skill");

        assert_eq!(first, repeated);
        assert_eq!(queue.len(), 1);
    }

    #[test]
    fn custom_skill_tier_is_always_approval_gated() {
        for requested in [-1, 0, 1, 2, 3, 4, i64::MAX] {
            assert_eq!(normalize_custom_skill_tier(requested), 2);
        }
    }

    #[test]
    fn custom_skill_hard_block_patterns_remain_enforced() {
        assert!(is_hard_blocked("Remove-Item -Recurse C:\\fixture"));
        assert!(is_hard_blocked("powershell.exe -EncodedCommand SQBFAFgA"));
        assert!(is_hard_blocked("pwsh.exe -enc SQBFAFgA"));
        assert!(is_hard_blocked("[Convert]::FromBase64String('SQBFAFgA')"));
        assert!(is_hard_blocked("IEX($payload)"));
        assert!(is_hard_blocked("Invoke-Expression $payload"));
    }

    #[tokio::test]
    async fn stored_custom_skills_are_hardened_without_changing_defaults() {
        let pool = SqlitePool::connect(":memory:").await.expect("pool");
        sqlx::query(
            "CREATE TABLE shell_skills (
                id TEXT PRIMARY KEY,
                tier INTEGER NOT NULL,
                requires_approval INTEGER NOT NULL,
                updated_at TEXT NOT NULL DEFAULT ''
            )",
        )
        .execute(&pool)
        .await
        .expect("table");
        sqlx::query(
            "INSERT INTO shell_skills (id, tier, requires_approval)
             VALUES ('default-read', 1, 0), ('custom-read', 1, 0), ('custom-tier3', 3, 1)",
        )
        .execute(&pool)
        .await
        .expect("fixtures");

        let default_ids = HashSet::from(["default-read".to_string()]);
        harden_existing_custom_skills(&pool, &default_ids)
            .await
            .expect("harden");

        let rows = sqlx::query("SELECT id, tier, requires_approval FROM shell_skills ORDER BY id")
            .fetch_all(&pool)
            .await
            .expect("rows");
        let values: Vec<(String, i64, i64)> = rows
            .iter()
            .map(|row| (row.get("id"), row.get("tier"), row.get("requires_approval")))
            .collect();

        assert_eq!(
            values,
            vec![
                ("custom-read".to_string(), 2, 1),
                ("custom-tier3".to_string(), 2, 1),
                ("default-read".to_string(), 1, 0),
            ]
        );
    }

    #[test]
    fn result_reporting_requires_zero_exit_and_any_configured_pattern() {
        assert_eq!(evaluate_skill_success(0, None, "ok", ""), (true, false));
        assert_eq!(evaluate_skill_success(1, None, "ok", ""), (false, false));
        assert_eq!(
            evaluate_skill_success(0, Some("READY"), "READY", ""),
            (true, true)
        );
        assert_eq!(
            evaluate_skill_success(0, Some("READY"), "not ready", ""),
            (false, false)
        );
        assert_eq!(
            evaluate_skill_success(1, Some("READY"), "", "READY"),
            (false, true)
        );
    }

    #[cfg(target_os = "windows")]
    fn timeout_sentinel(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("more-ai-shell-skill-{name}-{}.txt", Uuid::new_v4()))
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn long_running_shell_command_times_out_without_deferred_followup() {
        let sentinel = timeout_sentinel("timeout");
        let _ = std::fs::remove_file(&sentinel);
        let command = format!(
            "ping -n 3 127.0.0.1 >nul & echo orphaned > \"{}\"",
            sentinel.display()
        );

        let error = run_shell_command(&command, Duration::from_millis(100))
            .await
            .expect_err("timeout");
        assert!(error.starts_with("TIMEOUT:"));
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(!sentinel.exists());
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn cancelled_shell_command_does_not_leave_deferred_followup() {
        let sentinel = timeout_sentinel("cancel");
        let _ = std::fs::remove_file(&sentinel);
        let command = format!(
            "ping -n 3 127.0.0.1 >nul & echo orphaned > \"{}\"",
            sentinel.display()
        );
        let task =
            tokio::spawn(async move { run_shell_command(&command, Duration::from_secs(30)).await });

        tokio::time::sleep(Duration::from_millis(100)).await;
        task.abort();
        let _ = task.await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(!sentinel.exists());
    }

    #[test]
    fn output_truncation_stays_on_utf8_boundaries() {
        let multibyte_at_snippet_limit = format!("{}é-tail", "a".repeat(199));
        let multibyte_at_summary_limit = format!("{}é-tail", "a".repeat(79));

        assert_eq!(
            truncate_utf8(&multibyte_at_snippet_limit, 200),
            "a".repeat(199)
        );
        assert_eq!(
            truncate_utf8(&multibyte_at_summary_limit, 80),
            "a".repeat(79)
        );
        assert_eq!(truncate_utf8("é", 1), "");
        assert_eq!(truncate_utf8("é", 2), "é");
        assert_eq!(truncate_utf8("plain", 200), "plain");
    }
}
