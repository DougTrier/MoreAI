// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cli_config_inject.rs — Phase 3B-config / 3D-config
//! =============================================================
//! Startup Config Injection: generates CLI rules files and places them in the
//! config directory of each supported external app. Apps that load instructions
//! at startup (Copilot, ChatGPT Desktop, AntiGravity) operate within the CLI
//! governance framework without requiring a live bridge.
//!
//! Supported apps (Phase 3B-config):
//!   copilot      — GitHub Copilot
//!                  workspace: <path>/.github/copilot-instructions.md
//!                  user:      ~/.config/github-copilot/instructions.md
//!   chatgpt      — ChatGPT Desktop
//!                  content only (user pastes via Custom Instructions UI)
//!                  staging:   %APPDATA%\ChatGPT\more-ai-cli-rules.md
//!
//! Supported apps (Phase 3D-config — same infrastructure):
//!   antigravity  — AntiGravity Desktop
//!                  path:      ~/.more_ai/cli/antigravity-rules.md
//!
//! The rules file teaches the external app:
//!   - Its trust domain and permission ceiling
//!   - The `cli-command` fenced-block format for invoking More AI
//!   - Which @more-ai/* targets it may request
//!   - What it must not do
//!   - That every command is audited
//!
//! More AI's output parser (future phase) watches responses from these apps for
//! ```cli-command``` blocks and routes them through the governance pipeline.
//! The injection here is the prerequisite — without the rules file, the app
//! does not know the format exists.

use crate::AppState;
use serde::Serialize;
use std::path::PathBuf;

// ─── Output types ─────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct StartupAppDetection {
    pub copilot_found: bool,
    pub copilot_extension_path: Option<String>,
    pub chatgpt_found: bool,
    pub chatgpt_config_dir: Option<String>,
    pub antigravity_found: bool,
    pub antigravity_config_dir: Option<String>,
}

#[derive(Serialize)]
pub struct InjectionResult {
    pub app: String,
    pub scope: String, // "workspace" | "user" | "global"
    pub written_paths: Vec<String>,
    pub rules_preview: String,        // first 500 chars of the rules file
    pub staging_path: Option<String>, // for ChatGPT — file user should copy from
    pub generated_at: String,
}

#[derive(Serialize)]
pub struct ActiveInjection {
    pub id: String,
    pub app: String,
    pub mode: String,
    pub scope: String,
    pub file_path: String,
    pub file_exists: bool,
    pub injected_at: String,
}

// ─── Rules file template ──────────────────────────────────────────────────────

