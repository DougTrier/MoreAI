// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// work_assist.rs — D5: Work Assist — Diagnostic-and-Repair Orchestrator
// ======================================================================
// Orchestrates the gather→analyze→propose→approve→execute workflow.
//
// DugBee never acts unilaterally. The pattern for every repair:
//   1. GATHER  — run tier-1 shell skills to collect diagnostic data
//   2. ANALYZE — send gathered output to the pluggable brain for assessment
//   3. PROPOSE — DugBee narrates what's wrong and what action it recommends
//   4. APPROVE — DugBee waits for user to say "yes" / "go ahead"
//   5. EXECUTE — run the tier-2 repair skill (approved=true)
//   6. REPORT  — send outcome to briefing bus for DugBee to speak aloud
//
// Supported categories (D5 initial set):
//   dns      — nslookup, get_dns_servers, ping (→ propose flush_dns if stale)
//   printer  — get_printers, get_spooler_status, get_print_jobs (→ restart_spooler, clear_print_queue)
//   disk     — get_disk_space (→ report only, no destructive repair)
//   network  — get_ipconfig, ping_google_dns, tracert_google (→ propose release_renew_ip if stuck)
//   services — get_services_running, get_recent_errors (→ propose restart_service_by_name)
//
// NOTE: Uses sqlx::query() (non-macro) throughout — work_assist_sessions is migration 0289.
//
// Commands exposed to the frontend:
//   work_assist_start     — begin a diagnostic session for a category
//   work_assist_approve   — user approved the proposed repair; execute it
//   work_assist_dismiss   — cancel without executing repair
//   work_assist_get       — fetch a session by ID
//   work_assist_list      — recent sessions

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::sync::OnceLock;
use tauri::{command, State};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Module-level pool for pool-free helpers (used by bee.rs / voice intents)
// ---------------------------------------------------------------------------

static MODULE_POOL: OnceLock<SqlitePool> = OnceLock::new();

/// Store the pool at startup so pool-free callers (bee.rs) can invoke work_assist.
pub fn init_module_pool(pool: SqlitePool) {
    let _ = MODULE_POOL.set(pool);
}

fn module_pool() -> Option<&'static SqlitePool> {
    MODULE_POOL.get()
}

