// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! port_manager.rs — Service port health monitoring and cleanup
//! =============================================================
//! Scans known app-owned ports, reports occupying PIDs, and allows
//! one-shot force-kill of zombie processes without touching the app itself.
//!
//! DESIGN: zero visible CMD windows
//! ---------------------------------
//! Port-in-use detection uses `TcpListener::bind` — no subprocess, no CMD flash.
//! PID lookup runs ONE hidden `netstat -ano` (CREATE_NO_WINDOW) only when at least
//! one port is occupied and only when the PID is actually needed.
//! `taskkill` also runs hidden via CREATE_NO_WINDOW.

use std::collections::HashMap;
use serde::Serialize;
use tauri::Emitter;

/// Ports the application manages. Label is shown in the Services panel.
/// Port 1420 (Vite dev server) is intentionally excluded — it is the app itself
/// in dev mode and would always trigger a false positive zombie alert.
///
/// The third field is `exclusive: bool` — true means we ALWAYS own this port
/// (Python servers) and the startup cleanup can safely kill any occupying process.
/// false means the port is ours by convention but may be shared with external
/// software (Ollama, BitNet); the cleanup only kills PIDs we explicitly started.
const APP_PORTS: &[(u16, &str, &str, bool)] = &[
    (7861,  "Music Engine",     "MusicGen server — auto-started when you create a song",                                true),
    (7862,  "Video Engine",     "CogVideoX/Wan/LTX server — auto-started when you generate a video",                    true),
    (7864,  "Voice Server",     "Coqui XTTS Voice Cloning server",                                                       true),
    (7865,  "Voice Changer",    "Low-latency real-time voice changer pipeline",                                          true),
    (7866,  "Sound FX Engine",  "AI Sound Effect Generator server",                                                      true),
    (7867,  "3D Studio",        "Local 3D mesh generation server (TRELLIS/Hunyuan3D)",                                   true),
    (7868,  "Translation",      "Argostranslate offline translation server — auto-started on first use",                 true),
    (7869,  "Game Asset Studio","Stable Diffusion game asset server — auto-started on first use",                        true),
    (7870,  "Browser Agent",    "Playwright Chromium backend for autonomous web navigation",                             true),
    (7871,  "Bridge Agent",     "More AI Bridge — OpenAI-compatible relay for LAN/distributed compute",                  true),
    (7872,  "Doc Extractor",    "Document-to-Excel extraction server — auto-started when running an extraction job",     true),
    (7873,  "DMARC Server",     "Email Reputation server — local DMARC analysis",                                        true),
    (7875,  "MCP Server",       "More AI MCP Server — exposes local models as MCP tools",                                true),
    (7876,  "CLI Operator",     "Operator terminal bridge — WebSocket-based CLI relay",                                   true),
    (11434, "Ollama AI",        "Local AI server — managed via the Start/Stop button in the header",                     false),
    (11435, "BitNet Engine",    "bitnet.cpp llama-server — required for BitNet b1.58 1-bit models",                      false),
];

#[derive(Serialize, Clone)]
pub struct PortStatus {
    pub port:    u16,
    pub label:   String,
    pub desc:    String,
    pub in_use:  bool,
    pub pid:     Option<u32>,
}

// ── Fast in-use check (no subprocess) ────────────────────────────────────────

/// Returns true if something is already listening on `port`.
/// Uses TcpListener::bind — instant, zero subprocess, no CMD window.
fn port_in_use(port: u16) -> bool {
    use std::net::{TcpListener, SocketAddr, IpAddr, Ipv4Addr};
    TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)).is_err()
}

// ── PID lookup — ONE hidden subprocess, only when needed ─────────────────────

