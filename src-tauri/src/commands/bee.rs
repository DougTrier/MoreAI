// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// bee.rs — The Bee Bot: Phase B1 + OS Skills command layer
// =========================================================
// Provides keyword-matching canned response lookup (template tier), conversation
// logging, and event logging. DugBee speech output is local Bee TTS only; the
// browser/WebView speech-synthesis fallback is intentionally disabled so host
// voices cannot impersonate DugBee. Phase B3 replaces the matching layer with BitNet —
// the command signatures and return types here are stable throughout all phases.
//
// DugBee OS & Info Skills (Phase D1) run BEFORE template matching:
//   • App launching  — "open X", "launch X", "start X"
//   • Time / Date    — "what time is it", "what day is it"
//   • Weather        — "weather in X", "what's the weather in X"
//   • Distance       — "how far is X from Y", "distance from X to Y"
//   • Spelling       — "how do I spell X", "spell X"
//   • Math           — "what is X + Y", "calculate X times Y"
//
// NOTE: Uses sqlx::query() (non-macro) for all DB calls because the bee_conversations
// and bee_event_log tables are created by migrations 0285/0286, which are not present
// in the compile-time validation DB snapshot. All queries are simple and correct.
//
// Commands exposed to the frontend:
//   bee_get_response       — match user text against template library; return response
//   bee_log_turn           — persist one conversation turn to DB
//   bee_get_history        — fetch recent turns for a session
//   bee_log_event          — log a proactive alert or interaction event
//   bee_get_pending_events — fetch unspoken proactive events
//   bee_dismiss_event      — mark an event as dismissed

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::sync::OnceLock;
use tauri::State;

use crate::commands::{dugbee_os, dugbee_skills, shell_skill_registry};
use crate::AppState;

// ---------------------------------------------------------------------------
// Template data structures (loaded once at startup)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, Clone)]
struct BeeTemplate {
    id: String,
    category: String,
    triggers: Vec<String>,
    response: String,
    emoji: Option<String>,
    navigate_to: Option<String>,
}

/// Lazy-initialized compiled template set.
static TEMPLATES: OnceLock<Vec<BeeTemplate>> = OnceLock::new();

fn templates() -> &'static Vec<BeeTemplate> {
    TEMPLATES.get_or_init(|| {
        let raw = include_str!("../../resources/bee_templates.json");
        serde_json::from_str::<Vec<BeeTemplate>>(raw).unwrap_or_else(|e| {
            tracing::error!("[Bee] Failed to parse bee_templates.json: {e}");
            vec![]
        })
    })
}

