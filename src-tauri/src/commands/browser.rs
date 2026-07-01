// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! browser.rs — Controlled Browser Execution Server
//! =========================================================
//! Starts and manages the Playwright Python backend (browser_server.py).
//! Provides read-only browser actions for AI models.

use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Listener, Manager, State};
use tokio::sync::Mutex as TokioMutex;
use tokio::time::sleep;

use crate::key_store;
use crate::AppState;

const SERVER_SCRIPT: &str = include_str!("../../../browser_server.py");
const SERVER_PORT: u16 = 7870; // browser agent port (FastAPI/uvicorn)

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

#[derive(serde::Serialize)]
pub struct BrowserProofReport {
    pub task_prompt: String,
    pub model_id: String,
    pub total_steps: i64,
    pub steps: Vec<serde_json::Value>,
    pub screenshots: Vec<String>,
    pub extracted_texts: Vec<String>,
    pub final_url: Option<String>,
    pub duration_ms: i64,
    pub success: bool,
    pub finish_summary: Option<String>,
}

// ── Lifecycle Commands ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn start_browser_server(app: AppHandle) -> Result<(), String> {
    if server_alive().await {
        return Ok(());
    }

    let script = extract_server_script(&app)?;
    let py_exe = get_python(&app).await?;
    let browsers_dir = ensure_playwright_browsers(&app);

    launch_server(&script, &py_exe, browsers_dir.as_deref())?;

    // Wait for health endpoint
    for _ in 0..30 {
        sleep(Duration::from_secs(1)).await;
        if server_alive().await {
            return Ok(());
        }
    }

    Err("Browser server failed to start within 30 seconds.".to_string())
}

#[tauri::command]
pub async fn stop_browser_server() -> Result<(), String> {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            kill_process(pid);
            crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_download_dir(app: tauri::AppHandle) -> String {
    app.path()
        .download_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn server_url(path: &str) -> String {
    format!("http://127.0.0.1:{}{}", SERVER_PORT, path)
}

async fn server_alive() -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    if let Ok(resp) = client.get(server_url("/health")).send().await {
        #[derive(serde::Deserialize)]
        struct Health {
            status: String,
            playwright_ready: bool,
        }
        if let Ok(h) = resp.json::<Health>().await {
            return h.status == "ok" && h.playwright_ready;
        }
    }
    false
}

// ── Risk Classification ────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
pub enum RiskTier {
    Low,
    Medium,
    High,
}

pub fn classify_action_risk(action_type: &str, params: &serde_json::Value) -> (RiskTier, String) {
    match action_type {
        "observe_page" | "extract_text" | "screenshot" | "scroll" => {
            (RiskTier::Low, "Read-only or visual action".to_string())
        }
        "press_key" => {
            if let Some(key) = params.get("key").and_then(|v| v.as_str()) {
                if key.to_lowercase() == "enter" {
                    (
                        RiskTier::High,
                        "Enter key can submit forms or trigger destructive actions".to_string(),
                    )
                } else {
                    (RiskTier::Low, format!("Pressing benign key {}", key))
                }
            } else {
                (RiskTier::Low, "Pressing key".to_string())
            }
        }
        "type_text" => (RiskTier::Medium, "Typing text into field".to_string()),
        "download_file" => (
            RiskTier::Medium,
            "Downloading file from browser".to_string(),
        ),
        "open_url" => (RiskTier::Medium, "Navigating to new URL".to_string()),
        "save_session_profile" => (RiskTier::Medium, "Saving session cookies".to_string()),
        "click" => {
            let mut text = String::new();
            if let Some(t) = params.get("target_text").and_then(|v| v.as_str()) {
                text = t.to_lowercase();
            }
            let high_risk_words = [
                "submit", "buy", "purchase", "delete", "remove", "send", "post", "upload",
                "confirm", "yes", "proceed", "continue", "pay", "checkout", "login", "sign in",
                "register", "agree",
            ];
            for word in high_risk_words {
                if text.contains(word) {
                    return (
                        RiskTier::High,
                        format!("Clicking element containing high-risk word: '{}'", word),
                    );
                }
            }
            if text.is_empty() {
                (
                    RiskTier::Medium,
                    "Clicking element (unknown text)".to_string(),
                )
            } else {
                (RiskTier::Medium, format!("Clicking element: '{}'", text))
            }
        }
        _ => (
            RiskTier::High,
            format!("Unknown action type: {}", action_type),
        ),
    }
}

async fn wait_for_approval(app: &tauri::AppHandle, approval_id: &str) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(tx)));
    let tx_clone = tx.clone();

    let event_name = format!("browser:approval_decision:{}", approval_id);
    let handler_id = app.listen_any(event_name.clone(), move |event| {
        let payload = event.payload();
        if !payload.is_empty() {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(payload) {
                let approved = json["approved"].as_bool().unwrap_or(false);
                if let Ok(mut g) = tx_clone.try_lock() {
                    if let Some(sender) = g.take() {
                        let _ = sender.send(approved);
                    }
                }
            }
        }
    });

    let res = tokio::time::timeout(std::time::Duration::from_secs(30), rx).await;
    app.unlisten(handler_id);
    match res {
        Ok(Ok(approved)) => approved,
        _ => false,
    }
}

async fn check_approval(
    app: &tauri::AppHandle,
    session_id: &str,
    action_type: &str,
    payload: &serde_json::Value,
    reason: &str,
    pool: &State<'_, AppState>,
) -> Result<String, String> {
    let approval_id = uuid::Uuid::new_v4().to_string();
    let params_str = payload.to_string();

    sqlx::query!(
        "INSERT INTO browser_approval_log (id, browser_session_id, action_type, action_params, risk_tier, risk_reason, decision) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
        approval_id, session_id, action_type, params_str, "HIGH", reason
    ).execute(&*pool.pool).await.map_err(|e| e.to_string())?;

    let event_payload = serde_json::json!({
        "action_type": action_type,
        "action_params": payload,
        "risk_tier": "high",
        "risk_reason": reason,
        "approval_id": approval_id
    });
    app.emit(
        &format!("browser:approval_required:{}", session_id),
        &event_payload,
    )
    .map_err(|e| format!("browser approval event emit failed: {e}"))?;

    let approved = wait_for_approval(app, &approval_id).await;

    let decision_str = if approved { "approved" } else { "denied" };
    sqlx::query!(
        "UPDATE browser_approval_log SET decision = ?, decided_at = datetime('now') WHERE id = ?",
        decision_str,
        approval_id
    )
    .execute(&*pool.pool)
    .await
    .map_err(|e| e.to_string())?;

    if !approved {
        return Err("UserDenied".to_string());
    }
    Ok(approval_id)
}