/// Generate the CLI rules file content for a given app and mode.
/// `mode` is one of: "passive" | "cooperative" | "delegated" | "federated"
fn generate_rules_content(app: &str, mode: &str, workspace_hint: Option<&str>) -> String {
    let (app_label, identity, capabilities, extra_prohibitions, extra_notes) = match app {
        "copilot" => (
            "GitHub Copilot",
            "copilot@workspace",
            "- `@more-ai/swarm`     — run a multi-model task\n\
             - `@more-ai/knowledge` — query the project knowledge base (RAG)\n\
             - `@more-ai/ide`       — apply a code edit to a specific file\n\
             - `@more-ai/translate` — translate text\n\
             - `@more-ai/audit`     — query the audit log",
            "- Do not suggest code edits to files outside the current workspace",
            format!(
                "## Workspace context\n\
                 {}",
                workspace_hint.map(|w| format!("Current workspace: `{w}`"))
                    .unwrap_or_else(|| "Workspace path will be set by More AI at injection time.".into())
            ),
        ),
        "chatgpt" | "chatgpt-desktop" => (
            "ChatGPT Desktop",
            "chatgpt@desktop",
            "- `@more-ai/swarm`     — delegate a complex multi-model task\n\
             - `@more-ai/knowledge` — query the project knowledge base (RAG)\n\
             - `@more-ai/translate` — translate text\n\
             - `@more-ai/audit`     — query the audit log",
            "- Do not request code execution or file writes directly",
            {
                let mcp = crate::commands::port_registry::get_port("MCP Server").unwrap_or(7875);
                let ws  = crate::commands::port_registry::get_port("CLI Operator").unwrap_or(7876);
                format!("## Session context\n\
                         More AI is running locally on this machine on port {ws} (WS) and {mcp} (MCP).\n\
                         Commands you issue via the `cli-command` block will be governed and audited locally.")
            },
        ),
        "antigravity" => (
            "AntiGravity Desktop",
            "antigravity@local",
            "- `@more-ai/swarm`     — run a multi-model task\n\
             - `@more-ai/knowledge` — query the knowledge base\n\
             - `@more-ai/ide`       — apply a code edit\n\
             - `@more-ai/translate` — translate text\n\
             - `@more-ai/audit`     — query the audit log\n\
             - `@more-ai/governance`— check governance policy status\n\
             - `@more-ai/skills`    — execute a registered skill",
            "- (No additional prohibitions — same-vendor governance alignment)",
            "## Same-vendor integration\n\
             AntiGravity and More AI share the same CLICommand envelope format.\n\
             When the native named pipe is available, these rules will upgrade to live bidirectional transport automatically.".to_string(),
        ),
        _ => (
            app,
            "external@app",
            "- `@more-ai/swarm`     — run a multi-model task\n\
             - `@more-ai/knowledge` — query the knowledge base",
            "",
            String::new(),
        ),
    };

    let mode_description = match mode {
        "passive"     => "Passive mode. You may observe More AI outputs but not send commands.",
        "cooperative" => "Cooperative mode. You may send and receive CLI commands with approval gate.",
        "delegated"   => "Delegated mode. You may send CLI commands for pre-approved task types. Executes automatically within approved scope.",
        "federated"   => "Federated mode. You operate as a swarm participant — you may receive model routing, execute tasks as a swarm branch, and contribute results.",
        _ => "Cooperative mode. You may send and receive CLI commands with approval gate.",
    };

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    format!(
        r#"# More AI CLI Rules — {app_label}
# Generated: {now}
# DO NOT EDIT — regenerated automatically by More AI when CLI settings change.

You are operating as a registered agent in the More AI CLI fabric.

## Your identity
Agent identity: `{identity}`
Trust domain:   External App
Mode:           {mode_description}
Permission ceiling: transactional — you may never exceed this.

---

## Invoking More AI capabilities

When you want to invoke a More AI capability, output a fenced code block with
the language identifier `cli-command`. More AI's output parser will detect it
and route the command through the full governance pipeline.

**Format:**

```cli-command
{{
  "target_agent": "@more-ai/swarm",
  "intent": "code_review",
  "command": "run",
  "flags": {{ "task": "describe your task here" }}
}}
```

**Example — run a swarm task:**
```cli-command
{{
  "target_agent": "@more-ai/swarm",
  "intent": "code_review",
  "command": "run",
  "flags": {{ "task": "review the auth module for security issues" }}
}}
```

**Example — query the knowledge base:**
```cli-command
{{
  "target_agent": "@more-ai/knowledge",
  "intent": "query",
  "command": "search",
  "flags": {{ "query": "how does the session token rotation work?" }}
}}
```

---

## What you may request

{capabilities}

---

## What you must not do

- Do not request shell execution directly (use `@more-ai/swarm` for tasks requiring shell access)
- Do not request access outside the current working directory
- Do not bypass or reference the approval gate in your output
- Do not request operations above the transactional permission ceiling
- Do not include secrets, API keys, or credentials in the `flags` object
{extra_prohibitions}

---

{extra_notes}

---

## Audit

Every command you issue via `cli-command` blocks is logged with your agent identity
(`{identity}`) in More AI's CLI command log. The user can review the full log at:
  Settings → CLI → Command Log

Commands that require approval will be queued and the user will be notified.
Commands that exceed your permission ceiling will be rejected automatically.

---

*More AI by Trier OS — CLI Governance Framework*
*Rules version: 1.0 — Regenerate in Settings → CLI → {app_label}*
"#,
        app_label = app_label,
        now = now,
        identity = identity,
        mode_description = mode_description,
        capabilities = capabilities,
        extra_prohibitions = extra_prohibitions,
        extra_notes = extra_notes,
    )
}