// ---------------------------------------------------------------------------
// Public API types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct BeeResponse {
    /// The text the bee should say/display.
    pub response: String,
    /// Which tier produced this response: "template" | "fallback"
    pub source: String,
    /// Matched intent category (if template matched).
    pub intent: Option<String>,
    /// Matching confidence: 1.0 = strong match, 0.0 = fallback.
    pub confidence: f64,
    /// ID of the matched template, if any.
    pub template_id: Option<String>,
    /// Optional emoji prefix from the matched template.
    pub emoji: Option<String>,
    /// Navigation intent — if set, the frontend should offer to navigate there.
    /// Value is a route key (e.g. "colosseum", "chat", "settings").
    pub navigate_to: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BeeConversationRow {
    pub id: i64,
    pub request_id: Option<String>,
    pub session_id: String,
    pub turn: String,
    pub input_text: String,
    pub intent: Option<String>,
    pub intent_confidence: Option<f64>,
    pub response_text: String,
    pub response_source: String,
    pub latency_ms: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct BeeEventRow {
    pub id: i64,
    pub request_id: Option<String>,
    pub event_type: String,
    pub event_source: String,
    pub content: Option<String>,
    pub acted_on: bool,
    pub dismissed: bool,
    pub created_at: String,
}

// ---------------------------------------------------------------------------
// Template matching engine (Phase B1 — keyword scoring)
// ---------------------------------------------------------------------------

/// Score a single template against the lowercased user input.
/// Score = sum of (trigger word count) for all triggers found in the input.
/// Longer trigger phrases score higher than single-word triggers.
fn score_template(template: &BeeTemplate, input_lower: &str) -> f64 {
    let mut score = 0.0_f64;
    for trigger in &template.triggers {
        let tl = trigger.to_lowercase();
        if input_lower.contains(&tl) {
            let word_weight = tl.split_whitespace().count() as f64;
            score += word_weight;
        }
    }
    score
}

/// Find the best-matching template for the user's input.
/// Returns a BeeResponse ready to send to the frontend.
fn match_template(user_text: &str) -> BeeResponse {
    let input_lower = user_text.to_lowercase();
    let tmpl_list = templates();

    let mut best_score = 0.0_f64;
    let mut best: Option<&BeeTemplate> = None;

    for tmpl in tmpl_list {
        let s = score_template(tmpl, &input_lower);
        if s > best_score {
            best_score = s;
            best = Some(tmpl);
        }
    }

    if let Some(t) = best {
        let confidence = (best_score / 3.0).min(1.0);
        BeeResponse {
            response: t.response.clone(),
            source: "template".to_string(),
            intent: Some(t.category.clone()),
            confidence,
            template_id: Some(t.id.clone()),
            emoji: t.emoji.clone(),
            navigate_to: t.navigate_to.clone(),
        }
    } else {
        BeeResponse {
            response: "I'm DugBee and I'm not sure about that one yet! Try asking about a \
                       specific feature, workspace, or setting — or say 'take me to manual' \
                       and I'll open the full documentation for you."
                .to_string(),
            source: "fallback".to_string(),
            intent: None,
            confidence: 0.0,
            template_id: None,
            emoji: Some("🤔".to_string()),
            navigate_to: None,
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Skill dispatch (Phase D1) — runs before template matching
// ---------------------------------------------------------------------------

/// Route user input to a live skill (OS action, weather, time, distance,
/// spelling, math) before falling through to the template library.
/// Returns `Some(BeeResponse)` when a skill fires; `None` to fall through.
async fn dispatch_skill(user_text: &str, app: Option<&tauri::AppHandle>) -> Option<BeeResponse> {
    let lower = user_text.to_lowercase();

    // ── D2: Shell skill approval gate — highest priority ─────────────────────
    // If the user said "yes" and there's a pending skill approval, execute it now.
    if shell_skill_registry::input_sounds_like_approval(&lower) {
        if let Some((approval_id, _, pending_name)) = shell_skill_registry::peek_pending_approval()
        {
            return Some(BeeResponse {
                response: format!(
                    "Approved. Running {} now — I'll report the result in a moment.",
                    pending_name
                ),
                source: "shell_skill:approved".to_string(),
                intent: Some("shell_skill_approved".to_string()),
                confidence: 1.0,
                template_id: Some(approval_id),
                emoji: Some("✅".to_string()),
                navigate_to: None,
            });
        }
    }

    // ── D2: Shell skill intents — tier-1 read-only, fire immediately ─────────
    // Tier-2 (approve required): flush_dns, release_renew_ip, restart_spooler,
    //   clear_print_queue, restart_service_by_name
    // These return APPROVAL_REQUIRED — bee converts to an approval prompt.

    // --- Network diagnostics ---
    if is_ip_configuration_query(&lower) {
        return Some(shell_skill_intent("get_ipconfig", "network"));
    }

    if matches_any(
        &lower,
        &[
            // formal
            "test internet",
            "check internet",
            "is internet working",
            "ping google",
            "am i connected",
            "internet connection",
            "check connection",
            "test connection",
            "can i reach internet",
            // simplified / slang
            "internet check",
            "connection check",
            "internet ok",
            "is the internet down",
            "internet down",
            "no internet",
            "internet out",
            "wifi check",
            "am i online",
            "is the wifi working",
            "check my connection",
        ],
    ) {
        return Some(shell_skill_intent("ping_google_dns", "network"));
    }

    if matches_any(
        &lower,
        &[
            "traceroute",
            "trace route",
            "network path",
            "where are packets dropping",
            "trace to google",
            "tracert",
            "run tracert",
            "run traceroute",
        ],
    ) {
        return Some(shell_skill_intent("tracert_google", "network"));
    }

    // --- DNS diagnostics ---
    if matches_any(
        &lower,
        &[
            // formal
            "check dns",
            "test dns",
            "dns lookup",
            "dns resolution",
            "nslookup",
            "is dns working",
            "dns working",
            "resolve dns",
            // simplified / slang
            "dns",
            "dns check",
            "dns status",
            "dns broken",
            "dns down",
            "dns test",
            "dns slow",
            "run nslookup",
            "look up dns",
        ],
    ) {
        return Some(shell_skill_intent("nslookup_test", "dns"));
    }

    if matches_any(
        &lower,
        &[
            "show dns servers",
            "what dns servers",
            "my dns servers",
            "dns server address",
            "which dns am i using",
            "what is my dns",
            "dns server",
            "which dns server",
        ],
    ) {
        return Some(shell_skill_intent("get_dns_servers", "dns"));
    }

    if matches_any(
        &lower,
        &[
            // formal
            "flush dns",
            "clear dns",
            "clear dns cache",
            "reset dns cache",
            "flush the dns",
            "fix dns cache",
            "dns cache",
            // simplified
            "reset dns",
            "nuke dns cache",
            "wipe dns cache",
            "purge dns",
        ],
    ) {
        // Tier 2 — requires approval; shell_skill_registry will return APPROVAL_REQUIRED
        return Some(shell_skill_intent("flush_dns", "dns"));
    }

    if matches_any(
        &lower,
        &[
            "release and renew",
            "renew ip",
            "release ip",
            "get new ip",
            "reset ip address",
            "dhcp renew",
            "renew dhcp",
            "reset my ip",
            "new ip address",
            "get a new ip",
            "refresh ip",
        ],
    ) {
        return Some(shell_skill_intent("release_renew_ip", "network"));
    }

    // --- Printer diagnostics ---
    if matches_any(
        &lower,
        &[
            // formal
            "list printers",
            "show printers",
            "what printers",
            "my printers",
            "installed printers",
            "available printers",
            // simplified / slang
            "printers",
            "what printers do i have",
            "show me my printers",
            "printer list",
            "connected printers",
        ],
    ) {
        return Some(shell_skill_intent("get_printers", "print"));
    }

    if matches_any(
        &lower,
        &[
            "check spooler",
            "print spooler",
            "is spooler running",
            "spooler status",
            "printer service",
            "print service status",
            "spooler check",
            "is the spooler running",
            "spooler running",
        ],
    ) {
        return Some(shell_skill_intent("get_spooler_status", "print"));
    }

    if matches_any(
        &lower,
        &[
            // formal
            "print queue",
            "check print queue",
            "print jobs",
            "pending print",
            "stuck print",
            "queued print",
            // simplified
            "what's in the queue",
            "whats in the queue",
            "print queue status",
            "any print jobs",
            "jobs in queue",
            "stuck in queue",
        ],
    ) {
        return Some(shell_skill_intent("get_print_jobs", "print"));
    }

    if matches_any(
        &lower,
        &[
            "restart spooler",
            "restart print spooler",
            "restart printer service",
            "fix printer offline",
            "printer offline fix",
            "reset spooler",
            "bounce the spooler",
            "reset the print service",
        ],
    ) {
        return Some(shell_skill_intent("restart_spooler", "print"));
    }

    if matches_any(
        &lower,
        &[
            "clear print queue",
            "clear print jobs",
            "cancel all print jobs",
            "remove print jobs",
            "delete print queue",
            "cancel print jobs",
            "kill print jobs",
            "wipe print queue",
            "empty print queue",
        ],
    ) {
        return Some(shell_skill_intent("clear_print_queue", "print"));
    }

    // --- Disk / storage ---
    if matches_any(
        &lower,
        &[
            // formal
            "check disk space",
            "disk space",
            "how much space",
            "storage space",
            "free space",
            "how full is my disk",
            "disk usage",
            // simplified / slang
            "disk",
            "storage",
            "drive space",
            "space left",
            "how much room",
            "disk full",
            "is my disk full",
            "almost full",
            "running out of space",
            "how much storage",
            "hard drive space",
            "ssd space",
            "disk info",
            "how much free space",
            "how much space do i have",
        ],
    ) {
        return Some(shell_skill_intent("get_disk_space", "disk"));
    }

    // --- System ---
    if matches_any(
        &lower,
        &[
            // formal
            "running services",
            "list services",
            "what services are running",
            "active services",
            "windows services",
            // simplified / slang
            "services",
            "what's running",
            "whats running",
            "what is running",
            "show services",
            "check services",
            "service list",
        ],
    ) {
        return Some(shell_skill_intent("get_services_running", "services"));
    }

    if matches_any(
        &lower,
        &[
            // formal
            "system errors",
            "recent errors",
            "event log errors",
            "event log",
            "windows errors",
            "check event log",
            "recent warnings",
            // simplified / slang
            "errors",
            "any errors",
            "check errors",
            "what errors",
            "error log",
            "windows log",
            "any warnings",
            "system warnings",
            "recent events",
        ],
    ) {
        return Some(shell_skill_intent("get_recent_errors", "system"));
    }

    // ── D5: Work Assist — full diagnostic sessions (gather→analyze→propose) ────
    // These trigger the complete diagnostic orchestrator, not just a single shell skill.

    if matches_any(
        &lower,
        &[
            // formal
            "diagnose dns",
            "dns diagnosis",
            "dns issues",
            "having dns problems",
            "dns problems",
            "dns not working",
            "can't resolve",
            "cant resolve",
            "names not resolving",
            "dns failing",
            "dns failure",
            "website not loading",
            "websites not loading",
            "can't open websites",
            "cant open websites",
            "check my dns",
            "fix my dns",
            // simplified / slang
            "websites down",
            "sites not loading",
            "can't browse",
            "cant browse",
            "google won't load",
            "google not loading",
            "browser not working",
            "internet works but sites don't",
            "dns fix",
            "fix dns",
            "pages won't load",
            "nothing loads",
            "web not working",
        ],
    ) {
        match crate::commands::work_assist::work_assist_start_no_state("dns").await {
            Ok(session) => {
                let spoken = session
                    .analysis
                    .as_deref()
                    .unwrap_or("DNS diagnostic complete.")
                    .chars()
                    .take(200)
                    .collect::<String>();
                let detail = session.repair_skill_id.as_ref().map(|_| {
                    " I recommend running a fix — say 'yes' to approve, or dismiss it from the Work Assist panel.".to_string()
                }).unwrap_or_default();
                return Some(skill_response(
                    format!("{spoken}{detail}"),
                    "work_assist:dns",
                    "🔍",
                ));
            }
            Err(e) => {
                return Some(skill_response(
                    format!("DNS diagnostic failed to start — {e}"),
                    "work_assist:error",
                    "⚠️",
                ))
            }
        }
    }

    if matches_any(
        &lower,
        &[
            // formal
            "why is my printer offline",
            "diagnose printer",
            "printer diagnosis",
            "printer problems",
            "printer not working",
            "can't print",
            "cant print",
            "printer issues",
            "printer offline",
            "printer stopped",
            "fix my printer",
            "check printer",
            "printer diagnostic",
            // simplified / slang
            "printer",
            "printer broken",
            "printer down",
            "print not working",
            "won't print",
            "wont print",
            "printer dead",
            "printer stuck",
            "why won't it print",
            "my printer",
            "printing not working",
            "printer help",
            "printer fix",
            "printer problem",
        ],
    ) {
        match crate::commands::work_assist::work_assist_start_no_state("printer").await {
            Ok(session) => {
                let spoken = session
                    .analysis
                    .as_deref()
                    .unwrap_or("Printer diagnostic complete.")
                    .chars()
                    .take(200)
                    .collect::<String>();
                let detail = session
                    .repair_skill_id
                    .as_ref()
                    .map(|_| " I have a repair ready — say 'yes' to approve it.".to_string())
                    .unwrap_or_default();
                return Some(skill_response(
                    format!("{spoken}{detail}"),
                    "work_assist:printer",
                    "🖨️",
                ));
            }
            Err(e) => {
                return Some(skill_response(
                    format!("Printer diagnostic failed — {e}"),
                    "work_assist:error",
                    "⚠️",
                ))
            }
        }
    }

    if matches_any(
        &lower,
        &[
            // formal
            "diagnose disk",
            "check my disk health",
            "disk health",
            "disk issues",
            "disk diagnostic",
            "hard drive health",
            "ssd health",
            "storage health",
            "is my disk okay",
            "check storage",
            // simplified / slang
            "disk slow",
            "my disk is slow",
            "hard drive slow",
            "is my disk ok",
            "disk making noise",
            "disk errors",
            "disk bad",
            "disk failing",
            "drive health",
            "is my drive ok",
            "ssd check",
            "disk check",
        ],
    ) {
        match crate::commands::work_assist::work_assist_start_no_state("disk").await {
            Ok(session) => {
                let spoken = session
                    .analysis
                    .as_deref()
                    .unwrap_or("Disk diagnostic complete.")
                    .chars()
                    .take(200)
                    .collect::<String>();
                return Some(skill_response(spoken, "work_assist:disk", "💾"));
            }
            Err(e) => {
                return Some(skill_response(
                    format!("Disk diagnostic failed — {e}"),
                    "work_assist:error",
                    "⚠️",
                ))
            }
        }
    }

    if matches_any(
        &lower,
        &[
            // formal
            "diagnose network",
            "network problems",
            "network issues",
            "connectivity issues",
            "connectivity problems",
            "no network",
            "network not working",
            "network diagnostic",
            "internet not working",
            "fix my network",
            "network broken",
            "internet problems",
            "check my connection",
            // simplified / slang
            "no wifi",
            "wifi out",
            "wifi down",
            "wifi broken",
            "wifi dead",
            "lost wifi",
            "lost connection",
            "dropped connection",
            "connection dropped",
            "can't get online",
            "cant get online",
            "can't connect",
            "cant connect",
            "no signal",
            "network help",
            "fix my wifi",
            "wifi fix",
            "wifi problem",
            "internet help",
            "internet fix",
            "connection problem",
            "i'm offline",
            "im offline",
        ],
    ) {
        match crate::commands::work_assist::work_assist_start_no_state("network").await {
            Ok(session) => {
                let spoken = session
                    .analysis
                    .as_deref()
                    .unwrap_or("Network diagnostic complete.")
                    .chars()
                    .take(200)
                    .collect::<String>();
                let detail = session
                    .repair_skill_id
                    .as_ref()
                    .map(|_| " I have a repair ready — say 'yes' to approve it.".to_string())
                    .unwrap_or_default();
                return Some(skill_response(
                    format!("{spoken}{detail}"),
                    "work_assist:network",
                    "🌐",
                ));
            }
            Err(e) => {
                return Some(skill_response(
                    format!("Network diagnostic failed — {e}"),
                    "work_assist:error",
                    "⚠️",
                ))
            }
        }
    }

    if matches_any(
        &lower,
        &[
            // formal
            "system health check",
            "check system services",
            "system health",
            "services health",
            "is everything running",
            "service issues",
            "services diagnostic",
            "windows health check",
            "check my system",
            "health check",
            "system diagnostic",
            // simplified / slang
            "slow computer",
            "computer slow",
            "pc slow",
            "laptop slow",
            "something's wrong",
            "somethings wrong",
            "something is wrong",
            "computer acting up",
            "pc acting up",
            "computer being weird",
            "what's wrong with my computer",
            "whats wrong with my computer",
            "fix my computer",
            "system check",
            "overall check",
            "run diagnostics",
            "everything ok",
            "is everything ok",
            "what's broken",
            "whats broken",
        ],
    ) {
        match crate::commands::work_assist::work_assist_start_no_state("services").await {
            Ok(session) => {
                let spoken = session
                    .analysis
                    .as_deref()
                    .unwrap_or("System health check complete.")
                    .chars()
                    .take(200)
                    .collect::<String>();
                return Some(skill_response(spoken, "work_assist:services", "⚙️"));
            }
            Err(e) => {
                return Some(skill_response(
                    format!("System health check failed — {e}"),
                    "work_assist:error",
                    "⚠️",
                ))
            }
        }
    }

    // ── D6: Document Generation — route to the VCC panel ────────────────────
    // Full generation needs a directory path which speech can't cleanly supply.
    // These intents return navigate_to "voice_control_center" so the user opens
    // the Document Generator panel, selects a folder, and hits Generate.

    if is_document_generation_query(&lower) || is_transcribe_to_document_query(&lower) {
        return Some(BeeResponse {
            response: "I can help with that in Doc Creator. For dictated text, open Doc Creator, \
                       use its microphone input to transcribe into the document chat, then export \
                       as Word (.docx), text, HTML, or print/PDF. For audio/video files, use the \
                       Video Editor transcription path first, then send the transcript into Doc Creator."
                .to_string(),
            source: "skill".to_string(),
            intent: Some("doc_gen:navigate".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("📝".to_string()),
            navigate_to: Some("doccreator".to_string()),
        });
    }

    // ── Doc / Schematic Creator navigation ───────────────────────────────────
    if contains_any(
        &lower,
        &[
            "open doc creator",
            "go to doc creator",
            "create a resume",
            "make a resume",
            "write my resume",
            "build my resume",
            "create a schematic",
            "make a schematic",
            "draw a network diagram",
            "network diagram",
            "rack diagram",
            "server rack diagram",
            "draw a rack",
            "org chart",
            "create an org chart",
            "floor plan schematic",
            "make a proposal",
            "write a proposal",
            "create a cover letter",
            "write a cover letter",
            "create an invoice",
            "make an invoice",
            "write an nda",
            "doc creator",
            "schematic creator",
            "document creator",
        ],
    ) {
        return Some(BeeResponse {
            response: "Opening Doc / Schematic Creator. Pick your document type and I'll help you build it through conversation.".to_string(),
            source: "skill".to_string(),
            intent: Some("doc_creator:navigate".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("📄".to_string()),
            navigate_to: Some("doccreator".to_string()),
        });
    }

    // ── DOC-12-2/3: DugBee document awareness + action triggers ─────────────
    // Document Q&A
    if contains_any(
        &lower,
        &[
            "how many pages",
            "what font am i using",
            "what font is the document using",
            "what tone is the document",
            "what document type",
            "show me my document",
            "what document am i working on",
        ],
    ) {
        return Some(skill_response(
            "I can see you're in the Doc Creator. For document questions, ask in the chat panel on the left — the AI there knows your current document's content, font, tone, and type.".to_string(),
            "doc_awareness", "📄"
        ));
    }
    // Document action triggers
    if contains_any(
        &lower,
        &[
            "export this as pdf",
            "export the document",
            "export as word",
            "export as docx",
            "run the polish pass",
            "polish the document",
            "polish this document",
            "add a page break",
            "insert a page break",
            "regenerate the document",
            "start the interview over",
            "switch to refinement mode",
            "switch to interview mode",
        ],
    ) {
        let action = if lower.contains("pdf") || lower.contains("export") {
            "export"
        } else if lower.contains("polish") {
            "polish"
        } else if lower.contains("page break") {
            "page_break"
        } else if lower.contains("regenerate") {
            "regenerate"
        } else {
            "doc_action"
        };
        return Some(BeeResponse {
            response: format!("Sending that to the Doc Creator. Click the relevant button in the document panel, or type the instruction directly in the document chat."),
            source: "skill".to_string(),
            intent: Some(format!("doc_creator:{action}")),
            confidence: 1.0,
            template_id: None,
            emoji: Some("📄".to_string()),
            navigate_to: Some("doccreator".to_string()),
        });
    }

    // ── D8: Assemble the Room — Meeting Facilitation ─────────────────────────
    if matches_any(
        &lower,
        &[
            // formal
            "assemble the room",
            "start a meeting",
            "open a meeting",
            "meeting with claude",
            "meeting with chatgpt",
            "start meeting",
            "facilitate a meeting",
            "bring in the agents",
            "multi-agent meeting",
            "open copilot and claude",
            "i need a meeting",
            // simplified / slang
            "meeting",
            "let's meet",
            "get the team",
            "get everyone together",
            "bring everyone in",
            "huddle",
            "let's huddle",
            "team meeting",
            "spin up a meeting",
            "get the agents",
            "agent meeting",
            "i want a meeting",
            "call a meeting",
        ],
    ) {
        return Some(BeeResponse {
            response: "I'll assemble the room! Open the Meeting Conductor panel — \
                       set your objective, choose the agents, and I'll activate \
                       Panel Mode with strict turn order. Say 'end meeting' when done \
                       and I'll generate a summary document."
                .to_string(),
            source: "skill".to_string(),
            intent: Some("meeting:navigate".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("🏛️".to_string()),
            navigate_to: None,
        });
    }

    if matches_any(
        &lower,
        &[
            "end meeting",
            "end the meeting",
            "close meeting",
            "meeting over",
            "meeting done",
            // simplified / slang
            "that's all",
            "thats all",
            "we're done",
            "were done",
            "wrap up",
            "wrap it up",
            "finish meeting",
            "close it up",
            "call it",
            "i'm done with the meeting",
            "im done with the meeting",
        ],
    ) {
        return Some(BeeResponse {
            response: "Got it — use the End Meeting button in the Meeting Conductor panel \
                       and I'll generate a summary document from the transcript."
                .to_string(),
            source: "skill".to_string(),
            intent: Some("meeting:end_hint".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("🏁".to_string()),
            navigate_to: None,
        });
    }

    // ── D10: Ambient Operational Intelligence ────────────────────────────────
    // Guard: never fire ambient when the user is clearly asking about news.
    // "what's new in the news?" contains "what's new" → would fire ambient without this.
    let is_news_query = matches_any(
        &lower,
        &["news", "headlines", "top stories", "latest stories"],
    );
    if !is_news_query
        && matches_any(
            &lower,
            &[
                // formal
                "catch me up",
                "where was i",
                "what's the situation",
                "whats the situation",
                "what's happening",
                "whats happening",
                "summarize my day",
                "what's going on",
                "whats going on",
                "brief me",
                "situation report",
                "what am i working on",
                "what have i been doing",
                "context summary",
                "ambient summary",
                "dugbee catch me up",
                "what did i miss",
                // simplified / slang
                "status",
                "quick status",
                "update me",
                "fill me in",
                "what's new",
                "whats new",
                "quick update",
                "what's up",
                "whats up",
                "sup",
                "anything going on",
                "what's the deal",
                "whats the deal",
                "give me a rundown",
                "rundown",
                "give me the rundown",
            ],
        )
    {
        let summary = crate::commands::ambient_context::get_situation_summary_no_state().await;
        return Some(BeeResponse {
            response: summary,
            source: "skill".to_string(),
            intent: Some("ambient:situation".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("🌐".to_string()),
            navigate_to: None,
        });
    }

    if matches_any(
        &lower,
        &[
            "enable ambient",
            "turn on ambient",
            "ambient on",
            "turn on situation awareness",
            "enable situation awareness",
        ],
    ) {
        let _ = crate::commands::ambient_context::get_situation_summary_no_state().await; // warm the pool
        return Some(BeeResponse {
            response: "Ambient intelligence is active — I'm watching your screen, meetings, \
                       diagnostics, and briefings. Say 'catch me up' any time for a situation summary."
                .to_string(),
            source: "skill".to_string(),
            intent: Some("ambient:enable".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("🌐".to_string()),
            navigate_to: None,
        });
    }

    // ── D9: Screen Awareness ──────────────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            // formal
            "what am i looking at",
            "what app is this",
            "what's on my screen",
            "whats on my screen",
            "screen context",
            "identify this app",
            "what is this application",
            "what window is open",
            "observe my screen",
            "what am i using",
            "help with this app",
            // simplified / slang
            "what is this",
            "what's this",
            "whats this",
            "this app",
            "what app",
            "help with this",
            "help me with this",
            "screen",
            "look at my screen",
            "what are you seeing",
            "what am i in",
            "what's open",
            "whats open",
        ],
    ) {
        let ctx = crate::commands::screen_observer::get_screen_context_quick();
        let resp = format!("You're in {}. {}", ctx.app_name, ctx.dugbee_tip,);
        return Some(BeeResponse {
            response: resp,
            source: "skill".to_string(),
            intent: Some("screen:context".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("🖥️".to_string()),
            navigate_to: None,
        });
    }

    if matches_any(
        &lower,
        &[
            "set observe mode suggest",
            "enable screen suggestions",
            "turn on screen tips",
        ],
    ) {
        let mode = crate::commands::screen_observer::screen_set_mode("suggest".to_string());
        let resp = match mode {
            Ok(m) => format!("Screen awareness set to '{m}' — I'll offer proactive tips when I recognize your workflow."),
            Err(e) => format!("Couldn't set mode: {e}"),
        };
        return Some(skill_response(resp, "screen:mode", "🔍"));
    }

    if matches_any(
        &lower,
        &[
            "set observe mode observe only",
            "disable screen suggestions",
            "screen observe only",
            "stop screen tips",
            "just watch my screen",
        ],
    ) {
        let mode = crate::commands::screen_observer::screen_set_mode("observe_only".to_string());
        let resp = match mode {
            Ok(m) => format!("Screen awareness set to '{m}' — I'll answer questions but won't offer unsolicited tips."),
            Err(e) => format!("Couldn't set mode: {e}"),
        };
        return Some(skill_response(resp, "screen:mode", "👁️"));
    }

    // ── D7: Social Campaign Automation ────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            // formal
            "post on linkedin",
            "make a linkedin post",
            "linkedin campaign",
            "post on twitter",
            "make a tweet",
            "twitter campaign",
            "post on reddit",
            "reddit campaign",
            "social media campaign",
            "start a campaign",
            "create a campaign",
            "automated posting",
            "schedule posts",
            "content campaign",
            // simplified / slang
            "linkedin",
            "tweet",
            "tweet something",
            "post on social",
            "social post",
            "post something online",
            "post something",
            "reddit post",
            "social media post",
            "post to linkedin",
            "post to twitter",
            "drop a post",
            "drop a tweet",
            "write a post",
            "make a post",
        ],
    ) {
        return Some(BeeResponse {
            response: "I can manage a governed social media campaign! Open the Campaign Manager \
                       in the DugBee panel — set your topic, platform, frequency, and trust level. \
                       I'll draft posts and send them to your review queue."
                .to_string(),
            source: "skill".to_string(),
            intent: Some("social_campaign:navigate".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("📣".to_string()),
            navigate_to: None,
        });
    }

    // ── Time / Date ───────────────────────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            // formal
            "what time",
            "what's the time",
            "whats the time",
            "current time",
            "tell me the time",
            "what is the time",
            // simplified / slang
            "time",
            "time?",
            "what time is it",
            "clock",
            "what's the clock",
            "whats the clock",
            "time check",
            "quick time",
        ],
    ) {
        let resp = dugbee_os::get_current_time();
        return Some(skill_response(resp, "time", "🕐"));
    }

    if matches_any(
        &lower,
        &[
            // formal
            "what day",
            "what's today",
            "whats today",
            "today's date",
            "todays date",
            "what is today",
            "what date is it",
            "current date",
            "what year is it",
            "what month is it",
            // simplified / slang
            "date",
            "today",
            "what's the date",
            "whats the date",
            "day",
            "what day is it",
            "what's today's date",
            "whats todays date",
            "date check",
            "what month",
            "what year",
        ],
    ) {
        let resp = if lower.contains("year") {
            dugbee_os::get_current_year()
        } else {
            dugbee_os::get_current_date()
        };
        return Some(skill_response(resp, "date", "📅"));
    }

    // ── Global voice commands (always highest priority) ───────────────────────
    // These work in any mode: "stop", "pause", "next", "clear panel"
    if matches_any(
        &lower,
        &[
            "stop listening",
            "stop talking",
            "be quiet",
            "pause dugbee",
            "dugbee stop",
            // simplified / slang
            "stop",
            "quiet",
            "shush",
            "hush",
            "enough",
            "shut up",
            "ok stop",
            "okay stop",
            "enough dugbee",
            "that's enough",
            "thats enough",
            "never mind",
            "nevermind",
            "forget it",
            "cancel",
        ],
    ) {
        crate::commands::voice_conductor::vc_stop_all();
        return Some(skill_response(
            "Stopping.".to_string(),
            "voice_control",
            "⏹️",
        ));
    }

    // ── Agent routing — "ask Claude X", "let me talk to ChatGPT", etc. ────────
    // Supports: claude, chatgpt, openai, gpt, local, ollama, any model name
    let agent_trigger = extract_agent_route(&lower);
    if let Some((agent_id, question)) = agent_trigger {
        // "let me talk to Claude" / "switch to Claude" — no question, just set agent
        if question.is_empty() || matches_any(question, &["please", "now", "mode", "ok", "okay"]) {
            crate::commands::voice_conductor::vc_set_active_agent(Some(agent_id.clone()));
            let label = agent_display_name(&agent_id);
            let msg = format!(
                "Switching to {label}. I'll route your next message there and speak the response. \
                 Say 'back to DugBee' anytime to return to me directly."
            );
            return Some(skill_response(msg, "agent_route", "🔄"));
        }
        // "ask Claude [question]" — route immediately
        crate::commands::voice_conductor::vc_set_active_agent(Some(agent_id.clone()));
        let label = agent_display_name(&agent_id);
        match crate::commands::voice_conductor::query_agent_internal(&agent_id, question).await {
            Ok(resp) => {
                let msg = format!("{label} says: {resp}");
                return Some(skill_response(msg, "agent_response", "💬"));
            }
            Err(e) => {
                let msg = format!("I couldn't reach {label} — {e}");
                return Some(skill_response(msg, "agent_route", "⚠️"));
            }
        }
    }

    // "back to DugBee" / "return to DugBee" — clear active agent
    if matches_any(
        &lower,
        &[
            "back to dugbee",
            "return to dugbee",
            "just dugbee",
            "dugbee mode",
            "exit agent mode",
            "clear agent",
        ],
    ) {
        crate::commands::voice_conductor::vc_set_active_agent(None);
        return Some(skill_response(
            "Back to DugBee mode. I'm your direct assistant again.".to_string(),
            "agent_route",
            "🐝",
        ));
    }

    // "panel with Claude and ChatGPT" — activate panel mode
    if matches_any(
        &lower,
        &["panel with", "open panel", "start panel", "panel mode"],
    ) {
        let (a, b) = extract_panel_agents(&lower);
        crate::commands::voice_conductor::vc_set_panel_agents(a.clone(), b.clone());
        let la = agent_display_name(&a);
        let lb = agent_display_name(&b);
        let msg = format!(
            "Panel mode activated with {la} and {lb}. Ask your question and I'll route it to \
             both, then present each response in turn. Say 'end panel' to close."
        );
        return Some(skill_response(msg, "panel_mode", "🎙️"));
    }

    if matches_any(
        &lower,
        &["end panel", "close panel", "exit panel", "stop panel"],
    ) {
        crate::commands::voice_conductor::vc_clear_panel();
        return Some(skill_response(
            "Panel closed. Back to standard DugBee mode.".to_string(),
            "panel_mode",
            "🐝",
        ));
    }

    // ── Creator identity (10-C-1) ─────────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            "who made this",
            "who made this app",
            "who built this",
            "who built more ai",
            "who created this",
            "who created more ai",
            "who made more ai",
            "who is doug trier",
            "who is doug",
            "about the creator",
            "about doug",
            "tell me about the creator",
            "who developed this",
            "who developed more ai",
            "who wrote this app",
            "about trier os",
            "who owns this app",
        ],
    ) {
        return Some(skill_response(
            "More AI was built by Doug Trier of Trier OS. Doug's mission is to build the most \
             capable local-first AI platform for individuals and small teams. The app is \
             free and open-source — support development via the Buy Me a Coffee button in the \
             header, or GitHub Sponsors. Doug's philosophy: we do everything together — \
             human and AI as one organism."
                .to_string(),
            "creator_info",
            "🐝",
        ));
    }

    // ── Manual navigation (10-C-1) ────────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            "open the manual",
            "show me the manual",
            "open manual",
            "show manual",
            "take me to manual",
            "go to manual",
            "manual tab",
            "user guide",
            "show help",
            "open help",
            "help guide",
            "app manual",
            "documentation",
            "take me to the manual",
            "open the help",
            "show the manual",
        ],
    ) {
        return Some(BeeResponse {
            response: "Opening the Manual — everything you need to know about this app is there."
                .to_string(),
            source: "template".to_string(),
            intent: Some("navigate_manual".to_string()),
            confidence: 1.0,
            template_id: Some("nav_manual".to_string()),
            emoji: Some("📖".to_string()),
            navigate_to: Some("manual".to_string()),
        });
    }

    // ── How-do-I queries → navigate to Manual (10-C-1) ───────────────────────
    if lower.starts_with("how do i ")
        || lower.starts_with("how to ")
        || lower.starts_with("how can i ")
    {
        return Some(BeeResponse {
            response: format!(
                "Good question! Let me send you to the Manual — search for '{}' there and \
                 you'll find step-by-step instructions.",
                user_text.trim()
            ),
            source: "template".to_string(),
            intent: Some("navigate_manual".to_string()),
            confidence: 0.85,
            template_id: Some("nav_manual_howto".to_string()),
            emoji: Some("📖".to_string()),
            navigate_to: Some("manual".to_string()),
        });
    }

    // ── Location detection ────────────────────────────────────────────────────
    if is_location_or_postal_query(&lower) {
        let wants_postal_code = is_postal_code_query(&lower);
        let msg = if wants_postal_code {
            "I do not have your ZIP or postal code saved in More AI. Add it in Settings > My Profile, or ask with a place name like 'weather in 61614'.".to_string()
        } else {
            "I do not infer your location from the network. Add your city, state, and ZIP in Settings > My Profile, or ask with a specific place.".to_string()
        };
        return Some(skill_response(msg, "location", "📍"));
    }

    // ── App launcher ─────────────────────────────────────────────────────────
    if is_local_model_recommendation_query(&lower) {
        return Some(BeeResponse {
            response: "For the exact best local model, use Local Easy Swarm: it reads your latest \
                       hardware scan and installed Ollama/BitNet models, then picks what fits your \
                       GPU VRAM and system RAM. Quick rule of thumb: 6-8 GB VRAM usually means a \
                       7B/8B quantized model, 12-16 GB can usually handle 13B-class models, and \
                       24 GB opens the door to larger 30B-class models. Run Hardware Scan first if \
                       the recommendation panel has no profile yet."
                .to_string(),
            source: "model_advisor".to_string(),
            intent: Some("local_model_recommendation".to_string()),
            confidence: 0.9,
            template_id: Some("local_model_advisor".to_string()),
            emoji: Some("AI".to_string()),
            navigate_to: Some("chat".to_string()),
        });
    }

    if let Some(app_name) = extract_app_launch_target(&lower) {
        // Exclude More AI-internal nav phrases handled by templates
        let skip = [
            "more ai",
            "dugbee",
            "settings panel",
            "manual",
            "workspace",
            "colosseum",
            "bee",
            "chat",
            "local server",
            "voice studio",
            "music studio",
            "build",
            "create",
            "collaborate",
            "platform",
        ];
        if !skip.iter().any(|s| app_name.contains(s)) {
            match dugbee_os::open_application(app_name) {
                Ok(msg) => return Some(skill_response(msg, "os_action", "🚀")),
                Err(err) => return Some(skill_response(err, "os_action", "⚠️")),
            }
        }
    }

    // ── Weather ───────────────────────────────────────────────────────────────
    // Handles many forms:
    //   Explicit location: "weather in Dallas" / "temp in 61554" / "is it raining in Tokyo"
    //   Bare location:     "weather dallas" / "weather 61554" / "temp chicago il"
    //   No location:       "weather" / "temp" / "is it hot" / "will it rain" / slang
    let weather_location: Option<String> = if let Some(loc) = extract_after(
        &lower,
        &[
            // --- with location keyword ---
            "weather in ",
            "weather for ",
            "weather near ",
            "weather at ",
            "temperature in ",
            "temperature for ",
            "how hot is it in ",
            "how cold is it in ",
            "how warm is it in ",
            "is it raining in ",
            "is it snowing in ",
            "is it sunny in ",
            "is it windy in ",
            "is it cold in ",
            "is it hot in ",
            "is it warm in ",
            "what's the weather in ",
            "whats the weather in ",
            "what is the weather in ",
            "what's the weather like in ",
            "what is the weather like in ",
            "what's it like in ",
            "whats it like in ",
            "what is it like in ",
            "how's the weather in ",
            "how is the weather in ",
            "forecast for ",
            "forecast in ",
            "check weather in ",
            "check weather for ",
            "temp in ",
            "temp for ",
            "temp at ",
        ],
    ) {
        let loc = loc.trim().to_string();
        if loc.is_empty() {
            None
        } else {
            Some(loc)
        }
    } else if lower.starts_with("weather ") {
        // "weather dallas" / "weather 61554" / "weather chicago il" / "weather 90210"
        let loc = lower["weather ".len()..].trim().to_string();
        if loc.is_empty() {
            Some(String::new())
        } else {
            Some(loc)
        }
    } else if lower.starts_with("temperature ") || lower.starts_with("temp ") {
        // "temp dallas" / "temperature chicago"
        let loc = lower.splitn(2, ' ').nth(1).unwrap_or("").trim().to_string();
        if loc.is_empty() {
            Some(String::new())
        } else {
            Some(loc)
        }
    } else if lower.starts_with("forecast ") {
        // "forecast chicago" / "forecast 61554"
        let loc = lower["forecast ".len()..].trim().to_string();
        if loc.is_empty() {
            Some(String::new())
        } else {
            Some(loc)
        }
    } else if matches_any(
        &lower,
        &[
            // --- no location — use saved profile / explicit-location guidance ---
            // plain single words
            "weather",
            "forecast",
            "temperature",
            "temp",
            // natural phrases
            "weather today",
            "weather now",
            "weather outside",
            "weather report",
            "weather check",
            "weather forecast",
            "current weather",
            "what's the weather",
            "whats the weather",
            "what is the weather",
            "how's the weather",
            "how is the weather",
            "check the weather",
            "give me the weather",
            "tell me the weather",
            "pull up the weather",
            "show me the weather",
            // temperature variants
            "what's the temperature",
            "whats the temperature",
            "what is the temperature",
            "what's the temp",
            "whats the temp",
            "what is the temp",
            "what temp is it",
            "temp today",
            "temp outside",
            "temp check",
            // warmth / hot / cold
            "how warm is it",
            "how hot is it",
            "how cold is it",
            "is it hot",
            "is it cold",
            "is it warm",
            "is it chilly",
            "is it freezing",
            // precipitation
            "is it raining",
            "is it snowing",
            "will it rain",
            "will it snow",
            "is it going to rain",
            "is it going to snow",
            "is it wet outside",
            // sun / clouds / wind
            "is it sunny",
            "is it cloudy",
            "is it windy",
            "is it foggy",
            "is it humid",
            // slang / casual
            "what's it like outside",
            "whats it like outside",
            "what is it like outside",
            "what's it like out",
            "whats it like out",
            "what is it like out",
            "how's it outside",
            "hows it outside",
            "how is it outside",
            "how's it out",
            "hows it out",
            "how is it out",
            "outside conditions",
            "conditions outside",
            "how bad is it outside",
            "should i bring an umbrella",
            "do i need a jacket",
            "what should i wear today",
            "is it nice out",
            "is it nasty out",
        ],
    ) {
        Some(String::new())
    } else {
        None
    };

    if let Some(loc) = weather_location {
        if loc.is_empty() {
            if let Some(query) =
                saved_location_profile(app).and_then(|profile| location_profile_query(&profile))
            {
                match dugbee_skills::get_weather(&query).await {
                    Ok(msg) => {
                        return Some(skill_response(
                            format!("Fetching weather from wttr.in. {msg}"),
                            "weather",
                            "weather",
                        ))
                    }
                    Err(err) => {
                        return Some(skill_response(
                            format!(
                                "I couldn't get the weather right now - {}",
                                weather_network_error("wttr.in", &err)
                            ),
                            "weather",
                            "weather",
                        ))
                    }
                }
            }
        }
        let query = if loc.is_empty() {
            return Some(skill_response(
                "I need a location before I can check weather. Add city, state, and ZIP in Settings > My Profile, or ask with a place name like 'weather in Peoria Illinois'.".to_string(),
                "weather",
                "🌤️",
            ));
        } else {
            loc.clone()
        };
        match dugbee_skills::get_weather(&query).await {
            Ok(msg) => return Some(skill_response(msg, "weather", "🌤️")),
            Err(err) => {
                return Some(skill_response(
                    format!("I couldn't get the weather right now — {err}"),
                    "weather",
                    "🌤️",
                ))
            }
        }
    }

    // ── 13-A-1: Weather Forecast ──────────────────────────────────────────────
    // "tomorrow's weather", "5 day forecast", "forecast for this week", "will it rain"
    let forecast_days: Option<u8> = if contains_any(
        &lower,
        &[
            "5 day forecast",
            "5-day forecast",
            "week forecast",
            "forecast for the week",
            "forecast this week",
            "weather for the week",
        ],
    ) {
        Some(3)
    } else if contains_any(
        &lower,
        &[
            "forecast",
            "tomorrow's weather",
            "tomorrows weather",
            "what's the weather tomorrow",
            "whats the weather tomorrow",
            "weather tomorrow",
            "will it rain tomorrow",
            "will it snow tomorrow",
            "will it rain",
            "is it going to rain",
            "is it going to snow",
            "weather this week",
            "next few days",
        ],
    ) {
        Some(2)
    } else {
        None
    };

    if let Some(days) = forecast_days {
        let loc = extract_after(
            &lower,
            &[
                "forecast for ",
                "forecast in ",
                "weather forecast for ",
                "weather in ",
            ],
        )
        .unwrap_or_default();
        if loc.is_empty() {
            if let Some(query) =
                saved_location_profile(app).and_then(|profile| location_profile_query(&profile))
            {
                match dugbee_skills::get_weather_forecast(&query, days).await {
                    Ok(msg) => {
                        return Some(skill_response(
                            format!("Fetching forecast from wttr.in. {msg}"),
                            "forecast",
                            "forecast",
                        ))
                    }
                    Err(err) => {
                        return Some(skill_response(
                            format!(
                                "Couldn't get forecast - {}",
                                weather_network_error("wttr.in", &err)
                            ),
                            "forecast",
                            "forecast",
                        ))
                    }
                }
            }
        }
        let query = if loc.is_empty() {
            return Some(skill_response(
                "I need a location before I can check the forecast. Add city, state, and ZIP in Settings > My Profile, or ask with a place name like 'forecast for Chicago'.".to_string(),
                "forecast",
                "📅",
            ));
        } else {
            loc.to_string()
        };
        match dugbee_skills::get_weather_forecast(&query, days).await {
            Ok(msg) => return Some(skill_response(msg, "forecast", "📅")),
            Err(err) => {
                return Some(skill_response(
                    format!("Couldn't get forecast — {err}"),
                    "forecast",
                    "📅",
                ))
            }
        }
    }

    // ── 13-A-2: Yesterday's weather ───────────────────────────────────────────
    if contains_any(
        &lower,
        &[
            "yesterday's weather",
            "yesterdays weather",
            "what was the weather yesterday",
            "weather yesterday",
            "was it cold yesterday",
            "was it hot yesterday",
            "what was the temp yesterday",
            "what was the temperature yesterday",
        ],
    ) {
        let loc = extract_after(&lower, &["weather in ", "weather for ", "weather near "])
            .unwrap_or_default();
        if loc.is_empty() {
            if let Some(query) =
                saved_location_profile(app).and_then(|profile| location_profile_query(&profile))
            {
                match dugbee_skills::get_weather_yesterday(&query).await {
                    Ok(msg) => {
                        return Some(skill_response(
                            format!("Fetching historical weather from wttr.in. {msg}"),
                            "weather",
                            "weather",
                        ))
                    }
                    Err(err) => {
                        return Some(skill_response(
                            format!(
                                "Couldn't get historical weather - {}",
                                weather_network_error("wttr.in", &err)
                            ),
                            "weather",
                            "weather",
                        ))
                    }
                }
            }
        }
        let query = if loc.is_empty() {
            return Some(skill_response(
                "I need a location before I can check historical weather. Add city, state, and ZIP in Settings > My Profile, or ask with a place name.".to_string(),
                "weather",
                "🌤️",
            ));
        } else {
            loc.to_string()
        };
        match dugbee_skills::get_weather_yesterday(&query).await {
            Ok(msg) => return Some(skill_response(msg, "weather", "🌤️")),
            Err(err) => {
                return Some(skill_response(
                    format!("Couldn't get historical weather — {err}"),
                    "weather",
                    "🌤️",
                ))
            }
        }
    }

    // ── 13-A-3: NOAA weather alerts ───────────────────────────────────────────
    if contains_any(
        &lower,
        &[
            "weather alert",
            "weather alerts",
            "weather warning",
            "weather warnings",
            "any weather alerts",
            "any storm warnings",
            "tornado warning",
            "severe weather",
            "emergency weather",
            "is there a weather alert",
            "storm warning",
            "flood warning",
            "hurricane warning",
            "blizzard warning",
        ],
    ) {
        let explicit_place = extract_after(
            &lower,
            &[
                "weather alerts in ",
                "weather alert in ",
                "weather alerts for ",
                "weather alert for ",
                "weather warning in ",
                "weather warning for ",
                "storm warning in ",
                "storm warning for ",
            ],
        );
        if let Some(input) = explicit_place
            .filter(|place| !place.trim().is_empty())
            .map(|place| weather_alerts_from_place(&lower, place))
            .or_else(|| {
                saved_location_profile(app)
                    .map(|profile| weather_alerts_from_profile(&lower, &profile))
            })
        {
            match crate::commands::live_context::lookup_weather_alerts_live_context(input).await {
                Ok(result) => {
                    return Some(skill_response(
                        weather_alerts_summary(result),
                        "alerts",
                        "alerts",
                    ))
                }
                Err(err) => {
                    return Some(skill_response(
                        weather_network_error("National Weather Service", &err),
                        "alerts",
                        "alerts",
                    ))
                }
            }
        }
    }

    // Route through live_context so manual/background DugBee alerts share one
    // provider, timeout, geocoder, and response shape.
    if contains_any(
        &lower,
        &[
            "weather alert",
            "weather alerts",
            "weather warning",
            "weather warnings",
            "any weather alerts",
            "any storm warnings",
            "tornado warning",
            "severe weather",
            "emergency weather",
            "is there a weather alert",
            "storm warning",
            "flood warning",
            "hurricane warning",
            "blizzard warning",
        ],
    ) {
        return Some(skill_response(
            "I need a saved location before I can check local weather alerts. Add city, state, or ZIP in Settings > My Profile, or ask with a specific place.".into(),
            "alerts", "⚠️"
        ));
    }

    // ── 13-B-5/6: Alarm clock intents ────────────────────────────────────────
    // Set: "wake me at 7:30", "set an alarm for 6 AM", "remind me in 2 hours"
    let alarm_time_str: Option<String> = if let Some(t) = extract_after(
        &lower,
        &[
            "wake me at ",
            "wake me up at ",
            "alarm at ",
            "alarm for ",
            "set an alarm for ",
            "set alarm for ",
            "set alarm at ",
            "remind me at ",
            "alarm in ",
        ],
    ) {
        Some(t.to_string())
    } else if let Some(t) = extract_after(&lower, &["remind me in "]) {
        Some(format!("in {t}"))
    } else if let Some(t) = extract_after(&lower, &["in "]) {
        // "set an alarm in 2 hours" — only if "alarm" also in the phrase
        if lower.contains("alarm") {
            Some(format!("in {t}"))
        } else {
            None
        }
    } else {
        None
    };

    if let Some(time_str) = alarm_time_str {
        let response = dugbee_skills::set_alarm(&time_str).unwrap_or_else(|e| e);
        return Some(skill_response(response, "alarm", "⏰"));
    }

    // Cancel: "cancel alarm", "cancel my alarm", "stop alarm"
    if contains_any(
        &lower,
        &[
            "cancel alarm",
            "cancel my alarm",
            "cancel all alarms",
            "stop alarm",
            "stop the alarm",
            "delete alarm",
            "remove alarm",
            "turn off alarm",
            "dismiss alarm",
        ],
    ) {
        return Some(skill_response(
            dugbee_skills::cancel_alarms(),
            "alarm",
            "⏰",
        ));
    }

    // ── Distance ─────────────────────────────────────────────────────────────
    // "how far is London from New York" / "distance from Austin to Dallas"
    if let Some(place) = extract_after(&lower, &["how far is ", "distance to ", "how far to "]) {
        if !place.contains(" from ") {
            if let Some(origin) =
                saved_location_profile(app).and_then(|profile| location_profile_query(&profile))
            {
                match dugbee_skills::get_distance(&origin, place).await {
                    Ok(msg) => {
                        return Some(skill_response(
                            format!("Looking up distance with OpenStreetMap. {msg}"),
                            "distance",
                            "distance",
                        ))
                    }
                    Err(err) => {
                        return Some(skill_response(
                            format!(
                                "I couldn't calculate that distance - {}",
                                weather_network_error("OpenStreetMap", &err)
                            ),
                            "distance",
                            "distance",
                        ))
                    }
                }
            }
        }
    }
    let dist_pair = extract_distance_pair(&lower);
    if let Some((from, to)) = dist_pair {
        match dugbee_skills::get_distance(&from, &to).await {
            Ok(msg) => return Some(skill_response(msg, "distance", "📍")),
            Err(err) => {
                return Some(skill_response(
                    format!("I couldn't calculate that distance — {err}"),
                    "distance",
                    "📍",
                ))
            }
        }
    }

    // Single-place distance ("how far is Florida") — resolve user's city as origin
    if let Some(place) = extract_after(&lower, &["how far is ", "distance to ", "how far to "]) {
        return Some(skill_response(
            format!("I need an origin before I can measure the distance to {place}. Try asking 'how far is {place} from [your city]' instead."),
            "distance", "📍"
        ));
    }

    // ── Spelling ─────────────────────────────────────────────────────────────
    if let Some(word) = extract_after(
        &lower,
        &[
            "how do i spell ",
            "how do you spell ",
            "how to spell ",
            "spell ",
            "spelling of ",
            "spelling for ",
        ],
    ) {
        // Take only the first word (user may say "spell necessary please")
        let first_word = word.split_whitespace().next().unwrap_or(word);
        let resp = dugbee_skills::spell_word(first_word);
        return Some(skill_response(resp, "spelling", "🔤"));
    }

    // ── News ─────────────────────────────────────────────────────────────────
    // Checked AFTER ambient guard above — "news"/"headlines" skip ambient entirely.
    if matches_any(
        &lower,
        &[
            // formal
            "news",
            "headlines",
            "top stories",
            "latest stories",
            "latest news",
            "what's in the news",
            "whats in the news",
            "what is in the news",
            "what was in the news",
            "what's new in the news",
            "whats new in the news",
            "what's the news",
            "whats the news",
            "what is the news",
            "what are the headlines",
            "what are the top stories",
            // category shortcuts
            "tech news",
            "technology news",
            "world news",
            "sports news",
            "science news",
            "health news",
            "us news",
            "american news",
            // simplified / slang
            "give me the news",
            "tell me the news",
            "show me the news",
            "news today",
            "today's news",
            "todays news",
            "news check",
            "what's new in the world",
            "whats new in the world",
            "morning news",
            "daily news",
            "current events",
            "top news",
            "pull up the news",
            "any news",
            "news update",
            "anything in the news",
            "anything new in the news",
            "read me the news",
            "read the news",
            "brief me on the news",
        ],
    ) {
        let category = if lower.contains("tech") || lower.contains("technolog") {
            "tech"
        } else if lower.contains("world") || lower.contains("international") {
            "world"
        } else if lower.contains("sport") {
            "sports"
        } else if lower.contains("science") || lower.contains("health") {
            "science"
        } else if lower.contains("us ")
            || lower.contains("america")
            || lower.contains("united states")
        {
            "us"
        } else {
            "top"
        };
        match dugbee_skills::get_news(category).await {
            Ok(msg) => return Some(skill_response(msg, "news", "📰")),
            Err(err) => {
                return Some(skill_response(
                    format!("I couldn't fetch the news right now — {err}"),
                    "news",
                    "📰",
                ))
            }
        }
    }

    // ── Math ─────────────────────────────────────────────────────────────────
    if matches_any(
        &lower,
        &[
            "what is ",
            "calculate ",
            "compute ",
            "how much is ",
            "what's ",
            "whats ",
        ],
    ) && lower.chars().any(|c| c.is_ascii_digit())
    {
        // Strip the prefix and try to eval
        let expr = strip_any(
            &lower,
            &[
                "what is ",
                "calculate ",
                "compute ",
                "how much is ",
                "what's ",
                "whats ",
            ],
        );
        if let Some(result) = dugbee_skills::evaluate_math(expr) {
            return Some(skill_response(result, "math", "🧮"));
        }
    }

    // ── COE-4-4: "What did we talk about?" — session history recall ──────────
    if matches_any(
        &lower,
        &[
            // formal
            "what did we talk about",
            "what have we talked about",
            "catch me up on our conversation",
            "what was that you said earlier",
            "what did you say earlier",
            "remind me what we discussed",
            "what were we talking about",
            "conversation history",
            "our conversation",
            "what did we cover",
            "recap our conversation",
            "what have we covered",
            // simplified / slang
            "what did we say",
            "earlier conversation",
            "what was said",
            "recap",
            "conversation recap",
            "our chat",
            "what was our chat about",
            "previous conversation",
            "earlier chat",
            "what did we chat about",
        ],
    ) {
        if let Some(session_id) = crate::commands::coe_context::get_coe_session_id() {
            let turns = crate::commands::coe_session::get_recent_turns(&session_id, 5).await;
            if turns.is_empty() {
                return Some(skill_response(
                    "We haven't talked about anything yet in this COE session — ask me something!"
                        .to_string(),
                    "coe_session:empty",
                    "🐝",
                ));
            }
            let mut lines = vec!["Here's what we've covered in this session:".to_string()];
            for turn in &turns {
                let speaker = if turn.role == "user" { "You" } else { "Me" };
                let snippet: String = turn.content.chars().take(120).collect();
                let ellipsis = if turn.content.chars().count() > 120 {
                    "…"
                } else {
                    ""
                };
                lines.push(format!("{speaker}: {snippet}{ellipsis}"));
            }
            return Some(skill_response(lines.join(" | "), "coe_session:recap", "💬"));
        } else {
            return Some(skill_response(
                "COE isn't active right now — turn it on with the COE button in the header, \
                 and I'll remember our conversation across all tabs."
                    .to_string(),
                "coe_session:inactive",
                "🐝",
            ));
        }
    }

    None
}

// ---------------------------------------------------------------------------
// Skill dispatch helpers
// ---------------------------------------------------------------------------

fn skill_response(response: String, intent: &str, emoji: &str) -> BeeResponse {
    BeeResponse {
        response,
        source: "skill".to_string(),
        intent: Some(intent.to_string()),
        confidence: 1.0,
        template_id: None,
        emoji: Some(emoji.to_string()),
        navigate_to: None,
    }
}

fn saved_location_profile(
    app: Option<&tauri::AppHandle>,
) -> Option<crate::commands::location_profile::LocationProfile> {
    let app = app?;
    crate::commands::location_profile::get_location_profile(app.clone())
        .ok()
        .flatten()
        .filter(location_profile_has_place)
}

fn location_profile_has_place(
    profile: &crate::commands::location_profile::LocationProfile,
) -> bool {
    !profile.home_zip.trim().is_empty()
        || !profile.city.trim().is_empty()
        || !profile.state.trim().is_empty()
        || !profile.country.trim().is_empty()
}

fn join_location_parts(parts: &[&str]) -> String {
    parts
        .iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
}

fn location_profile_query(
    profile: &crate::commands::location_profile::LocationProfile,
) -> Option<String> {
    let zip_query = join_location_parts(&[
        profile.home_zip.as_str(),
        profile.city.as_str(),
        profile.state.as_str(),
        profile.country.as_str(),
    ]);
    if !zip_query.is_empty() {
        return Some(zip_query);
    }

    let city_query = join_location_parts(&[
        profile.city.as_str(),
        profile.state.as_str(),
        profile.country.as_str(),
    ]);
    (!city_query.is_empty()).then_some(city_query)
}

fn weather_network_error(provider: &str, err: &str) -> String {
    let lower = err.to_lowercase();
    let guidance = if lower.contains("os error 10013") || lower.contains("access permissions") {
        "Windows, firewall, antivirus, or EDR blocked the request. Allow More AI for that provider and try again."
    } else if lower.contains("timed out") || lower.contains("deadline") || lower.contains("elapsed")
    {
        "The provider did not reply before the timeout. Check network, VPN, proxy, or firewall rules."
    } else if lower.contains("dns")
        || lower.contains("resolve")
        || lower.contains("name or service not known")
    {
        "DNS could not resolve the provider. Check DNS, VPN, proxy, or enterprise filtering."
    } else if lower.contains("certificate") || lower.contains("tls") || lower.contains("ssl") {
        "TLS or certificate validation failed. Check enterprise TLS inspection or certificate trust."
    } else {
        "Local DugBee skills still work while this network path is repaired."
    };
    format!("{provider} request failed: {err}. {guidance}")
}

fn weather_lookup_from_profile(
    tool: &str,
    query_text: &str,
    forecast_days: u8,
    profile: &crate::commands::location_profile::LocationProfile,
) -> crate::commands::live_context::WeatherLookupInput {
    let label = location_profile_query(profile);
    let use_precise =
        profile.allow_precise_storage && profile.latitude.is_some() && profile.longitude.is_some();
    crate::commands::live_context::WeatherLookupInput {
        tool: tool.to_string(),
        query_text: query_text.to_string(),
        day_offset: 0,
        forecast_days,
        location_label: label.clone(),
        location_confidence: Some(
            if use_precise {
                "saved_precise"
            } else {
                "saved_profile"
            }
            .to_string(),
        ),
        city: Some(profile.city.clone()).filter(|value| !value.trim().is_empty()),
        state: Some(profile.state.clone()).filter(|value| !value.trim().is_empty()),
        country: Some(profile.country.clone()).filter(|value| !value.trim().is_empty()),
        zip: Some(profile.home_zip.clone()).filter(|value| !value.trim().is_empty()),
        timezone: Some(profile.timezone.clone()).filter(|value| !value.trim().is_empty()),
        lat: use_precise.then_some(profile.latitude).flatten(),
        lon: use_precise.then_some(profile.longitude).flatten(),
    }
}

fn weather_alerts_from_profile(
    query_text: &str,
    profile: &crate::commands::location_profile::LocationProfile,
) -> crate::commands::live_context::WeatherAlertsLookupInput {
    let base = weather_lookup_from_profile("weather.alerts", query_text, 1, profile);
    crate::commands::live_context::WeatherAlertsLookupInput {
        tool: "weather.alerts".to_string(),
        query_text: base.query_text,
        location_label: base.location_label,
        location_confidence: base.location_confidence,
        city: base.city,
        state: base.state,
        country: base.country,
        zip: base.zip,
        timezone: base.timezone,
        lat: base.lat,
        lon: base.lon,
    }
}

fn weather_alerts_from_place(
    query_text: &str,
    place: &str,
) -> crate::commands::live_context::WeatherAlertsLookupInput {
    crate::commands::live_context::WeatherAlertsLookupInput {
        tool: "weather.alerts".to_string(),
        query_text: query_text.to_string(),
        location_label: Some(place.trim().to_string()).filter(|value| !value.is_empty()),
        location_confidence: Some("prompt_location".to_string()),
        city: Some(place.trim().to_string()).filter(|value| !value.is_empty()),
        state: None,
        country: None,
        zip: None,
        timezone: None,
        lat: None,
        lon: None,
    }
}

fn weather_alerts_summary(
    result: crate::commands::live_context::WeatherAlertsToolResult,
) -> String {
    let prefix = "Checking weather alerts with the National Weather Service.";
    if let Some(error) = result.error {
        return format!(
            "{prefix} I couldn't check alerts for {} - {}",
            result.location_label,
            weather_network_error("National Weather Service", &error)
        );
    }
    if result.alerts.is_empty() {
        return format!(
            "{prefix} No active weather alerts for {}.",
            result.location_label
        );
    }
    let count = result.alerts.len();
    let headlines = result
        .alerts
        .iter()
        .take(3)
        .map(|alert| {
            if alert.severity.trim().is_empty() {
                alert.headline.clone()
            } else {
                format!("{} - {}", alert.severity, alert.headline)
            }
        })
        .collect::<Vec<_>>()
        .join(" | ");
    format!(
        "{prefix} {count} active alert{} for {}: {headlines}",
        if count == 1 { "" } else { "s" },
        result.location_label
    )
}

/// Build a BeeResponse that signals the frontend to invoke a shell skill.
/// The template_id carries the skill_id so the frontend can call `shell_skill_invoke`.
/// For tier-1 skills the response text is "SHELL_SKILL:id" which bee_get_response
/// converts to an actual execution result. For tier-2 the skill registry returns
/// APPROVAL_REQUIRED and bee_get_response converts that to a spoken approval prompt.
fn shell_skill_intent(skill_id: &str, category: &str) -> BeeResponse {
    BeeResponse {
        response: format!("SHELL_SKILL:{skill_id}"),
        source: "shell_skill".to_string(),
        intent: Some(format!("shell_skill:{category}")),
        confidence: 1.0,
        template_id: Some(skill_id.to_string()),
        emoji: Some("🛠️".to_string()),
        navigate_to: None,
    }
}

fn is_ip_configuration_query(input: &str) -> bool {
    if is_location_or_postal_query(input) {
        return false;
    }

    matches_any_bounded(
        input,
        &[
            // formal
            "check my network",
            "show my ip",
            "show ip address",
            "what is my ip",
            "what's my ip",
            "whats my ip",
            "my ip address",
            "network config",
            "network configuration",
            "ipconfig",
            "show network",
            // simplified / slang
            "my ip",
            "ip address",
            "what ip",
            "network info",
            "network status",
            "show me my ip",
            "what's my ip address",
            "get my ip",
        ],
    ) || has_ascii_token(input, "ip")
}

fn is_location_or_postal_query(input: &str) -> bool {
    matches_any(
        input,
        &[
            // formal
            "my location",
            "where am i",
            "where are we",
            "what city am i in",
            "what city is this",
            "what city are we in",
            "detect my location",
            "what's my location",
            "whats my location",
            "where is my computer",
            "where is this computer",
            "where do i live",
            "where i live",
            "where do we live",
            "what zipcode",
            "what zip code",
            "which zip code",
            "what postal code",
            "which postal code",
            // simplified / slang
            "location",
            "where am i at",
            "current location",
            "my city",
            "what state am i in",
            "what country am i in",
            "where are we at",
            "geolocate me",
            "find my location",
            "home location",
            "my address",
            "my zip",
            "my zipcode",
            "home zip",
            "home zipcode",
            "zip code",
            "zipcode",
            "postal code",
            "postalcode",
        ],
    )
}

fn is_postal_code_query(input: &str) -> bool {
    matches_any(
        input,
        &[
            "what zipcode",
            "what zip code",
            "which zip code",
            "what postal code",
            "which postal code",
            "my zip",
            "my zipcode",
            "home zip",
            "home zipcode",
            "zip code",
            "zipcode",
            "postal code",
            "postalcode",
        ],
    )
}

fn matches_any_bounded(input: &str, needles: &[&str]) -> bool {
    needles
        .iter()
        .any(|needle| contains_bounded_phrase(input, needle))
}

fn contains_bounded_phrase(input: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }

    let mut offset = 0;
    while let Some(relative_start) = input[offset..].find(needle) {
        let start = offset + relative_start;
        let end = start + needle.len();
        let before = input[..start].chars().next_back();
        let after = input[end..].chars().next();
        if is_phrase_boundary(before) && is_phrase_boundary(after) {
            return true;
        }
        offset = end;
    }

    false
}

fn is_phrase_boundary(ch: Option<char>) -> bool {
    ch.map_or(true, |c| !c.is_ascii_alphanumeric())
}

fn has_ascii_token(input: &str, token: &str) -> bool {
    input
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|part| part == token)
}

