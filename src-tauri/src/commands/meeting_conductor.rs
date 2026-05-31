// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// meeting_conductor.rs — D8: "Assemble the Room" — Multi-Agent Meeting Facilitation
// ===================================================================================
// "DugBee, assemble the room — I need Claude, ChatGPT, and the local model on this
//  architecture question."
//
// What DugBee does as meeting facilitator:
//   1. Opens needed applications (if requested)
//   2. Assigns agents with roles (architect / reviewer / challenger / scribe)
//   3. Activates Panel Mode for strict turn order via voice_conductor
//   4. Records every turn to the meeting transcript in DB
//   5. When user says "end meeting" — DugBee summarizes + generates a doc artifact
//
// Turn order: user → agent_a → agent_b → user (strict, DugBee moderates)
// User interrupt always wins. "End meeting" closes + summarizes.
//
// NOTE: Uses sqlx::query() (non-macro) throughout — migration 0292.
//
// Commands exposed to the frontend:
//   meeting_start      — create session, activate panel mode, optionally open apps
//   meeting_add_turn   — record one turn to the transcript
//   meeting_end        — close session, generate summary + doc artifact
//   meeting_get        — fetch session by ID (including full transcript)
//   meeting_list       — recent meeting sessions

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::{command, State};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeetingTurn {
    pub speaker: String, // "User" | "Claude" | "ChatGPT" | "DugBee" | agent display name
    pub role: String,    // "moderator" | "architect" | "reviewer" | "challenger" | "scribe"
    pub content: String,
    pub ts: String, // ISO timestamp
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeetingSession {
    pub id: String,
    pub objective: String,
    pub agents: Vec<String>,
    pub roles: std::collections::HashMap<String, String>,
    pub transcript: Vec<MeetingTurn>,
    pub status: String,
    pub summary: Option<String>,
    pub summary_doc_path: Option<String>,
    pub turn_count: i64,
    pub created_at: String,
    pub ended_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StartMeetingInput {
    pub objective: String,
    pub agents: Vec<String>, // ["claude", "chatgpt"] or ["claude", "ollama:llama3"]
    pub roles: Option<std::collections::HashMap<String, String>>, // agentId → role
    pub open_apps: Option<Vec<String>>, // apps to launch before the meeting starts
}

fn row_to_session(row: &sqlx::sqlite::SqliteRow) -> MeetingSession {
    let agents_json: Option<String> = row.get("agents");
    let agents: Vec<String> = agents_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();

    let roles_json: Option<String> = row.get("roles");
    let roles: std::collections::HashMap<String, String> = roles_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();

    let transcript_json: Option<String> = row.get("transcript");
    let transcript: Vec<MeetingTurn> = transcript_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();

    MeetingSession {
        id: row.get("id"),
        objective: row.get("objective"),
        agents,
        roles,
        transcript,
        status: row.get("status"),
        summary: row.get("summary"),
        summary_doc_path: row.get("summary_doc_path"),
        turn_count: row.get("turn_count"),
        created_at: row.get("created_at"),
        ended_at: row.get("ended_at"),
    }
}

// ---------------------------------------------------------------------------
// Agent display names
// ---------------------------------------------------------------------------

fn agent_label(agent_id: &str) -> &str {
    match agent_id {
        "claude" | "anthropic" => "Claude",
        "chatgpt" | "openai" => "ChatGPT",
        _ if agent_id.starts_with("ollama:") => "Local Model",
        _ => agent_id,
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Start a meeting session.
/// Opens any requested apps, activates Panel Mode, creates DB record.
#[command]
pub async fn meeting_start(
    input: StartMeetingInput,
    state: State<'_, AppState>,
) -> Result<MeetingSession, String> {
    let pool = &*state.pool;

    if input.agents.is_empty() {
        return Err("Meeting requires at least one agent".to_string());
    }

    let id = format!("mtg_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Default roles if not provided
    let roles = input.roles.unwrap_or_else(|| {
        let mut r = std::collections::HashMap::new();
        for (i, agent) in input.agents.iter().enumerate() {
            let role = match i {
                0 => "architect",
                1 => "reviewer",
                _ => "contributor",
            };
            r.insert(agent.clone(), role.to_string());
        }
        r
    });

    let agents_json = serde_json::to_string(&input.agents).unwrap_or_default();
    let roles_json = serde_json::to_string(&roles).unwrap_or_default();

    sqlx::query(
        "INSERT INTO meeting_sessions
         (id, objective, agents, roles, transcript, status, turn_count, created_at)
         VALUES (?, ?, ?, ?, '[]', 'active', 0, ?)",
    )
    .bind(&id)
    .bind(&input.objective)
    .bind(&agents_json)
    .bind(&roles_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("meeting_start insert: {e}"))?;

    // Open any requested apps
    if let Some(apps) = &input.open_apps {
        for app in apps {
            let _ = crate::commands::dugbee_os::open_application(app.as_str());
        }
    }

    // Activate Panel Mode in voice_conductor with the first two agents
    // (Panel Mode supports exactly 2; additional agents are noted in transcript)
    if input.agents.len() >= 2 {
        crate::commands::voice_conductor::vc_set_panel_agents(
            input.agents[0].clone(),
            input.agents[1].clone(),
        );
    } else {
        // Single agent — activate as direct agent mode
        crate::commands::voice_conductor::vc_set_active_agent(Some(input.agents[0].clone()));
    }

    // Opening turn from DugBee (moderator intro)
    let agent_labels: Vec<String> = input
        .agents
        .iter()
        .map(|a| agent_label(a).to_string())
        .collect();
    let intro_turn = MeetingTurn {
        speaker: "DugBee".to_string(),
        role: "moderator".to_string(),
        content: format!(
            "Meeting started. Objective: {}. Participants: {}. \
             Strict turn order is now active. Say 'end meeting' when you're done \
             and I'll generate a summary.",
            input.objective,
            agent_labels.join(" and ")
        ),
        ts: now.clone(),
    };
    let transcript_init = serde_json::to_string(&[&intro_turn]).unwrap_or_default();

    sqlx::query("UPDATE meeting_sessions SET transcript=?, turn_count=1 WHERE id=?")
        .bind(&transcript_init)
        .bind(&id)
        .execute(pool)
        .await
        .ok();

    // Push to briefing bus
    crate::commands::dugbee_briefing_bus::bus_push(
        "meeting_conductor",
        "Meeting",
        &format!(
            "Meeting started: {}. {} agent{} in the room.",
            input.objective,
            input.agents.len(),
            if input.agents.len() == 1 { "" } else { "s" }
        ),
        None,
        "normal",
        false,
        vec!["End meeting".to_string()],
    )
    .await;

    // Return the session
    let row = sqlx::query(
        "SELECT id, objective, agents, roles, transcript, status, summary,
                summary_doc_path, turn_count, created_at, ended_at
         FROM meeting_sessions WHERE id=?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("meeting_start fetch: {e}"))?;

    Ok(row_to_session(&row))
}

/// Record one turn to the meeting transcript.
/// Called by the frontend for each spoken or typed turn during the session.
#[command]
pub async fn meeting_add_turn(
    session_id: String,
    speaker: String,
    role: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Fetch current transcript
    let row = sqlx::query("SELECT transcript FROM meeting_sessions WHERE id=?")
        .bind(&session_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("meeting_add_turn fetch: {e}"))?
        .ok_or_else(|| format!("Meeting '{session_id}' not found"))?;

    let current_json: Option<String> = row.get("transcript");
    let mut turns: Vec<MeetingTurn> = current_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();

    turns.push(MeetingTurn {
        speaker,
        role,
        content,
        ts: now,
    });
    let updated_json = serde_json::to_string(&turns).unwrap_or_default();

    sqlx::query("UPDATE meeting_sessions SET transcript=?, turn_count=? WHERE id=?")
        .bind(&updated_json)
        .bind(turns.len() as i64)
        .bind(&session_id)
        .execute(pool)
        .await
        .map_err(|e| format!("meeting_add_turn update: {e}"))?;

    Ok(())
}

/// End the meeting, generate a summary, and optionally write a doc artifact.
/// Deactivates Panel Mode. Returns the completed session with summary.
#[command]
pub async fn meeting_end(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<MeetingSession, String> {
    let pool = &*state.pool;

    // Fetch session
    let row = sqlx::query(
        "SELECT id, objective, agents, roles, transcript, status, summary,
                summary_doc_path, turn_count, created_at, ended_at
         FROM meeting_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("meeting_end fetch: {e}"))?
    .ok_or_else(|| format!("Meeting '{session_id}' not found"))?;

    let session = row_to_session(&row);

    if session.status == "ended" {
        return Err("Meeting already ended".to_string());
    }

    // Clear panel / agent mode in voice_conductor
    crate::commands::voice_conductor::vc_clear_panel();
    crate::commands::voice_conductor::vc_set_active_agent(None);

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query("UPDATE meeting_sessions SET status='summarizing', ended_at=? WHERE id=?")
        .bind(&now)
        .bind(&session_id)
        .execute(pool)
        .await
        .ok();

    // Build transcript text for summarization
    let transcript_text: String = session
        .transcript
        .iter()
        .map(|t| format!("[{}] {}: {}", t.ts, t.speaker, t.content))
        .collect::<Vec<_>>()
        .join("\n");

    // Generate summary via brain
    let summary_prompt = format!(
        "You are the meeting facilitator. Here is the complete meeting transcript.\n\
         Meeting objective: {}\n\
         \n\
         TRANSCRIPT:\n{}\n\
         \n\
         Write a meeting summary in 3–5 sentences covering:\n\
         1. What was discussed\n\
         2. Key decisions or conclusions reached\n\
         3. Any recommended next steps\n\
         \n\
         Keep it concise and factual. No markdown. Plain paragraphs only.",
        session.objective, transcript_text
    );

    let brain = crate::commands::dugbee_brain::select_brain_for_input(&summary_prompt);
    let summary = crate::commands::dugbee_brain::query_brain_long_form(&summary_prompt, &brain)
        .await
        .unwrap_or_else(|_| {
            // Fallback: basic transcript summary without AI
            format!(
                "Meeting on '{}' concluded with {} turns across {} participant{}. \
                 Transcript recorded.",
                session.objective,
                session.turn_count,
                session.agents.len(),
                if session.agents.len() == 1 { "" } else { "s" }
            )
        });

    // Write summary document using doc_gen's internal writer
    // We write it directly rather than calling doc_gen_start to avoid DB indirection
    let doc_path = write_meeting_doc(&session.objective, &summary, &transcript_text);

    sqlx::query(
        "UPDATE meeting_sessions
         SET status='ended', summary=?, summary_doc_path=? WHERE id=?",
    )
    .bind(&summary)
    .bind(&doc_path)
    .bind(&session_id)
    .execute(pool)
    .await
    .ok();

    // Open the summary doc
    if let Some(ref path_str) = doc_path {
        let path = std::path::PathBuf::from(path_str);
        if path.exists() {
            open_doc_in_os(&path);
        }
    }

    // Push to briefing bus
    crate::commands::dugbee_briefing_bus::bus_push(
        "meeting_conductor",
        "Meeting",
        &format!("Meeting ended. {}.", &summary[..summary.len().min(120)]),
        doc_path.as_deref().map(|p| format!("Summary doc: {p}")),
        "normal",
        false,
        vec!["Open summary".to_string()],
    )
    .await;

    // Return final session
    let updated_row = sqlx::query(
        "SELECT id, objective, agents, roles, transcript, status, summary,
                summary_doc_path, turn_count, created_at, ended_at
         FROM meeting_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("meeting_end updated fetch: {e}"))?;

    Ok(row_to_session(&updated_row))
}

/// Write the meeting summary + transcript to ~/Documents/DugBee_Meetings/
fn write_meeting_doc(objective: &str, summary: &str, transcript: &str) -> Option<String> {
    let docs = dirs::document_dir().or_else(|| dirs::home_dir().map(|h| h.join("Documents")))?;
    let dir = docs.join("DugBee_Meetings");
    std::fs::create_dir_all(&dir).ok()?;

    let slug: String = objective
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .take(40)
        .collect::<String>()
        .trim_matches('_')
        .to_string();
    let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let filename = format!("{slug}_{ts}.md");
    let path = dir.join(&filename);

    let content = format!(
        "# Meeting Summary: {objective}\n\
         \n\
         *Facilitated by DugBee — {}*\n\
         \n\
         ---\n\
         \n\
         ## Summary\n\
         \n\
         {summary}\n\
         \n\
         ---\n\
         \n\
         ## Full Transcript\n\
         \n\
         ```\n\
         {transcript}\n\
         ```\n",
        chrono::Utc::now().format("%Y-%m-%d")
    );

    std::fs::write(&path, content).ok()?;
    Some(path.to_string_lossy().to_string())
}

fn open_doc_in_os(path: &std::path::Path) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

/// Fetch a single meeting session by ID.
#[command]
pub async fn meeting_get(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Option<MeetingSession>, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, objective, agents, roles, transcript, status, summary,
                summary_doc_path, turn_count, created_at, ended_at
         FROM meeting_sessions WHERE id=?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("meeting_get: {e}"))?;
    Ok(row.as_ref().map(row_to_session))
}

/// List recent meeting sessions.
#[command]
pub async fn meeting_list(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<MeetingSession>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, objective, agents, roles, transcript, status, summary,
                summary_doc_path, turn_count, created_at, ended_at
         FROM meeting_sessions ORDER BY created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("meeting_list: {e}"))?;
    Ok(rows.iter().map(row_to_session).collect())
}
