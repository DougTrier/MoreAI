// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ollama_server.rs — Ollama server lifecycle management
//! ======================================================
//! Start/stop the local Ollama server from the UI.
//! Stdout/stderr stream to the frontend as "ollama:log" events.
//! Status changes emit "ollama:status": { running: bool }
//!
//! Self-healing:
//!   restart_ollama_service  — restarts the MoreAI-owned Ollama process, polls until healthy
//!   start_ollama_watchdog   — background loop: every 30s checks /api/tags; auto-restarts
//!                             if unresponsive so crashed Ollama is invisible to the user

use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCmd;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);
// AUDIT-MED-012: Mutex<u32> → AtomicU32 — single numeric value, no composite struct.
// pub(crate) so colosseum_engine can read the current parallelism setting.
pub(crate) static NUM_PARALLEL: AtomicU32 = AtomicU32::new(1);
const MIN_NUM_PARALLEL: u32 = 1;
const MAX_NUM_PARALLEL: u32 = 8;
// Starts true — Ollama never auto-restarts unless the user explicitly starts it.
// Cleared only when the user clicks Start. Set again when the user clicks Stop.
static USER_STOPPED: AtomicBool = AtomicBool::new(true);

pub const OLLAMA_BASE: &str = "http://127.0.0.1:11434";

fn ollama_executable() -> String {
    #[cfg(target_os = "windows")]
    {
        let mut candidates: Vec<String> = Vec::new();
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(
                std::path::PathBuf::from(local_app_data)
                    .join("Programs")
                    .join("Ollama")
                    .join("ollama.exe")
                    .to_string_lossy()
                    .to_string(),
            );
        }
        candidates.push(r"C:\Program Files\Ollama\ollama.exe".to_string());
        candidates.push(r"C:\Program Files (x86)\Ollama\ollama.exe".to_string());

        for candidate in candidates {
            if std::path::Path::new(&candidate).exists() {
                return candidate;
            }
        }
    }

    "ollama".to_string()
}

fn ollama_tokio_command() -> TokioCmd {
    TokioCmd::new(ollama_executable())
}

fn supported_num_parallel(requested: Option<u32>) -> u32 {
    requested
        .unwrap_or(MIN_NUM_PARALLEL)
        .clamp(MIN_NUM_PARALLEL, MAX_NUM_PARALLEL)
}

fn emit_log(app: &tauri::AppHandle, line: impl Into<String>) {
    let _ = app.emit("ollama:log", serde_json::json!({ "line": line.into() }));
}

fn emit_status(app: &tauri::AppHandle, running: bool) {
    let _ = app.emit("ollama:status", serde_json::json!({ "running": running }));
}

/// Start Ollama with an optional concurrent-model count.
/// `num_parallel` sets OLLAMA_NUM_PARALLEL (default 1).
/// The value is remembered so watchdog auto-recovery reuses it.
#[tauri::command]
pub async fn start_ollama_server(
    app: tauri::AppHandle,
    num_parallel: Option<u32>,
) -> Result<(), String> {
    USER_STOPPED.store(false, Ordering::Relaxed);

    if SERVER_PID
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .is_some()
    {
        emit_log(&app, "[More AI] Ollama is already running.");
        return Ok(());
    }

    let parallel = supported_num_parallel(num_parallel);
    NUM_PARALLEL.store(parallel, Ordering::Relaxed);

    emit_log(
        &app,
        format!("[More AI] Starting Ollama server (OLLAMA_NUM_PARALLEL={parallel})…"),
    );

    let mut command = ollama_tokio_command();
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let mut child = command
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .env("OLLAMA_KEEP_ALIVE", "30m")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!("Could not start Ollama (is it installed?): {e}");
            let _ = app.emit("ollama:log", serde_json::json!({ "line": msg.clone() }));
            msg
        })?;

    let pid = child.id().unwrap_or(0);
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    emit_log(
        &app,
        format!("[More AI] Ollama process launched (PID {pid}), waiting for health…"),
    );

    // Stream stderr — Ollama writes most output here
    if let Some(stderr) = child.stderr.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }

    // Stream stdout
    if let Some(stdout) = child.stdout.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }

    // Watch for process exit and clean up PID
    let app_exit = app.clone();
    tokio::spawn(async move {
        let status = child.wait().await;
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        match status {
            Ok(s) => emit_log(&app_exit, format!("[More AI] Ollama stopped (exit: {s})")),
            Err(e) => emit_log(&app_exit, format!("[More AI] Ollama wait error: {e}")),
        }
        emit_status(&app_exit, false);
    });

    // Startup health check — poll /api/tags up to 10 s before confirming ready.
    let health_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if health_client
            .get(&format!("{OLLAMA_BASE}/api/tags"))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            emit_log(&app, "[More AI] Ollama is ready.");
            emit_status(&app, true);
            return Ok(());
        }
    }

    // Process started but didn't respond within 10 s — might still be warming up.
    emit_log(
        &app,
        "[More AI] Warning: Ollama started but did not become healthy within 30 s.",
    );
    emit_status(&app, false);
    Err("Ollama started but did not become healthy within 30 seconds.".to_string())
}

