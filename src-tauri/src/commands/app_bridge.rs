// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// app_bridge.rs — Desktop AI Application CLI Bridges
// ====================================================
// Detects and queries external AI desktop applications as DugBee escalation
// targets. Each bridge is discovery-verified before use.
//
// Bridge types:
//   CliSubprocess  — Process is spawned with stdin/stdout (Claude CLI, Ollama)
//   ElectronApp    — Electron GUI app; detected but no chat CLI yet
//   AppXSandbox    — Windows Store sandboxed app; detected, no CLI possible
//
// Escalation class: "Desktop App Bridge" — between local models and metered API.
// Users already pay for these tools. More AI should let them use what they have.
//
// Bridge status per app:
//   claude_cli     — ✅ Full CLI bridge (claude --print)
//   cursor         — ✅ Detected; code-context intent only (no chat CLI)
//   antigravity    — ✅ Detected; language_server.exe present; API under investigation
//   copilot_appx   — ✅ Detected (AppX package); sandboxed — no CLI bridge
//   gemini_desktop — Not installed

use serde::{Deserialize, Serialize};
use std::time::Duration;

// ---------------------------------------------------------------------------
// Bridge type classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum BridgeClass {
    /// Can be queried via subprocess with stdin/stdout
    CliSubprocess,
    /// Electron GUI app — detected, API integration in progress
    ElectronApp,
    /// Windows Store sandboxed app — no external CLI possible
    AppXSandbox,
}

// ---------------------------------------------------------------------------
// App bridge status (returned to UI)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppBridgeStatus {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub detected: bool,
    pub install_path: Option<String>,
    pub bridge_class: BridgeClass,
    /// Whether this bridge can currently answer questions
    pub queryable: bool,
    /// Short human-readable status for the UI
    pub status_note: String,
}

// ---------------------------------------------------------------------------
// Detection functions — sync, filesystem/process checks
// ---------------------------------------------------------------------------

/// Check if Claude Code CLI (`claude`) is in PATH or known location
pub fn detect_claude_cli() -> Option<String> {
    // First try PATH lookup
    let mut where_cmd = std::process::Command::new("where");
    crate::commands::process_utils::hide_window(&mut where_cmd);
    if let Ok(output) = where_cmd.arg("claude").output() {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout)
                .lines()
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    // Fallback: known install location on this machine
    let known = format!(
        r"{}\.local\bin\claude.exe",
        std::env::var("USERPROFILE").unwrap_or_default()
    );
    if std::path::Path::new(&known).exists() {
        return Some(known);
    }
    None
}

/// Check if Cursor IDE is installed
pub fn detect_cursor() -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let exe = format!(r"{local}\Programs\cursor\Cursor.exe");
    if std::path::Path::new(&exe).exists() {
        return Some(exe);
    }
    // Try PATH
    let mut cursor_cmd = std::process::Command::new("cursor");
    crate::commands::process_utils::hide_window(&mut cursor_cmd);
    if cursor_cmd.arg("--version").output().is_ok() {
        return Some("cursor (PATH)".to_string());
    }
    None
}

/// Check if Google AntiGravity is installed
pub fn detect_antigravity() -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let exe = format!(r"{local}\Programs\Antigravity\Antigravity.exe");
    if std::path::Path::new(&exe).exists() {
        return Some(exe);
    }
    None
}

/// Check for AntiGravity language server (code intelligence endpoint)
pub fn detect_antigravity_lsp() -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let lsp = format!(r"{local}\Programs\Antigravity\resources\bin\language_server.exe");
    if std::path::Path::new(&lsp).exists() {
        return Some(lsp);
    }
    None
}

/// Check if Microsoft Copilot is installed as an AppX package
pub fn detect_copilot_appx() -> bool {
    let mut ps_cmd = std::process::Command::new("powershell");
    crate::commands::process_utils::hide_window(&mut ps_cmd);
    ps_cmd
        .args([
            "-NoProfile",
            "-Command",
            "(Get-AppxPackage -Name Microsoft.Copilot -ErrorAction SilentlyContinue).Name",
        ])
        .output()
        .map(|o| {
            let out = String::from_utf8_lossy(&o.stdout);
            out.contains("Copilot")
        })
        .unwrap_or(false)
}

