use crate::adapters::windows_copilot_adapter::WindowsCopilotAdapter;
use serde::{Deserialize, Serialize};
use tauri::command;

#[command]
pub async fn execute_copilot_single_turn(prompt: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let adapter = WindowsCopilotAdapter::new().map_err(|e| e.to_string())?;
        adapter
            .execute_single_turn(&prompt)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

/// Returns true if Copilot integration is available on this machine.
#[command]
pub fn copilot_is_available() -> bool {
    WindowsCopilotAdapter::new().is_ok()
}

/// Returns a heuristic risk score (0–100) for the provided code snippet.
/// AUD-MED-011: this is NOT model confidence — it is a local heuristic based on
/// line count, sensitive keyword density, and code smell signals.
/// UI must label this as "Heuristic Risk Score", not "Confidence".
#[command]
pub fn ask_local_confidence(code: String) -> u8 {
    let lines = code.lines().count();
    let has_sensitive = code.to_lowercase().contains("password")
        || code.to_lowercase().contains("token")
        || code.to_lowercase().contains("secret")
        || code.to_lowercase().contains("crypto");
    let has_errors = code.to_lowercase().contains("todo")
        || code.to_lowercase().contains("fixme")
        || code.to_lowercase().contains("hack");

    let mut score: i32 = 80;
    if lines > 100 {
        score -= 15;
    }
    if has_sensitive {
        score -= 20;
    }
    if has_errors {
        score -= 10;
    }
    score.clamp(0, 100) as u8
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CopilotInteraction {
    pub trigger_location: Option<String>,
    pub mode_used: Option<String>,
    pub follow_up_requested: Option<bool>,
    pub verdict_acted_on: Option<bool>,
    pub user_feedback: Option<String>,
    pub code_type: Option<String>,
    pub latency_ms: Option<u32>,
}

/// Fire-and-forget interaction logging (stored in memory; not persisted to DB).
#[command]
pub fn log_copilot_interaction(interaction: CopilotInteraction) {
    // Telemetry-only; logged to console for debugging
    println!(
        "[Copilot] interaction: mode={:?} verdict_acted={:?}",
        interaction.mode_used, interaction.verdict_acted_on
    );
}

static REVIEW_MODE: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// Returns the user's preferred Copilot review mode ("inline" or "chat").
#[command]
pub fn get_user_review_mode() -> String {
    let mode = REVIEW_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if mode.is_empty() {
        "inline".to_string()
    } else {
        mode.clone()
    }
}

/// Persists the user's preferred Copilot review mode for this session.
#[command]
pub fn set_user_review_mode(mode: String) {
    *REVIEW_MODE.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = mode;
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ShadowReview {
    pub flagged: bool,
    pub reason: Option<String>,
}

/// Lightweight shadow review — flags code that contains obvious security signals.
#[command]
pub fn run_shadow_review(code: String) -> ShadowReview {
    let lower = code.to_lowercase();
    let signals = [
        ("eval(", "Dynamic eval detected"),
        ("exec(", "exec() call detected"),
        ("unsafe {", "Unsafe Rust block"),
        ("password =", "Plaintext password assignment"),
        ("token =", "Plaintext token assignment"),
    ];
    for (pattern, reason) in &signals {
        if lower.contains(pattern) {
            return ShadowReview {
                flagged: true,
                reason: Some(reason.to_string()),
            };
        }
    }
    ShadowReview {
        flagged: false,
        reason: None,
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LineItem {
    pub location: String,
    pub issue: String,
    pub severity: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CopilotVerdict {
    pub verdict: String,
    pub reasons: Vec<String>,
    pub line_items: Vec<LineItem>,
    pub raw_text: String,
}

#[derive(Debug, Deserialize)]
pub struct CopilotArbitratePacket {
    pub code_context: String,
    pub proposed_change: Option<String>,
    pub rules_to_enforce: Option<Vec<String>>,
}

/// Routes a code review request through the Windows Copilot adapter.
/// Falls back to a local heuristic verdict if Copilot is unavailable.
#[command]
pub async fn copilot_arbitrate(packet: CopilotArbitratePacket) -> Result<CopilotVerdict, String> {
    let prompt = format!(
        "Review this code and respond with PASS, REVIEW, or FAIL plus reasons.\n\nCode:\n{}\n\nProposed change: {}\n\nRules: {}",
        &packet.code_context[..packet.code_context.len().min(2000)],
        packet.proposed_change.as_deref().unwrap_or("N/A"),
        packet.rules_to_enforce.unwrap_or_default().join(", ")
    );

    match WindowsCopilotAdapter::new() {
        Ok(adapter) => {
            let raw = tokio::task::spawn_blocking(move || {
                adapter
                    .execute_single_turn(&prompt)
                    .map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| format!("Task failed: {e}"))??;

            let verdict = if raw.to_uppercase().contains("FAIL") {
                "FAIL"
            } else if raw.to_uppercase().contains("REVIEW") {
                "REVIEW"
            } else {
                "PASS"
            };

            Ok(CopilotVerdict {
                verdict: verdict.to_string(),
                reasons: vec![],
                line_items: vec![],
                raw_text: raw,
            })
        }
        Err(_) => {
            // Local heuristic fallback
            let shadow = run_shadow_review(packet.code_context.clone());
            let (verdict, reasons) = if shadow.flagged {
                (
                    "REVIEW".to_string(),
                    vec![shadow.reason.unwrap_or_default()],
                )
            } else {
                (
                    "PASS".to_string(),
                    vec!["No obvious issues detected locally.".to_string()],
                )
            };
            Ok(CopilotVerdict {
                verdict,
                reasons,
                line_items: vec![],
                raw_text: "Copilot unavailable — local heuristic review applied.".to_string(),
            })
        }
    }
}