/// Pool-free entry point for voice intents — starts a Work Assist diagnostic session.
/// Called from `bee.rs` which has no AppState.
pub async fn work_assist_start_no_state(category: &str) -> Result<WorkAssistSession, String> {
    let pool = module_pool().ok_or_else(|| "Work Assist pool not ready".to_string())?;

    let id = format!("wa_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query(
        "INSERT INTO work_assist_sessions (id, category, status, gather_skills, created_at)
         VALUES (?, ?, 'gathering', '[]', ?)",
    )
    .bind(&id)
    .bind(category)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("work_assist_start_no_state insert: {e}"))?;

    let (skill_ids, prompt_hint, repair_candidates) = diagnostic_plan(category);
    let (ran_skills, gather_output) = run_gather_phase(skill_ids, pool).await;
    let skills_json = serde_json::to_string(&ran_skills).unwrap_or_default();

    sqlx::query(
        "UPDATE work_assist_sessions
         SET status='analyzing', gather_skills=?, gather_output=? WHERE id=?",
    )
    .bind(&skills_json)
    .bind(&gather_output)
    .bind(&id)
    .execute(pool)
    .await
    .ok();

    let analysis = analyze_with_brain(prompt_hint, &gather_output).await;
    let repair_skill = pick_repair_skill(&analysis, repair_candidates);
    let reasoning = repair_skill
        .as_deref()
        .map(|s| repair_reasoning(s, &analysis))
        .unwrap_or_default();

    let status = if repair_skill.is_some() {
        "repair_proposed"
    } else {
        "done"
    };
    let completed_at: Option<String> = if status == "done" {
        Some(now.clone())
    } else {
        None
    };

    sqlx::query(
        "UPDATE work_assist_sessions
         SET status=?, analysis=?, repair_skill_id=?, repair_reasoning=?, completed_at=?
         WHERE id=?",
    )
    .bind(status)
    .bind(&analysis)
    .bind(&repair_skill)
    .bind(&reasoning)
    .bind(&completed_at)
    .bind(&id)
    .execute(pool)
    .await
    .ok();

    let briefing_summary = match &repair_skill {
        Some(skill) => format!(
            "Diagnostic complete. {}. I can run {} to fix it — say 'yes' to approve.",
            crate::text_utils::truncate_bytes(&analysis, 100),
            skill
        ),
        None => format!(
            "Diagnostic complete. {}",
            crate::text_utils::truncate_bytes(&analysis, 120)
        ),
    };

    crate::commands::dugbee_briefing_bus::bus_push(
        "work_assist",
        "Work Assist",
        &briefing_summary,
        Some(analysis.clone()),
        "normal",
        repair_skill.is_some(),
        repair_skill
            .as_ref()
            .map(|s| vec![format!("run {s}"), "dismiss".to_string()])
            .unwrap_or_default(),
    )
    .await;

    let row = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions WHERE id=?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("work_assist_start_no_state fetch: {e}"))?;

    Ok(row_to_session(&row))
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkAssistSession {
    pub id: String,
    pub category: String,
    pub status: String,
    pub gather_skills: Vec<String>,
    pub gather_output: Option<String>,
    pub analysis: Option<String>,
    pub repair_skill_id: Option<String>,
    pub repair_reasoning: Option<String>,
    pub repair_result: Option<String>,
    pub repair_success: Option<bool>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

fn row_to_session(row: &sqlx::sqlite::SqliteRow) -> WorkAssistSession {
    let skills_json: Option<String> = row.get("gather_skills");
    let gather_skills: Vec<String> = skills_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();
    let repair_success_i: Option<i64> = row.get("repair_success");

    WorkAssistSession {
        id: row.get("id"),
        category: row.get("category"),
        status: row.get("status"),
        gather_skills,
        gather_output: row.get("gather_output"),
        analysis: row.get("analysis"),
        repair_skill_id: row.get("repair_skill_id"),
        repair_reasoning: row.get("repair_reasoning"),
        repair_result: row.get("repair_result"),
        repair_success: repair_success_i.map(|v| v != 0),
        created_at: row.get("created_at"),
        completed_at: row.get("completed_at"),
    }
}

// ---------------------------------------------------------------------------
// Category diagnostic plans
// ---------------------------------------------------------------------------

/// Returns (gather_skill_ids, analysis_prompt_hint, repair_skill_candidates)
fn diagnostic_plan(
    category: &str,
) -> (
    &'static [&'static str],
    &'static str,
    &'static [&'static str],
) {
    match category {
        "dns" => (
            &["nslookup_test", "get_dns_servers", "ping_google_dns"],
            "The user is experiencing DNS issues. Analyze the diagnostic output below and determine: \
             Is DNS resolution working? Are the DNS server addresses correct? \
             If DNS resolution fails or is slow, recommend 'flush_dns'. \
             If DNS servers look wrong, explain what to change. \
             Keep your response to 3 sentences maximum.",
            &["flush_dns"],
        ),
        "printer" => (
            &["get_printers", "get_spooler_status", "get_print_jobs"],
            "The user has printer issues. Analyze the diagnostic output below and determine: \
             Is the Print Spooler running? Are there stuck print jobs? \
             Recommend 'restart_spooler' if spooler is stopped. \
             Recommend 'clear_print_queue' if jobs are stuck after spooler restart. \
             Keep your response to 3 sentences maximum.",
            &["restart_spooler", "clear_print_queue"],
        ),
        "disk" => (
            &["get_disk_space"],
            "The user wants to check disk space. Analyze the diagnostic output below. \
             Identify any drives with less than 10% free space and warn the user. \
             Keep your response to 3 sentences maximum.",
            &[], // no destructive repair for disk — report only
        ),
        "network" => (
            &["get_ipconfig", "ping_google_dns", "tracert_google"],
            "The user has network connectivity issues. Analyze the diagnostic output below. \
             Is the IP address valid? Does the ping succeed? Where does the traceroute fail? \
             If the IP address looks wrong (169.x.x.x = APIPA = DHCP failure), recommend 'release_renew_ip'. \
             Keep your response to 3 sentences maximum.",
            &["release_renew_ip"],
        ),
        "services" => (
            &["get_services_running", "get_recent_errors"],
            "The user wants a system health overview. Analyze the diagnostic output below. \
             Are there any critical services missing or any significant recent errors? \
             Keep your response to 3 sentences maximum.",
            &[], // specific service name needed for restart_service_by_name
        ),
        _ => (
            &["get_ipconfig", "ping_google_dns"],
            "Analyze the diagnostic output and explain what you see.",
            &[],
        ),
    }
}

// ---------------------------------------------------------------------------
// Internal orchestration
// ---------------------------------------------------------------------------

/// Run all gather-phase skills for the category and collect combined output.
async fn run_gather_phase(skill_ids: &[&str], pool: &SqlitePool) -> (Vec<String>, String) {
    let mut ran_skills: Vec<String> = Vec::new();
    let mut combined = String::new();

    for &skill_id in skill_ids {
        match crate::commands::shell_skill_registry::invoke_skill_no_state(skill_id).await {
            Ok(result) => {
                ran_skills.push(skill_id.to_string());
                combined.push_str(&format!("\n--- {} ---\n{}\n", skill_id, result.output));
                // Also store the last run in DB (done inside invoke_skill_no_state)
            }
            Err(e) => {
                combined.push_str(&format!("\n--- {} (ERROR) ---\n{}\n", skill_id, e));
            }
        }
        // Don't need pool here — shell_skill_registry uses its own module pool
        let _ = pool; // suppress unused warning
    }

    // Truncate to 8KB for brain analysis — byte-safe.
    if combined.len() > 8192 {
        combined = crate::text_utils::truncate_bytes_owned(&combined, 8192);
        combined.push_str("\n[...output truncated...]");
    }

    (ran_skills, combined)
}

