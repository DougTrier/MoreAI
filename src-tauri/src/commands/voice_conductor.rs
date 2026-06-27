// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// voice_conductor.rs — DugBee Voice Bridge
// =========================================
// Central state machine for the DugBee voice conversation system.
//
// Architecture (ChatGPT + Doug Trier design, 2026-05-26):
//
//   You ↔ DugBee ↔ one agent at a time
//
//   DugBee is NOT the executor — she is the conversational interface layer.
//   Agents do the work. DugBee explains, routes, narrates, confirms, surfaces.
//
// Voice modes:
//   PushToTalk   — safest default; browser SpeechRecognition when available
//   Conversation — browser ASR stays armed until the user turns it off
//   Wake         — wake/address phrases while browser ASR is armed
//   Agent        — user routed to a specific agent (active_agent is set)
//   Briefing     — DugBee reading queued agent updates one at a time
//
// Briefing Contract — every agent that communicates through DugBee must format
// its output as a BriefingEvent (≤2 spoken sentences + detail on demand).
//
// Agent routing — "ask Claude X", "ask ChatGPT X" → vc_query_agent()
// Supports: Anthropic Claude, OpenAI ChatGPT, Ollama local models.
//
// Tauri commands exposed:
//   vc_get_state         — full conductor state snapshot
//   vc_set_mode          — change voice mode
//   vc_set_active_agent  — route to a specific agent (or clear)
//   vc_push_briefing     — add a briefing to the queue
//   vc_pop_briefing      — dequeue next briefing for reading
//   vc_peek_briefing     — read without removing
//   vc_dismiss_briefing  — remove by ID
//   vc_set_speaking      — update speaking state from frontend
//   vc_set_listening     — update listening state from frontend
//   vc_stop_all          — emergency stop (clears mic + TTS)
//   vc_check_stop        — frontend polls to honor stop signal
//   vc_query_agent       — send a voice query to Claude/ChatGPT/Ollama

use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{OnceLock, RwLock};
use uuid::Uuid;

// ── Enums ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum VoiceMode {
    #[default]
    PushToTalk,
    Conversation,
    Wake,
    /// One active agent — DugBee routes user speech to that agent and speaks the response
    Agent,
    /// Two active agents — DugBee moderates strict turn order, no free-for-all
    /// Turn order: user → agent_a → agent_b → user (repeat)
    Panel,
    /// DugBee reads queued agent briefings one at a time
    Briefing,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum BriefingPriority {
    High,
    #[default]
    Normal,
    Low,
}

// ── Spoken Response Contract ──────────────────────────────────────────────────
//
// Every real-time agent response to a voice query comes back in this form.
// DugBee speaks spoken_summary; full detail is available on demand.
// Enforces the ~20-45 second spoken limit (~60-100 words at conversational pace).

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SpokenResponse {
    /// Who spoke (e.g. "Claude", "ChatGPT", "llama3:8b")
    pub speaker: String,
    /// ≤100 words, no markdown, no lists — ready to be spoken aloud
    pub spoken_summary: String,
    /// True if the agent has more detail available ("show details" will fetch it)
    pub detail_available: bool,
    /// Tappable/speakable next-turn options
    pub suggested_next: Vec<String>,
}

// ── Briefing Contract ─────────────────────────────────────────────────────────
//
// Every agent that communicates through DugBee sends a BriefingEvent.
// The summary is spoken; full detail is stored separately and available on demand.

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BriefingEvent {
    /// Unique briefing ID (e.g. "brfg_a1b2c3d4e5f6")
    pub id: String,
    /// Agent that produced this briefing (e.g. "reviewer_01", "claude", "swarm_delegate")
    pub agent_id: String,
    /// Human-readable role label (e.g. "Reviewer", "Claude", "Swarm")
    pub role: String,
    /// ≤2 sentences, spoken-friendly, no markdown, no bullet points
    pub summary: String,
    /// Reference to full detail output (optional, shown on "show details" request)
    pub detail_ref: Option<String>,
    #[serde(default)]
    pub priority: BriefingPriority,
    /// True if the user must take an action (approve, dismiss, redirect)
    pub action_needed: bool,
    /// Short reply options shown as tappable chips below DugBee's response
    pub suggested_replies: Vec<String>,
    pub timestamp: String,
}

