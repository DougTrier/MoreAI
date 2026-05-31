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

use serde::Serialize;
use std::collections::HashMap;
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
    (
        7861,
        "Music Engine",
        "MusicGen server — auto-started when you create a song",
        true,
    ),
    (
        7862,
        "Video Engine",
        "CogVideoX/Wan/LTX server — auto-started when you generate a video",
        true,
    ),
    (
        7864,
        "Voice Server",
        "Coqui XTTS Voice Cloning server",
        true,
    ),
    (
        7865,
        "Voice Changer",
        "Low-latency real-time voice changer pipeline",
        true,
    ),
    (
        7866,
        "Sound FX Engine",
        "AI Sound Effect Generator server",
        true,
    ),
    (
        7868,
        "Translation",
        "Argostranslate offline translation server — auto-started on first use",
        true,
    ),
    (
        7870,
        "Browser Agent",
        "Playwright Chromium backend for autonomous web navigation",
        true,
    ),
    (
        7871,
        "Image Server",
        "More AI Image Processing server — background removal, upscale, adjust (port 7871)",
        true,
    ),
    (
        7872,
        "Doc Extractor",
        "Document-to-Excel extraction server — auto-started when running an extraction job",
        true,
    ),
    (
        7877,
        "Embedding Server",
        "Local semantic search embedding server — auto-started by IDE semantic_search tool",
        true,
    ),
    (
        7873,
        "DMARC Server",
        "Email Reputation server — local DMARC analysis",
        true,
    ),
    (
        7874,
        "Bee TTS",
        "Bee Bot Piper TTS server — neural voice synthesis for the Bee Bot",
        true,
    ),
    (
        7875,
        "MCP Server",
        "More AI MCP Server — exposes local models as MCP tools",
        true,
    ),
    (
        7876,
        "CLI Operator",
        "Operator terminal bridge — WebSocket-based CLI relay",
        true,
    ),
    (
        11434,
        "Ollama AI",
        "Local AI server — managed via the Start/Stop button in the header",
        false,
    ),
    (
        11435,
        "BitNet Engine",
        "bitnet.cpp llama-server — required for BitNet b1.58 1-bit models",
        false,
    ),
];

#[derive(Serialize, Clone)]
pub struct PortStatus {
    pub port: u16,
    pub label: String,
    pub desc: String,
    pub in_use: bool,
    pub pid: Option<u32>,
}

// ── Fast in-use check (no subprocess) ────────────────────────────────────────

/// Returns true if something is already listening on `port`.
/// Uses TcpListener::bind — instant, zero subprocess, no CMD window.
fn port_in_use(port: u16) -> bool {
    use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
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
            let Some(port_str) = parts[1].rsplit(':').next() else {
                continue;
            };
            let Ok(port) = port_str.parse::<u16>() else {
                continue;
            };
            if !watched.contains(&port) {
                continue;
            }
            let Some(&pid_str) = parts.last() else {
                continue;
            };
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

    // Never kill our own process — MCP Server (7875) and CLI Operator (7876)
    // are in-process Rust servers whose netstat PID IS tauri-app.exe itself.
    // Without this guard, the cleanup finds those ports bound by our own PID
    // and calls taskkill /F /PID <our_pid>, terminating the app mid-startup.
    let our_pid = std::process::id();

    let pids = get_occupied_pids();
    let mut killed = 0;
    for (port, pid) in &pids {
        if !exclusive_ports.contains(port) {
            continue; // skip convention ports — don't kill foreign processes
        }
        if *pid == our_pid {
            tracing::debug!(
                "[More AI] Port {port}: PID {pid} is our own process — skipping self-kill"
            );
            continue; // never kill ourselves
        }
        if kill_pid(*pid) {
            println!("[More AI] Killed PID {pid} on port {port}");
            killed += 1;
        } else {
            // Ghost socket — process is dead but socket is still bound.
            // Dynamic port fallback handles this automatically; no user action needed.
            tracing::debug!("[More AI] Port {port}: PID {pid} is a ghost socket (process already gone — port fallback will handle it)");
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
                tracing::debug!("[More AI] kill_port_direct: port {port} PID {pid} is a ghost socket — port fallback will handle it");
            }
            ok
        }
    }
}

// ── SO_REUSEADDR bind helper ─────────────────────────────────────────────────