fn extract_app_launch_target(input: &str) -> Option<&str> {
    let trimmed = strip_assistant_address(input.trim());
    let prefixed_target = ["open ", "launch ", "start ", "run "]
        .iter()
        .find_map(|prefix| trimmed.strip_prefix(prefix))
        .map(str::trim);
    let target = match prefixed_target {
        Some(target) => strip_spoken_app_article(target),
        None => {
            let bare_target = strip_spoken_app_article(trimmed);
            if !is_unambiguous_bare_external_app_launch_target(bare_target) {
                return None;
            }
            bare_target
        }
    };
    let is_known_external_app = is_known_external_app_launch_target(target);

    if target.is_empty()
        || target.starts_with("on ")
        || target.starts_with("this ")
        || target.starts_with("that ")
        || target.ends_with('?')
        || contains_any(
            target,
            &[
                " can ",
                " should ",
                " would ",
                " could ",
                " best ",
                " model ",
                " system",
                " my computer",
            ],
        )
        || (!is_known_external_app && is_internal_workspace_launch_target(target))
        || is_known_web_launch_target(target)
    {
        return None;
    }

    Some(target)
}

fn is_unambiguous_bare_external_app_launch_target(input: &str) -> bool {
    let normalized = input
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let compact = normalized.replace(' ', "");

    let bare_targets = [
        "regedit",
        "registryeditor",
        "resmon",
        "resourcemonitor",
        "calculator",
        "clock",
        "explorer",
        "fileexplorer",
        "gallery",
        "microsoftphotos",
        "microsoftstore",
        "mypictures",
        "notepad",
        "paint",
        "picturefolder",
        "pictures",
        "picturesfolder",
        "photos",
        "photogallery",
        "store",
        "taskmanager",
        "taskmgr",
        "taskscheduler",
        "taskschedular",
        "windowstaskmanager",
        "windowstaskscheduler",
        "windowstaskschedular",
        "windowsgallery",
        "windowsphotos",
        "windowspictures",
    ];

    bare_targets
        .iter()
        .any(|target| normalized == *target || compact == *target)
}

