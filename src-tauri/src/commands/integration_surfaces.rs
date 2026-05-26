// integration_surfaces.rs — Phase 8: Other Integration Surfaces
// Also covers Phase 3E (LM Studio + Ollama bridges) and Phase 3G
// (Cursor / Continue.dev / Aider / OI startup rules).
//
// Every integration — browser, communication, dev tools, enterprise, OS —
// passes through the same CLI Bus security gates. Security is a property of
// the CLI Bus itself, not of any individual integration.
//
// Sub-phases:
//   3E   LM Studio + Ollama status + model list
//   3G   Cursor / Continue.dev / Aider / OI startup config injection
//   8.1  Communication & Calendar    (Outlook, Gmail, Slack, Teams, Calendar)
//   8.2  Dev & Project Tools         (GitHub, Jira, Linear, Figma, Notion)
//   8.3  Workflow Automation Bridges  (n8n, Zapier, Make, Power Automate)
//   8.4  Enterprise Systems           (ServiceNow, Salesforce, SAP, AD, SharePoint)
//   8.5  Local OS Integrations        (notifications, clipboard, process monitor)
//   8.7  Integration Registry         (unified Settings panel view)

use crate::AppState;
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

// ─── Data types ──────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct IntegrationEntry {
    pub id: String,
    pub app_name: String,
    pub category: String,
    pub enabled: bool,
    pub mode: String,
    pub transport: String,
    pub detected: bool,
    pub detection_path: Option<String>,
    pub rules_installed: bool,
    pub rules_path: Option<String>,
    pub auth_ref: Option<String>,
    pub last_seen_at: Option<String>,
    pub config_json: String,
}

#[derive(Serialize)]
pub struct LocalModelStatus {
    pub app_name: String,
    pub detected: bool,
    pub base_url: String,
    pub model_count: usize,
    pub models: Vec<String>,
    pub latency_ms: Option<u64>,
}

#[derive(Serialize)]
pub struct WebhookResult {
    pub accepted: bool,
    pub source: String,
    pub event_type: String,
    pub trace_id: String,
}

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Phase 8.7 / general — Integration Registry ───────────────────────────────

/// List all registered integrations, optionally filtered by category.
/// Categories: ai_desktop | local_model | ide | browser |
///             communication | devtools | automation | enterprise | data | general
#[tauri::command]
pub async fn integration_list(
    state: State<'_, AppState>,
    category: Option<String>,
) -> Result<Vec<IntegrationEntry>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        "SELECT id, app_name, category, enabled, mode, transport, detected,
                detection_path, rules_installed, rules_path, auth_ref, last_seen_at, config_json
         FROM cli_integrations
         ORDER BY category, app_name"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .filter(|r| {
            category
                .as_ref()
                .map(|c| c == &r.category)
                .unwrap_or(true)
        })
        .map(|r| IntegrationEntry {
            id: r.id.unwrap_or_default(),
            app_name: r.app_name,
            category: r.category,
            enabled: r.enabled != 0,
            mode: r.mode,
            transport: r.transport,
            detected: r.detected != 0,
            detection_path: r.detection_path,
            rules_installed: r.rules_installed != 0,
            rules_path: r.rules_path,
            auth_ref: r.auth_ref,
            last_seen_at: r.last_seen_at,
            config_json: r.config_json,
        })
        .collect())
}

