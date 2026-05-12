// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ollama_server.rs — Ollama server lifecycle management
//! ======================================================
//! Start/stop the local Ollama server from the UI.
//! Stdout/stderr stream to the frontend as "ollama:log" events.
//! Status changes emit "ollama:status": { running: bool }
//!
//! Self-healing:
//!   restart_ollama_service  — kills all ollama procs, starts fresh, polls until healthy
//!   start_ollama_watchdog   — background loop: every 30s checks /api/tags; auto-restarts
//!                             if unresponsive so crashed Ollama is invisible to the user

use std::process::Stdio;
use std::sync::Mutex;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCmd;
use tauri::Emitter;

static SERVER_PID:      Mutex<Option<u32>> = Mutex::new(None);
// Remembered across restarts so the watchdog auto-recovery uses the same setting.
static NUM_PARALLEL:    Mutex<u32>         = Mutex::new(1);

const OLLAMA_BASE: &str = "http://localhost:11434";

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
    app:          tauri::AppHandle,
    num_parallel: Option<u32>,
) -> Result<(), String> {
    if SERVER_PID.lock().unwrap().is_some() {
        emit_log(&app, "[More AI] Ollama is already running.");
        return Ok(());
    }

    let parallel = num_parallel.unwrap_or(1).max(1);
    *NUM_PARALLEL.lock().unwrap() = parallel;

    emit_log(&app, format!("[More AI] Starting Ollama server (OLLAMA_NUM_PARALLEL={parallel})…"));

    let mut child = TokioCmd::new("ollama")
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!("Could not start Ollama (is it installed?): {e}");
            let _ = app.emit("ollama:log", serde_json::json!({ "line": msg.clone() }));
            msg
        })?;

    let pid = child.id().unwrap_or(0);
    *SERVER_PID.lock().unwrap() = Some(pid);
    emit_log(&app, format!("[More AI] Ollama process launched (PID {pid}), waiting for health…"));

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
        *SERVER_PID.lock().unwrap() = None;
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

    for _ in 0..10 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if health_client
            .get(&format!("{OLLAMA_BASE}/api/tags"))
            .send().await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            emit_log(&app, "[More AI] Ollama is ready.");
            emit_status(&app, true);
            return Ok(());
        }
    }

    // Process started but didn't respond within 10 s — might still be warming up.
    emit_log(&app, "[More AI] Warning: Ollama started but did not respond within 10 s.");
    emit_status(&app, true);
    Ok(())
}

#[tauri::command]
pub fn stop_ollama_server(app: tauri::AppHandle) -> Result<(), String> {
    emit_log(&app, "[More AI] Stopping Ollama server…");

    let pid = *SERVER_PID.lock().unwrap();

    if let Some(pid) = pid {
        kill_pid(pid);
        *SERVER_PID.lock().unwrap() = None;
    } else {
        // No tracked PID — kill any running ollama process
        kill_by_name();
    }

    emit_log(&app, "[More AI] Ollama server stopped.");
    emit_status(&app, false);
    Ok(())
}

#[tauri::command]
pub fn get_ollama_server_running() -> bool {
    SERVER_PID.lock().unwrap().is_some()
}

// ── Platform kill helpers ─────────────────────────────────────────────────────

fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .output();
    }
}

fn kill_by_name() {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/IM", "ollama.exe"])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("pkill").arg("ollama").output();
    }
}

// ── restart_ollama_service ────────────────────────────────────────────────────
// Called by the frontend when it detects a stuck generation (60s timeout).
// Kills all ollama processes, starts a fresh server, and polls until healthy.
// Emits ollama:recovering / ollama:recovered so the UI can show brief status.
#[tauri::command]
pub async fn restart_ollama_service(app: tauri::AppHandle) -> Result<(), String> {
    emit_log(&app, "[More AI] Auto-recovering Ollama…");
    let _ = app.emit("ollama:recovering", ());

    kill_by_name();
    *SERVER_PID.lock().unwrap() = None;
    emit_status(&app, false);

    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;

    let parallel = *NUM_PARALLEL.lock().unwrap();
    let child = TokioCmd::new("ollama")
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start Ollama: {e}"))?;

    let pid = child.id().unwrap_or(0);
    *SERVER_PID.lock().unwrap() = Some(pid);

    // Watch for unexpected exit
    let app2 = app.clone();
    tokio::spawn(async move {
        let mut c = child;
        let _ = c.wait().await;
        *SERVER_PID.lock().unwrap() = None;
        emit_status(&app2, false);
    });

    // Poll until healthy — max 20s
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    for _ in 0..20 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if client.get(&format!("{OLLAMA_BASE}/api/tags"))
            .send().await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            emit_status(&app, true);
            let _ = app.emit("ollama:recovered", ());
            emit_log(&app, "[More AI] Ollama recovered.");
            return Ok(());
        }
    }

    Err("Ollama did not become healthy within 20 seconds".to_string())
}

// ── start_ollama_watchdog ─────────────────────────────────────────────────────
// Background task started at app launch. Every 30s it pings /api/tags.
// If Ollama stops responding and we own the process, it auto-restarts silently.
pub fn start_ollama_watchdog(app: tauri::AppHandle) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();

        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;

            // Only watch processes we started
            if SERVER_PID.lock().unwrap().is_none() {
                continue;
            }

            let ok = client.get(&format!("{OLLAMA_BASE}/api/tags"))
                .send().await
                .map(|r| r.status().is_success())
                .unwrap_or(false);

            if !ok {
                emit_log(&app, "[Watchdog] Ollama unresponsive — auto-recovering…");
                let _ = restart_ollama_service(app.clone()).await;
            }
        }
    });
}
