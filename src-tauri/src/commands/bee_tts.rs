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

use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const PREFERRED_PORT: u16 = 7874;

/// The port bee_server.py actually bound to this session.
/// Defaults to PREFERRED_PORT; updated after successful port scan.
static SERVER_PORT_ACTUAL: AtomicU16 = AtomicU16::new(PREFERRED_PORT);
static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);
static SERVER_START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct ServerScript {
    path: PathBuf,
    source: &'static str,
}

#[derive(Debug, serde::Serialize)]
pub struct BeeTtsLiveDiagnosticsGateReport {
    pub ok: bool,
    pub port: u16,
    pub diagnostics_status: Option<u16>,
    pub diagnostics_server: Option<String>,
    pub speak_status: Option<u16>,
    pub audio_bytes: usize,
    pub engine_header: Option<String>,
    pub script_source: Option<String>,
    pub log_dir: Option<String>,
    pub failure: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn server_url_for_port(port: u16, path: &str) -> String {
    format!("http://127.0.0.1:{port}{path}")
}

fn server_url(path: &str) -> String {
    server_url_for_port(SERVER_PORT_ACTUAL.load(Ordering::SeqCst), path)
}

async fn server_alive() -> bool {
    server_alive_at(&server_url("/health")).await
}

async fn server_alive_at(url: &str) -> bool {
    let Ok(client) = crate::commands::python_sidecar::auth_client(Duration::from_secs(2)) else {
        return false;
    };
    client
        .get(url)
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

fn extract_server_script(app: &AppHandle) -> Result<ServerScript, String> {
    // Production builds package bee_server.py as a Tauri resource. Launching the
    // bundled file avoids rewriting an executable Python script into AppData on
    // every startup, which several AV products treat as suspicious behavior.
    if let Ok(resource_dir) = app.path().resource_dir() {
        for bundled in [
            resource_dir.join("resources").join("bee_server.py"),
            resource_dir.join("bee_server.py"),
        ] {
            if bundled.exists() {
                return Ok(ServerScript {
                    path: bundled,
                    source: "bundled_resource",
                });
            }
        }
    }

    // Dev and no-bundle test builds can run directly from the source checkout.
    // This is read-only from the app's perspective; startup should not create or
    // overwrite bee_server.py in AppData unless a future installer repair does it.
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|root| root.join("bee_server.py"))
        .ok_or_else(|| "Cannot resolve source root for bee_server.py".to_string())?;
    if source.exists() {
        return Ok(ServerScript {
            path: source,
            source: "source_checkout",
        });
    }

    Err("bee_server.py is missing from bundled resources and source checkout".to_string())
}

async fn get_python(app: &AppHandle) -> Result<PathBuf, String> {
    crate::commands::python_sidecar::get_preferred_python(app).await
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

fn launch_args(port: u16) -> Vec<String> {
    vec![
        "--port".to_string(),
        port.to_string(),
        "--token".to_string(),
        crate::server_auth::get_session_token().to_string(),
    ]
}

fn auth_headers_map() -> BTreeMap<String, String> {
    let mut headers = BTreeMap::new();
    headers.insert(
        "X-More-AI-Token".to_string(),
        crate::server_auth::get_session_token().to_string(),
    );
    headers
}

fn bee_tts_log_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("[BeeTTS] Cannot resolve app data dir for logs: {e}"))?
        .join("logs");
    std::fs::create_dir_all(&dir).map_err(|e| {
        format!(
            "[BeeTTS] Cannot create Bee TTS log dir {}: {e}",
            dir.display()
        )
    })?;
    Ok(dir)
}

fn append_launcher_log(log_dir: &Path, line: &str) {
    let path = log_dir.join("bee_tts_launcher.log");
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(
            file,
            "{}\t{}",
            chrono::Utc::now().to_rfc3339(),
            line.replace('\n', " ")
        );
    }
}

fn open_sidecar_log(path: &Path) -> Result<std::fs::File, String> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("[BeeTTS] Cannot open sidecar log {}: {e}", path.display()))
}