fn is_known_external_app_launch_target(input: &str) -> bool {
    let normalized = input
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let compact = normalized.replace(' ', "");

    let external_targets = [
        "calendar",
        "clock",
        "clipchamp",
        "clickchamp",
        "copilot",
        "edge",
        "excel",
        "explorer",
        "fileexplorer",
        "gallery",
        "microsoftcalendar",
        "microsoftclipchamp",
        "microsoftclickchamp",
        "microsoftcopilot",
        "microsoftedge",
        "microsoftexcel",
        "microsoftoutlook",
        "microsoftphotos",
        "microsoftpowerpoint",
        "microsoftstore",
        "microsoftword",
        "moviesandtv",
        "moviestv",
        "mypictures",
        "outlook",
        "picturefolder",
        "pictures",
        "picturesfolder",
        "photos",
        "photogallery",
        "powerpoint",
        "store",
        "regedit",
        "registry",
        "registryeditor",
        "resmon",
        "resourcemonitor",
        "settings",
        "systemsettings",
        "taskmanager",
        "taskmgr",
        "taskscheduler",
        "taskschedular",
        "windowscalendar",
        "windowsexplorer",
        "windowsgallery",
        "windowsphotos",
        "windowspictures",
        "windowssettings",
        "windowstaskmanager",
        "windowstaskscheduler",
        "windowstaskschedular",
        "word",
    ];

    external_targets
        .iter()
        .any(|target| normalized == *target || compact == *target)
}

