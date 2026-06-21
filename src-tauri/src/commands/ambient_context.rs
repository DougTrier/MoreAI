// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// ambient_context.rs — D10: Ambient Operational Intelligence
// ===========================================================
// "DugBee knows where you are, what you're working on, who's in the room,
//  and what your agents have been saying — without being asked."
//
// Synthesizes context from all D-series modules into a single situation-awareness
// layer. When the user says "catch me up" or "what's the situation", DugBee
// gathers the ambient context and returns a 2–3 sentence spoken summary.
//
// Context sources:
//   D9  Screen Observer  — what application is currently active
//   D8  Meeting Conductor — active meeting objective + turn count
//   D5  Work Assist      — last diagnostic session (within last 2 hours)
//   D3  Briefing Bus     — unread briefings count + top priority summary
//
// Each source is opt-in. Users can disable any stream independently.
// All context gathering is non-blocking: a missing/empty source is silently skipped.
//
// Commands exposed to the frontend:
//   ambient_get_config       — read singleton config row
//   ambient_update_config    — toggle enabled + per-component flags
//   ambient_get_situation    — async: gather all context → call brain → spoken summary

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::OnceLock;
use tauri::{command, State};

use crate::AppState;

// ---------------------------------------------------------------------------
// Module pool — pool-free access for bee.rs voice intents
// ---------------------------------------------------------------------------

static MODULE_POOL: OnceLock<SqlitePool> = OnceLock::new();

pub fn init_module_pool(pool: SqlitePool) {
    let _ = MODULE_POOL.set(pool);
}

fn module_pool() -> Option<&'static SqlitePool> {
    MODULE_POOL.get()
}

// ---------------------------------------------------------------------------
// Config types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AmbientConfig {
    pub enabled: bool,
    pub inject_screen: bool,
    pub inject_meeting: bool,
    pub inject_work_assist: bool,
    pub inject_briefings: bool,
}