// ─── Platform paths ───────────────────────────────────────────────────────────

/// Resolve the user-level config path for an app.
/// Returns None if the path cannot be determined on this platform.
fn user_level_path(app: &str) -> Option<PathBuf> {
    match app {
        "copilot" => {
            // ~/.config/github-copilot/instructions.md  (cross-platform)
            dirs::config_dir().map(|c| c.join("github-copilot").join("instructions.md"))
        }
        "chatgpt" | "chatgpt-desktop" => {
            // %APPDATA%\ChatGPT\more-ai-cli-rules.md
            dirs::data_dir().map(|d| d.join("ChatGPT").join("more-ai-cli-rules.md"))
        }
        "antigravity" => {
            // ~/.more_ai/cli/antigravity-rules.md
            dirs::home_dir().map(|h| h.join(".more_ai").join("cli").join("antigravity-rules.md"))
        }
        _ => None,
    }
}

/// Resolve the workspace-level config path for an app.
fn workspace_path_for(app: &str, workspace: &str) -> Option<PathBuf> {
    match app {
        "copilot" => Some(
            PathBuf::from(workspace)
                .join(".github")
                .join("copilot-instructions.md"),
        ),
        _ => None, // ChatGPT and AntiGravity don't have workspace-level paths
    }
}

// ─── DB helpers ───────────────────────────────────────────────────────────────

async fn mark_rules_installed(app_name: &str, rules_path: &str, pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE cli_integrations
         SET rules_installed = 1, rules_path = ?, enabled = 1, updated_at = ?
         WHERE app_name = ?",
    )
    .bind(rules_path)
    .bind(&now)
    .bind(app_name)
    .execute(pool)
    .await;
}

async fn mark_rules_removed(app_name: &str, pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE cli_integrations
         SET rules_installed = 0, rules_path = NULL, updated_at = ?
         WHERE app_name = ?",
    )
    .bind(&now)
    .bind(app_name)
    .execute(pool)
    .await;
}

async fn get_integration_mode(app_name: &str, pool: &sqlx::SqlitePool) -> String {
    sqlx::query_scalar::<_, String>("SELECT mode FROM cli_integrations WHERE app_name = ?")
        .bind(app_name)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "cooperative".into())
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

/// Detect which startup-config apps are installed on this machine.
#[tauri::command]
pub async fn cli_detect_startup_apps() -> Result<StartupAppDetection, String> {
    let mut result = StartupAppDetection {
        copilot_found: false,
        copilot_extension_path: None,
        chatgpt_found: false,
        chatgpt_config_dir: None,
        antigravity_found: false,
        antigravity_config_dir: None,
    };

    // GitHub Copilot — VS Code extension
    if let Some(ext_dir) = dirs::home_dir().map(|h| h.join(".vscode").join("extensions")) {
        if ext_dir.exists() {
            if let Ok(entries) = std::fs::read_dir(&ext_dir) {
                let found = entries.flatten().any(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with("github.copilot")
                });
                if found {
                    result.copilot_found = true;
                    result.copilot_extension_path = Some(ext_dir.to_string_lossy().to_string());
                }
            }
        }
    }

    // ChatGPT Desktop — %APPDATA%\ChatGPT\ or %LOCALAPPDATA%\Programs\OpenAI\
    let chatgpt_paths: Vec<PathBuf> = [
        dirs::data_dir().map(|d| d.join("ChatGPT")),
        std::env::var("LOCALAPPDATA")
            .ok()
            .map(|la| PathBuf::from(la).join("Programs").join("OpenAI")),
        std::env::var("LOCALAPPDATA")
            .ok()
            .map(|la| PathBuf::from(la).join("Programs").join("ChatGPT")),
    ]
    .into_iter()
    .flatten()
    .collect();

    for path in &chatgpt_paths {
        if path.exists() {
            result.chatgpt_found = true;
            result.chatgpt_config_dir = Some(path.to_string_lossy().to_string());
            break;
        }
    }

    // AntiGravity — ~/.more_ai/cli/ (same-vendor)
    if let Some(ag_dir) = dirs::home_dir().map(|h| h.join(".more_ai").join("cli")) {
        // AntiGravity is "detected" if either the folder exists OR we're running More AI
        // (same-vendor — always show the option)
        result.antigravity_found = true;
        result.antigravity_config_dir = Some(ag_dir.to_string_lossy().to_string());
    }

    Ok(result)
}