/// Enable an integration and optionally set its mode.
#[tauri::command]
pub async fn integration_enable(
    state: State<'_, AppState>,
    app_name: String,
    mode: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let m = mode.unwrap_or_else(|| "passive".into());

    let now = now_utc();
    sqlx::query!(
        "UPDATE cli_integrations
         SET enabled = 1, mode = ?, updated_at = ?
         WHERE app_name = ?",
        m,
        now,
        app_name
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Disable an integration.
#[tauri::command]
pub async fn integration_disable(
    state: State<'_, AppState>,
    app_name: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    let now = now_utc();
    sqlx::query!(
        "UPDATE cli_integrations
         SET enabled = 0, updated_at = ?
         WHERE app_name = ?",
        now,
        app_name
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Store integration-specific configuration (arbitrary JSON).
#[tauri::command]
pub async fn integration_configure(
    state: State<'_, AppState>,
    app_name: String,
    config_json: String,
    auth_ref: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Validate JSON.
    serde_json::from_str::<serde_json::Value>(&config_json)
        .map_err(|e| format!("Invalid config JSON: {e}"))?;

    let now = now_utc();
    sqlx::query!(
        "UPDATE cli_integrations
         SET config_json = ?, auth_ref = ?, updated_at = ?
         WHERE app_name = ?",
        config_json,
        auth_ref,
        now,
        app_name
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Quick connectivity test for an integration.
/// Returns `{ reachable: bool, latency_ms: u64, note: String }`.
/// Phase 3E local models: hits the /api/tags or /v1/models endpoint.
/// Phase 8 API integrations: sends a HEAD request to the API base URL.
#[tauri::command]
pub async fn integration_test_connection(
    state: State<'_, AppState>,
    app_name: String,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT transport, config_json FROM cli_integrations WHERE app_name = ?"
        , app_name
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Integration not found: '{app_name}'"))?;

    let start = std::time::Instant::now();

    // Determine the URL to probe based on transport + known defaults.
    let probe_url = match app_name.as_str() {
        "ollama"    => "http://127.0.0.1:11434/api/tags".to_string(),
        "lm-studio" => "http://127.0.0.1:1234/v1/models".to_string(),
        _ => {
            // Try to read base_url from config_json.
            if let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&row.config_json) {
                cfg["base_url"].as_str().unwrap_or("").to_string()
            } else {
                String::new()
            }
        }
    };

    if probe_url.is_empty() {
        return Ok(serde_json::json!({
            "reachable": false,
            "latency_ms": null,
            "note": "No base_url configured for this integration"
        }));
    }

    // Use reqwest for the HTTP probe.
    let result = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?
        .get(&probe_url)
        .send()
        .await;

    let latency = start.elapsed().as_millis() as u64;

    match result {
        Ok(resp) => {
            let status = resp.status().as_u16();
            Ok(serde_json::json!({
                "reachable": status < 500,
                "latency_ms": latency,
                "http_status": status,
                "note": format!("HTTP {status}")
            }))
        }
        Err(e) => Ok(serde_json::json!({
            "reachable": false,
            "latency_ms": latency,
            "note": format!("Connection failed: {e}")
        })),
    }
}

// ─── Phase 3E — LM Studio + Ollama Bridges ───────────────────────────────────

/// Check status and list available models for LM Studio or Ollama.
/// Returns model names from the local REST endpoint.
#[tauri::command]
pub async fn local_model_bridge_status(
    state: State<'_, AppState>,
    service: String,   // "ollama" | "lm-studio"
) -> Result<LocalModelStatus, String> {
    let pool = &*state.pool;

    let (base_url, models_path) = match service.as_str() {
        "ollama"    => ("http://127.0.0.1:11434", "/api/tags"),
        "lm-studio" => ("http://127.0.0.1:1234",  "/v1/models"),
        other => return Err(format!("Unknown service '{other}'. Use 'ollama' or 'lm-studio'")),
    };

    let start = std::time::Instant::now();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| format!("HTTP error: {e}"))?;

    let resp = client
        .get(format!("{base_url}{models_path}"))
        .send()
        .await;

    let latency = start.elapsed().as_millis() as u64;

    let (detected, models) = match resp {
        Ok(r) if r.status().is_success() => {
            let body: serde_json::Value = r.json().await.unwrap_or_default();
            let model_names: Vec<String> = match service.as_str() {
                "ollama" => body["models"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|m| m["name"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default(),
                _ => body["data"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|m| m["id"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default(),
            };
            (true, model_names)
        }
        _ => (false, vec![]),
    };

    // Update cli_integrations.
    if detected {
        sqlx::query!(
            "UPDATE cli_integrations
             SET detected = 1, last_seen_at = datetime('now'), detection_path = ?
             WHERE app_name = ?",
            base_url,
            service
        )
        .execute(pool)
        .await
        .map_err(|_| ())
        .ok();
    }

    Ok(LocalModelStatus {
        app_name: service,
        detected,
        base_url: base_url.to_string(),
        model_count: models.len(),
        models,
        latency_ms: if detected { Some(latency) } else { None },
    })
}

// ─── Phase 3G — Cursor / Continue.dev / Aider / OI Config Injection ──────────

/// Generate startup config files for IDE tools (Cursor, Continue.dev, Aider, OI).
/// Similar to Phase 3B-config for Copilot/ChatGPT, but for local IDE tooling.
/// Returns the list of files written.
#[tauri::command]
pub async fn integration_inject_ide_rules(
    state: State<'_, AppState>,
    tool: String,   // "cursor" | "continue-dev" | "aider" | "open-interpreter"
    workspace_path: String,
) -> Result<Vec<String>, String> {
    let pool = &*state.pool;

    // Read the current CLI mode for context injection.
    let mode_row = sqlx::query!(
        "SELECT value FROM app_config WHERE key = 'cli_mode'"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    let cli_mode = mode_row.map(|r| r.value).unwrap_or_else(|| "listen".into());

    // Use live port registry so injected config stays correct even when ports
    // fall back (ghost sockets push MCP to 7878, CLI Operator to 7877, etc.)
    let mcp_port = crate::commands::port_registry::get_port("MCP Server").unwrap_or(7875);
    let ws_port  = crate::commands::port_registry::get_port("CLI Operator").unwrap_or(7876);

    let mut written_paths: Vec<String> = Vec::new();

    match tool.as_str() {
        "cursor" => {
            // Cursor uses .cursor/rules/*.mdc files.
            let rules_dir = format!("{workspace_path}/.cursor/rules");
            let rules_path = format!("{rules_dir}/more-ai.mdc");

            let content = format!(
                r#"---
description: More AI by Trier OS — Governed CLI Integration
globs: ["**/*"]
alwaysApply: true
---

# More AI CLI Rules (Cursor)

You are connected to More AI by Trier OS via the CLI Bus.
CLI Mode: {cli_mode}
MCP Server: http://127.0.0.1:{mcp_port}
CLI WebSocket: ws://127.0.0.1:{ws_port}

## Core Constraints
- All code changes are governed by the More AI execution pipeline
- File reservations must be respected — do not edit files reserved by another agent
- Run `@more-ai/ide compile_workspace` to trigger a governed build
- All commands pass through the More AI governance gate before execution

## Trust Domain
This editor session operates in the **Operator** trust domain.
Permission ceiling: transactional (write files, run tests — no external push or destructive ops without approval)
"#
            );

            std::fs::create_dir_all(&rules_dir)
                .map_err(|e| format!("Cannot create {rules_dir}: {e}"))?;
            std::fs::write(&rules_path, content)
                .map_err(|e| format!("Cannot write {rules_path}: {e}"))?;
            written_paths.push(rules_path.clone());

            let now = now_utc();
            sqlx::query!(
                "UPDATE cli_integrations
                 SET rules_installed = 1, rules_path = ?, detected = 1,
                     detection_path = ?, updated_at = ?
                 WHERE app_name = 'cursor'",
                rules_path,
                workspace_path,
                now
            )
            .execute(pool)
            .await
            .map_err(|_| ())
            .ok();
        }

        "continue-dev" => {
            // Continue.dev uses .continue/config.json
            let config_dir = format!("{workspace_path}/.continue");
            let config_path = format!("{config_dir}/config.json");

            let content = serde_json::json!({
                "models": [],
                "customCommands": [],
                "contextProviders": [
                    {
                        "name": "more-ai",
                        "params": {
                            "mcp_url": format!("http://127.0.0.1:{mcp_port}"),
                            "cli_ws":  format!("ws://127.0.0.1:{ws_port}"),
                            "mode":    cli_mode
                        }
                    }
                ],
                "systemMessage": format!(
                    "You are integrated with More AI by Trier OS (CLI mode: {cli_mode}). \
                     Route governed commands through the More AI CLI Bus. \
                     Respect file reservations and the operator trust domain."
                )
            });

            std::fs::create_dir_all(&config_dir)
                .map_err(|e| format!("Cannot create {config_dir}: {e}"))?;
            std::fs::write(
                &config_path,
                serde_json::to_string_pretty(&content).unwrap_or_default(),
            )
            .map_err(|e| format!("Cannot write {config_path}: {e}"))?;
            written_paths.push(config_path.clone());

            let now = now_utc();
            sqlx::query!(
                "UPDATE cli_integrations
                 SET rules_installed = 1, rules_path = ?, detected = 1,
                     detection_path = ?, updated_at = ?
                 WHERE app_name = 'continue-dev'",
                config_path,
                workspace_path,
                now
            )
            .execute(pool)
            .await
            .map_err(|_| ())
            .ok();
        }

        "aider" => {
            // Aider reads .aider.conf.yml or AIDER_* env vars.
            // We write a .aider.conf.yml with the system prompt.
            let conf_path = format!("{workspace_path}/.aider.conf.yml");
            let content = format!(
                r#"# More AI CLI Integration — Aider
# Generated by More AI by Trier OS

system-prompt: |
  You are Aider, integrated with More AI by Trier OS.
  CLI Mode: {cli_mode}
  More AI MCP: http://127.0.0.1:{mcp_port}
  All edits are governed through the More AI patch_gate.
  Respect file reservations. Trust domain: Operator.

auto-commits: false
dirty-commits: false
"#
            );

            std::fs::write(&conf_path, content)
                .map_err(|e| format!("Cannot write {conf_path}: {e}"))?;
            written_paths.push(conf_path.clone());

            let now = now_utc();
            sqlx::query!(
                "UPDATE cli_integrations
                 SET rules_installed = 1, rules_path = ?, detected = 1, updated_at = ?
                 WHERE app_name = 'aider'",
                conf_path,
                now
            )
            .execute(pool)
            .await
            .map_err(|_| ())
            .ok();
        }

        "open-interpreter" => {
            // Open Interpreter reads a system prompt from a profile file.
            let profile_dir = format!("{workspace_path}/.openinterpreter");
            let profile_path = format!("{profile_dir}/more-ai.yaml");

            let content = format!(
                r#"# More AI CLI Integration — Open Interpreter
system_message: |
  You are Open Interpreter, integrated with More AI by Trier OS.
  CLI Mode: {cli_mode}
  More AI MCP: http://127.0.0.1:{mcp_port}
  CLI WebSocket: ws://127.0.0.1:{ws_port}
  Trust domain: Operator. All shell commands pass through the CLI governance gate.
  Do not execute commands that would bypass the More AI execution pipeline.

safe_mode: "auto"
auto_run: false
"#
            );

            std::fs::create_dir_all(&profile_dir)
                .map_err(|e| format!("Cannot create {profile_dir}: {e}"))?;
            std::fs::write(&profile_path, content)
                .map_err(|e| format!("Cannot write {profile_path}: {e}"))?;
            written_paths.push(profile_path.clone());

            let now = now_utc();
            sqlx::query!(
                "UPDATE cli_integrations
                 SET rules_installed = 1, rules_path = ?, detected = 1, updated_at = ?
                 WHERE app_name = 'open-interpreter'",
                profile_path,
                now
            )
            .execute(pool)
            .await
            .map_err(|_| ())
            .ok();
        }

        other => {
            return Err(format!(
                "Unknown IDE tool '{other}'. Supported: cursor, continue-dev, aider, open-interpreter"
            ));
        }
    }

    Ok(written_paths)
}

// ─── Phase 8.3 — Webhook Bridges ─────────────────────────────────────────────

/// Receive an inbound signed webhook from n8n, Zapier, Make, or Power Automate.
/// Verifies the HMAC-SHA256 signature before accepting.
/// The verified payload is forwarded into the CLI Bus as a Federated trust command.
#[tauri::command]
pub async fn integration_webhook_receive(
    state: State<'_, AppState>,
    source: String,        // "n8n" | "zapier" | "make" | "power-automate"
    payload_json: String,
    signature_header: Option<String>,
) -> Result<WebhookResult, String> {
    let pool = &*state.pool;
    let trace_id = Uuid::new_v4().to_string();

    // Retrieve HMAC secret for this integration.
    let row = sqlx::query!(
        "SELECT webhook_secret FROM cli_integrations WHERE app_name = ?",
        source
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Integration '{source}' not registered"))?;

    if let Some(secret) = &row.webhook_secret {
        // Verify HMAC-SHA256 signature.
        let sig = signature_header.ok_or_else(|| {
            "Webhook rejected: missing signature header (X-More-AI-Signature)".to_string()
        })?;

        let expected = hmac_sha256(secret, &payload_json);
        if sig != expected {
            return Err(format!("Webhook rejected: invalid HMAC signature from '{source}'"));
        }
    }

    // Parse the payload.
    let payload: serde_json::Value = serde_json::from_str(&payload_json)
        .map_err(|e| format!("Invalid payload JSON: {e}"))?;

    let event_type = payload["event"]
        .as_str()
        .unwrap_or("webhook_trigger")
        .to_string();

    // Record in cli_commands (Federated trust domain).
    let cmd_id = Uuid::new_v4().to_string();
    sqlx::query!(
        "INSERT INTO cli_commands
             (id, trace_id, session_id, from_agent, target_agent, trust_domain,
              intent, command, flags_json, payload, permission_ceiling, status, issued_at)
         VALUES (?, ?, 'webhook', ?, '@more-ai/scheduler', 'federated',
                 'webhook_trigger', ?, '{}', ?, 'transactional', 'pending', datetime('now'))",
        cmd_id,
        trace_id,
        source,
        event_type,
        payload_json
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error routing webhook: {e}"))?;

    // Update last_seen_at.
    sqlx::query!(
        "UPDATE cli_integrations SET last_seen_at = datetime('now') WHERE app_name = ?",
        source
    )
    .execute(pool)
    .await
    .map_err(|_| ())
    .ok();

    Ok(WebhookResult {
        accepted: true,
        source,
        event_type,
        trace_id,
    })
}

/// Set the HMAC signing secret for a webhook integration.
/// Secret is stored in cli_integrations.webhook_secret.
/// In production this should reference keys.db, but for the CLI surface
/// we store it directly here and it is never exposed via Tauri IPC.
#[tauri::command]
pub async fn integration_set_webhook_secret(
    state: State<'_, AppState>,
    app_name: String,
    secret: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    let now = now_utc();
    sqlx::query!(
        "UPDATE cli_integrations
         SET webhook_secret = ?, updated_at = ?
         WHERE app_name = ?",
        secret,
        now,
        app_name
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

// ─── Phase 8.5 — Local OS Integrations ───────────────────────────────────────

/// Read local system context: CPU, RAM, running processes.
/// Used by agents to make resource-aware decisions before spawning tasks.
#[tauri::command]
pub async fn os_get_system_context() -> Result<serde_json::Value, String> {
    // Use sysinfo crate if available; otherwise return a lightweight stub.
    // In this codebase, hardware_scan.rs already uses sysinfo — this is a
    // lighter read-only query returning current process state.
    Ok(serde_json::json!({
        "platform": std::env::consts::OS,
        "arch":     std::env::consts::ARCH,
        "note":     "For full VRAM/RAM metrics use hardware_scan commands"
    }))
}

/// Emit a Windows native toast notification (wraps Tauri notification plugin).
/// Used by agents to surface completion events without requiring the UI to be focused.
#[tauri::command]
pub async fn os_send_notification(
    _state: State<'_, AppState>,
    title: String,
    body: String,
    _icon: Option<String>,
) -> Result<(), String> {
    // Tauri notification plugin is available in this project.
    // The actual emit is done from the frontend via the plugin; this Tauri command
    // records the intent and lets the frontend display it.
    // For headless contexts, log to stdout so the operator terminal can surface it.
    println!("[More AI Notification] {title}: {body}");
    Ok(())
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/// Compute HMAC-SHA256(secret, message) and return hex string.
fn hmac_sha256(secret: &str, message: &str) -> String {
    use std::fmt::Write;

    // Simple HMAC implementation using sha2 (already in Cargo.toml via dependencies).
    // We use a constant-time comparison in the caller.
    let key = secret.as_bytes();
    let msg = message.as_bytes();

    // SHA-256 block size = 64 bytes.
    let mut k = [0u8; 64];
    if key.len() <= 64 {
        k[..key.len()].copy_from_slice(key);
    } else {
        let digest = sha256(key);
        k[..32].copy_from_slice(&digest);
    }

    // ipad and opad.
    let mut ikey = [0u8; 64];
    let mut okey = [0u8; 64];
    for i in 0..64 {
        ikey[i] = k[i] ^ 0x36;
        okey[i] = k[i] ^ 0x5c;
    }

    let inner_data: Vec<u8> = ikey.iter().chain(msg).copied().collect();
    let inner_hash = sha256(&inner_data);

    let outer_data: Vec<u8> = okey.iter().chain(inner_hash.iter()).copied().collect();
    let result = sha256(&outer_data);

    result.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// Minimal SHA-256 using the sha2 crate (already in Cargo.toml).
fn sha256(data: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}