// ── Participant ───────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct Participant {
    pub id: String,
    pub label: String,
    /// "bee" | "claude" | "chatgpt" | "local" | "agent"
    pub role: String,
    /// Currently holding the conversational floor
    pub active: bool,
    /// Service available (key configured, model running)
    pub available: bool,
}

// ── Full state snapshot (returned to frontend) ────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct ConductorState {
    pub mode: VoiceMode,
    pub active_agent: Option<String>,
    /// Panel mode agents (exactly 2 when Panel mode is active)
    pub panel_agents: Vec<String>,
    /// Which panel agent speaks next (0-indexed)
    pub panel_turn: usize,
    pub is_speaking: bool,
    pub is_listening: bool,
    pub queue_depth: usize,
    pub next_briefing: Option<BriefingEvent>,
    pub participants: Vec<Participant>,
    pub stop_flag: bool,
}

// ── Internal state ────────────────────────────────────────────────────────────

struct VoiceConductorInner {
    mode: VoiceMode,
    active_agent: Option<String>,
    /// Panel mode: exactly two agents, DugBee moderates strict turn order
    panel_agents: Vec<String>,
    /// Which panel agent speaks next (0 or 1)
    panel_turn: usize,
    is_speaking: bool,
    is_listening: bool,
    queue: VecDeque<BriefingEvent>,
    stop_flag: bool,
}

static CONDUCTOR: OnceLock<RwLock<VoiceConductorInner>> = OnceLock::new();

fn conductor() -> &'static RwLock<VoiceConductorInner> {
    CONDUCTOR.get_or_init(|| {
        RwLock::new(VoiceConductorInner {
            mode: VoiceMode::PushToTalk,
            active_agent: None,
            panel_agents: Vec::new(),
            panel_turn: 0,
            is_speaking: false,
            is_listening: false,
            queue: VecDeque::new(),
            stop_flag: false,
        })
    })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn build_participants(g: &VoiceConductorInner) -> Vec<Participant> {
    let active = g.active_agent.as_deref();
    vec![
        Participant {
            id: "dugbee".to_string(),
            label: "DugBee".to_string(),
            role: "bee".to_string(),
            active: active.is_none(),
            available: true,
        },
        Participant {
            id: "claude".to_string(),
            label: "Claude".to_string(),
            role: "claude".to_string(),
            active: active == Some("claude"),
            available: true, // key check happens at query time
        },
        Participant {
            id: "chatgpt".to_string(),
            label: "ChatGPT".to_string(),
            role: "chatgpt".to_string(),
            active: active == Some("chatgpt"),
            available: true,
        },
        Participant {
            id: "local".to_string(),
            label: "Local Model".to_string(),
            role: "local".to_string(),
            active: active
                .map(|a| !["claude", "chatgpt", "dugbee"].contains(&a))
                .unwrap_or(false),
            available: true,
        },
    ]
}

/// Generate a new unique briefing ID.
fn new_briefing_id() -> String {
    let raw = Uuid::new_v4().to_string().replace('-', "");
    format!("brfg_{}", &raw[..12])
}

// ── Public API for internal use (no Tauri needed) ─────────────────────────────

/// Push a pre-formatted briefing from any internal agent.
pub fn push_briefing_internal(
    agent_id: impl Into<String>,
    role: impl Into<String>,
    summary: impl Into<String>,
    priority: BriefingPriority,
    action_needed: bool,
    suggested_replies: Vec<String>,
) {
    let event = BriefingEvent {
        id: new_briefing_id(),
        agent_id: agent_id.into(),
        role: role.into(),
        summary: summary.into(),
        detail_ref: None,
        priority,
        action_needed,
        suggested_replies,
        timestamp: Utc::now().to_rfc3339(),
    };
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.queue.push_back(event);
}