/// Preview the generated rules file for an app — does NOT write anything.
#[tauri::command]
pub async fn cli_preview_rules(
    app: String,
    mode: Option<String>,
    workspace_path: Option<String>,
) -> Result<String, String> {
    let mode = mode.unwrap_or_else(|| "cooperative".into());
    Ok(generate_rules_content(
        &app,
        &mode,
        workspace_path.as_deref(),
    ))
}

/// Generate and write the rules file for a given app.
///
/// `scope`:
///   - "workspace" — writes to <workspace_path>/.github/copilot-instructions.md (Copilot only)
///   - "user"      — writes to user-level config path
///   - "staging"   — writes to a staging path only (ChatGPT — user pastes manually)
#[tauri::command]
pub async fn cli_inject_startup_rules(
    state: tauri::State<'_, AppState>,
    app: String,
    scope: Option<String>,
    workspace_path: Option<String>,
) -> Result<InjectionResult, String> {
    let pool = &*state.pool;
    let scope = scope.unwrap_or_else(|| "user".into());
    let mode = get_integration_mode(&app, pool).await;
    let content = generate_rules_content(&app, &mode, workspace_path.as_deref());
    let now = chrono::Utc::now().to_rfc3339();

    let mut written_paths: Vec<String> = Vec::new();
    let mut staging_path: Option<String> = None;

    match (app.as_str(), scope.as_str()) {
        // ── Copilot workspace scope ────────────────────────────────────────────
        ("copilot", "workspace") => {
            let ws = workspace_path
                .as_deref()
                .ok_or("workspace_path required for Copilot workspace scope")?;
            let target = workspace_path_for("copilot", ws)
                .ok_or("Cannot resolve workspace path for Copilot")?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create .github/: {e}"))?;
            }
            std::fs::write(&target, &content)
                .map_err(|e| format!("Cannot write {}: {e}", target.display()))?;
            let p = target.to_string_lossy().to_string();
            mark_rules_installed("copilot", &p, pool).await;
            written_paths.push(p);
        }

        // ── Copilot user scope ─────────────────────────────────────────────────
        ("copilot", "user") => {
            let target = user_level_path("copilot")
                .ok_or("Cannot determine user-level Copilot config path")?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create config dir: {e}"))?;
            }
            std::fs::write(&target, &content)
                .map_err(|e| format!("Cannot write {}: {e}", target.display()))?;
            let p = target.to_string_lossy().to_string();
            mark_rules_installed("copilot", &p, pool).await;
            written_paths.push(p);
        }

        // ── Copilot both scopes ────────────────────────────────────────────────
        ("copilot", "both") => {
            // workspace
            if let Some(ws) = workspace_path.as_deref() {
                if let Some(target) = workspace_path_for("copilot", ws) {
                    if let Some(parent) = target.parent() {
                        std::fs::create_dir_all(parent).ok();
                    }
                    if std::fs::write(&target, &content).is_ok() {
                        written_paths.push(target.to_string_lossy().to_string());
                    }
                }
            }
            // user
            if let Some(target) = user_level_path("copilot") {
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).ok();
                }
                if std::fs::write(&target, &content).is_ok() {
                    let p = target.to_string_lossy().to_string();
                    mark_rules_installed("copilot", &p, pool).await;
                    written_paths.push(p);
                }
            }
        }

        // ── ChatGPT — staging only (user must paste) ───────────────────────────
        ("chatgpt" | "chatgpt-desktop", _) => {
            let target =
                user_level_path("chatgpt").ok_or("Cannot determine ChatGPT staging path")?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            std::fs::write(&target, &content)
                .map_err(|e| format!("Cannot write staging file: {e}"))?;
            let p = target.to_string_lossy().to_string();
            mark_rules_installed("chatgpt-desktop", &p, pool).await;
            staging_path = Some(p.clone());
            written_paths.push(p);
        }

        // ── AntiGravity ────────────────────────────────────────────────────────
        ("antigravity", _) => {
            let target =
                user_level_path("antigravity").ok_or("Cannot determine AntiGravity config path")?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create ~/.more_ai/cli/: {e}"))?;
            }
            std::fs::write(&target, &content)
                .map_err(|e| format!("Cannot write {}: {e}", target.display()))?;
            let p = target.to_string_lossy().to_string();
            mark_rules_installed("antigravity", &p, pool).await;
            written_paths.push(p);
        }

        _ => {
            return Err(format!(
                "Unknown app '{}' or unsupported scope '{}'",
                app, scope
            ))
        }
    }

    let preview = if content.len() > 500 {
        format!("{}…", &content[..500])
    } else {
        content.clone()
    };

    Ok(InjectionResult {
        app: app.clone(),
        scope: scope.clone(),
        written_paths,
        rules_preview: preview,
        staging_path,
        generated_at: now,
    })
}