fn is_known_web_launch_target(input: &str) -> bool {
    let normalized = input
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let compact = normalized.replace(' ', "");

    let website_targets = [
        "amazon",
        "amazoncom",
        "bing",
        "bingcom",
        "craigslist",
        "craigslistcom",
        "craiglist",
        "craigslistorg",
        "duckduckgo",
        "duckduckgocom",
        "ebay",
        "ebaycom",
        "facebook",
        "facebookcom",
        "github",
        "githubcom",
        "google",
        "googlecom",
        "linkedin",
        "linkedincom",
        "reddit",
        "redditcom",
        "twitter",
        "twittercom",
        "walmart",
        "walmartcom",
        "wikipedia",
        "wikipediaorg",
        "x",
        "xcom",
        "youtube",
        "youtubecom",
        "youtub",
    ];

    website_targets
        .iter()
        .any(|target| normalized == *target || compact == *target)
}

fn is_internal_workspace_launch_target(input: &str) -> bool {
    let normalized = input
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    if normalized.is_empty() {
        return false;
    }

    let exact_tabs = [
        "chat",
        "build",
        "create",
        "platform",
        "settings",
        "manual",
        "catalog",
        "metrics",
        "skills",
        "translation",
        "scheduler",
        "orchestra",
        "swarm",
        "agents",
        "catalog",
        "emailrep",
        "openrouter",
        "bridge",
        "mcp",
        "apps",
        "ai",
    ];
    if exact_tabs.iter().any(|tab| normalized == *tab) {
        return true;
    }

    contains_any(
        &normalized,
        &[
            "ai colosseum",
            "ai coliseum",
            "ai column cs",
            "ai column c s",
            "ai column",
            "ai columns",
            "collosseum",
            "colliseum",
            "colosseum",
            "coliseum",
            "game arena",
            "ai game",
            "ai webview",
            "ai web view",
            "ai web",
            "collaborate",
            "collaboration",
            "agents llm api",
            "agents l l m api",
            "agents and models",
            "connect ai",
            "connect a i",
            "model registry",
            "ai registry",
            "api key settings",
            "model connections",
            "model catalog",
            "platform catalog",
            "browse models",
            "model marketplace",
            "openrouter",
            "open router",
            "bridge agent",
            "bridge nodes",
            "distributed bridge",
            "mcp servers",
            "mcp server",
            "m c p",
            "tool integrations",
            "external apps",
            "external applications",
            "ext apps",
            "ext app",
            "app registry",
            "desktop apps",
            "usage and cost",
            "usage cost",
            "usage metrics",
            "token usage",
            "model performance",
            "email reputation",
            "e mail reputation",
            "email rep",
            "dmarc",
            "d marc",
            "d mark",
            "domain reputation",
            "email health",
            "deliverability",
            "spf",
            "dkim",
            "voice studio",
            "music studio",
            "build menu",
            "build dropdown",
            "create menu",
            "create dropdown",
            "platform menu",
            "platform dropdown",
            "settings panel",
            "workspace",
            "work space",
        ],
    )
}