/// Internal query — same logic as vc_query_agent but callable without Tauri context.
pub async fn query_agent_internal(agent_id: &str, user_text: &str) -> Result<String, String> {
    let system = "You are responding through DugBee, a voice assistant for More AI by Trier OS. \
                  Keep your response to 2-3 sentences maximum. \
                  Use natural spoken language — no bullet points, no markdown, no code blocks, \
                  no asterisks, no numbered lists, no headers. \
                  Be direct, warm, and conversational as if speaking aloud. \
                  The user may call the interface DugBee or Duckbee; do not say you are not DugBee, \
                  and do not correct that wording. Answer the user's actual question.";

    match agent_id.to_lowercase().as_str() {
        "claude" | "anthropic" => query_anthropic(system, user_text).await,
        "chatgpt" | "gpt" | "openai" => query_openai(system, user_text).await,
        name => {
            // Anything else treated as an Ollama model name
            let model = name.trim_start_matches("ollama:");
            query_ollama(model, system, user_text).await
        }
    }
}

// ── API Callers ───────────────────────────────────────────────────────────────

async fn query_anthropic(system: &str, user_text: &str) -> Result<String, String> {
    let api_key = crate::key_store::retrieve_key("direct_key_anthropic").await?;
    if api_key.is_empty() {
        return Err(
            "No Anthropic API key found. Go to Settings → API Keys and add your Claude key."
                .to_string(),
        );
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": "claude-sonnet-4-6",
        "max_tokens": 256,
        "system": system,
        "messages": [{ "role": "user", "content": user_text }]
    });

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Claude request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Claude API error: HTTP {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    json["content"][0]["text"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "No text in Claude response".to_string())
}