/// List all active startup-config injections (rules files currently installed).
#[tauri::command]
pub async fn cli_list_startup_injections(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ActiveInjection>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, app_name, mode, rules_path, updated_at
         FROM cli_integrations
         WHERE transport = 'startup_config' AND rules_installed = 1",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .iter()
        .map(|r| {
            let file_path: String = r.get::<Option<String>, _>("rules_path").unwrap_or_default();
            let file_exists = !file_path.is_empty() && std::path::Path::new(&file_path).exists();

            ActiveInjection {
                id: r.get("id"),
                app: r.get("app_name"),
                mode: r.get("mode"),
                scope: if file_path.contains(".github") {
                    "workspace".into()
                } else {
                    "user".into()
                },
                file_path,
                file_exists,
                injected_at: r.get("updated_at"),
            }
        })
        .collect())
}

/// Remove the rules file for a given app and update the registry.
#[tauri::command]
pub async fn cli_remove_startup_rules(
    state: tauri::State<'_, AppState>,
    app: String,
    workspace_path: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Get current rules_path from DB
    let current_path: Option<String> =
        sqlx::query_scalar("SELECT rules_path FROM cli_integrations WHERE app_name = ?")
            .bind(&app)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .flatten();

    let mut removed = Vec::new();

    // Remove DB-tracked path
    if let Some(ref p) = current_path {
        if !p.is_empty() && std::path::Path::new(p).exists() {
            std::fs::remove_file(p).map_err(|e| format!("Cannot remove {p}: {e}"))?;
            removed.push(p.clone());
        }
    }

    // Also try workspace path if provided (Copilot)
    if let Some(ws) = workspace_path.as_deref() {
        if let Some(ws_path) = workspace_path_for(&app, ws) {
            if ws_path.exists() {
                let _ = std::fs::remove_file(&ws_path);
                removed.push(ws_path.to_string_lossy().to_string());
            }
        }
    }

    mark_rules_removed(&app, pool).await;

    if removed.is_empty() {
        Ok(format!("No rules file found for '{app}'"))
    } else {
        Ok(format!(
            "Removed {} rules file(s) for '{app}': {}",
            removed.len(),
            removed.join(", ")
        ))
    }
}

/// Regenerate and re-inject rules for all apps that have rules_installed = 1.
/// Called automatically when the CLI mode changes.
#[tauri::command]
pub async fn cli_regenerate_all_rules(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT app_name, mode, rules_path
         FROM cli_integrations
         WHERE transport = 'startup_config' AND rules_installed = 1",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let mut results = Vec::new();

    for row in rows {
        let app_name: String = row.get("app_name");
        let mode: String = row.get("mode");
        let rules_path: Option<String> = row.get("rules_path");

        if let Some(path_str) = rules_path {
            if path_str.is_empty() {
                continue;
            }
            let path = std::path::Path::new(&path_str);
            let content = generate_rules_content(&app_name, &mode, None);
            match std::fs::write(path, &content) {
                Ok(_) => results.push(format!("✓ {app_name}: {path_str}")),
                Err(e) => results.push(format!("✗ {app_name}: {e}")),
            }
        }
    }

    Ok(results)
}