/// Send gather output to the brain for analysis.
async fn analyze_with_brain(prompt_hint: &str, gather_output: &str) -> String {
    let full_prompt = format!("{}\n\nDiagnostic output:\n{}", prompt_hint, gather_output);

    // Use the brain's escalation ladder (BitNet → Ollama → API)
    let brain = crate::commands::dugbee_brain::select_brain_for_input(&full_prompt);
    match crate::commands::dugbee_brain::query_brain(&full_prompt, &brain).await {
        Ok(analysis) if !analysis.is_empty() => analysis,
        _ => {
            // Fallback: basic pattern-based analysis without LLM
            basic_analysis(gather_output)
        }
    }
}

/// Minimal pattern-based fallback when no brain is available.
fn basic_analysis(output: &str) -> String {
    let lower = output.to_lowercase();
    if lower.contains("non-authoritative answer") && lower.contains("reply from") {
        "DNS and internet connectivity look normal. No issues detected.".to_string()
    } else if lower.contains("request timed out") || lower.contains("destination host unreachable")
    {
        "Internet connectivity appears to be failing. Check your router or modem.".to_string()
    } else if lower.contains("169.254") {
        "Your IP address is an APIPA address (169.x.x.x), which means DHCP failed. \
         Releasing and renewing the IP may help."
            .to_string()
    } else if lower.contains("spooler") && !lower.contains("running") {
        "The Print Spooler service does not appear to be running. Restarting it should fix most printer issues.".to_string()
    } else {
        "I've collected the diagnostic data. Everything appears to be within normal parameters."
            .to_string()
    }
}

/// Choose the best repair skill based on analysis text and candidate list.
fn pick_repair_skill(analysis: &str, candidates: &[&str]) -> Option<String> {
    if candidates.is_empty() {
        return None;
    }
    let lower = analysis.to_lowercase();
    for &candidate in candidates {
        let keyword = match candidate {
            "flush_dns" => "flush",
            "release_renew_ip" => "renew",
            "restart_spooler" => "restart_spooler",
            "clear_print_queue" => "clear",
            "restart_service_by_name" => "restart",
            _ => candidate,
        };
        if lower.contains(keyword) {
            return Some(candidate.to_string());
        }
    }
    // If analysis doesn't match any keyword, use the first candidate if it says something actionable
    if lower.contains("recommend")
        || lower.contains("suggest")
        || lower.contains("should")
        || lower.contains("try")
    {
        return Some(candidates[0].to_string());
    }
    None
}

