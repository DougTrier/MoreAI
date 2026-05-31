// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// bee_tts.rs — Bee Bot TTS sidecar launcher
// ==========================================
// Manages bee_server.py.  Uses dynamic port selection:
//   1. Scans 7874..7883 for the first exclusively-bindable port.
//   2. Passes that port to bee_server.py via --port argument.
//   3. Stores the actual bound port in SERVER_PORT_ACTUAL (AtomicU16).
//   4. All health checks / diagnostics use SERVER_PORT_ACTUAL.
//
// This eliminates ghost-socket conflicts entirely — if 7874 is stuck,
// the server starts on 7875 (or next free), no reboot required.
//
// Commands exposed to the frontend:
//   start_bee_tts_server  — scan for free port, launch (idempotent if healthy)
//   stop_bee_tts_server   — kill by stored PID and by port
//   bee_tts_status        — returns true if /health responds ok

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../bee_server.py");
const PREFERRED_PORT: u16 = 7874;

/// The port bee_server.py actually bound to this session.
/// Defaults to PREFERRED_PORT; updated after successful port scan.
static SERVER_PORT_ACTUAL: AtomicU16 = AtomicU16::new(PREFERRED_PORT);
static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn server_url(path: &str) -> String {
    let port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
    format!("http://127.0.0.1:{port}{path}")
}

async fn server_alive() -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    client
        .get(server_url("/health"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

fn extract_server_script(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot get app data dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create app data dir: {e}"))?;
    let dest = dir.join("bee_server.py");
    std::fs::write(&dest, SERVER_SCRIPT).map_err(|e| format!("Cannot write bee_server.py: {e}"))?;
    Ok(dest)
}

async fn get_python(app: &AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if tokio::process::Command::new(cmd)
            .arg("--version")
            .status()
            .await
            .map_or(false, |s| s.success())
        {
            return Ok(PathBuf::from(cmd));
        }
    }
    #[cfg(target_os = "windows")]
    {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Cannot get app data dir: {e}"))?;
        let embedded = data.join("python_embed").join("python.exe");
        if embedded.exists() {
            return Ok(embedded);
        }
    }
    Err("Python not found — Bee TTS requires Python 3.11+.".to_string())
}

/// Find the first port in PREFERRED_PORT..PREFERRED_PORT+19 that is not bound
/// by any process (ghost or alive).  Uses an exclusive bind test — no SO_REUSEADDR —
/// so ghost sockets with SO_EXCLUSIVEADDRUSE correctly block us and we move on.
///
/// Range is 20 ports wide (7874-7893) to accommodate ghost sockets on 7875/7876
/// and CLI Operator / MCP Server dynamic fallback positions (7877/7878), still
/// leaving room for bee_server to land on 7879-7893.
fn find_free_port() -> u16 {
    for offset in 0u16..20 {
        let candidate = PREFERRED_PORT.saturating_add(offset);
        if crate::commands::port_manager::port_is_free(candidate) {
            return candidate;
        }
    }
    // All 20 candidates blocked — let OS pick an ephemeral port
    0
}

fn launch_server(script: &Path, py: &Path, port: u16) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let child = std::process::Command::new(py)
            .arg(script)
            .arg("--port")
            .arg(port.to_string())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("[BeeTTS] Cannot spawn bee_server.py: {e}"))?;
        let pid = child.id();
        *SERVER_PID.lock().unwrap() = Some(pid);
        std::thread::spawn(move || {
            let mut c = child;
            let _ = c.wait();
        });
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let child = std::process::Command::new(py)
            .arg(script)
            .arg("--port")
            .arg(port.to_string())
            .spawn()
            .map_err(|e| format!("[BeeTTS] Cannot spawn bee_server.py: {e}"))?;
        let pid = child.id();
        *SERVER_PID.lock().unwrap() = Some(pid);
        std::thread::spawn(move || {
            let mut c = child;
            let _ = c.wait();
        });
        Ok(())
    }
}

fn kill_process(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
}

/// Public re-export for the port_registry module.
pub fn kill_port_for_registry(port: u16) {
    kill_port(port);
}