/// Check if Gemini Desktop app is installed
pub fn detect_gemini_desktop() -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let programs = std::env::var("PROGRAMFILES").unwrap_or_default();

    for candidate in [
        format!(r"{local}\Programs\Gemini\Gemini.exe"),
        format!(r"{local}\Google\Gemini\Gemini.exe"),
        format!(r"{programs}\Google\Gemini\Gemini.exe"),
        format!(r"{local}\Programs\Google Gemini\Google Gemini.exe"),
    ] {
        if std::path::Path::new(&candidate).exists() {
            return Some(candidate);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Detect all bridges — called by discover engine
// ---------------------------------------------------------------------------

/// Run detection for all desktop app bridges synchronously.
/// Returns a status entry per app regardless of whether it is detected.
pub fn detect_all() -> Vec<AppBridgeStatus> {
    vec![
        // Claude Code CLI — highest priority bridge
        {
            let path = detect_claude_cli();
            let detected = path.is_some();
            AppBridgeStatus {
                id: "claude_cli".to_string(),
                label: "Claude Code CLI".to_string(),
                icon: "🟣".to_string(),
                detected,
                install_path: path,
                bridge_class: BridgeClass::CliSubprocess,
                queryable: detected,
                status_note: if detected {
                    "✅ claude --print mode ready".to_string()
                } else {
                    "Claude Code CLI not found in PATH".to_string()
                },
            }
        },
        // Cursor IDE — code context, no general chat CLI
        {
            let path = detect_cursor();
            let detected = path.is_some();
            AppBridgeStatus {
                id: "cursor".to_string(),
                label: "Cursor IDE".to_string(),
                icon: "⚡".to_string(),
                detected,
                install_path: path,
                bridge_class: BridgeClass::ElectronApp,
                queryable: false, // no chat CLI — GUI only
                status_note: if detected {
                    "Detected — code context intent only; no chat CLI".to_string()
                } else {
                    "Cursor not found".to_string()
                },
            }
        },
        // Google AntiGravity — Electron AI app
        {
            let path = detect_antigravity();
            let lsp = detect_antigravity_lsp();
            let detected = path.is_some();
            AppBridgeStatus {
                id: "antigravity".to_string(),
                label: "AntiGravity (Google)".to_string(),
                icon: "🌀".to_string(),
                detected,
                install_path: path,
                bridge_class: BridgeClass::ElectronApp,
                queryable: false, // language_server.exe present but API not yet mapped
                status_note: if detected {
                    let lsp_note = if lsp.is_some() { " + LSP server" } else { "" };
                    format!("Detected{lsp_note} — API interface under investigation")
                } else {
                    "AntiGravity not found".to_string()
                },
            }
        },
        // Microsoft Copilot (Store App) — sandboxed, no CLI
        {
            let detected = detect_copilot_appx();
            AppBridgeStatus {
                id: "copilot_appx".to_string(),
                label: "Copilot (Microsoft Store)".to_string(),
                icon: "🪟".to_string(),
                detected,
                install_path: if detected {
                    Some("AppX sandboxed package".to_string())
                } else {
                    None
                },
                bridge_class: BridgeClass::AppXSandbox,
                queryable: false, // sandboxed — no filesystem or CLI bridge
                status_note: if detected {
                    "Detected — AppX sandbox prevents CLI bridge; use Microsoft Copilot API"
                        .to_string()
                } else {
                    "Microsoft Store Copilot not installed".to_string()
                },
            }
        },
        // Gemini Desktop — check presence
        {
            let path = detect_gemini_desktop();
            let detected = path.is_some();
            AppBridgeStatus {
                id: "gemini_desktop".to_string(),
                label: "Gemini Desktop".to_string(),
                icon: "♊".to_string(),
                detected,
                install_path: path,
                bridge_class: BridgeClass::ElectronApp,
                queryable: false,
                status_note: if detected {
                    "Detected — API bridge pending".to_string()
                } else {
                    "Gemini Desktop not installed".to_string()
                },
            }
        },
    ]
}

// ---------------------------------------------------------------------------
// Query bridges — only CliSubprocess type currently queryable
// ---------------------------------------------------------------------------

/// Query a desktop app bridge by its ID.
/// Returns the spoken response (already spoken-length appropriate).
pub async fn query_bridge(
    bridge_id: &str,
    system_prompt: &str,
    user_input: &str,
) -> Result<String, String> {
    match bridge_id {
        "claude_cli" => query_claude_cli(system_prompt, user_input).await,
        _ => Err(format!("Bridge '{bridge_id}' is not queryable yet")),
    }
}

/// Query the Claude Code CLI with a voice-optimized prompt.
/// Uses `claude --print` for non-interactive single-response output.
async fn query_claude_cli(system_prompt: &str, user_input: &str) -> Result<String, String> {
    use tokio::process::Command;
    use tokio::time::timeout;

    // Determine the claude binary path
    let claude_path = detect_claude_cli().ok_or_else(|| "Claude CLI not found".to_string())?;

    // Full prompt combining system + user input
    let full_prompt = format!(
        "{system_prompt}\n\nUser question: {user_input}\n\nRespond in 2-3 sentences. No markdown."
    );

    // Run with 20-second timeout (CLI may need to init a session)
    let mut claude_cmd = Command::new(&claude_path);
    #[cfg(windows)]
    {
        claude_cmd.creation_flags(0x0800_0000);
    }
    let output_result = timeout(
        Duration::from_secs(20),
        claude_cmd
            .arg("--print")
            .arg(&full_prompt)
            .kill_on_drop(true)
            .output(),
    )
    .await;

    match output_result {
        Ok(Ok(output)) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if text.is_empty() {
                Err("Claude CLI returned empty response".to_string())
            } else {
                Ok(text)
            }
        }
        Ok(Ok(output)) => {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(format!("Claude CLI exited with error: {err}"))
        }
        Ok(Err(e)) => Err(format!("Failed to spawn Claude CLI: {e}")),
        Err(_) => Err("Claude CLI timed out after 20 seconds".to_string()),
    }
}