/// Attempt to bind 127.0.0.1:{port} **without** SO_REUSEADDR.
///
/// Why no SO_REUSEADDR?
///   On Windows, SO_REUSEADDR allows *any* number of sockets to share a port,
///   which means two of our own services can accidentally race to the same port
///   and both "succeed".  Without it:
///   - Ghost socket (SO_EXCLUSIVEADDRUSE, dead PID) → we get WSAEADDRINUSE/WSAEACCES
///     → we catch the error and try the next port.
///   - Our own service already bound there → we get WSAEADDRINUSE → try next port.
///   - Truly free port → bind succeeds, we own it exclusively.
fn try_bind_exclusive(port: u16) -> std::io::Result<std::net::TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
    let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
    let sock = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?;
    // Explicit false — no shared ownership of this port
    sock.set_reuse_address(false)?;
    sock.bind(&addr.into())?;
    sock.listen(128)?;
    sock.set_nonblocking(true)?;
    Ok(sock.into())
}

/// Check if a port is free WITHOUT holding it open (for the Python launcher).
/// Returns true when `try_bind_exclusive` succeeds (immediately closes the socket).
pub fn port_is_free(port: u16) -> bool {
    try_bind_exclusive(port).is_ok()
}

/// Async wrapper — converts the std TcpListener into a tokio one (kept for
/// any callers that still reference `bind_reuseable`; now delegates to the
/// exclusive variant so behaviour is consistent).
pub async fn bind_reuseable(port: u16) -> Result<tokio::net::TcpListener, String> {
    let std_listener =
        try_bind_exclusive(port).map_err(|e| format!("Cannot bind 127.0.0.1:{port}: {e}"))?;
    tokio::net::TcpListener::from_std(std_listener)
        .map_err(|e| format!("Cannot convert listener for 127.0.0.1:{port}: {e}"))
}

/// Bind with automatic port fallback — exclusive ownership, no SO_REUSEADDR.
///
/// Scans `preferred_port` … `preferred_port+9`, then falls back to an OS-assigned
/// ephemeral port.  Ghost sockets and already-bound ports all cause `try_bind_exclusive`
/// to fail, naturally advancing to the next candidate.  Two services can never claim
/// the same port because the first winner holds it exclusively.
///
/// Returns `(listener, actual_port)`.  The caller MUST store `actual_port` in
/// its service state so the UI and config helpers always show the real address.
pub async fn bind_with_fallback(
    preferred_port: u16,
    label: &str,
) -> Result<(tokio::net::TcpListener, u16), String> {
    for offset in 0u16..10 {
        let candidate = preferred_port.saturating_add(offset);
        if let Ok(std_l) = try_bind_exclusive(candidate) {
            if candidate != preferred_port {
                eprintln!("[{label}] Preferred port {preferred_port} blocked — using {candidate} this session");
            }
            let listener = tokio::net::TcpListener::from_std(std_l)
                .map_err(|e| format!("Cannot convert listener for {candidate}: {e}"))?;
            return Ok((listener, candidate));
        }
    }
    // Last resort: OS picks any free port
    match tokio::net::TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => {
            let actual = l.local_addr().map(|a| a.port()).unwrap_or(0);
            eprintln!(
                "[{label}] Ports {preferred_port}..{} all blocked — OS assigned {actual}",
                preferred_port + 9
            );
            Ok((l, actual))
        }
        Err(e) => Err(format!("Cannot bind any port for {label}: {e}")),
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn kill_all_servers(app: tauri::AppHandle) -> usize {
    let n = kill_all_app_ports();
    let _ = app.emit(
        "services:log",
        serde_json::json!({
            "msg": format!("Killed {n} server process(es) — all app ports cleared.")
        }),
    );
    n
}

#[tauri::command]
pub fn check_all_ports() -> Vec<PortStatus> {
    // Step 1: instant bind-check for every port — zero subprocesses
    let in_use_flags: Vec<bool> = APP_PORTS
        .iter()
        .map(|(p, _, _, _)| port_in_use(*p))
        .collect();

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
            port: *port,
            label: label.to_string(),
            desc: desc.to_string(),
            in_use,
            pid: pids.get(port).copied(),
        })
        .collect()
}

#[tauri::command]
pub fn kill_port(app: tauri::AppHandle, port: u16) -> Result<(), String> {
    // Run a fresh hidden netstat just for this one port
    let pid = get_occupied_pids()
        .remove(&port)
        .ok_or_else(|| format!("Nothing is running on port {port}"))?;

    let _ = app.emit(
        "services:log",
        serde_json::json!({
            "msg": format!("Killing PID {pid} on port {port}…")
        }),
    );

    if kill_pid(pid) {
        let _ = app.emit(
            "services:log",
            serde_json::json!({
                "msg": format!("Port {port} cleared successfully.")
            }),
        );
        Ok(())
    } else {
        Err(format!(
            "Failed to kill PID {pid} — try running the app as administrator"
        ))
    }
}