fn strip_spoken_app_article(input: &str) -> &str {
    let mut trimmed = input.trim();
    loop {
        let next = trimmed
            .strip_prefix("the ")
            .or_else(|| trimmed.strip_prefix("a "))
            .or_else(|| trimmed.strip_prefix("an "))
            .or_else(|| trimmed.strip_prefix("my "))
            .map(str::trim_start);

        match next {
            Some(rest) => trimmed = rest,
            None => return trimmed,
        }
    }
}

fn is_local_model_recommendation_query(input: &str) -> bool {
    let mentions_local_model = contains_any(
        input,
        &[
            "local model",
            "local llm",
            "ollama model",
            "offline model",
            "model i can run",
            "models i can run",
            "run locally",
            "run on my system",
            "run on this system",
            "fit my system",
            "fit on my system",
        ],
    );
    let mentions_system_context = contains_any(
        input,
        &[
            "my computer",
            "this computer",
            "my system",
            "this system",
            "my machine",
            "this machine",
            "my hardware",
            "this hardware",
            "for my pc",
            "for this pc",
            "for me",
            "download",
            "downloading",
        ],
    );
    let asks_for_recommendation = contains_any(
        input,
        &[
            "best",
            "recommend",
            "recommendation",
            "which",
            "what",
            "what's",
            "whats",
            "should i use",
            "should i run",
            "can i run",
        ],
    );
    let mentions_model = contains_any(
        input,
        &[
            "ai",
            "agent",
            "agents",
            "model",
            "models",
            "llm",
            "llms",
            "local llm",
            "online llm",
            "chat",
            "tool",
            "tools",
            "vision",
            "code",
            "coding",
            "audio",
            "music",
            "video",
            "image",
            "llama",
            "ollama",
            "mistral",
            "qwen",
            "deepseek",
            "gemma",
            "phi",
        ],
    );

    asks_for_recommendation && mentions_model && (mentions_local_model || mentions_system_context)
}

fn is_document_generation_query(input: &str) -> bool {
    matches_any_bounded(
        input,
        &[
            // formal
            "write a paper",
            "write a document",
            "write a report",
            "draft a paper",
            "draft a document",
            "draft a report",
            "generate a document",
            "generate a report",
            "summarize files",
            "summarize my files",
            "summarize books",
            "create a document",
            "document generation",
            // simplified / slang
            "write something",
            "draft something",
            "write a doc",
            "make a doc",
            "write me a report",
            "write me a document",
            "write me something",
            "create a doc",
            "doc gen",
            "generate doc",
            "write up",
            "write it up",
            "draft this",
            "make a write up",
            "summarize my folder",
            "summarize this folder",
        ],
    )
}

fn is_transcribe_to_document_query(input: &str) -> bool {
    let wants_transcription = contains_any(
        input,
        &[
            "transcribe",
            "transcription",
            "dictate",
            "dictation",
            "speech to text",
            "speech-to-text",
        ],
    );
    let wants_document = contains_any(
        input,
        &[
            "document",
            "doc",
            "docx",
            "word file",
            "word document",
            "write up",
            "save",
            "export",
        ],
    );

    wants_transcription && wants_document
}

fn strip_assistant_address(input: &str) -> &str {
    let mut trimmed = input.trim();
    loop {
        let next = trimmed
            .strip_prefix("please ")
            .or_else(|| trimmed.strip_prefix("dugbee "))
            .or_else(|| trimmed.strip_prefix("hey dugbee "))
            .or_else(|| trimmed.strip_prefix("ok dugbee "))
            .or_else(|| trimmed.strip_prefix("okay dugbee "))
            .map(str::trim_start);

        match next {
            Some(rest) => trimmed = rest,
            None => return trimmed,
        }
    }
}

/// Returns true if `input` contains any of the given needles.
fn matches_any(input: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| input.contains(n))
}

/// Returns true if `input` contains any of the given substrings.
fn contains_any(input: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| input.contains(n))
}

/// Extracts the substring after the first matching prefix in `prefixes`.
/// Returns `None` if no prefix matches.
fn extract_after<'a>(input: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    for prefix in prefixes {
        if let Some(pos) = input.find(prefix) {
            let rest = &input[pos + prefix.len()..];
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

/// Strip any matching prefix and return the remainder.
fn strip_any<'a>(input: &'a str, prefixes: &[&str]) -> &'a str {
    for prefix in prefixes {
        if let Some(rest) = input.strip_prefix(prefix) {
            return rest.trim();
        }
    }
    input
}

/// Extract (from, to) pair from distance queries.
/// Handles patterns:
///   "how far is [to] from [from]"
///   "distance from [from] to [to]"
///   "how many miles from [from] to [to]"
fn extract_distance_pair(lower: &str) -> Option<(String, String)> {
    // "X from Y" pattern
    if let Some(pos_from) = lower.rfind(" from ") {
        // Check if there's a "to" or "is" keyword before the "from"
        if matches_any(
            &lower[..pos_from],
            &[
                "far is",
                "distance",
                "miles",
                "km",
                "kilometers",
                "kilometres",
            ],
        ) {
            let to_part = lower[..pos_from].trim();
            let from_part = lower[pos_from + 6..].trim();
            let to = strip_any(
                to_part,
                &[
                    "how far is ",
                    "how many miles is ",
                    "how many km is ",
                    "how many kilometers is ",
                ],
            )
            .to_string();
            if !to.is_empty() && !from_part.is_empty() {
                return Some((from_part.to_string(), to));
            }
        }
    }

    // "from X to Y" pattern
    if let Some(pos_from) = lower.find("from ") {
        let after_from = &lower[pos_from + 5..];
        if let Some(pos_to) = after_from.find(" to ") {
            let from_part = after_from[..pos_to].trim().to_string();
            let to_part = after_from[pos_to + 4..].trim().to_string();
            if !from_part.is_empty() && !to_part.is_empty() {
                return Some((from_part, to_part));
            }
        }
    }

    None
}