/// Human-readable reasoning for why a repair skill was selected.
fn repair_reasoning(skill_id: &str, analysis: &str) -> String {
    let summary = crate::text_utils::truncate_bytes(analysis, 120);
    format!(
        "Based on the analysis — {} — I recommend running {}.",
        summary.trim(),
        skill_id
    )
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Start a Work Assist diagnostic session for the given category.
/// Runs gather-phase skills immediately, analyzes output, proposes repair.
/// Returns the session (with status='repair_proposed' or 'done' if no repair needed).
#[command]
pub async fn work_assist_start(
    category: String,
    state: State<'_, AppState>,
) -> Result<WorkAssistSession, String> {
    let pool = &*state.pool;
    let id = format!("wa_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Create session in DB
    sqlx::query(
        "INSERT INTO work_assist_sessions (id, category, status, gather_skills, created_at)
         VALUES (?, ?, 'gathering', '[]', ?)",
    )
    .bind(&id)
    .bind(&category)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("work_assist_start insert: {e}"))?;

    // Gather phase
    let (skill_ids, prompt_hint, repair_candidates) = diagnostic_plan(&category);
    let (ran_skills, gather_output) = run_gather_phase(skill_ids, pool).await;
    let skills_json = serde_json::to_string(&ran_skills).unwrap_or_default();

    sqlx::query(
        "UPDATE work_assist_sessions
         SET status='analyzing', gather_skills=?, gather_output=? WHERE id=?",
    )
    .bind(&skills_json)
    .bind(&gather_output)
    .bind(&id)
    .execute(pool)
    .await
    .ok();

    // Analyze phase
    let analysis = analyze_with_brain(prompt_hint, &gather_output).await;

    // Determine repair
    let repair_skill = pick_repair_skill(&analysis, repair_candidates);
    let reasoning = repair_skill
        .as_deref()
        .map(|s| repair_reasoning(s, &analysis))
        .unwrap_or_default();

    let status = if repair_skill.is_some() {
        "repair_proposed"
    } else {
        "done"
    };

    let completed_at: Option<String> = if status == "done" {
        Some(now.clone())
    } else {
        None
    };

    sqlx::query(
        "UPDATE work_assist_sessions
         SET status=?, analysis=?, repair_skill_id=?, repair_reasoning=?, completed_at=?
         WHERE id=?",
    )
    .bind(status)
    .bind(&analysis)
    .bind(&repair_skill)
    .bind(&reasoning)
    .bind(&completed_at)
    .bind(&id)
    .execute(pool)
    .await
    .ok();

    // Push to briefing bus so DugBee speaks the result
    let briefing_summary = match (&repair_skill, status) {
        (Some(skill), _) => format!(
            "Diagnostic complete. {}. I can run {} to fix it — say 'yes' to approve.",
            crate::text_utils::truncate_bytes(&analysis, 100),
            skill
        ),
        (None, _) => format!(
            "Diagnostic complete. {}",
            crate::text_utils::truncate_bytes(&analysis, 120)
        ),
    };

    crate::commands::dugbee_briefing_bus::bus_push(
        "work_assist",
        "Work Assist",
        &briefing_summary,
        Some(analysis.clone()),
        "normal",
        repair_skill.is_some(),
        repair_skill
            .as_ref()
            .map(|s| vec![format!("run {s}"), "dismiss".to_string()])
            .unwrap_or_default(),
    )
    .await;

    // Return the updated session
    let row = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions WHERE id=?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("work_assist_start fetch: {e}"))?;

    Ok(row_to_session(&row))
}

/// Execute the proposed repair after the user approves.
#[command]
pub async fn work_assist_approve(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<WorkAssistSession, String> {
    let pool = &*state.pool;

    // Fetch the session
    let row = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("work_assist_approve fetch: {e}"))?
    .ok_or_else(|| format!("Session '{session_id}' not found"))?;

    let session = row_to_session(&row);

    let repair_skill_id = session
        .repair_skill_id
        .ok_or_else(|| "No repair proposed for this session".to_string())?;

    if session.status != "repair_proposed" {
        return Err(format!(
            "Session is in '{}' state — cannot approve",
            session.status
        ));
    }

    // Mark as repairing
    sqlx::query("UPDATE work_assist_sessions SET status='repairing' WHERE id=?")
        .bind(&session_id)
        .execute(pool)
        .await
        .ok();

    // Execute the repair skill after this server-side approval transition.
    let (result_text, success) =
        match crate::commands::shell_skill_registry::invoke_work_assist_approved_skill_no_state(
            &repair_skill_id,
        )
        .await
        {
            Ok(result) => (result.spoken_summary, result.success),
            Err(e) => (format!("Repair failed: {e}"), false),
        };

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let success_i = success as i64;

    sqlx::query(
        "UPDATE work_assist_sessions
         SET status='done', repair_result=?, repair_success=?, completed_at=? WHERE id=?",
    )
    .bind(&result_text)
    .bind(success_i)
    .bind(&now)
    .bind(&session_id)
    .execute(pool)
    .await
    .ok();

    // Push outcome to briefing bus
    let priority = if success { "normal" } else { "high" };
    crate::commands::dugbee_briefing_bus::bus_push(
        "work_assist",
        "Work Assist",
        &result_text,
        None,
        priority,
        false,
        vec![],
    )
    .await;

    // Return updated session
    let updated_row = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("work_assist_approve updated fetch: {e}"))?;

    Ok(row_to_session(&updated_row))
}

/// Cancel the proposed repair without executing it.
#[command]
pub async fn work_assist_dismiss(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE work_assist_sessions SET status='done', completed_at=? WHERE id=?")
        .bind(&now)
        .bind(&session_id)
        .execute(pool)
        .await
        .map_err(|e| format!("work_assist_dismiss: {e}"))?;
    Ok(())
}

/// Fetch a single session by ID.
#[command]
pub async fn work_assist_get(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Option<WorkAssistSession>, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("work_assist_get: {e}"))?;
    Ok(row.as_ref().map(row_to_session))
}

/// List recent Work Assist sessions.
#[command]
pub async fn work_assist_list(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<WorkAssistSession>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, category, status, gather_skills, gather_output, analysis,
                repair_skill_id, repair_reasoning, repair_result, repair_success,
                created_at, completed_at
         FROM work_assist_sessions
         ORDER BY created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("work_assist_list: {e}"))?;
    Ok(rows.iter().map(row_to_session).collect())
}