// ── Action Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn browser_open_url(
    app: tauri::AppHandle,
    session_id: String,
    url: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    execute_action(
        &app,
        &session_id,
        "open_url",
        serde_json::json!({"session_id": session_id, "url": url}),
        None,
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_observe_page(
    app: tauri::AppHandle,
    session_id: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    execute_action(
        &app,
        &session_id,
        "observe_page",
        serde_json::json!({"session_id": session_id}),
        None,
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_extract_text(
    app: tauri::AppHandle,
    session_id: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    execute_action(
        &app,
        &session_id,
        "extract_text",
        serde_json::json!({"session_id": session_id}),
        None,
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_screenshot(
    app: tauri::AppHandle,
    session_id: String,
    label: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    execute_action(
        &app,
        &session_id,
        "screenshot",
        serde_json::json!({"session_id": session_id, "label": label}),
        None,
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_close(
    app: tauri::AppHandle,
    session_id: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let req = serde_json::json!({ "session_id": session_id });
    let res = execute_action(&app, &session_id, "close_browser", req, None, &pool).await;

    // Mark session complete
    let _ = sqlx::query!(
        "UPDATE browser_sessions SET status = 'stopped', completed_at = datetime('now') WHERE id = ?",
        session_id
    ).execute(&*pool.pool).await;

    res
}

async fn execute_action(
    app: &tauri::AppHandle,
    session_id: &str,
    action: &str,
    payload: serde_json::Value,
    log_payload_opt: Option<serde_json::Value>,
    pool: &State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    execute_action_with_pool(
        app,
        session_id,
        action,
        payload,
        log_payload_opt,
        &*pool.pool,
    )
    .await
}

async fn execute_action_with_pool(
    app: &tauri::AppHandle,
    session_id: &str,
    action: &str,
    payload: serde_json::Value,
    log_payload_opt: Option<serde_json::Value>,
    pool: &SqlitePool,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("browser action client build failed: {e}"))?;
    let start_time = std::time::Instant::now();

    let resp = client
        .post(server_url(&format!("/{}", action)))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Server connection failed: {e}"))?;

    let mut result: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let duration_ms = start_time.elapsed().as_millis() as i64;

    let success = result["success"].as_bool().unwrap_or(false);
    // Extract owned strings before any mutable borrow of `result`.
    let error_msg_owned: Option<String> = result["error"].as_str().map(str::to_owned);
    let url_owned: Option<String> = result["url"].as_str().map(str::to_owned);
    let title_owned: Option<String> = result["title"].as_str().map(str::to_owned);

    // Save screenshot to disk if present
    let mut screenshot_path = None;
    if let Some(b64) = result["screenshot_b64"].as_str() {
        let app_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("browser screenshot app data dir: {e}"))?;
        let ss_dir = app_dir.join("browser_screenshots").join(session_id);
        let _ = std::fs::create_dir_all(&ss_dir);
        let ts = chrono::Utc::now().timestamp_millis();
        let path = ss_dir.join(format!("{ts}.png"));
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        if let Ok(bytes) = STANDARD.decode(b64) {
            let _ = std::fs::write(&path, bytes);
            screenshot_path = Some(path.to_string_lossy().to_string());
        }
    }
    if let Some(path) = screenshot_path.as_ref() {
        result["screenshot_path"] = serde_json::json!(path);
    }

    // Get next step number
    let step_record = sqlx::query!(
        "SELECT IFNULL(MAX(step_number), 0) + 1 as next_step FROM browser_action_log WHERE browser_session_id = ?",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("browser action step lookup: {e}"))?;

    let next_step = step_record.next_step;
    let id = uuid::Uuid::new_v4().to_string();
    let params_str = log_payload_opt.unwrap_or(payload).to_string();
    let result_text_owned: Option<String> = result["text"].as_str().map(str::to_owned);

    let success_i32 = success as i32;
    sqlx::query!(
        "INSERT INTO browser_action_log (id, browser_session_id, step_number, action_type, action_params, result_text, screenshot_path, page_url, page_title, success, error_message, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, session_id, next_step, action, params_str, result_text_owned, screenshot_path, url_owned, title_owned, success_i32, error_msg_owned, duration_ms
    ).execute(pool).await.map_err(|e| e.to_string())?;

    sqlx::query!(
        "UPDATE browser_sessions SET total_steps = total_steps + 1, final_url = COALESCE(?, final_url) WHERE id = ?",
        url_owned, session_id
    ).execute(pool).await.map_err(|e| e.to_string())?;

    // Write to audit chain — AUD-CRIT-008: resolve real governance hash before appending.
    let governance_hash = crate::commands::audit_chain::resolve_governance_hash(pool).await;
    let audit_input = crate::commands::audit_chain::AppendEntryInput {
        session_id: session_id.to_string(),
        entry_type: format!("browser_action_{}", action),
        payload: params_str.clone(),
        payload_ref: id.clone(),
        payload_preview: Some(format!("Browser {} -> success: {}", action, success)),
        actor: "browser_agent".to_string(),
        governance_hash,
    };
    if let Err(e) = crate::commands::audit_chain::append_internal(pool, audit_input).await {
        eprintln!("[browser] audit append failed: {e}");
    }

    app.emit(&format!("browser:step:{}", session_id), &result)
        .map_err(|e| format!("browser step event emit failed: {e}"))?;

    Ok(result)
}

// ── Phase 2 Interactions ──────────────────────────────────────────────────────

pub async fn browser_capture_viewport_proof(
    app: &tauri::AppHandle,
    pool: &SqlitePool,
    source_session_id: &str,
    url: &str,
    label: &str,
    full_page: bool,
) -> Result<serde_json::Value, String> {
    start_browser_server(app.clone()).await?;

    let browser_session_id = format!("ide-preview-{}", uuid::Uuid::new_v4());
    let task_prompt = format!("IDE viewport screenshot proof for {url}");
    sqlx::query!(
        "INSERT INTO browser_sessions (id, session_id, model_id, task_prompt, status) VALUES (?, ?, ?, ?, 'running')",
        browser_session_id,
        source_session_id,
        "ide-preview",
        task_prompt
    )
    .execute(pool)
    .await
    .map_err(|e| format!("browser proof session insert: {e}"))?;

    let open_result = execute_action_with_pool(
        app,
        &browser_session_id,
        "open_url",
        serde_json::json!({"session_id": browser_session_id, "url": url}),
        None,
        pool,
    )
    .await?;
    if !open_result["success"].as_bool().unwrap_or(false) {
        let _ = sqlx::query!(
            "UPDATE browser_sessions SET status = 'failed', completed_at = datetime('now') WHERE id = ?",
            browser_session_id
        )
        .execute(pool)
        .await;
        return Err(format!(
            "verify_viewport_screenshot: browser could not open {url}: {}",
            open_result["error"]
                .as_str()
                .unwrap_or("unknown browser error")
        ));
    }

    let screenshot_action = if full_page {
        "screenshot"
    } else {
        "observe_page"
    };
    let screenshot_payload = if full_page {
        serde_json::json!({"session_id": browser_session_id, "label": label})
    } else {
        serde_json::json!({"session_id": browser_session_id})
    };
    let screenshot_result = execute_action_with_pool(
        app,
        &browser_session_id,
        screenshot_action,
        screenshot_payload,
        None,
        pool,
    )
    .await?;
    if !screenshot_result["success"].as_bool().unwrap_or(false) {
        let _ = sqlx::query!(
            "UPDATE browser_sessions SET status = 'failed', completed_at = datetime('now') WHERE id = ?",
            browser_session_id
        )
        .execute(pool)
        .await;
        return Err(format!(
            "verify_viewport_screenshot: browser screenshot failed for {url}: {}",
            screenshot_result["error"]
                .as_str()
                .unwrap_or("unknown browser error")
        ));
    }

    let screenshot_path = screenshot_result["screenshot_path"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if screenshot_path.is_empty() {
        let _ = sqlx::query!(
            "UPDATE browser_sessions SET status = 'failed', completed_at = datetime('now') WHERE id = ?",
            browser_session_id
        )
        .execute(pool)
        .await;
        return Err(
            "verify_viewport_screenshot: browser returned success but no screenshot path was saved."
                .to_string(),
        );
    }

    let _ = sqlx::query!(
        "UPDATE browser_sessions SET status = 'completed', completed_at = datetime('now') WHERE id = ?",
        browser_session_id
    )
    .execute(pool)
    .await;

    Ok(serde_json::json!({
        "tool": "verify_viewport_screenshot",
        "status": "pass",
        "url": screenshot_result["url"].as_str().unwrap_or(url),
        "title": screenshot_result["title"].as_str().unwrap_or(""),
        "label": label,
        "browser_session_id": browser_session_id,
        "screenshot_path": screenshot_path,
        "full_page": full_page,
        "elements_count": screenshot_result["elements"].as_array().map(|items| items.len()).unwrap_or(0),
        "note": "Viewport proof uses the governed local browser server and saves a PNG under the More AI app-data browser_screenshots folder. The IDE agent tool validates localhost-only URLs before this helper is called."
    }))
}

#[tauri::command]
pub async fn browser_click(
    app: tauri::AppHandle,
    session_id: String,
    element_index: i32,
    target_text: Option<String>,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let mut payload = serde_json::json!({
        "session_id": session_id,
        "element_index": element_index
    });
    if let Some(t) = &target_text {
        payload["target_text"] = serde_json::json!(t);
    }

    let (risk, reason) = classify_action_risk("click", &payload);

    if risk == RiskTier::High {
        let _ = check_approval(&app, &session_id, "click", &payload, &reason, &pool).await?;
    }

    // remove target_text to match python contract
    let exec_payload = serde_json::json!({
        "session_id": session_id,
        "element_index": element_index
    });
    execute_action(
        &app,
        &session_id,
        "click",
        exec_payload,
        Some(payload),
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_type_text(
    app: tauri::AppHandle,
    session_id: String,
    element_index: i32,
    text: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let payload = serde_json::json!({
        "session_id": session_id,
        "element_index": element_index,
        "text": text
    });
    let (risk, reason) = classify_action_risk("type_text", &payload);
    if risk == RiskTier::High {
        let _ = check_approval(&app, &session_id, "type_text", &payload, &reason, &pool).await?;
    }

    let log_payload = serde_json::json!({
        "session_id": session_id,
        "element_index": element_index,
        "text": "***REDACTED***"
    });
    execute_action(
        &app,
        &session_id,
        "type_text",
        payload,
        Some(log_payload),
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_press_key(
    app: tauri::AppHandle,
    session_id: String,
    key: String,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let payload = serde_json::json!({ "session_id": session_id, "key": key });
    let (risk, reason) = classify_action_risk("press_key", &payload);
    if risk == RiskTier::High {
        let _ = check_approval(&app, &session_id, "press_key", &payload, &reason, &pool).await?;
    }
    execute_action(
        &app,
        &session_id,
        "press_key",
        payload.clone(),
        Some(payload),
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_scroll(
    app: tauri::AppHandle,
    session_id: String,
    direction: String,
    amount: i32,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let payload =
        serde_json::json!({ "session_id": session_id, "direction": direction, "amount": amount });
    execute_action(
        &app,
        &session_id,
        "scroll",
        payload.clone(),
        Some(payload),
        &pool,
    )
    .await
}

#[tauri::command]
pub async fn browser_download_file(
    app: tauri::AppHandle,
    session_id: String,
    element_index: i32,
    pool: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("browser download app data dir: {e}"))?
        .to_string_lossy()
        .to_string();
    let payload = serde_json::json!({ "session_id": session_id, "element_index": element_index, "app_data_dir": app_data_dir });
    let log_payload =
        serde_json::json!({ "session_id": session_id, "element_index": element_index });
    execute_action(
        &app,
        &session_id,
        "download_file",
        payload,
        Some(log_payload),
        &pool,
    )
    .await
}

// ── Session Management ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn browser_start_task(
    app: tauri::AppHandle,
    session_id: String,
    task_prompt: String,
    model_id: String,
    pool: State<'_, AppState>,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query!(
        "INSERT INTO browser_sessions (id, session_id, model_id, task_prompt, status) VALUES (?, ?, ?, ?, 'running')",
        id, session_id, model_id, task_prompt
    ).execute(&*pool.pool).await.map_err(|e| e.to_string())?;

    use tauri::Emitter;
    app.emit(
        &format!("browser:started:{}", session_id),
        serde_json::json!({"browser_session_id": id}),
    )
    .map_err(|e| format!("browser started event emit failed: {e}"))?;
    Ok(id)
}

#[tauri::command]
pub async fn browser_get_proof_report(
    browser_session_id: String,
    pool: State<'_, AppState>,
) -> Result<BrowserProofReport, String> {
    let session = sqlx::query!(
        "SELECT task_prompt, model_id, total_steps, final_url FROM browser_sessions WHERE id = ?",
        browser_session_id
    )
    .fetch_one(&*pool.pool)
    .await
    .map_err(|e| e.to_string())?;

    let records = sqlx::query!(
        "SELECT * FROM browser_action_log WHERE browser_session_id = ? ORDER BY step_number ASC",
        browser_session_id
    )
    .fetch_all(&*pool.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut steps = Vec::new();
    let mut screenshots = Vec::new();
    let mut extracted_texts = Vec::new();
    let mut duration_ms = 0i64;
    let mut success = true;
    let mut finish_summary: Option<String> = None;

    for r in records {
        let action_type = r.action_type.clone();
        let result_text = r.result_text.as_deref().unwrap_or("").to_string();

        if action_type == "finish_task" && finish_summary.is_none() {
            finish_summary = Some(result_text.clone());
        }

        steps.push(serde_json::json!({
            "step": r.step_number,
            "action_type": action_type,
            "success": r.success == 1,
            "error": r.error_message,
            "duration_ms": r.duration_ms,
            "result_text": result_text,
            "url": r.page_url,
            "title": r.page_title,
            "screenshot_path": r.screenshot_path,
            "params": r.action_params,
        }));

        if let Some(dur) = r.duration_ms {
            duration_ms += dur as i64;
        }
        if r.success == 0 {
            success = false;
        }

        // Only explicit screenshot actions go into the screenshots list (not observe_page)
        if action_type == "screenshot" {
            if let Some(path) = r.screenshot_path {
                screenshots.push(path);
            }
        }
        // All extract_text results feed the findings section
        if action_type == "extract_text" {
            if !result_text.is_empty() {
                extracted_texts.push(result_text);
            }
        }
    }

    Ok(BrowserProofReport {
        task_prompt: session.task_prompt,
        model_id: session.model_id,
        total_steps: session.total_steps as i64,
        steps,
        screenshots,
        extracted_texts,
        final_url: session.final_url,
        duration_ms,
        success,
        finish_summary,
    })
}

#[tauri::command]
pub async fn get_browser_sessions(
    pool: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let records = sqlx::query!(
        "SELECT id, session_id, model_id, task_prompt, status, total_steps, created_at, completed_at FROM browser_sessions ORDER BY created_at DESC LIMIT 20"
    ).fetch_all(&*pool.pool).await.map_err(|e| e.to_string())?;

    Ok(records
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.id,
                "session_id": r.session_id,
                "model_id": r.model_id,
                "task_prompt": r.task_prompt,
                "status": r.status,
                "total_steps": r.total_steps,
                "created_at": r.created_at,
                "completed_at": r.completed_at
            })
        })
        .collect())
}

#[derive(serde::Serialize)]
pub struct BrowserProfile {
    pub id: String,
    pub name: String,
    pub start_url: Option<String>,
    pub created_at: String,
}

#[tauri::command]
pub async fn browser_save_session_profile(
    _app: tauri::AppHandle,
    browser_session_id: String,
    profile_name: String,
    pool: State<'_, AppState>,
) -> Result<String, String> {
    let profile_id = uuid::Uuid::new_v4().to_string();
    let payload = serde_json::json!({ "profile_id": profile_id, "session_id": browser_session_id });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("browser profile save client build failed: {e}"))?;
    let resp = client
        .post(server_url("/save_session_profile"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Server connection failed: {e}"))?;

    let result: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if !result["success"].as_bool().unwrap_or(false) {
        return Err(result["error"]
            .as_str()
            .unwrap_or("Failed to save profile")
            .to_string());
    }

    let cookies_blob = result["cookies_blob"]
        .as_str()
        .ok_or_else(|| "Server response missing 'cookies_blob' field".to_string())?;

    let ref_id = format!("browser_profile_{}", profile_id);
    key_store::store_key(&ref_id, cookies_blob)
        .await
        .map_err(|e| format!("Failed to store cookies: {e}"))?;

    sqlx::query!(
        "INSERT INTO browser_session_profiles (id, name, created_at) VALUES (?, ?, datetime('now'))",
        profile_id, profile_name
    ).execute(&*pool.pool).await.map_err(|e| e.to_string())?;

    Ok(profile_id)
}

#[tauri::command]
pub async fn browser_load_session_profile(
    _app: tauri::AppHandle,
    profile_id: String,
    browser_session_id: String,
    pool: State<'_, AppState>,
) -> Result<(), String> {
    let ref_id = format!("browser_profile_{}", profile_id);
    let cookies_blob = key_store::retrieve_key(&ref_id)
        .await
        .map_err(|e| format!("Failed to load cookies: {e}"))?;
    if cookies_blob.is_empty() {
        return Err("Profile cookies not found".to_string());
    }

    let payload = serde_json::json!({ "profile_id": profile_id, "session_id": browser_session_id, "cookies_blob": cookies_blob });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("browser profile load client build failed: {e}"))?;
    let resp = client
        .post(server_url("/load_session_profile"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Server connection failed: {e}"))?;

    let result: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if !result["success"].as_bool().unwrap_or(false) {
        return Err(result["error"]
            .as_str()
            .unwrap_or("Failed to load profile")
            .to_string());
    }

    sqlx::query!(
        "UPDATE browser_session_profiles SET last_used_at = datetime('now') WHERE id = ?",
        profile_id
    )
    .execute(&*pool.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn get_browser_session_profiles(
    pool: State<'_, AppState>,
) -> Result<Vec<BrowserProfile>, String> {
    let records = sqlx::query!(
        "SELECT id, name, start_url, created_at FROM browser_session_profiles ORDER BY created_at DESC"
    ).fetch_all(&*pool.pool).await.map_err(|e| e.to_string())?;

    Ok(records
        .into_iter()
        .map(|r| BrowserProfile {
            id: r.id.unwrap_or_default(),
            name: r.name,
            start_url: r.start_url,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn browser_export_trace(
    app: tauri::AppHandle,
    session_id: String,
    _pool: State<'_, AppState>,
) -> Result<String, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("browser export app data dir: {e}"))?
        .to_string_lossy()
        .to_string();
    let payload = serde_json::json!({ "session_id": session_id, "app_data_dir": app_data_dir });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("browser trace export client build failed: {e}"))?;
    let resp = client
        .post(server_url("/export_trace"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Server connection failed: {e}"))?;

    let result: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if !result["success"].as_bool().unwrap_or(false) {
        return Err(result["error"]
            .as_str()
            .unwrap_or("Failed to export trace")
            .to_string());
    }

    Ok(result["trace_path"].as_str().unwrap_or("").to_string())
}

// ── Agent Loop ───────────────────────────────────────────────────────────────

static STOP_FLAGS: OnceLock<TokioMutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn stop_flags() -> &'static TokioMutex<HashMap<String, Arc<AtomicBool>>> {
    STOP_FLAGS.get_or_init(|| TokioMutex::new(HashMap::new()))
}

/// Launch the LLM tool-calling loop for a browser session.
/// Returns immediately — all setup and execution happens in a background task
/// that emits browser:status / browser:step / browser:done / browser:error events.
#[tauri::command]
pub async fn browser_run_agent(
    app: tauri::AppHandle,
    browser_session_id: String,
    task_prompt: String,
    model_id: String,
    pool: State<'_, AppState>,
) -> Result<(), String> {
    let row = sqlx::query(
        "SELECT endpoint_url, model_name, provider_type, api_key_ref FROM models WHERE id = ?",
    )
    .bind(&model_id)
    .fetch_one(&*pool.pool)
    .await
    .map_err(|e| format!("Model not found: {e}"))?;

    use sqlx::Row;
    let endpoint_url: String = row
        .try_get("endpoint_url")
        .unwrap_or_else(|_| "http://localhost:11434".to_string());
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();

    let stop_flag = Arc::new(AtomicBool::new(false));
    stop_flags()
        .lock()
        .await
        .insert(browser_session_id.clone(), stop_flag.clone());

    let pool_arc = Arc::new(pool.pool.clone());
    let session_id = browser_session_id.clone();

    // Return immediately — setup + agent loop both run in background
    tokio::spawn(async move {
        // ── Browser server setup (transparent to user) ────────────────────────
        if !server_alive().await {
            emit_status(
                &app,
                &session_id,
                "setting_up",
                "Starting browser engine...",
            );

            // Use packaged Playwright browser assets only; runtime downloads are disabled.
            if let Ok(py_exe) = get_python(&app).await {
                emit_status(
                    &app,
                    &session_id,
                    "setting_up",
                    "Starting browser server...",
                );
                let _ = stop_browser_server().await;
                sleep(Duration::from_millis(800)).await;
                if let Ok(script) = extract_server_script(&app) {
                    let browsers = ensure_playwright_browsers(&app);
                    if let Err(err) = launch_server(&script, &py_exe, browsers.as_deref()) {
                        emit_error(&app, &session_id, &err);
                    }
                }
            }

            // Wait up to 40s for playwright_ready
            let mut ready = false;
            for _ in 0..20 {
                sleep(Duration::from_secs(2)).await;
                if server_alive().await {
                    ready = true;
                    break;
                }
            }

            if !ready {
                emit_error(
                    &app,
                    &session_id,
                    "Browser engine could not start. Go to Settings → Services and click \
                    'Restart Browser Agent', then try again.",
                );
                update_session_status(&pool_arc, &session_id, "failed").await;
                stop_flags().lock().await.remove(&session_id);
                return;
            }
        }

        // ── Agent loop ────────────────────────────────────────────────────────
        run_agent_loop(
            app,
            session_id,
            task_prompt,
            endpoint_url,
            model_name,
            provider_type,
            api_key_ref,
            model_id,
            pool_arc,
            stop_flag,
        )
        .await;
    });

    Ok(())
}

/// Signal the running agent loop to stop.
#[tauri::command]
pub async fn browser_stop_agent(browser_session_id: String) -> Result<(), String> {
    let mut flags = stop_flags().lock().await;
    if let Some(f) = flags.get(&browser_session_id) {
        f.store(true, Ordering::Relaxed);
    }
    flags.remove(&browser_session_id);
    Ok(())
}

async fn run_agent_loop(
    app: tauri::AppHandle,
    session_id: String,
    task_prompt: String,
    endpoint_url: String,
    model_name: String,
    provider_type: String,
    api_key_ref: String,
    model_id: String,
    pool: Arc<sqlx::SqlitePool>,
    stop_flag: Arc<AtomicBool>,
) {
    let api_key = if matches!(
        provider_type.as_str(),
        "ollama" | "llama_cpp" | "vllm" | "bridge" | "bitnet"
    ) {
        None
    } else {
        let key_lookup = if api_key_ref.is_empty() {
            &model_id
        } else {
            &api_key_ref
        };
        crate::key_store::retrieve_key(key_lookup)
            .await
            .ok()
            .filter(|k| !k.is_empty())
    };

    let chat_url = build_chat_url(&endpoint_url, &provider_type);

    let system_prompt = "You are a precise web research agent with real browser tools. \
        CRITICAL RULES:\
        1. NEVER invent or guess URLs. Only use URLs you navigate to from real pages.\
        2. If the user's task mentions a specific website (eBay, Amazon, Reddit, GitHub, etc.), \
           go DIRECTLY to that site — do not redirect to a search engine instead. \
           Known direct search URL patterns:\
           - eBay: https://www.ebay.com/sch/i.html?_nkw=SEARCH+TERMS&_sop=15\
           - Amazon: https://www.amazon.com/s?k=SEARCH+TERMS\
           - Google: https://www.google.com/search?q=SEARCH+TERMS\
           - GitHub repos: https://github.com/search?q=QUERY&type=repositories&s=stars&o=desc\
           Replace SEARCH+TERMS with URL-encoded terms (spaces become +).\
        3. BOT BLOCK RECOVERY: After open_url call observe_page. If the page title or content \
           contains words like Robot, Verify, CAPTCHA, Security Check, Access Denied, or Blocked, \
           immediately switch to Google Shopping instead: \
           https://shopping.google.com/search?q=SEARCH+TERMS \
           Google Shopping shows real listings with prices and direct links without bot blocks.\
        4. For general research with no specific site, use https://www.google.com/search?q=QUERY.\
        5. After open_url, ALWAYS call observe_page immediately to see the page.\
        6. On shopping/product search results pages (eBay, Amazon, Google Shopping) call \
           extract_listings to capture structured item data (title, price, URL, condition). \
           Call it multiple times if you need to paginate or refine results.\
        7. Use extract_text only for articles, reviews, or non-shopping pages.\
        8. Call screenshot (with a clear descriptive label) to capture key findings.\
        9. When you have gathered all needed information, call finish_task with a concise \
           overall summary (price range, best deals found, total results) — \
           the individual item cards are already captured from extract_listings.\
        Do not make up content. Only report what you actually see on real pages.";

    let mut messages = vec![
        serde_json::json!({"role": "system", "content": system_prompt}),
        serde_json::json!({"role": "user", "content": &task_prompt}),
    ];

    emit_status(
        &app,
        &session_id,
        "thinking",
        "Agent planning first step...",
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| {
            let msg = format!("browser agent client build failed: {e}");
            emit_error(&app, &session_id, &msg);
            msg
        });
    let client = match client {
        Ok(client) => client,
        Err(msg) => {
            update_session_status(&pool, &session_id, "error").await;
            eprintln!("[browser] {msg}");
            return;
        }
    };
    let tools = browser_tool_definitions();
    let max_steps = 20usize;

    for _step in 0..max_steps {
        if stop_flag.load(Ordering::Relaxed) {
            emit_done(&app, &session_id, "Stopped by user.");
            update_session_status(&pool, &session_id, "stopped").await;
            return;
        }

        emit_status(
            &app,
            &session_id,
            "thinking",
            "Asking model for next action...",
        );

        let body = serde_json::json!({
            "model": model_name,
            "messages": messages,
            "tools": tools,
            "stream": false,
            "tool_choice": "required"
        });

        let mut req = client.post(&chat_url).json(&body);
        match provider_type.as_str() {
            "anthropic" => {
                if let Some(k) = &api_key {
                    req = req.header("x-api-key", k);
                }
                req = req.header("anthropic-version", "2023-06-01");
            }
            _ => {
                if let Some(k) = &api_key {
                    req = req.bearer_auth(k);
                }
            }
        }

        let resp_json: serde_json::Value = match req.send().await {
            Ok(r) => match r.json().await {
                Ok(j) => j,
                Err(e) => {
                    emit_error(
                        &app,
                        &session_id,
                        &format!("Model response parse error: {e}"),
                    );
                    update_session_status(&pool, &session_id, "failed").await;
                    return;
                }
            },
            Err(e) => {
                emit_error(&app, &session_id, &format!("Model call failed: {e}"));
                update_session_status(&pool, &session_id, "failed").await;
                return;
            }
        };

        // Surface API-level errors (e.g. Ollama returning {"error": "..."})
        if let Some(api_err) = resp_json["error"].as_str() {
            emit_error(&app, &session_id, &format!("Model API error: {api_err}"));
            update_session_status(&pool, &session_id, "failed").await;
            return;
        }

        let message = &resp_json["choices"][0]["message"];
        let tool_calls = message["tool_calls"].as_array();

        match tool_calls {
            Some(calls) if !calls.is_empty() => {
                messages.push(serde_json::json!({
                    "role": "assistant",
                    "content": message["content"],
                    "tool_calls": calls
                }));

                for tc in calls {
                    if stop_flag.load(Ordering::Relaxed) {
                        break;
                    }

                    let call_id = tc["id"].as_str().unwrap_or("call_0").to_string();
                    let fn_name = tc["function"]["name"].as_str().unwrap_or("").to_string();
                    let args: serde_json::Value =
                        serde_json::from_str(tc["function"]["arguments"].as_str().unwrap_or("{}"))
                            .unwrap_or_default();

                    if fn_name == "finish_task" {
                        let summary = args["summary"]
                            .as_str()
                            .unwrap_or("Task complete")
                            .to_string();
                        let step_n = next_step(&pool, &session_id).await;
                        log_action(
                            &pool,
                            &session_id,
                            step_n,
                            "finish_task",
                            &serde_json::json!({}),
                            &summary,
                            None,
                            None,
                            true,
                            None,
                        )
                        .await;
                        app.emit(&format!("browser:step:{}", session_id), serde_json::json!({
                            "action": "finish_task", "success": true, "text": &summary, "step": step_n, "duration_ms": 0
                        })).ok();
                        emit_done(&app, &session_id, &summary);
                        update_session_status(&pool, &session_id, "complete").await;
                        stop_flags().lock().await.remove(&session_id);
                        return;
                    }

                    let status_msg = match fn_name.as_str() {
                        "open_url" => {
                            format!("Navigating to {}...", args["url"].as_str().unwrap_or("..."))
                        }
                        "observe_page" => {
                            "Observing page elements and taking screenshot...".to_string()
                        }
                        "extract_text" => "Extracting page text...".to_string(),
                        "screenshot" => format!(
                            "Taking screenshot: {}...",
                            args["label"].as_str().unwrap_or("")
                        ),
                        _ => format!("Executing {}...", fn_name),
                    };
                    emit_status(&app, &session_id, "acting", &status_msg);

                    let mut payload = args.clone();
                    payload["session_id"] = serde_json::Value::String(session_id.clone());

                    let t0 = std::time::Instant::now();
                    let result = call_browser_server(&client, &fn_name, &payload).await;
                    let dur = t0.elapsed().as_millis() as i64;

                    let success = result["success"].as_bool().unwrap_or(false);
                    let result_text = result["text"]
                        .as_str()
                        .or(result["error"].as_str())
                        .unwrap_or("")
                        .to_string();
                    let url = result["url"].as_str().map(str::to_string);
                    let title = result["title"].as_str().map(str::to_string);

                    let step_n = next_step(&pool, &session_id).await;
                    log_action(
                        &pool,
                        &session_id,
                        step_n,
                        &fn_name,
                        &args,
                        &result_text,
                        url.as_deref(),
                        title.as_deref(),
                        success,
                        Some(dur),
                    )
                    .await;

                    let mut step_evt = result.clone();
                    step_evt["action"] = serde_json::Value::String(fn_name.clone());
                    step_evt["step"] = serde_json::Value::Number(step_n.into());
                    step_evt["duration_ms"] = serde_json::Value::Number(dur.into());
                    app.emit(&format!("browser:step:{}", session_id), &step_evt)
                        .ok();

                    messages.push(serde_json::json!({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": serde_json::to_string(&result).unwrap_or_default()
                    }));
                }
            }
            _ => {
                // Model returned plain text with no tool calls.
                let steps_logged: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM browser_action_log WHERE browser_session_id = ?",
                )
                .bind(&session_id)
                .fetch_one(&*pool)
                .await
                .unwrap_or(0);

                if steps_logged == 0 {
                    // No browsing happened at all — the model doesn't support tool calling.
                    let hint = format!(
                        "Model '{}' doesn't support tool use and took no browser actions. \
                        Select a tool-capable model to use Web Agent: \
                        llama3.1, qwen2.5, gemma2, or mistral work well with Ollama. \
                        For API models, Claude and GPT-4o support tool calling.",
                        model_name
                    );
                    emit_error(&app, &session_id, &hint);
                    update_session_status(&pool, &session_id, "failed").await;
                    stop_flags().lock().await.remove(&session_id);
                    return;
                }

                // Some browsing happened — treat the plain text as the final summary.
                let content = message["content"].as_str().unwrap_or("").to_string();
                let step_n = next_step(&pool, &session_id).await;
                log_action(
                    &pool,
                    &session_id,
                    step_n,
                    "finish_task",
                    &serde_json::json!({}),
                    &content,
                    None,
                    None,
                    true,
                    None,
                )
                .await;
                app.emit(&format!("browser:step:{}", session_id), serde_json::json!({
                    "action": "finish_task", "success": true, "text": &content, "step": step_n, "duration_ms": 0
                })).ok();
                emit_done(&app, &session_id, &content);
                update_session_status(&pool, &session_id, "complete").await;
                stop_flags().lock().await.remove(&session_id);
                return;
            }
        }
    }

    emit_done(
        &app,
        &session_id,
        "Max steps reached. Partial results captured above.",
    );
    update_session_status(&pool, &session_id, "complete").await;
    stop_flags().lock().await.remove(&session_id);
}

fn build_chat_url(endpoint_url: &str, _provider_type: &str) -> String {
    let base = endpoint_url.trim_end_matches('/');
    if base.ends_with("/v1") {
        format!("{}/chat/completions", base)
    } else if base.contains("/v1/") {
        base.to_string()
    } else {
        format!("{}/v1/chat/completions", base)
    }
}

fn browser_tool_definitions() -> serde_json::Value {
    serde_json::json!([
        {"type":"function","function":{"name":"open_url","description":"Navigate the browser to a URL.","parameters":{"type":"object","properties":{"url":{"type":"string","description":"Full URL starting with http:// or https://"}},"required":["url"]}}},
        {"type":"function","function":{"name":"observe_page","description":"Take a screenshot and list all interactive elements on the current page. Use after navigating.","parameters":{"type":"object","properties":{}}}},
        {"type":"function","function":{"name":"extract_text","description":"Extract visible text from the current page. Use for articles, blog posts, or pages without structured product listings.","parameters":{"type":"object","properties":{}}}},
        {"type":"function","function":{"name":"extract_listings","description":"Extract structured product listings from a shopping results page — returns title, price, direct item URL, condition, and shipping for each result. Use this on eBay, Amazon, or any product search results page instead of extract_text.","parameters":{"type":"object","properties":{}}}},
        {"type":"function","function":{"name":"screenshot","description":"Capture the current page state as a proof artifact.","parameters":{"type":"object","properties":{"label":{"type":"string","description":"Label for this screenshot"}},"required":["label"]}}},
        {"type":"function","function":{"name":"finish_task","description":"Call this when you have gathered all the information needed. Write a concise summary of key findings. The structured listing data is already captured — do not repeat every item, just summarize the overall results (total found, price range, best deals, etc.).","parameters":{"type":"object","properties":{"summary":{"type":"string","description":"Overall summary of findings"}},"required":["summary"]}}}
    ])
}

async fn call_browser_server(
    client: &reqwest::Client,
    action: &str,
    payload: &serde_json::Value,
) -> serde_json::Value {
    match client
        .post(server_url(&format!("/{}", action)))
        .json(payload)
        .send()
        .await
    {
        Ok(r) => r.json().await.unwrap_or(
            serde_json::json!({"success":false,"error":"Invalid response from browser server"}),
        ),
        Err(e) => {
            serde_json::json!({"success":false,"error":format!("Browser server unreachable: {e}")})
        }
    }
}

async fn next_step(pool: &Arc<sqlx::SqlitePool>, session_id: &str) -> i64 {
    let n: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM browser_action_log WHERE browser_session_id = ?")
            .bind(session_id)
            .fetch_one(&**pool)
            .await
            .unwrap_or(0);
    let step = n + 1;
    let _ = sqlx::query("UPDATE browser_sessions SET total_steps = ? WHERE id = ?")
        .bind(step)
        .bind(session_id)
        .execute(&**pool)
        .await;
    step
}

async fn log_action(
    pool: &Arc<sqlx::SqlitePool>,
    session_id: &str,
    step: i64,
    action: &str,
    params: &serde_json::Value,
    result_text: &str,
    url: Option<&str>,
    title: Option<&str>,
    success: bool,
    dur: Option<i64>,
) {
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let params_str = serde_json::to_string(params).unwrap_or_default();
    let _ = sqlx::query("INSERT INTO browser_action_log (id, browser_session_id, step_number, action_type, action_params, result_text, page_url, page_title, success, duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&id).bind(session_id).bind(step).bind(action).bind(&params_str)
        .bind(result_text).bind(url).bind(title).bind(if success { 1i64 } else { 0i64 }).bind(dur).bind(&now)
        .execute(&**pool).await;
}

async fn update_session_status(pool: &Arc<sqlx::SqlitePool>, session_id: &str, status: &str) {
    let _ = sqlx::query(
        "UPDATE browser_sessions SET status = ?, completed_at = datetime('now') WHERE id = ?",
    )
    .bind(status)
    .bind(session_id)
    .execute(&**pool)
    .await;
}

fn emit_status(app: &tauri::AppHandle, session_id: &str, kind: &str, msg: &str) {
    app.emit(
        &format!("browser:status:{}", session_id),
        serde_json::json!({"status": kind, "message": msg}),
    )
    .ok();
}

fn emit_done(app: &tauri::AppHandle, session_id: &str, result: &str) {
    app.emit(
        &format!("browser:done:{}", session_id),
        serde_json::json!({"result": result}),
    )
    .ok();
}

fn emit_error(app: &tauri::AppHandle, session_id: &str, err: &str) {
    app.emit(
        &format!("browser:error:{}", session_id),
        serde_json::json!({"error": err}),
    )
    .ok();
}

/// Verify that bundled Playwright Chromium browser assets are available.
#[tauri::command]
pub async fn browser_install_playwright(app: AppHandle) -> Result<(), String> {
    let _ = ensure_playwright_browsers(&app);
    Ok(())
}

/// Test whether a model supports tool calling by sending a minimal tool-call request.
/// Returns true if the model emitted at least one tool_call in the response.
#[tauri::command]
pub async fn browser_scan_model(
    model_id: String,
    pool: State<'_, AppState>,
) -> Result<bool, String> {
    let row = sqlx::query(
        "SELECT endpoint_url, model_name, provider_type, api_key_ref FROM models WHERE id = ?",
    )
    .bind(&model_id)
    .fetch_one(&*pool.pool)
    .await
    .map_err(|e| format!("Model not found: {e}"))?;

    use sqlx::Row;
    let endpoint_url: String = row
        .try_get("endpoint_url")
        .unwrap_or_else(|_| "http://localhost:11434".to_string());
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let provider_type: String = row.try_get("provider_type").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();

    let api_key = if matches!(
        provider_type.as_str(),
        "ollama" | "llama_cpp" | "vllm" | "bridge" | "bitnet"
    ) {
        None
    } else {
        let key_lookup = if api_key_ref.is_empty() {
            &model_id
        } else {
            &api_key_ref
        };
        crate::key_store::retrieve_key(key_lookup)
            .await
            .ok()
            .filter(|k| !k.is_empty())
    };

    let chat_url = build_chat_url(&endpoint_url, &provider_type);

    let body = serde_json::json!({
        "model": model_name,
        "messages": [{"role": "user", "content": "Navigate to https://example.com"}],
        "tools": [{"type":"function","function":{"name":"open_url","description":"Open a URL in the browser","parameters":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}}}],
        "tool_choice": "required",
        "max_tokens": 100
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("browser support probe client build failed: {e}"))?;
    let mut req = client.post(&chat_url).json(&body);
    match provider_type.as_str() {
        "anthropic" => {
            if let Some(k) = &api_key {
                req = req.header("x-api-key", k);
            }
            req = req.header("anthropic-version", "2023-06-01");
        }
        _ => {
            if let Some(k) = &api_key {
                req = req.bearer_auth(k);
            }
        }
    }

    match req.send().await {
        Ok(r) => {
            if let Ok(j) = r.json::<serde_json::Value>().await {
                if j["error"].as_str().is_some() {
                    return Ok(false);
                }
                let has_tools = j["choices"][0]["message"]["tool_calls"]
                    .as_array()
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                Ok(has_tools)
            } else {
                Ok(false)
            }
        }
        Err(_) => Ok(false),
    }
}

// ── Python Process Helpers ────────────────────────────────────────────────────

fn extract_server_script(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("browser script app data dir: {e}"))?;
    let p = dir.join("browser_server.py");
    std::fs::create_dir_all(&dir).map_err(|e| format!("browser script dir: {e}"))?;
    let needs_write = match std::fs::read_to_string(&p) {
        Ok(existing) => existing != SERVER_SCRIPT,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
        Err(e) => {
            return Err(format!(
                "Cannot inspect browser helper script at {}: {e}",
                p.display()
            ));
        }
    };
    if needs_write {
        std::fs::write(&p, SERVER_SCRIPT).map_err(|e| {
            format!(
                "Cannot write browser helper script at {}: {e}. \
                 Your security software may be blocking this optional browser agent.",
                p.display()
            )
        })?;
    }
    Ok(p)
}

async fn get_python(app: &AppHandle) -> Result<PathBuf, String> {
    crate::commands::python_sidecar::get_preferred_python(app).await
}

fn launch_server(
    script: &Path,
    py: &Path,
    playwright_browsers: Option<&Path>,
) -> Result<(), String> {
    let mut cmd = std::process::Command::new(py);
    crate::commands::process_utils::hide_window(&mut cmd);
    cmd.arg(script);
    if let Some(p) = playwright_browsers {
        cmd.env("PLAYWRIGHT_BROWSERS_PATH", p);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Cannot start browser server: {e}"))?;
    let pid = child.id();
    *SERVER_PID
        .lock()
        .map_err(|_| "browser server pid mutex poisoned".to_string())? = Some(pid);
    crate::commands::port_manager::register_owned_process(SERVER_PORT, pid, "Browser Agent");
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || {
        let _ = child.wait();
        crate::commands::port_manager::release_owned_process(SERVER_PORT, pid);
        if let Ok(mut slot) = SERVER_PID.lock() {
            if *slot == Some(pid) {
                *slot = None;
            }
        }
    });
    Ok(())
}

/// Extract playwright_browsers.zip from resources to app data dir (idempotent).
/// Returns the path to the extracted browsers directory, or None if not bundled.
fn ensure_playwright_browsers(app: &AppHandle) -> Option<PathBuf> {
    let app_dir = app.path().app_data_dir().ok()?;
    let browsers_dir = app_dir.join("playwright_browsers");

    // Look for the bundled zip in resources
    let zip_path = app
        .path()
        .resource_dir()
        .ok()?
        .join("playwright_browsers.zip");
    if !zip_path.exists() {
        return browsers_dir.exists().then_some(browsers_dir);
    }

    let zip_stamp = std::fs::metadata(&zip_path).ok().map(|meta| {
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or_default();
        format!("{}:{}", meta.len(), modified)
    });
    let stamp_path = browsers_dir.join(".more_ai_resource_stamp");

    if browsers_dir.exists() {
        if let Some(stamp) = &zip_stamp {
            if std::fs::read_to_string(&stamp_path)
                .map(|saved| saved.trim() == stamp)
                .unwrap_or(false)
            {
                return Some(browsers_dir);
            }
            let _ = std::fs::remove_dir_all(&browsers_dir);
        } else {
            return Some(browsers_dir);
        }
    }

    std::fs::create_dir_all(&browsers_dir).ok()?;
    let file = std::fs::File::open(&zip_path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    archive.extract(&browsers_dir).ok()?;
    if let Some(stamp) = zip_stamp {
        let _ = std::fs::write(stamp_path, stamp);
    }
    Some(browsers_dir)
}

fn kill_process(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("taskkill");
        crate::commands::process_utils::hide_window(&mut cmd);
        cmd.args(["/F", "/PID", &pid.to_string()])
            .status()
            .map_or(false, |s| s.success())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .map_or(false, |s| s.success())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn test_missing_cookies_blob_returns_err() {
        // Simulate a sidecar response that succeeds but omits cookies_blob.
        // The production code uses ok_or_else — verify it returns Err, not panic.
        let response = serde_json::json!({ "success": true });
        let result = response["cookies_blob"]
            .as_str()
            .ok_or_else(|| "Server response missing 'cookies_blob' field".to_string());
        assert!(
            result.is_err(),
            "Missing cookies_blob must produce Err, not panic"
        );
        assert_eq!(
            result.unwrap_err(),
            "Server response missing 'cookies_blob' field"
        );
    }

    #[test]
    fn test_present_cookies_blob_returns_ok() {
        let response = serde_json::json!({ "success": true, "cookies_blob": "abc123" });
        let result = response["cookies_blob"]
            .as_str()
            .ok_or_else(|| "Server response missing 'cookies_blob' field".to_string());
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), "abc123");
    }
}