impl Default for AmbientConfig {
    fn default() -> Self {
        AmbientConfig {
            enabled: true,
            inject_screen: true,
            inject_meeting: true,
            inject_work_assist: true,
            inject_briefings: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateAmbientConfigInput {
    pub enabled: Option<bool>,
    pub inject_screen: Option<bool>,
    pub inject_meeting: Option<bool>,
    pub inject_work_assist: Option<bool>,
    pub inject_briefings: Option<bool>,
}

// ---------------------------------------------------------------------------
// Context packet — the synthesized state from all modules
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenContextSummary {
    pub app_name: String,
    pub window_title: String,
    pub playbook_id: Option<String>,
    pub observe_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeetingContextSummary {
    pub id: String,
    pub objective: String,
    pub agents: Vec<String>,
    pub turn_count: i64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkAssistContextSummary {
    pub id: String,
    pub category: String,
    pub status: String,
    pub analysis: Option<String>,
    pub repair_success: Option<bool>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BriefingSummary {
    pub agent_id: String,
    pub role: String,
    pub summary: String,
    pub priority: String,
    pub action_needed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AmbientContextPacket {
    pub config: AmbientConfig,
    pub screen: Option<ScreenContextSummary>,
    pub active_meeting: Option<MeetingContextSummary>,
    pub last_work_assist: Option<WorkAssistContextSummary>,
    pub unread_briefings: Vec<BriefingSummary>,
    pub unread_count: i64,
}

// ---------------------------------------------------------------------------
// DB helpers
// ---------------------------------------------------------------------------

async fn load_config(pool: &SqlitePool) -> AmbientConfig {
    let row = sqlx::query(
        "SELECT enabled, inject_screen, inject_meeting, inject_work_assist, inject_briefings
         FROM ambient_config WHERE id = 1",
    )
    .fetch_optional(pool)
    .await;

    match row {
        Ok(Some(r)) => {
            use sqlx::Row;
            AmbientConfig {
                enabled: r.get::<i64, _>("enabled") != 0,
                inject_screen: r.get::<i64, _>("inject_screen") != 0,
                inject_meeting: r.get::<i64, _>("inject_meeting") != 0,
                inject_work_assist: r.get::<i64, _>("inject_work_assist") != 0,
                inject_briefings: r.get::<i64, _>("inject_briefings") != 0,
            }
        }
        _ => AmbientConfig::default(),
    }
}

/// Get the active meeting (status = 'active'), if any.
async fn get_active_meeting(pool: &SqlitePool) -> Option<MeetingContextSummary> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT id, objective, agents, turn_count, status
         FROM meeting_sessions WHERE status = 'active'
         ORDER BY created_at DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()??;

    let agents_json: String = row.get("agents");
    let agents: Vec<String> = serde_json::from_str(&agents_json).unwrap_or_default();

    Some(MeetingContextSummary {
        id: row.get("id"),
        objective: row.get("objective"),
        agents,
        turn_count: row.get("turn_count"),
        status: row.get("status"),
    })
}

/// Get the most recent work assist session within the last 2 hours.
async fn get_recent_work_assist(pool: &SqlitePool) -> Option<WorkAssistContextSummary> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT id, category, status, analysis, repair_success, created_at
         FROM work_assist_sessions
         WHERE created_at >= datetime('now', '-2 hours')
         ORDER BY created_at DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()??;

    Some(WorkAssistContextSummary {
        id: row.get("id"),
        category: row.get("category"),
        status: row.get("status"),
        analysis: row.try_get("analysis").ok().flatten(),
        repair_success: row
            .try_get::<Option<i64>, _>("repair_success")
            .ok()
            .flatten()
            .map(|v| v != 0),
        created_at: row.get("created_at"),
    })
}

/// Get unread briefings (not yet spoken).
async fn get_unread_briefings(pool: &SqlitePool) -> Vec<BriefingSummary> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT agent_id, role, summary, priority, action_needed
         FROM briefing_log WHERE spoken_at IS NULL
         ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                  created_at DESC
         LIMIT 5",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.iter()
        .map(|r| BriefingSummary {
            agent_id: r.get("agent_id"),
            role: r.get("role"),
            summary: r.get("summary"),
            priority: r.get("priority"),
            action_needed: r.get::<i64, _>("action_needed") != 0,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Core gather function
// ---------------------------------------------------------------------------

/// Gather all ambient context from every D-series source module.
/// Called both from Tauri commands (with pool from AppState) and
/// from bee.rs voice intents (via MODULE_POOL).
pub async fn gather_context(pool: &SqlitePool) -> AmbientContextPacket {
    let config = load_config(pool).await;

    // D9: Screen context — pool-free, always available
    let screen = if config.inject_screen {
        let ctx = crate::commands::screen_observer::get_screen_context_quick();
        // Only include if we recognized an app (not "Unknown application")
        if ctx.playbook_id.is_some() || !ctx.active_window.window_title.is_empty() {
            Some(ScreenContextSummary {
                app_name: ctx.app_name,
                window_title: ctx.active_window.window_title,
                playbook_id: ctx.playbook_id,
                observe_mode: ctx.observe_mode,
            })
        } else {
            None
        }
    } else {
        None
    };

    // D8: Active meeting
    let active_meeting = if config.inject_meeting {
        get_active_meeting(pool).await
    } else {
        None
    };

    // D5: Recent work assist
    let last_work_assist = if config.inject_work_assist {
        get_recent_work_assist(pool).await
    } else {
        None
    };

    // D3: Unread briefings
    let unread_briefings = if config.inject_briefings {
        get_unread_briefings(pool).await
    } else {
        vec![]
    };
    let unread_count = unread_briefings.len() as i64;

    AmbientContextPacket {
        config,
        screen,
        active_meeting,
        last_work_assist,
        unread_briefings,
        unread_count,
    }
}

// ---------------------------------------------------------------------------
// Situation prompt builder
// ---------------------------------------------------------------------------

/// Build a brain-readable prompt from the gathered ambient context.
fn build_situation_prompt(packet: &AmbientContextPacket) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();

    if let Some(s) = &packet.screen {
        if s.playbook_id.is_some() {
            parts.push(format!(
                "SCREEN: User is in {} ({})",
                s.app_name, s.window_title
            ));
        } else if !s.window_title.is_empty() {
            parts.push(format!("SCREEN: Active window is \"{}\"", s.window_title));
        } else {
            parts.push(format!("SCREEN: User is in {}", s.app_name));
        }
    }

    if let Some(m) = &packet.active_meeting {
        let agents = m.agents.join(" and ");
        parts.push(format!(
            "ACTIVE MEETING: Objective \"{}\" with {} — {} turns in, status: {}",
            m.objective, agents, m.turn_count, m.status
        ));
    }

    if let Some(w) = &packet.last_work_assist {
        let outcome = match w.repair_success {
            Some(true) => "repair succeeded".to_string(),
            Some(false) => "repair attempted but failed".to_string(),
            None => format!("status: {}", w.status),
        };
        let analysis_snippet = w
            .analysis
            .as_deref()
            .map(|a| {
                if a.len() > 150 {
                    format!("— {}", &a[..150])
                } else {
                    format!("— {a}")
                }
            })
            .unwrap_or_default();
        parts.push(format!(
            "RECENT WORK ASSIST ({}): {} diagnostic, {} {}",
            w.created_at, w.category, outcome, analysis_snippet
        ));
    }

    if !packet.unread_briefings.is_empty() {
        let summaries: Vec<String> = packet
            .unread_briefings
            .iter()
            .map(|b| {
                let urgent = if b.action_needed {
                    " [ACTION NEEDED]"
                } else {
                    ""
                };
                format!("{}{}: {}", b.role, urgent, b.summary)
            })
            .collect();
        parts.push(format!(
            "UNREAD BRIEFINGS ({} total): {}",
            packet.unread_count,
            summaries.join("; ")
        ));
    }

    if parts.is_empty() {
        return None;
    }

    Some(format!(
        "You are DugBee's situation briefing engine. The user said \"catch me up\". \
         Synthesize the following context into a 2–3 sentence spoken summary. \
         Be specific and practical — name the app, the meeting topic, the problem, the outcome. \
         No markdown, no bullet points. Spoken English only. Keep it under 60 words.\n\n\
         {}\n\n\
         Respond with the spoken summary only.",
        parts.join("\n")
    ))
}

fn truncate_for_ambient(input: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in input.chars().enumerate() {
        if idx >= max_chars {
            out.push_str("...");
            return out;
        }
        out.push(ch);
    }
    out
}

fn deterministic_situation_summary(packet: &AmbientContextPacket) -> String {
    let mut parts: Vec<String> = Vec::new();

    if let Some(screen) = &packet.screen {
        if !screen.window_title.trim().is_empty() {
            parts.push(format!(
                "You are in {} with \"{}\" active.",
                screen.app_name,
                truncate_for_ambient(&screen.window_title, 80)
            ));
        } else {
            parts.push(format!("You are in {}.", screen.app_name));
        }
    }

    if let Some(meeting) = &packet.active_meeting {
        let agents = if meeting.agents.is_empty() {
            "no listed agents".to_string()
        } else {
            meeting.agents.join(" and ")
        };
        parts.push(format!(
            "Active meeting: \"{}\" with {}, {} turns in, status {}.",
            truncate_for_ambient(&meeting.objective, 80),
            agents,
            meeting.turn_count,
            meeting.status
        ));
    }

    if let Some(work) = &packet.last_work_assist {
        let outcome = match work.repair_success {
            Some(true) => "repair succeeded".to_string(),
            Some(false) => "repair was attempted but did not finish successfully".to_string(),
            None => format!("status {}", work.status),
        };
        parts.push(format!(
            "Last diagnostic: {} was {}.",
            work.category, outcome
        ));
    }

    if let Some(top) = packet.unread_briefings.first() {
        let count = packet
            .unread_count
            .max(packet.unread_briefings.len() as i64);
        let plural = if count == 1 { "" } else { "s" };
        let action = if top.action_needed {
            " Action is needed."
        } else {
            ""
        };
        parts.push(format!(
            "You have {count} unread briefing{plural}; {} says: {}.{}",
            top.role,
            truncate_for_ambient(&top.summary, 100),
            action
        ));
    }

    if parts.is_empty() {
        "Nothing active to report right now - no screen context, active meeting, recent diagnostic, or unread briefings.".to_string()
    } else {
        format!("Here is the local context summary: {}", parts.join(" "))
    }
}

fn should_use_local_situation_fallback(err: &str) -> bool {
    let err = err.to_ascii_lowercase();
    err.contains("no brain configured")
        || err.contains("bitnet request failed")
        || err.contains("ollama request failed")
        || err.contains("error sending request")
        || err.contains("connection refused")
        || err.contains("timed out")
        || err.contains("os error 10061")
        || err.contains("not running")
}

async fn synthesize_situation_or_fallback(packet: &AmbientContextPacket, prompt: String) -> String {
    let fallback = deterministic_situation_summary(packet);
    let brain = crate::commands::dugbee_brain::select_brain_for_input(&prompt);
    match crate::commands::dugbee_brain::query_brain(&prompt, &brain).await {
        Ok(summary) if !summary.trim().is_empty() => summary,
        Ok(_) => fallback,
        Err(err) if should_use_local_situation_fallback(&err) => fallback,
        Err(err) => format!("I could not reach the selected DugBee brain ({err}). {fallback}"),
    }
}

// ---------------------------------------------------------------------------
// Pool-free helper for bee.rs voice intents
// ---------------------------------------------------------------------------

/// Get a situation summary string for voice response — no AppState needed.
/// Used by bee.rs dispatch_skill for "catch me up" intents.
pub async fn get_situation_summary_no_state() -> String {
    let pool = match module_pool() {
        Some(p) => p,
        None => return "Ambient intelligence isn't ready yet — try again in a moment.".to_string(),
    };

    let packet = gather_context(pool).await;

    if !packet.config.enabled {
        return "Ambient intelligence is currently disabled. Enable it in the DugBee panel."
            .to_string();
    }

    match build_situation_prompt(&packet) {
        None => "Nothing active to report — no screen context, meeting, recent diagnostic, or briefings detected.".to_string(),
        Some(prompt) => synthesize_situation_or_fallback(&packet, prompt).await,
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Read the current ambient config.
#[command]
pub async fn ambient_get_config(state: State<'_, AppState>) -> Result<AmbientConfig, String> {
    Ok(load_config(&*state.pool).await)
}

/// Update the ambient config (partial — only provided fields are changed).
#[command]
pub async fn ambient_update_config(
    input: UpdateAmbientConfigInput,
    state: State<'_, AppState>,
) -> Result<AmbientConfig, String> {
    let pool = &*state.pool;
    let current = load_config(pool).await;

    let enabled = input.enabled.unwrap_or(current.enabled) as i64;
    let inject_screen = input.inject_screen.unwrap_or(current.inject_screen) as i64;
    let inject_meeting = input.inject_meeting.unwrap_or(current.inject_meeting) as i64;
    let inject_wa = input
        .inject_work_assist
        .unwrap_or(current.inject_work_assist) as i64;
    let inject_briefings = input.inject_briefings.unwrap_or(current.inject_briefings) as i64;

    sqlx::query(
        "INSERT INTO ambient_config (id, enabled, inject_screen, inject_meeting, inject_work_assist, inject_briefings, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
             enabled             = excluded.enabled,
             inject_screen       = excluded.inject_screen,
             inject_meeting      = excluded.inject_meeting,
             inject_work_assist  = excluded.inject_work_assist,
             inject_briefings    = excluded.inject_briefings,
             updated_at          = excluded.updated_at"
    )
    .bind(enabled)
    .bind(inject_screen)
    .bind(inject_meeting)
    .bind(inject_wa)
    .bind(inject_briefings)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(load_config(pool).await)
}

/// Gather the full ambient context packet (structured JSON — no brain call).
/// Use this for the frontend panel display.
#[command]
pub async fn ambient_get_context_packet(
    state: State<'_, AppState>,
) -> Result<AmbientContextPacket, String> {
    Ok(gather_context(&*state.pool).await)
}

/// Gather ambient context and synthesize a spoken situation summary via the brain.
/// This is the "catch me up" command — async, calls the brain.
#[command]
pub async fn ambient_get_situation(state: State<'_, AppState>) -> Result<String, String> {
    let pool = &*state.pool;
    let packet = gather_context(pool).await;

    if !packet.config.enabled {
        return Ok(
            "Ambient intelligence is currently disabled. Enable it in the DugBee panel."
                .to_string(),
        );
    }

    match build_situation_prompt(&packet) {
        None => Ok("Nothing active to report right now — no screen context, active meeting, recent diagnostic, or unread briefings.".to_string()),
        Some(prompt) => Ok(synthesize_situation_or_fallback(&packet, prompt).await),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet_with_context() -> AmbientContextPacket {
        AmbientContextPacket {
            config: AmbientConfig::default(),
            screen: Some(ScreenContextSummary {
                app_name: "Chat".to_string(),
                window_title: "More AI".to_string(),
                playbook_id: None,
                observe_mode: "observe".to_string(),
            }),
            active_meeting: None,
            last_work_assist: None,
            unread_briefings: vec![BriefingSummary {
                agent_id: "agent-1".to_string(),
                role: "Builder".to_string(),
                summary: "LAN SDP hardening finished".to_string(),
                priority: "high".to_string(),
                action_needed: false,
            }],
            unread_count: 1,
        }
    }

    #[test]
    fn deterministic_fallback_does_not_surface_brain_error() {
        let summary = deterministic_situation_summary(&packet_with_context());
        assert!(summary.contains("local context summary"));
        assert!(summary.contains("Chat"));
        assert!(summary.contains("LAN SDP hardening finished"));
        assert!(!summary.contains("Could not synthesize situation"));
        assert!(!summary.contains("No brain configured"));
        assert!(!summary.contains("127.0.0.1"));
        assert!(!summary.contains("BitNet request failed"));
    }

    #[test]
    fn ambient_uses_local_fallback_for_offline_local_brain_errors() {
        assert!(should_use_local_situation_fallback(
            "BitNet request failed: error sending request for url (http://127.0.0.1:11435/v1/chat/completions)"
        ));
        assert!(should_use_local_situation_fallback("connection refused"));
        assert!(!should_use_local_situation_fallback("api key missing"));
    }

    #[test]
    fn ambient_truncation_is_utf8_safe() {
        let text = "audio context ready";
        let truncated = truncate_for_ambient(text, 8);
        assert!(truncated.is_char_boundary(truncated.len()));
        assert!(truncated.ends_with("..."));
    }
}