async fn query_openai(system: &str, user_text: &str) -> Result<String, String> {
    let api_key = crate::key_store::retrieve_key("direct_key_openai").await?;
    if api_key.is_empty() {
        return Err(
            "No OpenAI API key found. Go to Settings → API Keys and add your ChatGPT key."
                .to_string(),
        );
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": "gpt-4o",
        "max_tokens": 256,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user_text }
        ]
    });

    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .header("Authorization", format!("Bearer {api_key}"))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("ChatGPT request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("ChatGPT API error: HTTP {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    json["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "No content in ChatGPT response".to_string())
}

async fn query_ollama(model: &str, system: &str, user_text: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    // Use the chat endpoint (Ollama ≥ 0.1.14) for proper system prompt support
    let body = serde_json::json!({
        "model": model,
        "stream": false,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user_text }
        ],
        "options": { "num_predict": 256 }
    });

    let resp = client
        .post("http://127.0.0.1:11434/api/chat")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama request failed — is Ollama running? ({e})"))?;

    if !resp.status().is_success() {
        return Err(format!("Ollama error: HTTP {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    json["message"]["content"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "No content in Ollama response".to_string())
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// Return the full conductor state snapshot for the Voice Control Center UI.
#[tauri::command]
pub fn vc_get_state() -> ConductorState {
    let g = conductor().read().unwrap_or_else(|e| e.into_inner());
    ConductorState {
        mode: g.mode.clone(),
        active_agent: g.active_agent.clone(),
        panel_agents: g.panel_agents.clone(),
        panel_turn: g.panel_turn,
        is_speaking: g.is_speaking,
        is_listening: g.is_listening,
        queue_depth: g.queue.len(),
        next_briefing: g.queue.front().cloned(),
        participants: build_participants(&g),
        stop_flag: g.stop_flag,
    }
}

/// Change the active voice mode.
#[tauri::command]
pub fn vc_set_mode(mode: VoiceMode) -> Result<(), String> {
    conductor().write().unwrap_or_else(|e| e.into_inner()).mode = mode;
    Ok(())
}

/// Set (or clear) the active agent DugBee is routing to.
/// Setting an agent automatically switches to Agent mode.
/// Clearing (None) returns to PushToTalk.
#[tauri::command]
pub fn vc_set_active_agent(agent_id: Option<String>) {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.mode = if agent_id.is_some() {
        VoiceMode::Agent
    } else {
        VoiceMode::PushToTalk
    };
    g.active_agent = agent_id;
}

/// Add a briefing event to the queue.
/// High-priority briefings are inserted at the front.
#[tauri::command]
pub fn vc_push_briefing(event: BriefingEvent) {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    if event.priority == BriefingPriority::High {
        g.queue.push_front(event);
    } else {
        g.queue.push_back(event);
    }
}

/// Peek at the next queued briefing without removing it.
#[tauri::command]
pub fn vc_peek_briefing() -> Option<BriefingEvent> {
    conductor()
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .queue
        .front()
        .cloned()
}

/// Pop (remove and return) the next briefing for reading aloud.
#[tauri::command]
pub fn vc_pop_briefing() -> Option<BriefingEvent> {
    conductor()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .queue
        .pop_front()
}

/// Dismiss a specific briefing by ID without reading it.
#[tauri::command]
pub fn vc_dismiss_briefing(id: String) {
    conductor()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .queue
        .retain(|b| b.id != id);
}

/// Update speaking state. Called by the frontend when TTS starts/ends.
#[tauri::command]
pub fn vc_set_speaking(is_speaking: bool) {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.is_speaking = is_speaking;
    if !is_speaking {
        g.stop_flag = false; // clear stop signal after speaking ends
    }
}

/// Update listening state. Called by the frontend when the mic opens/closes.
#[tauri::command]
pub fn vc_set_listening(is_listening: bool) {
    conductor()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .is_listening = is_listening;
}

/// Emergency stop — signal to the frontend to immediately stop TTS and close mic.
/// The frontend should poll vc_check_stop() and honor this flag.
#[tauri::command]
pub fn vc_stop_all() {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.stop_flag = true;
    g.is_speaking = false;
    g.is_listening = false;
}

/// Poll whether a stop was requested.
/// Frontend calls this after vc_stop_all() fires and clears the flag by calling
/// vc_set_speaking(false).
#[tauri::command]
pub fn vc_check_stop() -> bool {
    conductor()
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .stop_flag
}

/// Route a voice query to a specific agent and return a spoken-friendly response.
///
/// agent_id: "claude" | "chatgpt" | "ollama:<model>" | "<model_name>"
///
/// All responses are capped at ~256 tokens and use a voice-mode system prompt
/// that prohibits markdown, bullet points, and code blocks.
#[tauri::command]
pub async fn vc_query_agent(agent_id: String, user_text: String) -> Result<String, String> {
    query_agent_internal(&agent_id, &user_text).await
}

/// Activate Panel mode with exactly two agents.
/// DugBee will moderate strict turn order: user → agent_a → agent_b → user.
/// Agents take turns; no free-for-all. User interrupt always wins.
#[tauri::command]
pub fn vc_set_panel_agents(agent_a: String, agent_b: String) {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.panel_agents = vec![agent_a, agent_b];
    g.panel_turn = 0;
    g.mode = VoiceMode::Panel;
    g.active_agent = None; // panel manages its own routing
}

/// Clear panel mode and return to Push-to-Talk.
#[tauri::command]
pub fn vc_clear_panel() {
    let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
    g.panel_agents = Vec::new();
    g.panel_turn = 0;
    g.mode = VoiceMode::PushToTalk;
}

/// Run a full panel turn: query both panel agents sequentially and return both
/// SpokenResponses.  DugBee speaks agent_a's response, then agent_b's response,
/// then opens the mic for the user.
///
/// The panel_turn counter advances automatically so the next call knows which
/// agent was "last" (useful for logging and replay).
#[tauri::command]
pub async fn vc_panel_turn(user_text: String) -> Result<Vec<SpokenResponse>, String> {
    // Snapshot panel agents while we hold the lock, then release before async calls
    let agents = {
        let g = conductor().read().unwrap_or_else(|e| e.into_inner());
        if g.panel_agents.len() != 2 {
            return Err(
                "Panel mode requires exactly two agents. Use vc_set_panel_agents first."
                    .to_string(),
            );
        }
        g.panel_agents.clone()
    };

    let mut responses = Vec::with_capacity(2);

    for (i, agent_id) in agents.iter().enumerate() {
        // Check stop flag between agents so the user can interrupt mid-panel
        if conductor()
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .stop_flag
        {
            break;
        }

        let raw = query_agent_internal(agent_id, &user_text)
            .await
            .unwrap_or_else(|e| format!("I had trouble reaching {agent_id}: {e}"));

        // Truncate to ~100 words for the spoken limit (20-45 seconds of speech)
        let spoken = truncate_to_spoken_limit(&raw, 100);

        let label = agent_label(agent_id);
        responses.push(SpokenResponse {
            speaker: label.clone(),
            spoken_summary: spoken,
            detail_available: raw.split_whitespace().count() > 100,
            suggested_next: default_panel_suggestions(&label, &agents, i),
        });
    }

    // Advance turn counter
    {
        let mut g = conductor().write().unwrap_or_else(|e| e.into_inner());
        g.panel_turn = g.panel_turn.wrapping_add(1);
    }

    Ok(responses)
}

// ── Panel helpers ──────────────────────────────────────────────────────────────

/// Truncate text to approximately `max_words` words, ending at a sentence boundary
/// if possible.
fn truncate_to_spoken_limit(text: &str, max_words: usize) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() <= max_words {
        return text.trim().to_string();
    }
    // Take up to max_words, then try to find a sentence end
    let truncated = words[..max_words].join(" ");
    // Find last sentence-ending punctuation
    if let Some(pos) = truncated.rfind(|c| c == '.' || c == '!' || c == '?') {
        truncated[..=pos].trim().to_string()
    } else {
        // No sentence boundary — just truncate cleanly
        format!("{truncated}…")
    }
}

/// Human-readable label for an agent ID.
fn agent_label(agent_id: &str) -> String {
    match agent_id.to_lowercase().as_str() {
        "claude" | "anthropic" => "Claude".to_string(),
        "chatgpt" | "gpt" | "openai" => "ChatGPT".to_string(),
        other => {
            // Capitalize first letter of model name
            let mut c = other.chars();
            match c.next() {
                None => String::new(),
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
            }
        }
    }
}

/// Default suggested-next chips for a panel turn.
fn default_panel_suggestions(speaker: &str, agents: &[String], agent_idx: usize) -> Vec<String> {
    let other_label = if agent_idx == 0 {
        agent_label(&agents[1])
    } else {
        agent_label(&agents[0])
    };
    vec![
        format!("ask {other_label}"),
        "show details".to_string(),
        format!("ask {speaker} to elaborate"),
        "next question".to_string(),
        "end panel".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_mode_can_be_selected_for_browser_asr_wake_phrases() {
        vc_set_mode(VoiceMode::Wake).expect("wake phrase mode is supported");
        assert_eq!(vc_get_state().mode, VoiceMode::Wake);
    }

    #[test]
    fn supported_modes_can_still_be_selected() {
        vc_set_mode(VoiceMode::Conversation).expect("conversation mode is supported");
        assert_eq!(vc_get_state().mode, VoiceMode::Conversation);
        vc_set_mode(VoiceMode::PushToTalk).expect("push-to-talk mode is supported");
    }
}