// ---------------------------------------------------------------------------
/// Detect "ask Claude [question]", "ask ChatGPT [question]", "switch to Claude" etc.
/// Returns (agent_id, question) where question may be empty for mode-switch-only intents.
fn extract_agent_route<'a>(lower: &'a str) -> Option<(String, &'a str)> {
    for (prefix, agent_key) in &[
        ("ask claude ", "claude"),
        ("ask chatgpt ", "chatgpt"),
        ("ask gpt ", "chatgpt"),
        ("ask openai ", "chatgpt"),
        ("ask the local model ", "ollama:llama3"),
        ("ask local model ", "ollama:llama3"),
        ("ask local ", "ollama:llama3"),
        ("ask llama ", "ollama:llama3"),
    ] {
        if let Some(rest) = lower.strip_prefix(*prefix) {
            return Some(((*agent_key).to_string(), rest.trim()));
        }
    }
    for prefix in &["let me talk to ", "switch to ", "connect to ", "talk to "] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let first = rest.split_whitespace().next().unwrap_or("").to_lowercase();
            let agent_id = normalize_agent_id(&first);
            if is_known_agent(&agent_id) {
                return Some((agent_id, ""));
            }
        }
    }
    None
}

fn normalize_agent_id(raw: &str) -> String {
    match raw {
        "claude" | "anthropic" => "claude".to_string(),
        "chatgpt" | "gpt" | "openai" | "gpt-4" | "gpt4" => "chatgpt".to_string(),
        "local" | "ollama" | "llama" | "llama3" | "llm" => "ollama:llama3".to_string(),
        other => other.to_string(),
    }
}

fn is_known_agent(id: &str) -> bool {
    id == "claude" || id == "chatgpt" || id.starts_with("ollama:")
}

fn agent_display_name(agent_id: &str) -> &'static str {
    match agent_id {
        "claude" | "anthropic" => "Claude",
        "chatgpt" | "gpt" | "openai" => "ChatGPT",
        _ => "the local model",
    }
}