/// Kill every process holding the given TCP port via netstat + taskkill.
/// This handles normal processes; ghost sockets with dead PIDs will fail silently
/// (taskkill returns error) but that's OK — the port scan in start_bee_tts_server
/// will find the next free port anyway.
fn kill_port(port: u16) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let Ok(out) = std::process::Command::new("netstat")
            .args(["-ano"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return;
        };
        let text = String::from_utf8_lossy(&out.stdout);
        let port_tag = format!(":{port}");
        let mut killed: std::collections::HashSet<u32> = Default::default();
        for line in text.lines() {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 4 {
                continue;
            }
            if !fields[1].ends_with(&port_tag) {
                continue;
            }
            if let Some(pid_str) = fields.last() {
                if let Ok(pid) = pid_str.parse::<u32>() {
                    if pid > 4 && !killed.contains(&pid) {
                        let _ = std::process::Command::new("taskkill")
                            .args(["/F", "/PID", &pid.to_string()])
                            .creation_flags(CREATE_NO_WINDOW)
                            .status();
                        killed.insert(pid);
                    }
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("sh")
            .args(["-c", &format!("lsof -ti:{port} | xargs -r kill -9")])
            .status();
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Start the Bee TTS server.
///
/// 1. If already healthy → Ok (idempotent).
/// 2. Kill any process on the previous actual port.
/// 3. Scan for a free port (7874..7893) — skips ghost sockets automatically.
/// 4. Launch bee_server.py with `--port <actual>`.
/// 5. Poll /health up to 20 s.
/// 6. Register the actual port in the central PortRegistry.
#[tauri::command]
pub async fn start_bee_tts_server(app: AppHandle) -> Result<(), String> {
    if server_alive().await {
        return Ok(());
    }

    // Kill anything on the previous port (best-effort; ghosts with dead PIDs
    // will fail silently — the port scan handles that case)
    let prev_port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
    kill_port(prev_port);
    if let Ok(mut g) = SERVER_PID.lock() {
        *g = None;
    }

    // Find a genuinely free port (20-port window: 7874..7893)
    let port = find_free_port();
    if port == 0 {
        return Err(
            "All ports 7874-7893 are blocked. Try restarting your computer to \
             clear ghost sockets, or check for other software using these ports."
                .to_string(),
        );
    }
    SERVER_PORT_ACTUAL.store(port, Ordering::SeqCst);
    if port != PREFERRED_PORT {
        tracing::warn!(
            "[BeeTTS] Preferred port {PREFERRED_PORT} blocked — using {port} this session"
        );
    }

    let script = extract_server_script(&app)?;
    let py = get_python(&app).await?;
    launch_server(&script, &py, port)?;

    // Poll /health — bee_server.py may need a moment to start uvicorn
    for i in 0..20 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if server_alive().await {
            tracing::info!("[BeeTTS] Server ready on port {port} (after {}s)", i + 1);
            // Register with the central port registry
            crate::commands::port_registry::register(
                "Bee TTS",
                PREFERRED_PORT,
                port,
                "Bee Bot neural TTS server (edge-tts + Piper offline)",
            );
            return Ok(());
        }
    }

    Err(format!(
        "Bee TTS server (port {port}) did not respond within 20 s. \
         Possible causes: Python missing required packages (fastapi, uvicorn, edge-tts), \
         antivirus blocking the process, or an unexpected crash. \
         Check Python PATH and package installation."
    ))
}

/// Kill the Bee TTS server — by stored PID and by the actual bound port.
#[tauri::command]
pub async fn stop_bee_tts_server() -> Result<(), String> {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            kill_process(pid);
        }
    }
    let port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
    kill_port(port);
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    Ok(())
}

/// Returns true if the Bee TTS server is currently healthy.
#[tauri::command]
pub async fn bee_tts_status() -> bool {
    server_alive().await
}

/// Returns the actual TCP port bee_server.py is (or will be) listening on.
/// The frontend uses this to build all fetch URLs dynamically instead of
/// hardcoding 7874, so it still works when the server lands on a fallback port.
#[tauri::command]
pub fn bee_tts_port() -> u16 {
    SERVER_PORT_ACTUAL.load(Ordering::SeqCst)
}

/// Watchdog loop — call once at startup (non-blocking, spawned as a background task).
/// Checks every 30 seconds that bee_server.py is alive; restarts it automatically if not.
/// This recovers from manual kills, Python crashes, OOM kills, and OS port reaping.
pub async fn bee_tts_watchdog(app: tauri::AppHandle) {
    // Initial grace period — give the server time to start before first check
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    loop {
        if !server_alive().await {
            tracing::warn!("[BeeTTS] Watchdog: server not responding — restarting...");
            match start_bee_tts_server(app.clone()).await {
                Ok(()) => tracing::info!("[BeeTTS] Watchdog: server restarted successfully"),
                Err(e) => tracing::error!("[BeeTTS] Watchdog: restart failed — {e}"),
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    }
}