/// Called from the window-close handler — kills Ollama only if this session started it.
/// Does NOT sweep by name so externally-running Ollama instances are left alone.
pub fn kill_ollama_on_exit() {
    let pid = *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if let Some(pid) = pid {
        kill_pid(pid);
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
    }
}

#[tauri::command]
pub fn stop_ollama_server(app: tauri::AppHandle) -> Result<(), String> {
    USER_STOPPED.store(true, Ordering::Relaxed);
    emit_log(&app, "[More AI] Stopping Ollama server…");

    let pid = *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });

    if let Some(pid) = pid {
        kill_pid(pid);
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
    } else {
        emit_log(
            &app,
            "[More AI] No More AI-owned Ollama process is running; external Ollama processes were left alone.",
        );
    }

    emit_log(&app, "[More AI] Ollama server stopped.");
    emit_status(&app, false);
    Ok(())
}

#[tauri::command]
pub fn force_stop_all_ollama(app: tauri::AppHandle) -> Result<(), String> {
    USER_STOPPED.store(true, Ordering::Relaxed);
    emit_log(
        &app,
        "[More AI] Force stopping all Ollama processes on this machine...",
    );
    kill_by_name_force_sweep();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = None;
    emit_log(
        &app,
        "[More AI] Force stop requested for all Ollama processes.",
    );
    emit_status(&app, false);
    Ok(())
}

#[tauri::command]
pub fn get_ollama_server_running() -> bool {
    SERVER_PID
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .is_some()
}

/// Called automatically before any swarm or chat that contains Ollama models.
///
/// 1. Pings `/api/tags` — if Ollama is already healthy (our process OR the tray app OR
///    an external service), returns immediately so there's no visible delay.
/// 2. Otherwise starts `ollama serve` and polls up to 15 s.
/// 3. Emits `ollama:auto_starting` → `ollama:status { running: true }` so the UI can
///    show a brief "Starting Ollama…" indicator.
///
/// This is idempotent: calling it when Ollama is already up is a no-op.
pub async fn ensure_ollama_running(app: &tauri::AppHandle) -> Result<(), String> {
    // Step 1: fast health ping — works even when started externally
    let probe = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;

    if probe
        .get(&format!("{OLLAMA_BASE}/api/tags"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
    {
        // Already healthy — nothing to do
        return Ok(());
    }

    // Step 2: not healthy → auto-start
    emit_log(
        app,
        "[More AI] Ollama not running — auto-starting for swarm…",
    );
    let _ = app.emit("ollama:auto_starting", ());

    USER_STOPPED.store(false, Ordering::Relaxed);

    // If we already have a PID but health failed, the process died — clear it.
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = None;

    let parallel = NUM_PARALLEL.load(Ordering::Relaxed);

    let mut command = ollama_tokio_command();
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let mut child = command
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .env("OLLAMA_KEEP_ALIVE", "30m")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!("Could not auto-start Ollama (is it installed and on PATH?): {e}");
            let _ = app.emit("ollama:log", serde_json::json!({ "line": msg.clone() }));
            msg
        })?;

    let pid = child.id().unwrap_or(0);
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    emit_log(
        app,
        format!("[More AI] Ollama auto-started (PID {pid}), waiting for health…"),
    );

    // Stream stderr in background
    if let Some(stderr) = child.stderr.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }
    if let Some(stdout) = child.stdout.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }

    // Watch exit
    let app_exit = app.clone();
    tokio::spawn(async move {
        let _ = child.wait().await;
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        emit_status(&app_exit, false);
    });

    // Poll health up to 30 s.
    let health = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if health
            .get(&format!("{OLLAMA_BASE}/api/tags"))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            emit_log(app, "[More AI] Ollama ready.");
            emit_status(app, true);
            // The frontend calls prewarm_ollama_model when the user selects a model,
            // so by the time they send their first message the specific model is already
            // loaded. No blind tags[0] warm-up here — that loaded the wrong model.
            return Ok(());
        }
    }

    emit_log(
        app,
        "[More AI] Warning: Ollama auto-started but did not become healthy within 30 s.",
    );
    emit_status(app, false);
    Err("Ollama auto-started but did not become healthy within 30 seconds.".to_string())
}

// ── Platform kill helpers ─────────────────────────────────────────────────────

fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut command = std::process::Command::new("taskkill");
        crate::commands::process_utils::hide_window(&mut command);
        let _ = command.args(["/F", "/PID", &pid.to_string()]).output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .output();
    }
}

fn kill_by_name_force_sweep() {
    #[cfg(target_os = "windows")]
    {
        let mut command = std::process::Command::new("taskkill");
        crate::commands::process_utils::hide_window(&mut command);
        let _ = command.args(["/F", "/IM", "ollama.exe"]).output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("pkill").arg("ollama").output();
    }
}

// ── restart_ollama_service ────────────────────────────────────────────────────
// Called by the frontend when it detects a stuck generation (60s timeout).
// Stops only the MoreAI-owned Ollama process, starts a fresh server, and polls until healthy.
// Emits ollama:recovering / ollama:recovered so the UI can show brief status.
#[tauri::command]
pub async fn restart_ollama_service(app: tauri::AppHandle) -> Result<(), String> {
    USER_STOPPED.store(false, Ordering::Relaxed);
    emit_log(&app, "[More AI] Auto-recovering Ollama…");
    let _ = app.emit("ollama:recovering", ());

    let pid = *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });

    if let Some(pid) = pid {
        kill_pid(pid);
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        emit_log(
            &app,
            "[More AI] Restart stopped the More AI-owned Ollama process.",
        );
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    } else {
        emit_log(
            &app,
            "[More AI] Restart found no More AI-owned Ollama process; external Ollama processes were left alone.",
        );
    }

    emit_status(&app, false);

    let parallel = NUM_PARALLEL.load(Ordering::Relaxed);
    let mut command = ollama_tokio_command();
    crate::commands::process_utils::hide_window_tokio(&mut command);
    let child = command
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .env("OLLAMA_KEEP_ALIVE", "30m")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start Ollama: {e}"))?;

    let pid = child.id().unwrap_or(0);
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);

    // Watch for unexpected exit
    let app2 = app.clone();
    tokio::spawn(async move {
        let mut c = child;
        let _ = c.wait().await;
        *SERVER_PID.lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        emit_status(&app2, false);
    });

    // Poll until healthy — max 20s
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if client
            .get(&format!("{OLLAMA_BASE}/api/tags"))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            emit_status(&app, true);
            let _ = app.emit("ollama:recovered", ());
            emit_log(&app, "[More AI] Ollama recovered.");
            return Ok(());
        }
    }

    Err("Ollama did not become healthy within 30 seconds".to_string())
}

/// Pre-warm a specific Ollama model by sending an empty prompt in the background.
/// Returns immediately — the warm-up runs in a spawned task so the caller is never blocked.
/// Call this when the user selects a model in the UI so the model is loaded into
/// VRAM/RAM while they type their message rather than after they hit Send.
#[tauri::command]
pub async fn prewarm_ollama_model(app: tauri::AppHandle, model_name: String) -> Result<(), String> {
    tokio::spawn(async move {
        if let Err(e) = ensure_ollama_running(&app).await {
            emit_log(
                &app,
                format!("[More AI] Ollama prewarm skipped for {model_name}: {e}"),
            );
            return;
        }
        let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
        else {
            return;
        };
        let _ = client
            .post(&format!("{OLLAMA_BASE}/api/generate"))
            .json(&serde_json::json!({
                "model": model_name,
                "prompt": "",
                "stream": false,
                "keep_alive": "30m"
            }))
            .send()
            .await;
    });
    Ok(())
}

/// Immediately unload an Ollama model from VRAM/RAM by sending keep_alive:0.
/// Returns immediately after the request is sent (background).
/// Used by the Talk To selector "Release" button so voice brain models
/// don't sit in VRAM while Chat/IDE are trying to use it.
#[tauri::command]
pub async fn release_ollama_model(model_name: String) -> Result<(), String> {
    tokio::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
        else {
            return;
        };
        let _ = client
            .post(&format!("{OLLAMA_BASE}/api/generate"))
            .json(&serde_json::json!({
                "model": model_name,
                "prompt": "",
                "stream": false,
                "keep_alive": 0
            }))
            .send()
            .await;
    });
    Ok(())
}