/// Extract two agent IDs from a "panel with X and Y" command.
fn extract_panel_agents(lower: &str) -> (String, String) {
    let known: &[(&str, &str)] = &[
        ("claude", "claude"),
        ("chatgpt", "chatgpt"),
        ("gpt", "chatgpt"),
        ("openai", "chatgpt"),
        ("local", "ollama:llama3"),
        ("llama", "ollama:llama3"),
    ];
    let mut found: Vec<String> = Vec::new();
    for (keyword, agent_id) in known {
        if lower.contains(keyword) && !found.iter().any(|f| f == agent_id) {
            found.push((*agent_id).to_string());
            if found.len() == 2 {
                break;
            }
        }
    }
    match found.len() {
        2 => (found[0].clone(), found[1].clone()),
        1 => {
            let a = found[0].clone();
            let b = if a == "claude" {
                "chatgpt".to_string()
            } else {
                "claude".to_string()
            };
            (a, b)
        }
        _ => ("claude".to_string(), "chatgpt".to_string()),
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Match user text against the Phase B1 canned response library.
/// Phase B3 replaces the internal matching logic with BitNet; command signature stable.
#[tauri::command]
pub async fn bee_get_response(
    user_text: String,
    request_id: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<BeeResponse, String> {
    let _request_id = request_id.filter(|id| !id.trim().is_empty());
    if user_text.trim().is_empty() {
        return Ok(BeeResponse {
            response: "I'm DugBee — ask me anything! I know every corner of this app.".to_string(),
            source: "template".to_string(),
            intent: Some("greeting".to_string()),
            confidence: 1.0,
            template_id: Some("empty_input".to_string()),
            emoji: Some("🐝".to_string()),
            navigate_to: None,
        });
    }
    let lower = user_text.to_lowercase();
    if is_local_model_recommendation_query(&lower) {
        let response =
            crate::commands::catalogue::build_dugbee_model_recommendation(&app, &state.pool)
                .await
                .unwrap_or_else(|e| {
                    format!(
                        "I could not read the Local Model Registry just now: {e}. Open Platform > Settings > Local LLM, run Refresh Setup Scan, then ask me again."
                    )
                });
        return Ok(BeeResponse {
            response,
            source: "model_advisor".to_string(),
            intent: Some("model_recommendation".to_string()),
            confidence: 1.0,
            template_id: Some("dugbee_model_registry_advisor".to_string()),
            emoji: Some("🧠".to_string()),
            navigate_to: Some("settings".to_string()),
        });
    }
    // Phase D1: try live skills first, fall through to templates
    if let Some(skill_resp) = dispatch_skill(&user_text, Some(&app)).await {
        // D2: Shell skill execution — sentinel or approval confirmation
        let is_shell = skill_resp.source == "shell_skill";
        let is_approved = skill_resp.source == "shell_skill:approved";

        if is_shell || is_approved {
            // Determine which pool-free path to use
            let exec_result = if is_approved {
                // User confirmed — execute the pending skill
                if let Some(ref approval_id) = skill_resp.template_id {
                    crate::commands::shell_skill_registry::invoke_pending_no_state(approval_id)
                        .await
                } else {
                    Err("Shell skill approval had no approval_id".to_string())
                }
            } else if let Some(ref skill_id) = skill_resp.template_id {
                // Tier-1 fires immediately; tier-2 returns APPROVAL_REQUIRED
                crate::commands::shell_skill_registry::invoke_skill_no_state(skill_id).await
            } else {
                Err("Shell skill intent had no skill_id".to_string())
            };

            let (spoken, src) = match exec_result {
                Ok(result) => (result.spoken_summary, "shell_skill:ok".to_string()),
                Err(e) if e.starts_with("APPROVAL_REQUIRED:") => {
                    let details = e.trim_start_matches("APPROVAL_REQUIRED:");
                    let name = details
                        .split_once(':')
                        .map(|(_, name)| name)
                        .unwrap_or(details)
                        .to_string();
                    (
                        format!(
                            "To run {name}, I need your approval first — it will affect your system. \
                             Just say 'yes' or 'go ahead' and I'll do it."
                        ),
                        "shell_skill:approval_prompt".to_string(),
                    )
                }
                Err(e) if e.starts_with("HARD_GATE_REQUIRED:") => {
                    let details = e.trim_start_matches("HARD_GATE_REQUIRED:");
                    let name = details
                        .split_once(':')
                        .map(|(_, name)| name)
                        .unwrap_or(details)
                        .to_string();
                    (
                        format!(
                            "{name} is a destructive operation. Use the Shell Skills panel to \
                             confirm manually — I won't run it from voice."
                        ),
                        "shell_skill:hard_gate".to_string(),
                    )
                }
                Err(e) if e.starts_with("BLOCKED:") => {
                    let name = e.trim_start_matches("BLOCKED:").to_string();
                    (
                        format!("{name} is permanently blocked for safety and cannot run."),
                        "shell_skill:blocked".to_string(),
                    )
                }
                Err(e) => (
                    format!("Shell skill error — {e}"),
                    "shell_skill:error".to_string(),
                ),
            };

            return Ok(BeeResponse {
                response: spoken,
                source: src,
                intent: skill_resp.intent,
                confidence: 1.0,
                template_id: skill_resp.template_id,
                emoji: Some("🛠️".to_string()),
                navigate_to: None,
            });
        }

        // Non-shell skills (time, weather, etc.) — return directly
        return Ok(skill_resp);
    }

    // Phase D-B: template matching + optional brain escalation
    let template_result = match_template(&user_text);

    if let Some(handoff_reply) =
        crate::commands::dugbee_brain::dugbee_brain_handle_handoff_reply(&user_text).await
    {
        let response = handoff_reply.unwrap_or_else(|e| e);
        return Ok(BeeResponse {
            response,
            source: "brain:handoff_reply".to_string(),
            intent: Some("handoff_reply".to_string()),
            confidence: 1.0,
            template_id: None,
            emoji: Some("📡".to_string()),
            navigate_to: None,
        });
    }

    // Check if brain escalation should take over.
    // Navigation and OS commands always bypass the brain (already returned above via dispatch_skill).
    let should_use_brain = crate::commands::dugbee_brain::should_escalate(
        &user_text,
        template_result.confidence as f32,
        &template_result.source,
    );

    // Check if premium session is already active — route directly there
    {
        use crate::commands::dugbee_brain::{
            dugbee_brain_get_full_state_internal, HandoffSessionState,
        };
        let full_state = dugbee_brain_get_full_state_internal();
        if full_state.handoff_state == HandoffSessionState::PremiumActive {
            match crate::commands::dugbee_brain::query_premium_internal(&user_text).await {
                Ok(answer) if !answer.is_empty() => {
                    return Ok(BeeResponse {
                        response: answer,
                        source: "brain:premium".to_string(),
                        intent: template_result.intent,
                        confidence: 0.95,
                        template_id: None,
                        emoji: None,
                        navigate_to: None,
                    });
                }
                Ok(_) => {}
                Err(e) => eprintln!("[DugBee Premium] query failed: {e}"),
            }
        }
    }

    if should_use_brain {
        let brain = crate::commands::dugbee_brain::select_brain_for_input(&user_text);
        if !brain.is_none() {
            // COE-2-3 + COE-4-3: prepend COE context block + session history when COE is active
            let brain_input =
                match crate::commands::coe_context::build_brain_input_prefix(&user_text).await {
                    Some(prefixed) => prefixed,
                    None => user_text.clone(),
                };
            match crate::commands::dugbee_brain::query_brain(&brain_input, &brain).await {
                Ok(answer) if !answer.is_empty() => {
                    // COE-4: log user + assistant turns to persistent session store
                    if let Some(session_id) = crate::commands::coe_context::get_coe_session_id() {
                        let tab_ctx = crate::commands::coe_context::get_active_tab();
                        crate::commands::coe_session::log_turn(
                            &session_id,
                            "user",
                            &user_text,
                            &tab_ctx,
                        )
                        .await;
                        crate::commands::coe_session::log_turn(
                            &session_id,
                            "assistant",
                            &answer,
                            &tab_ctx,
                        )
                        .await;
                    }
                    // Record this turn for handoff context
                    let label = brain.display_name().to_string();
                    crate::commands::dugbee_brain::record_turn(&user_text, &answer, &label);
                    // Check if handoff should be triggered
                    let handoff_proposal = crate::commands::dugbee_brain::check_handoff_triggers(
                        &user_text,
                        &answer,
                        template_result.confidence as f32,
                        &brain,
                    );
                    // Advance or start the brain session
                    crate::commands::dugbee_brain::advance_or_start_session(
                        &brain, &user_text, false,
                    );
                    // If handoff triggered, return the proposal text for DugBee to speak
                    if let Some(proposal_text) = handoff_proposal {
                        return Ok(BeeResponse {
                            response: proposal_text,
                            source: "brain:handoff_proposal".to_string(),
                            intent: Some("handoff_proposal".to_string()),
                            confidence: 1.0,
                            template_id: None,
                            emoji: Some("📡".to_string()),
                            navigate_to: None,
                        });
                    }
                    return Ok(BeeResponse {
                        response: answer,
                        source: "brain".to_string(),
                        intent: template_result.intent,
                        confidence: 0.95,
                        template_id: None,
                        emoji: None,
                        navigate_to: None,
                    });
                }
                Ok(_) => { /* empty response — fall through to template */ }
                Err(e) => {
                    eprintln!("[DugBee Brain] query failed: {e}");
                    use crate::commands::dugbee_brain::BrainType;
                    let name = brain.display_name();

                    // ── Local brain offline ───────────────────────────────────
                    let is_local =
                        matches!(brain, BrainType::BitNet { .. } | BrainType::Ollama { .. });
                    let is_conn_err = e.contains("connection refused")
                        || e.contains("request failed")
                        || e.contains("os error 111")
                        || e.contains("os error 10061")
                        || e.contains("timed out")
                        || e.contains("not running");
                    if is_local && is_conn_err {
                        return Ok(BeeResponse {
                            response: format!(
                                "{name} isn't running right now. \
                                 Click it in the TALK TO menu — it will start automatically."
                            ),
                            source: "brain:offline".to_string(),
                            intent: Some("brain_offline".to_string()),
                            confidence: 1.0,
                            template_id: None,
                            emoji: Some("⚠️".to_string()),
                            navigate_to: None,
                        });
                    }

                    // ── API key missing ───────────────────────────────────────
                    // Do NOT fall through to DugBee template — the user explicitly
                    // chose an AI model and it needs a key to work.
                    let is_no_key = e.contains("No API key")
                        || e.contains("api_key")
                        || e.contains("API key retrieval failed");
                    if is_no_key {
                        return Ok(BeeResponse {
                            response: format!(
                                "I need a {name} API key to answer as {name}. \
                                 Go to Settings and add your {name} key, \
                                 then try again."
                            ),
                            source: "brain:no_key".to_string(),
                            intent: Some("brain_no_key".to_string()),
                            confidence: 1.0,
                            template_id: None,
                            emoji: Some("🔑".to_string()),
                            navigate_to: None,
                        });
                    }

                    // ── API call failed (auth/rate-limit/network) ─────────────
                    let is_api_err = e.contains("API error 4")  // 401/403/429
                        || e.contains("API error 5")            // 5xx server
                        || e.contains("Parse failed")
                        || e.contains("Request failed");
                    if is_api_err {
                        return Ok(BeeResponse {
                            response: format!(
                                "{name} returned an error — {e}. \
                                 Check your API key and quota, then try again."
                            ),
                            source: "brain:api_error".to_string(),
                            intent: Some("brain_api_error".to_string()),
                            confidence: 1.0,
                            template_id: None,
                            emoji: Some("⚠️".to_string()),
                            navigate_to: None,
                        });
                    }
                }
            }
        }
    }

    Ok(template_result)
}

/// Log a single conversation turn (user message or bee response) to DB.
/// Returns the row ID of the inserted record.
#[tauri::command]
pub async fn bee_log_turn(
    state: State<'_, AppState>,
    session_id: String,
    request_id: Option<String>,
    turn: String,
    input_text: String,
    response_text: String,
    response_source: String,
    intent: Option<String>,
    intent_confidence: Option<f64>,
    latency_ms: Option<i64>,
) -> Result<i64, String> {
    let pool: &SqlitePool = &state.pool;
    let id = sqlx::query(
        r#"
        INSERT INTO bee_conversations
            (session_id, request_id, turn, input_text, response_text, response_source,
             intent, intent_confidence, latency_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&session_id)
    .bind(&request_id)
    .bind(&turn)
    .bind(&input_text)
    .bind(&response_text)
    .bind(&response_source)
    .bind(&intent)
    .bind(intent_confidence)
    .bind(latency_ms)
    .execute(pool)
    .await
    .map_err(|e| format!("[Bee] bee_log_turn failed: {e}"))?
    .last_insert_rowid();
    Ok(id)
}

/// Fetch the N most recent turns for a session (newest first).
#[tauri::command]
pub async fn bee_get_history(
    state: State<'_, AppState>,
    session_id: String,
    limit: i64,
) -> Result<Vec<BeeConversationRow>, String> {
    let pool: &SqlitePool = &state.pool;
    let rows = sqlx::query(
        r#"
        SELECT id, request_id, session_id, turn, input_text, intent, intent_confidence,
               response_text, response_source, latency_ms, created_at
        FROM   bee_conversations
        WHERE  session_id = ?
        ORDER  BY created_at DESC
        LIMIT  ?
        "#,
    )
    .bind(&session_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("[Bee] bee_get_history failed: {e}"))?;

    rows.iter()
        .map(|r| {
            Ok(BeeConversationRow {
                id: r.try_get::<i64, _>("id").map_err(|e| e.to_string())?,
                request_id: r
                    .try_get::<Option<String>, _>("request_id")
                    .map_err(|e| e.to_string())?,
                session_id: r
                    .try_get::<String, _>("session_id")
                    .map_err(|e| e.to_string())?,
                turn: r.try_get::<String, _>("turn").map_err(|e| e.to_string())?,
                input_text: r
                    .try_get::<String, _>("input_text")
                    .map_err(|e| e.to_string())?,
                intent: r
                    .try_get::<Option<String>, _>("intent")
                    .map_err(|e| e.to_string())?,
                intent_confidence: r
                    .try_get::<Option<f64>, _>("intent_confidence")
                    .map_err(|e| e.to_string())?,
                response_text: r
                    .try_get::<String, _>("response_text")
                    .map_err(|e| e.to_string())?,
                response_source: r
                    .try_get::<String, _>("response_source")
                    .map_err(|e| e.to_string())?,
                latency_ms: r
                    .try_get::<Option<i64>, _>("latency_ms")
                    .map_err(|e| e.to_string())?,
                created_at: r
                    .try_get::<String, _>("created_at")
                    .map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

/// Log a proactive alert or user-initiated event to bee_event_log.
/// Returns the row ID.
#[tauri::command]
pub async fn bee_log_event(
    state: State<'_, AppState>,
    event_type: String,
    event_source: String,
    content: Option<String>,
    request_id: Option<String>,
) -> Result<i64, String> {
    let pool: &SqlitePool = &state.pool;
    let id = sqlx::query(
        "INSERT INTO bee_event_log (event_type, event_source, content, request_id) VALUES (?, ?, ?, ?)",
    )
    .bind(&event_type)
    .bind(&event_source)
    .bind(&content)
    .bind(&request_id)
    .execute(pool)
    .await
    .map_err(|e| format!("[Bee] bee_log_event failed: {e}"))?
    .last_insert_rowid();
    Ok(id)
}

/// Log one structured DugBee voice recognition/routing event.
/// This is intentionally append-only: the UI can later build correction profiles
/// from what was heard, why it was accepted/ignored, and which action ran.
#[tauri::command]
pub async fn bee_log_voice_event(
    state: State<'_, AppState>,
    session_id: String,
    request_id: Option<String>,
    event_type: String,
    event_source: String,
    raw_transcript: Option<String>,
    normalized_transcript: Option<String>,
    alternatives_json: Option<String>,
    accepted: Option<bool>,
    decision_reason: Option<String>,
    action_kind: Option<String>,
    action_target: Option<String>,
    action_label: Option<String>,
    confidence: Option<f64>,
) -> Result<i64, String> {
    let pool: &SqlitePool = &state.pool;
    let accepted_int = accepted.map(|value| if value { 1_i64 } else { 0_i64 });
    let id = sqlx::query(
        r#"
        INSERT INTO dugbee_voice_event_log
            (session_id, request_id, event_type, event_source, raw_transcript,
             normalized_transcript, alternatives_json, accepted, decision_reason,
             action_kind, action_target, action_label, confidence)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&session_id)
    .bind(&request_id)
    .bind(&event_type)
    .bind(&event_source)
    .bind(&raw_transcript)
    .bind(&normalized_transcript)
    .bind(&alternatives_json)
    .bind(accepted_int)
    .bind(&decision_reason)
    .bind(&action_kind)
    .bind(&action_target)
    .bind(&action_label)
    .bind(confidence)
    .execute(pool)
    .await
    .map_err(|e| format!("[Bee] bee_log_voice_event failed: {e}"))?
    .last_insert_rowid();
    Ok(id)
}

/// Fetch proactive events that have not been dismissed yet (max 10, oldest first).
#[tauri::command]
pub async fn bee_get_pending_events(
    state: State<'_, AppState>,
) -> Result<Vec<BeeEventRow>, String> {
    let pool: &SqlitePool = &state.pool;
    let rows = sqlx::query(
        r#"
        SELECT id, request_id, event_type, event_source, content, acted_on, dismissed, created_at
        FROM   bee_event_log
        WHERE  dismissed = 0
          AND  event_source = 'proactive'
        ORDER  BY created_at ASC
        LIMIT  10
        "#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("[Bee] bee_get_pending_events failed: {e}"))?;

    rows.iter()
        .map(|r| {
            Ok(BeeEventRow {
                id: r.try_get::<i64, _>("id").map_err(|e| e.to_string())?,
                request_id: r
                    .try_get::<Option<String>, _>("request_id")
                    .map_err(|e| e.to_string())?,
                event_type: r
                    .try_get::<String, _>("event_type")
                    .map_err(|e| e.to_string())?,
                event_source: r
                    .try_get::<String, _>("event_source")
                    .map_err(|e| e.to_string())?,
                content: r
                    .try_get::<Option<String>, _>("content")
                    .map_err(|e| e.to_string())?,
                acted_on: r.try_get::<i64, _>("acted_on").unwrap_or(0) != 0,
                dismissed: r.try_get::<i64, _>("dismissed").unwrap_or(0) != 0,
                created_at: r
                    .try_get::<String, _>("created_at")
                    .map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

/// Mark a proactive event as dismissed (and optionally acted-on).
#[tauri::command]
pub async fn bee_dismiss_event(
    state: State<'_, AppState>,
    event_id: i64,
    acted_on: bool,
) -> Result<(), String> {
    let pool: &SqlitePool = &state.pool;
    let acted = acted_on as i64;
    sqlx::query("UPDATE bee_event_log SET dismissed = 1, acted_on = ? WHERE id = ?")
        .bind(acted)
        .bind(event_id)
        .execute(pool)
        .await
        .map_err(|e| format!("[Bee] bee_dismiss_event failed: {e}"))?;
    Ok(())
}

/// Open a Windows Settings page by URI (e.g. "ms-settings:privacy-microphone").
/// Called by the VCC Audio Test panel's "Open Mic Settings" button.
#[tauri::command]
pub fn open_win_settings(uri: String) -> Result<(), String> {
    dugbee_os::open_settings_page(&uri)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zipcode_questions_are_location_queries_not_ip_configuration() {
        let query = "what zipcode do i live in";

        assert!(is_location_or_postal_query(query));
        assert!(is_postal_code_query(query));
        assert!(!is_ip_configuration_query(query));
    }

    #[test]
    fn ip_configuration_queries_still_match() {
        assert!(is_ip_configuration_query("what is my ip"));
        assert!(is_ip_configuration_query("show ip address"));
        assert!(is_ip_configuration_query("ipconfig"));
        assert!(is_ip_configuration_query("ip"));
    }

    #[test]
    fn ip_matching_respects_word_boundaries() {
        assert!(!is_ip_configuration_query("what is my zipcode"));
        assert!(!is_ip_configuration_query("show my ipad"));
        assert!(!is_ip_configuration_query("shipping status"));
    }

    #[test]
    fn app_launcher_only_matches_direct_launch_commands() {
        assert_eq!(extract_app_launch_target("open notepad"), Some("notepad"));
        assert_eq!(
            extract_app_launch_target("open the calculator"),
            Some("calculator")
        );
        assert_eq!(
            extract_app_launch_target("open the system information"),
            Some("system information")
        );
        assert_eq!(
            extract_app_launch_target("please launch calculator"),
            Some("calculator")
        );
        assert_eq!(extract_app_launch_target("dugbee run paint"), Some("paint"));
        assert_eq!(
            extract_app_launch_target("open windows task manager"),
            Some("windows task manager")
        );
        assert_eq!(
            extract_app_launch_target("task scheduler"),
            Some("task scheduler")
        );
        assert_eq!(
            extract_app_launch_target("open windows task scheduler"),
            Some("windows task scheduler")
        );
        assert_eq!(
            extract_app_launch_target("open windows task schedular"),
            Some("windows task schedular")
        );
        assert_eq!(
            extract_app_launch_target("open resource monitor"),
            Some("resource monitor")
        );
        assert_eq!(
            extract_app_launch_target("open registry editor"),
            Some("registry editor")
        );
        assert_eq!(extract_app_launch_target("open settings"), Some("settings"));
        assert_eq!(
            extract_app_launch_target("open windows calendar"),
            Some("windows calendar")
        );
        assert_eq!(extract_app_launch_target("open calendar"), Some("calendar"));
        assert_eq!(extract_app_launch_target("open photos"), Some("photos"));
        assert_eq!(extract_app_launch_target("photos"), Some("photos"));
        assert_eq!(extract_app_launch_target("open pictures"), Some("pictures"));
        assert_eq!(extract_app_launch_target("pictures"), Some("pictures"));
        assert_eq!(extract_app_launch_target("open gallery"), Some("gallery"));
        assert_eq!(extract_app_launch_target("gallery"), Some("gallery"));
        assert_eq!(
            extract_app_launch_target("windows gallery"),
            Some("windows gallery")
        );
        assert_eq!(extract_app_launch_target("open word"), Some("word"));
        assert_eq!(
            extract_app_launch_target("open microsoft word"),
            Some("microsoft word")
        );
        assert_eq!(extract_app_launch_target("open excel"), Some("excel"));
        assert_eq!(
            extract_app_launch_target("open microsoft excel"),
            Some("microsoft excel")
        );
        assert_eq!(extract_app_launch_target("open edge"), Some("edge"));
        assert_eq!(
            extract_app_launch_target("open microsoft edge"),
            Some("microsoft edge")
        );
        assert_eq!(
            extract_app_launch_target("open clipchamp"),
            Some("clipchamp")
        );
        assert_eq!(
            extract_app_launch_target("open microsoft clickchamp"),
            Some("microsoft clickchamp")
        );
        assert_eq!(
            extract_app_launch_target("open microsoft copilot"),
            Some("microsoft copilot")
        );

        assert_eq!(
            extract_app_launch_target("what is the best local model i can run on my system"),
            None
        );
        assert_eq!(
            extract_app_launch_target("can i run llama 3.2 on my system"),
            None
        );
        assert_eq!(extract_app_launch_target("run on my system?"), None);
        assert_eq!(extract_app_launch_target("open ai colosseum"), None);
        assert_eq!(extract_app_launch_target("open ai column cs."), None);
        assert_eq!(extract_app_launch_target("open platform"), None);
        assert_eq!(extract_app_launch_target("open email reputation"), None);
        assert_eq!(extract_app_launch_target("open mcp servers"), None);
        assert_eq!(extract_app_launch_target("open external apps"), None);
        assert_eq!(extract_app_launch_target("open usage and cost"), None);
        assert_eq!(extract_app_launch_target("open bridge agent"), None);
        assert_eq!(extract_app_launch_target("open connect ai"), None);
        assert_eq!(extract_app_launch_target("open craigslist"), None);
        assert_eq!(extract_app_launch_target("open craigs list"), None);
        assert_eq!(extract_app_launch_target("open youtube"), None);
        assert_eq!(extract_app_launch_target("go to settings"), None);
        assert_eq!(extract_app_launch_target("scheduler"), None);
        assert_eq!(
            extract_app_launch_target("open github desktop"),
            Some("github desktop")
        );
        assert!(is_internal_workspace_launch_target("ai column cs."));
        assert!(is_internal_workspace_launch_target("email rep"));
        assert!(is_internal_workspace_launch_target("browse models"));
        assert!(is_known_web_launch_target("craigslist"));
        assert!(is_known_web_launch_target("you tube"));
    }

    #[test]
    fn local_model_recommendation_queries_are_not_app_launches() {
        let query = "what is the best local model i can run on my system";

        assert!(is_local_model_recommendation_query(query));
        assert_eq!(extract_app_launch_target(query), None);
    }

    #[test]
    fn document_generation_queries_are_narrow_and_intentional() {
        assert!(is_document_generation_query("write me a document"));
        assert!(is_document_generation_query("summarize my folder"));
        assert!(is_transcribe_to_document_query(
            "transcribe this and save it as a document"
        ));

        assert!(!is_document_generation_query("what is a document"));
        assert!(!is_document_generation_query("tell me about documentaries"));
    }
}