fn launch_server(
    script: &ServerScript,
    py: &Path,
    port: u16,
    log_dir: &Path,
) -> Result<(), String> {
    let stdout_path = log_dir.join("bee_tts_stdout.log");
    let stderr_path = log_dir.join("bee_tts_stderr.log");
    let stdout_file = open_sidecar_log(&stdout_path)?;
    let stderr_file = open_sidecar_log(&stderr_path)?;
    append_launcher_log(
        log_dir,
        &format!(
            "launch port={port} script_source={} script_path={} python_path={} stdout_log={} stderr_log={}",
            script.source,
            script.path.display(),
            py.display(),
            stdout_path.display(),
            stderr_path.display()
        ),
    );

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let child = std::process::Command::new(py)
            .arg(&script.path)
            .args(launch_args(port))
            .env("MORE_AI_BEE_TTS_SCRIPT_SOURCE", script.source)
            .env("MORE_AI_BEE_TTS_SCRIPT_PATH", &script.path)
            .env("MORE_AI_BEE_TTS_PYTHON_PATH", py)
            .env("MORE_AI_BEE_TTS_LOG_DIR", log_dir)
            .stdout(Stdio::from(stdout_file))
            .stderr(Stdio::from(stderr_file))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("[BeeTTS] Cannot spawn bee_server.py: {e}"))?;
        let pid = child.id();
        *SERVER_PID
            .lock()
            .map_err(|_| "[BeeTTS] server PID mutex poisoned".to_string())? = Some(pid);
        crate::commands::port_manager::register_owned_process(port, pid, "Bee TTS");
        std::thread::spawn(move || {
            let mut c = child;
            let _ = c.wait();
            crate::commands::port_manager::release_owned_process(port, pid);
            if let Ok(mut slot) = SERVER_PID.lock() {
                if *slot == Some(pid) {
                    *slot = None;
                }
            }
        });
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let child = std::process::Command::new(py)
            .arg(&script.path)
            .args(launch_args(port))
            .env("MORE_AI_BEE_TTS_SCRIPT_SOURCE", script.source)
            .env("MORE_AI_BEE_TTS_SCRIPT_PATH", &script.path)
            .env("MORE_AI_BEE_TTS_PYTHON_PATH", py)
            .env("MORE_AI_BEE_TTS_LOG_DIR", log_dir)
            .stdout(Stdio::from(stdout_file))
            .stderr(Stdio::from(stderr_file))
            .spawn()
            .map_err(|e| format!("[BeeTTS] Cannot spawn bee_server.py: {e}"))?;
        let pid = child.id();
        *SERVER_PID
            .lock()
            .map_err(|_| "[BeeTTS] server PID mutex poisoned".to_string())? = Some(pid);
        crate::commands::port_manager::register_owned_process(port, pid, "Bee TTS");
        std::thread::spawn(move || {
            let mut c = child;
            let _ = c.wait();
            crate::commands::port_manager::release_owned_process(port, pid);
            if let Ok(mut slot) = SERVER_PID.lock() {
                if *slot == Some(pid) {
                    *slot = None;
                }
            }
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

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Start the Bee TTS server.
///
/// 1. If already healthy → Ok (idempotent).
/// 2. Stop the prior app-owned process, if this session started one.
/// 3. Scan for a free port (7874..7893) — skips ghost sockets automatically.
/// 4. Launch bee_server.py with `--port <actual>`.
/// 5. Poll /health up to 20 s.
/// 6. Register the actual port in the central PortRegistry.
#[tauri::command]
pub async fn start_bee_tts_server(app: AppHandle) -> Result<(), String> {
    let _start_guard = SERVER_START_LOCK.lock().await;

    if server_alive().await {
        return Ok(());
    }

    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            let port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
            kill_process(pid);
            crate::commands::port_manager::release_owned_process(port, pid);
        }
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
    let log_dir = bee_tts_log_dir(&app)?;
    launch_server(&script, &py, port, &log_dir)?;
    let _ = crate::startup::append_native_startup_log(
        &app,
        "bee_tts_launch_spawned",
        &format!(
            "port={port} script_source={} script_path={} python_path={} log_dir={}",
            script.source,
            script.path.display(),
            py.display(),
            log_dir.display()
        ),
    );

    // Poll /health — bee_server.py may need a moment to start uvicorn
    for i in 0..20 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if server_alive().await {
            tracing::info!("[BeeTTS] Server ready on port {port} (after {}s)", i + 1);
            append_launcher_log(
                &log_dir,
                &format!("ready port={port} after_seconds={}", i + 1),
            );
            let _ = crate::startup::append_native_startup_log(
                &app,
                "bee_tts_ready",
                &format!("port={port} after_seconds={}", i + 1),
            );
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

    append_launcher_log(
        &log_dir,
        &format!("startup_timeout port={port} waited_seconds=20"),
    );
    let _ = crate::startup::append_native_startup_log(
        &app,
        "bee_tts_startup_timeout",
        &format!(
            "port={port} waited_seconds=20 log_dir={}",
            log_dir.display()
        ),
    );

    Err(format!(
        "Bee TTS server (port {port}) did not respond within 20 s. \
         Possible causes: Python missing required packages (fastapi, uvicorn, edge-tts), \
         antivirus blocking the process, or an unexpected crash. \
         Check Python PATH and package installation."
    ))
}

/// Kill the Bee TTS server by its app-owned stored PID.
#[tauri::command]
pub async fn stop_bee_tts_server() -> Result<(), String> {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            kill_process(pid);
            let port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
            crate::commands::port_manager::release_owned_process(port, pid);
        }
    }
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

/// Return the per-session header required by bee_server.py loopback endpoints.
#[tauri::command]
pub fn bee_tts_auth_headers() -> BTreeMap<String, String> {
    auth_headers_map()
}

#[tauri::command]
pub async fn bee_tts_live_diagnostics_gate(
    app: AppHandle,
) -> Result<BeeTtsLiveDiagnosticsGateReport, String> {
    let mut report = BeeTtsLiveDiagnosticsGateReport {
        ok: false,
        port: SERVER_PORT_ACTUAL.load(Ordering::SeqCst),
        diagnostics_status: None,
        diagnostics_server: None,
        speak_status: None,
        audio_bytes: 0,
        engine_header: None,
        script_source: None,
        log_dir: None,
        failure: None,
    };

    if let Err(e) = start_bee_tts_server(app).await {
        report.failure = Some(format!("start_bee_tts_server failed: {e}"));
        return Ok(report);
    }

    let port = SERVER_PORT_ACTUAL.load(Ordering::SeqCst);
    report.port = port;
    let client = crate::commands::python_sidecar::auth_client(Duration::from_secs(20))?;

    let diagnostics_response = match client
        .get(server_url_for_port(port, "/diagnostics"))
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) => {
            report.failure = Some(format!("/diagnostics request failed: {e}"));
            return Ok(report);
        }
    };
    report.diagnostics_status = Some(diagnostics_response.status().as_u16());
    if !diagnostics_response.status().is_success() {
        report.failure = Some(format!(
            "/diagnostics returned HTTP {}",
            diagnostics_response.status().as_u16()
        ));
        return Ok(report);
    }

    let diagnostics_json: serde_json::Value = match diagnostics_response.json().await {
        Ok(value) => value,
        Err(e) => {
            report.failure = Some(format!("/diagnostics returned invalid JSON: {e}"));
            return Ok(report);
        }
    };
    report.diagnostics_server = diagnostics_json
        .get("server")
        .and_then(|value| value.as_str())
        .map(ToOwned::to_owned);
    report.script_source = diagnostics_json
        .get("script_source")
        .and_then(|value| value.as_str())
        .map(ToOwned::to_owned);
    report.log_dir = diagnostics_json
        .get("log_dir")
        .and_then(|value| value.as_str())
        .map(ToOwned::to_owned);
    if report.diagnostics_server.as_deref() != Some("online") {
        report.failure = Some(format!(
            "/diagnostics did not report server=online (got {:?})",
            report.diagnostics_server
        ));
        return Ok(report);
    }

    let speak_response = match client
        .post(server_url_for_port(port, "/speak"))
        .json(&serde_json::json!({ "text": "DugBee live diagnostics gate." }))
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) => {
            report.failure = Some(format!("/speak request failed: {e}"));
            return Ok(report);
        }
    };
    report.speak_status = Some(speak_response.status().as_u16());
    report.engine_header = speak_response
        .headers()
        .get("X-More-AI-TTS-Engine")
        .and_then(|value| value.to_str().ok())
        .map(ToOwned::to_owned);
    if !speak_response.status().is_success() {
        report.failure = Some(format!(
            "/speak returned HTTP {}",
            speak_response.status().as_u16()
        ));
        return Ok(report);
    }

    let audio = match speak_response.bytes().await {
        Ok(bytes) => bytes,
        Err(e) => {
            report.failure = Some(format!("/speak audio body read failed: {e}"));
            return Ok(report);
        }
    };
    report.audio_bytes = audio.len();
    if report.audio_bytes < 64 {
        report.failure = Some(format!(
            "/speak returned too little audio: {} bytes",
            report.audio_bytes
        ));
        return Ok(report);
    }
    if report
        .engine_header
        .as_deref()
        .unwrap_or("")
        .trim()
        .is_empty()
    {
        report.failure = Some("/speak did not include X-More-AI-TTS-Engine".to_string());
        return Ok(report);
    }

    report.ok = true;
    Ok(report)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dynamic_port_url_uses_the_actual_selected_port() {
        assert_eq!(
            server_url_for_port(7893, "/health"),
            "http://127.0.0.1:7893/health"
        );
    }

    #[test]
    fn launch_args_pass_session_token_to_python_sidecar() {
        let args = launch_args(7893);
        assert!(args.windows(2).any(|pair| pair == ["--port", "7893"]));
        assert!(
            args.windows(2)
                .any(|pair| pair[0] == "--token"
                    && pair[1] == crate::server_auth::get_session_token())
        );
    }

    #[test]
    fn frontend_auth_headers_use_shared_session_token() {
        let headers = auth_headers_map();
        assert_eq!(
            headers.get("X-More-AI-Token").map(String::as_str),
            Some(crate::server_auth::get_session_token())
        );
    }

    #[tokio::test]
    async fn health_probe_sends_session_token_to_loopback_fixture() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback fixture");
        let addr = listener.local_addr().expect("fixture addr");
        let token = crate::server_auth::get_session_token().to_string();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept fixture request");
            let mut buf = vec![0_u8; 4096];
            let n = socket.read(&mut buf).await.expect("read fixture request");
            let request = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
            assert!(request.contains("x-more-ai-token:"));
            assert!(request.contains(&token.to_ascii_lowercase()));
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 15\r\n\r\n{\"status\":\"ok\"}",
                )
                .await
                .expect("write fixture response");
        });

        assert!(server_alive_at(&format!("http://{addr}/health")).await);
        server.await.expect("fixture task");
    }
}
