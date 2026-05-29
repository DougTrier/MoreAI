// COE-2 — Full App Context Feed
// COE-4 — Spokesperson Session Persistence (session ID management)
// ================================================================
// Global in-memory state updated by the frontend on every tab switch / COE
// toggle.  `get_coe_block()` is synchronous so `bee_get_response` can call it
// with zero async overhead — no DB, no network, just mutex reads.
//
// `build_brain_input_prefix()` is the async equivalent that also prepends the
// last N COE session turns for memory-across-tabs context (COE-4-3).

use std::sync::{Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
use serde::{Deserialize, Serialize};

// ── Global statics ───────────────────────────────────────────────────────────

static COE_ENABLED: AtomicBool = AtomicBool::new(false);

static COE_ACTIVE_TAB:  OnceLock<Mutex<String>>         = OnceLock::new();
static COE_IDE_FILE:    OnceLock<Mutex<Option<String>>>  = OnceLock::new();
static COE_IDE_LINE:    OnceLock<Mutex<Option<u32>>>     = OnceLock::new();
static COE_SESSION_ID:  OnceLock<Mutex<Option<String>>>  = OnceLock::new();

fn coe_tab()        -> &'static Mutex<String>        { COE_ACTIVE_TAB.get_or_init(|| Mutex::new("chat".to_string())) }
fn coe_ide_file()   -> &'static Mutex<Option<String>> { COE_IDE_FILE.get_or_init(|| Mutex::new(None)) }
fn coe_ide_line()   -> &'static Mutex<Option<u32>>   { COE_IDE_LINE.get_or_init(|| Mutex::new(None)) }
fn coe_session_id() -> &'static Mutex<Option<String>> { COE_SESSION_ID.get_or_init(|| Mutex::new(None)) }

/// Returns the current session ID when COE is active with a live session.
pub fn get_coe_session_id() -> Option<String> {
    coe_session_id().lock().ok()?.clone()
}

/// Returns the current active tab label string (for use as tab_context in log_turn).
pub fn get_active_tab() -> String {
    coe_tab().lock().ok().map(|t| t.clone()).unwrap_or_else(|| "chat".to_string())
}

// ── Public types ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoeContextPacket {
    pub active_tab:               String,
    pub ide_file:                 Option<String>,
    pub ide_cursor_line:          Option<i64>,
    pub ide_agent_running:        bool,
    pub ide_last_agent_summary:   Option<String>,
    pub chat_active_session_id:   Option<String>,
    pub chat_last_message_preview: Option<String>,
    pub voice_active:             bool,
    pub ambient_summary:          Option<String>,
    pub timestamp:                String,
}

// ── Internal helpers (called from bee.rs without Tauri State) ────────────────

/// Returns true when the frontend has activated COE.
pub fn is_coe_active() -> bool {
    COE_ENABLED.load(Ordering::Relaxed)
}

/// Build the compact COE context block for prepending to brain queries.
/// Returns None if COE is not active.  Synchronous — just mutex reads.
pub fn get_coe_block() -> Option<String> {
    if !is_coe_active() {
        return None;
    }

    let active_tab = coe_tab().lock().ok()?.clone();
    let ide_file   = coe_ide_file().lock().ok()?.clone();
    let ide_line   = *coe_ide_line().lock().ok()?;

    let mut parts = vec![format!("Active tab: {}", tab_label(&active_tab))];

    if let Some(ref file) = ide_file {
        let short = file.split(['/', '\\']).last().unwrap_or(file.as_str());
        match ide_line {
            Some(line) => parts.push(format!("IDE file: {} (line {})", short, line)),
            None       => parts.push(format!("IDE file: {}", short)),
        }
    }

    // COE-3-5: pointer directive hint — lets the brain guide the user visually
    parts.push(
        "Tip: include [POINT: selector] to visually guide the user to a UI element. \
         Use a CSS selector, aria-label, or button text. Example: [POINT: #btn-coe]. \
         Strip this directive from your spoken text — it is visual-only."
        .to_string()
    );

    Some(format!("[COE CONTEXT]\n{}", parts.join("\n")))
}

fn tab_label(tab: &str) -> &str {
    match tab {
        "chat"      => "Chat",
        "ide"       => "Write Code (IDE)",
        "music"     => "Music Studio",
        "voice"     => "Voice Studio",
        "webview"   => "AI Web",
        "p2p"       => "Collaborate",
        "colosseum" => "AI Colosseum",
        "settings"  => "Settings",
        "swarm"     => "Swarm Mode",
        "orchestra" => "Orchestra Mode",
        "skills"    => "Skill Builder",
        "briefing"  => "Daily Brief",
        "manual"    => "Manual",
        other       => other,
    }
}

// ── Tauri commands ───────────────────────────────────────────────────────────

/// Called by the frontend when the COE toggle changes.
#[tauri::command]
pub fn coe_set_enabled(enabled: bool) {
    COE_ENABLED.store(enabled, Ordering::Relaxed);
}

/// Called by the frontend on every tab switch when COE is active.
#[tauri::command]
pub fn coe_set_active_tab(tab: String) {
    if let Ok(mut t) = coe_tab().lock() { *t = tab; }
}

/// Called by the IDE workspace when the active file or cursor line changes with COE ON.
#[tauri::command]
pub fn coe_set_ide_context(file: Option<String>, line: Option<u32>) {
    if let Ok(mut f) = coe_ide_file().lock() { *f = file; }
    if let Ok(mut l) = coe_ide_line().lock() { *l = line; }
}

/// Read current COE context packet — used by the frontend for display / debugging.
#[tauri::command]
pub fn get_coe_context() -> CoeContextPacket {
    let active_tab = coe_tab().lock().ok()
        .map(|t| t.clone())
        .unwrap_or_else(|| "chat".to_string());
    let ide_file        = coe_ide_file().lock().ok().and_then(|f| f.clone());
    let ide_cursor_line = coe_ide_line().lock().ok().and_then(|l| *l).map(|l| l as i64);

    CoeContextPacket {
        active_tab,
        ide_file,
        ide_cursor_line,
        ide_agent_running:         false,
        ide_last_agent_summary:    None,
        chat_active_session_id:    None,
        chat_last_message_preview: None,
        voice_active:              false,
        ambient_summary:           None,
        timestamp:                 chrono::Utc::now().to_rfc3339(),
    }
}

/// COE-4-2 — Store the session ID when COE is turned ON.
#[tauri::command]
pub fn coe_start_session(session_id: String) {
    if let Ok(mut s) = coe_session_id().lock() {
        *s = Some(session_id);
    }
}

// ── Internal async helpers (called from bee.rs) ──────────────────────────────

/// Build the full brain input prefix for a COE turn.
/// Combines the synchronous COE context block + the last 10 session turns.
/// Returns None when COE is off.
pub async fn build_brain_input_prefix(user_text: &str) -> Option<String> {
    if !is_coe_active() {
        return None;
    }

    let coe_block  = get_coe_block()?;
    let session_id = get_coe_session_id();

    let history_block = if let Some(ref sid) = session_id {
        crate::commands::coe_session::get_session_history_text(sid, 10).await
    } else {
        None
    };

    let prefix = match history_block {
        Some(hist) => format!("{coe_block}\n\n{hist}"),
        None       => coe_block,
    };

    Some(format!("{prefix}\n\nUser: {user_text}"))
}