/// Runs one hidden `netstat -ano` / `lsof` and returns a map of port → PID
/// for all APP_PORTS that are currently in use. Called at most once per
/// `check_all_ports` invocation, and only when at least one port is occupied.
fn get_occupied_pids() -> HashMap<u16, u32> {
    let mut map = HashMap::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let Ok(out) = std::process::Command::new("netstat")
            .args(["-ano"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return map;
        };

        let watched: std::collections::HashSet<u16> =
            APP_PORTS.iter().map(|(p, _, _, _)| *p).collect();
        let text = String::from_utf8_lossy(&out.stdout);

        for line in text.lines() {
            if !line.to_uppercase().contains("LISTENING") {
                continue;
            }
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 5 {
                continue;
            }
            // Format: "  TCP  0.0.0.0:7867  0.0.0.0:0  LISTENING  43488"
            let Some(port_str) = parts[1].rsplit(':').next() else { continue };
            let Ok(port) = port_str.parse::<u16>() else { continue };
            if !watched.contains(&port) {
                continue;
            }
            let Some(&pid_str) = parts.last() else { continue };
            if let Ok(pid) = pid_str.parse::<u32>() {
                if pid != 0 {
                    map.insert(port, pid);
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        // On Unix there are no visible CMD windows, so per-port lsof is fine.
        // Only query ports that are actually in use.
        for (port, _, _, _) in APP_PORTS {
            if !port_in_use(*port) {
                continue;
            }
            let Ok(out) = std::process::Command::new("lsof")
                .args(["-ti", &format!(":{port}")])
                .output()
            else {
                continue;
            };
            if let Ok(pid) = String::from_utf8_lossy(&out.stdout).trim().parse::<u32>() {
                map.insert(*port, pid);
            }
        }
    }

    map
}

// ── Process kill (hidden) ─────────────────────────────────────────────────────

fn kill_pid(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

// ── Bulk kill (startup cleanup + window-close teardown) ───────────────────────

/// Kill every exclusively-owned server process currently holding a port.
/// Only kills ports where `exclusive == true` (our Python servers).
/// Convention ports (Ollama 11434, BitNet 11435) are skipped — those may be
/// legitimately owned by other software and are managed by their own rs modules.
/// Called at startup (evict stale processes from a crashed previous run)
/// and at window close (ensure nothing is left running after exit).
/// Returns the count of PIDs successfully killed.
pub fn kill_all_app_ports() -> usize {
    let exclusive_ports: std::collections::HashSet<u16> = APP_PORTS
        .iter()
        .filter(|(_, _, _, exclusive)| *exclusive)
        .map(|(p, _, _, _)| *p)
        .collect();

    let pids = get_occupied_pids();
    let mut killed = 0;
    for (port, pid) in &pids {
        if !exclusive_ports.contains(port) {
            continue; // skip convention ports — don't kill foreign processes
        }
        if kill_pid(*pid) {
            println!("[More AI] Killed PID {pid} on port {port}");
            killed += 1;
        } else {
            eprintln!("[More AI] Failed to kill PID {pid} on port {port}");
        }
    }
    killed
}

/// Kill whatever is on a specific port without needing an AppHandle.
/// Used by the startup cleanup pass 2 retry loop.
/// Returns true if the kill succeeded or the port was already free.
pub fn kill_port_direct(port: u16) -> bool {
    let pids = get_occupied_pids();
    match pids.get(&port) {
        None => true, // already free
        Some(&pid) => {
            let ok = kill_pid(pid);
            if ok {
                println!("[More AI] kill_port_direct: killed PID {pid} on port {port}");
            } else {
                eprintln!("[More AI] kill_port_direct: failed to kill PID {pid} on port {port}");
            }
            ok
        }
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn kill_all_servers(app: tauri::AppHandle) -> usize {
    let n = kill_all_app_ports();
    let _ = app.emit("services:log", serde_json::json!({
        "msg": format!("Killed {n} server process(es) — all app ports cleared.")
    }));
    n
}

#[tauri::command]
pub fn check_all_ports() -> Vec<PortStatus> {
    // Step 1: instant bind-check for every port — zero subprocesses
    let in_use_flags: Vec<bool> = APP_PORTS.iter().map(|(p, _, _, _)| port_in_use(*p)).collect();

    // Step 2: if any port is occupied, run ONE hidden netstat to resolve PIDs
    let pids: HashMap<u16, u32> = if in_use_flags.iter().any(|&b| b) {
        get_occupied_pids()
    } else {
        HashMap::new()
    };

    APP_PORTS
        .iter()
        .zip(in_use_flags.iter())
        .map(|((port, label, desc, _exclusive), &in_use)| PortStatus {
            port:   *port,
            label:  label.to_string(),
            desc:   desc.to_string(),
            in_use,
            pid:    pids.get(port).copied(),
        })
        .collect()
}

#[tauri::command]
pub fn kill_port(app: tauri::AppHandle, port: u16) -> Result<(), String> {
    // Run a fresh hidden netstat just for this one port
    let pid = get_occupied_pids()
        .remove(&port)
        .ok_or_else(|| format!("Nothing is running on port {port}"))?;

    let _ = app.emit("services:log", serde_json::json!({
        "msg": format!("Killing PID {pid} on port {port}…")
    }));

    if kill_pid(pid) {
        let _ = app.emit("services:log", serde_json::json!({
            "msg": format!("Port {port} cleared successfully.")
        }));
        Ok(())
    } else {
        Err(format!("Failed to kill PID {pid} — try running the app as administrator"))
    }
}