// ── start_ollama_watchdog ─────────────────────────────────────────────────────
// Background task started at app launch. Every 30s it pings /api/tags.
// Auto-recovers if unresponsive, whether Ollama was started by the app or externally.
// Tracks last-known health so it can detect externally-started Ollama going down.
pub fn start_ollama_watchdog(app: tauri::AppHandle) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .expect("valid reqwest client config");

        let mut was_healthy = false;

        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;

            // Skip if user explicitly stopped
            if USER_STOPPED.load(Ordering::Relaxed) {
                was_healthy = false;
                continue;
            }

            let ok = client
                .get(&format!("{OLLAMA_BASE}/api/tags"))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);

            if ok {
                was_healthy = true;
                continue;
            }

            // Only auto-recover if we own the process OR we previously saw it healthy.
            // Prevents spurious restarts when the user never started Ollama at all.
            let we_own_it = SERVER_PID
                .lock()
                .unwrap_or_else(|e| {
                    eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                    e.into_inner()
                })
                .is_some();

            if !we_own_it && !was_healthy {
                continue;
            }

            if !ok {
                emit_log(&app, "[Watchdog] Ollama unresponsive — auto-recovering…");
                let _ = restart_ollama_service(app.clone()).await;
            }
        }
    });
}

// ── Silent in-app Ollama installer ───────────────────────────────────────────

/// Download the Ollama Windows installer and run it silently.
/// Emits `ollama:install_progress` events: { stage: string, pct: u8 }
/// Emits `ollama:status` when the install is confirmed running.
/// Does nothing on non-Windows targets.
#[tauri::command]
pub async fn download_and_install_ollama(
    app: tauri::AppHandle,
    confirmed_external_download: Option<bool>,
) -> Result<(), String> {
    if confirmed_external_download != Some(true) {
        return Err("Installing Ollama downloads OllamaSetup.exe from https://ollama.com/download. Confirm the external download before continuing.".to_string());
    }

    #[cfg(not(target_os = "windows"))]
    return Err("Auto-install is only supported on Windows. Please install Ollama manually from https://ollama.com/download".into());

    #[cfg(target_os = "windows")]
    {
        use tokio::io::AsyncWriteExt;

        let emit_progress = |stage: &str, pct: u8| {
            let _ = app.emit(
                "ollama:install_progress",
                serde_json::json!({ "stage": stage, "pct": pct }),
            );
        };

        // ── 1. Download ───────────────────────────────────────────────────────
        emit_progress("Downloading Ollama installer…", 0);

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;

        let mut response = client
            .get("https://ollama.com/download/OllamaSetup.exe")
            .header("User-Agent", "More-AI-by-Trier-OS/1.0")
            .send()
            .await
            .map_err(|e| format!("Download failed: {e}"))?;

        let total = response.content_length().unwrap_or(0);
        let tmp_path = std::env::temp_dir().join("OllamaSetup_MoreAI.exe");
        let mut file = tokio::fs::File::create(&tmp_path)
            .await
            .map_err(|e| format!("Cannot write installer: {e}"))?;

        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 0;

        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| format!("Download error: {e}"))?
        {
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Write error: {e}"))?;
            downloaded += chunk.len() as u64;
            if total > 0 {
                let pct = ((downloaded * 85) / total) as u8; // 0-85% = download phase
                if pct != last_pct {
                    last_pct = pct;
                    emit_progress("Downloading Ollama installer…", pct);
                }
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("Flush error: {e}"))?;
        drop(file);

        // ── 2. Run silently ───────────────────────────────────────────────────
        emit_progress("Installing Ollama…", 87);

        let mut install_cmd = std::process::Command::new(&tmp_path);
        crate::commands::process_utils::hide_window(&mut install_cmd);
        let status = install_cmd
            .args(["/SILENT", "/NORESTART"])
            .status()
            .map_err(|e| format!("Installer failed to launch: {e}"))?;

        let _ = std::fs::remove_file(&tmp_path);

        if !status.success() {
            return Err(format!(
                "Ollama installer exited with code {:?}",
                status.code()
            ));
        }

        // ── 3. Confirm running ────────────────────────────────────────────────
        emit_progress("Starting Ollama…", 95);

        let client2 = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;

        for _ in 0..10 {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let ok = client2
                .get(&format!("{OLLAMA_BASE}/api/tags"))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);
            if ok {
                emit_status(&app, true);
                emit_progress("Ollama ready", 100);
                return Ok(());
            }
        }

        // Installed but not yet running — user can start manually from the UI
        emit_progress("Installed — click Start Ollama to begin", 100);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ollama_parallelism_defaults_to_one_when_missing() {
        assert_eq!(supported_num_parallel(None), 1);
    }

    #[test]
    fn ollama_parallelism_floors_zero_to_one() {
        assert_eq!(supported_num_parallel(Some(0)), 1);
    }

    #[test]
    fn ollama_parallelism_preserves_supported_values() {
        assert_eq!(supported_num_parallel(Some(4)), 4);
        assert_eq!(supported_num_parallel(Some(8)), 8);
    }

    #[test]
    fn ollama_parallelism_caps_excessive_direct_ipc_values() {
        assert_eq!(supported_num_parallel(Some(9)), 8);
        assert_eq!(supported_num_parallel(Some(u32::MAX)), 8);
    }
}
