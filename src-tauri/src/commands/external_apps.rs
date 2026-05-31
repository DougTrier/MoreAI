// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! external_apps.rs — Phase 30: External Application Control Layer
//! ================================================================
//! Every authorized external app becomes a governed worker with a declared
//! capability contract. The AI executes declared actions only — never inferred
//! UI automation. All executions pass through the policy engine and are logged.

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Instant;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─── Intent token store (AUDIT-MED-002) ──────────────────────────────────────
//
// When `preflight_app_actions` passes policy, it issues a one-time intent token
// (60-second TTL). `log_app_execution` validates and consumes the token to ensure
// executions are logged only if preflight succeeded. Tokens are process-local
// (ephemeral across restarts) — acceptable since execution intent survives at
// most one session.

static INTENT_STORE: OnceLock<std::sync::Mutex<HashMap<String, (String, Instant)>>> =
    OnceLock::new();

fn intent_store() -> &'static std::sync::Mutex<HashMap<String, (String, Instant)>> {
    INTENT_STORE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// Issue a one-time intent token for an approved preflight.
/// Returns the token string.
fn issue_intent_token(app_id: &str) -> String {
    let token = Uuid::new_v4().to_string();
    let mut store = intent_store().lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    // Sweep expired tokens (TTL 60 s) on every issue to prevent unbounded growth.
    store.retain(|_, (_, issued)| issued.elapsed().as_secs() < 60);
    store.insert(token.clone(), (app_id.to_string(), Instant::now()));
    token
}

/// Validate and consume an intent token. Returns `Ok(())` if valid for `app_id`.
fn consume_intent_token(token: &str, app_id: &str) -> Result<(), String> {
    let mut store = intent_store().lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    match store.get(token) {
        None => Err("Invalid or already-consumed intent token".to_string()),
        Some((tid, issued)) if tid != app_id => Err(format!(
            "Intent token was issued for app '{}', not '{}'",
            tid, app_id
        )),
        Some((_, issued)) if issued.elapsed().as_secs() >= 60 => {
            store.remove(token);
            Err("Intent token expired (>60 s)".to_string())
        }
        Some(_) => {
            store.remove(token);
            Ok(())
        }
    }
}

#[cfg(target_os = "windows")]
use winreg::RegKey;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct CapabilityDef {
    pub capability_id: String,
    pub description: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AppCapability {
    pub id: String,
    pub app_id: String,
    pub capability_id: String,
    pub description: String,
    pub params_schema: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ExternalApp {
    pub id: String,
    pub display_name: String,
    pub exe_path: Option<String>,
    pub execution_mode: String,
    pub version_pattern: Option<String>,
    pub script_api: Option<String>,
    pub allowed_actions: Vec<String>,
    pub blocked_actions: Vec<String>,
    pub execution_context: String,
    pub requires_approval: bool,
    pub authorized: bool,
    pub notes: Option<String>,
    pub capabilities: Vec<AppCapability>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct ExternalAppSummary {
    pub id: String,
    pub display_name: String,
    pub execution_mode: String,
    pub authorized: bool,
    pub capability_count: i64,
    pub execution_count: i64,
}

#[derive(Serialize, Deserialize)]
pub struct AppExecution {
    pub id: String,
    pub app_id: String,
    pub capability_ids: Vec<String>,
    pub script_text: Option<String>,
    pub output_path: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub executed_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct PreflightSummary {
    pub app_id: String,
    pub app_name: String,
    pub actions: Vec<String>,
    pub blocked: Vec<String>,
    pub unknown: Vec<String>,
    /// True only when all requested actions are explicitly allowed AND none are unknown.
    /// Unknown capabilities are NOT approved — they must be declared in the app's contract.
    pub approved_by_policy: bool,
    pub requires_user_approval: bool,
    pub warning: Option<String>,
    /// One-time token (60 s TTL) issued when `approved_by_policy = true`.
    /// Pass this to `log_app_execution` to prove preflight passed.
    /// `None` when the preflight failed or requires user approval.
    pub intent_token: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct KnownAppTemplate {
    pub id: String,
    pub display_name: String,
    pub execution_mode: String,
    pub script_api: Option<String>,
    pub capabilities: Vec<CapabilityDef>,
    pub allowed_actions: Vec<String>,
    pub blocked_actions: Vec<String>,
}

/// An app discovered by scanning the Windows registry — not yet registered in the DB.
#[derive(Serialize, Deserialize)]
pub struct ScannedApp {
    pub name: String,
    pub version: Option<String>,
    pub publisher: Option<String>,
    pub install_location: Option<String>,
    pub exe_path: Option<String>,
}

// ── Built-in capability contracts ─────────────────────────────────────────────

pub fn known_app_templates() -> Vec<KnownAppTemplate> {
    vec![
        KnownAppTemplate {
            id: "ffmpeg".into(),
            display_name: "FFmpeg".into(),
            execution_mode: "cli".into(),
            script_api: None,
            capabilities: vec![
                CapabilityDef {
                    capability_id: "transcode".into(),
                    description: "Convert a media file to another format".into(),
                },
                CapabilityDef {
                    capability_id: "extract_audio".into(),
                    description: "Extract audio track from a video file".into(),
                },
                CapabilityDef {
                    capability_id: "trim".into(),
                    description: "Trim a media file between two timestamps".into(),
                },
                CapabilityDef {
                    capability_id: "concat".into(),
                    description: "Concatenate multiple media files".into(),
                },
                CapabilityDef {
                    capability_id: "generate_thumbnail".into(),
                    description: "Extract a single frame as a still image".into(),
                },
                CapabilityDef {
                    capability_id: "add_subtitles".into(),
                    description: "Burn a subtitle track into a video".into(),
                },
            ],
            allowed_actions: vec![
                "transcode",
                "extract_audio",
                "trim",
                "concat",
                "generate_thumbnail",
                "add_subtitles",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            blocked_actions: vec!["network_upload", "delete_source"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "imagemagick".into(),
            display_name: "ImageMagick".into(),
            execution_mode: "cli".into(),
            script_api: None,
            capabilities: vec![
                CapabilityDef {
                    capability_id: "resize".into(),
                    description: "Resize an image to specified dimensions".into(),
                },
                CapabilityDef {
                    capability_id: "convert_format".into(),
                    description: "Convert image to another format".into(),
                },
                CapabilityDef {
                    capability_id: "crop".into(),
                    description: "Crop image to a region".into(),
                },
                CapabilityDef {
                    capability_id: "add_text".into(),
                    description: "Overlay text on an image".into(),
                },
                CapabilityDef {
                    capability_id: "composite".into(),
                    description: "Merge two images together".into(),
                },
                CapabilityDef {
                    capability_id: "apply_filter".into(),
                    description: "Apply a filter or effect".into(),
                },
            ],
            allowed_actions: vec![
                "resize",
                "convert_format",
                "crop",
                "add_text",
                "composite",
                "apply_filter",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            blocked_actions: vec!["delete_source", "network_upload"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "blender".into(),
            display_name: "Blender".into(),
            execution_mode: "scripted".into(),
            script_api: Some("Python bpy API".into()),
            capabilities: vec![
                CapabilityDef {
                    capability_id: "open_file".into(),
                    description: "Open a .blend project file".into(),
                },
                CapabilityDef {
                    capability_id: "render_scene".into(),
                    description: "Render the active scene to image or video".into(),
                },
                CapabilityDef {
                    capability_id: "import_obj".into(),
                    description: "Import an OBJ model into the scene".into(),
                },
                CapabilityDef {
                    capability_id: "import_fbx".into(),
                    description: "Import an FBX model into the scene".into(),
                },
                CapabilityDef {
                    capability_id: "export_obj".into(),
                    description: "Export the scene as OBJ".into(),
                },
                CapabilityDef {
                    capability_id: "apply_material".into(),
                    description: "Apply a material to a named object".into(),
                },
                CapabilityDef {
                    capability_id: "set_camera".into(),
                    description: "Position and configure the render camera".into(),
                },
                CapabilityDef {
                    capability_id: "batch_render".into(),
                    description: "Render a range of animation frames".into(),
                },
            ],
            allowed_actions: vec![
                "open_file",
                "render_scene",
                "import_obj",
                "import_fbx",
                "export_obj",
                "apply_material",
                "set_camera",
                "batch_render",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            blocked_actions: vec!["delete_files", "network_upload"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "inkscape".into(),
            display_name: "Inkscape".into(),
            execution_mode: "cli".into(),
            script_api: None,
            capabilities: vec![
                CapabilityDef {
                    capability_id: "export_png".into(),
                    description: "Export SVG to PNG at a given DPI".into(),
                },
                CapabilityDef {
                    capability_id: "export_pdf".into(),
                    description: "Export SVG to PDF".into(),
                },
                CapabilityDef {
                    capability_id: "convert_format".into(),
                    description: "Convert between SVG and other vector formats".into(),
                },
                CapabilityDef {
                    capability_id: "batch_export".into(),
                    description: "Export all objects as individual PNG files".into(),
                },
            ],
            allowed_actions: vec!["export_png", "export_pdf", "convert_format", "batch_export"]
                .into_iter()
                .map(String::from)
                .collect(),
            blocked_actions: vec!["delete_source", "network_upload"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "davinci_resolve".into(),
            display_name: "DaVinci Resolve".into(),
            execution_mode: "scripted".into(),
            script_api: Some("Resolve Python API".into()),
            capabilities: vec![
                CapabilityDef {
                    capability_id: "import_media".into(),
                    description: "Import media files into the media pool".into(),
                },
                CapabilityDef {
                    capability_id: "create_timeline".into(),
                    description: "Create a new timeline".into(),
                },
                CapabilityDef {
                    capability_id: "add_to_timeline".into(),
                    description: "Add a clip to the active timeline".into(),
                },
                CapabilityDef {
                    capability_id: "apply_grade".into(),
                    description: "Apply a colour grade preset".into(),
                },
                CapabilityDef {
                    capability_id: "export_render".into(),
                    description: "Export the project as a video file".into(),
                },
                CapabilityDef {
                    capability_id: "add_title".into(),
                    description: "Add a title card to the timeline".into(),
                },
            ],
            allowed_actions: vec![
                "import_media",
                "create_timeline",
                "add_to_timeline",
                "apply_grade",
                "export_render",
                "add_title",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            blocked_actions: vec!["delete_media", "network_upload", "purchase"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "vs_code".into(),
            display_name: "Visual Studio Code".into(),
            execution_mode: "scripted".into(),
            script_api: Some("VS Code CLI / Extension API".into()),
            capabilities: vec![
                CapabilityDef {
                    capability_id: "open_file".into(),
                    description: "Open a file or folder in VS Code".into(),
                },
                CapabilityDef {
                    capability_id: "open_workspace".into(),
                    description: "Open a workspace by path".into(),
                },
                CapabilityDef {
                    capability_id: "run_task".into(),
                    description: "Run a configured VS Code task".into(),
                },
                CapabilityDef {
                    capability_id: "run_command".into(),
                    description: "Execute a VS Code command by its command ID".into(),
                },
            ],
            allowed_actions: vec!["open_file", "open_workspace", "run_task", "run_command"]
                .into_iter()
                .map(String::from)
                .collect(),
            blocked_actions: vec!["install_extension", "delete_files", "network_upload"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
        KnownAppTemplate {
            id: "gimp".into(),
            display_name: "GIMP".into(),
            execution_mode: "scripted".into(),
            script_api: Some("Script-Fu / Python-Fu".into()),
            capabilities: vec![
                CapabilityDef {
                    capability_id: "open_file".into(),
                    description: "Open an image file".into(),
                },
                CapabilityDef {
                    capability_id: "resize".into(),
                    description: "Resize the canvas or image".into(),
                },
                CapabilityDef {
                    capability_id: "apply_filter".into(),
                    description: "Apply a named filter to the active layer".into(),
                },
                CapabilityDef {
                    capability_id: "add_text".into(),
                    description: "Add a text layer".into(),
                },
                CapabilityDef {
                    capability_id: "export_png".into(),
                    description: "Flatten and export as PNG".into(),
                },
                CapabilityDef {
                    capability_id: "color_correct".into(),
                    description: "Apply brightness/contrast/colour corrections".into(),
                },
            ],
            allowed_actions: vec![
                "open_file",
                "resize",
                "apply_filter",
                "add_text",
                "export_png",
                "color_correct",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            blocked_actions: vec!["delete_source", "network_upload"]
                .into_iter()
                .map(String::from)
                .collect(),
        },
    ]
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn parse_json_vec(s: &str) -> Vec<String> {
    serde_json::from_str(s).unwrap_or_default()
}

fn to_json_vec(v: &[String]) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "[]".into())
}

async fn fetch_capabilities(pool: &SqlitePool, app_id: &str) -> Vec<AppCapability> {
    sqlx::query(
        "SELECT id, app_id, capability_id, description, params_schema
         FROM app_capabilities WHERE app_id = ? ORDER BY capability_id",
    )
    .bind(app_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| AppCapability {
        id: r.get("id"),
        app_id: r.get("app_id"),
        capability_id: r.get("capability_id"),
        description: r.get("description"),
        params_schema: r.get("params_schema"),
    })
    .collect()
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_known_app_templates() -> Result<Vec<KnownAppTemplate>, String> {
    Ok(known_app_templates())
}

#[tauri::command]
pub async fn register_external_app(
    state: State<'_, AppState>,
    app_id: String,
    display_name: String,
    exe_path: Option<String>,
    execution_mode: String,
    version_pattern: Option<String>,
    script_api: Option<String>,
    allowed_actions: Vec<String>,
    blocked_actions: Vec<String>,
    capabilities: Vec<CapabilityDef>,
    notes: Option<String>,
) -> Result<String, String> {
    let pool: &SqlitePool = &*state.pool;
    let allowed = to_json_vec(&allowed_actions);
    let blocked = to_json_vec(&blocked_actions);

    // AUDIT-MED-001: Wrap the upsert + capability delete + capability inserts in a single
    // transaction. Previously these were separate queries — an interruption between the
    // DELETE and the INSERT loop would leave the app authorized with missing capabilities.
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO external_apps
           (id, display_name, exe_path, execution_mode, version_pattern, script_api,
            allowed_actions, blocked_actions, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name     = excluded.display_name,
           exe_path         = excluded.exe_path,
           execution_mode   = excluded.execution_mode,
           version_pattern  = excluded.version_pattern,
           script_api       = excluded.script_api,
           allowed_actions  = excluded.allowed_actions,
           blocked_actions  = excluded.blocked_actions,
           notes            = excluded.notes,
           authorized       = 1,
           updated_at       = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    )
    .bind(&app_id)
    .bind(&display_name)
    .bind(&exe_path)
    .bind(&execution_mode)
    .bind(&version_pattern)
    .bind(&script_api)
    .bind(&allowed)
    .bind(&blocked)
    .bind(&notes)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM app_capabilities WHERE app_id = ?")
        .bind(&app_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    for cap in &capabilities {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO app_capabilities (id, app_id, capability_id, description) VALUES (?, ?, ?, ?)"
        )
        .bind(&id).bind(&app_id).bind(&cap.capability_id).bind(&cap.description)
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(app_id)
}

#[tauri::command]
pub async fn list_external_apps(
    state: State<'_, AppState>,
) -> Result<Vec<ExternalAppSummary>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT a.id, a.display_name, a.execution_mode, a.authorized,
                (SELECT COUNT(*) FROM app_capabilities WHERE app_id = a.id) AS capability_count,
                (SELECT COUNT(*) FROM app_executions   WHERE app_id = a.id) AS execution_count
         FROM external_apps a ORDER BY a.display_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| ExternalAppSummary {
            id: r.get("id"),
            display_name: r.get("display_name"),
            execution_mode: r.get("execution_mode"),
            authorized: r.get::<i64, _>("authorized") != 0,
            capability_count: r.get("capability_count"),
            execution_count: r.get("execution_count"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_external_app(
    state: State<'_, AppState>,
    app_id: String,
) -> Result<ExternalApp, String> {
    let pool: &SqlitePool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, display_name, exe_path, execution_mode, version_pattern, script_api,
                allowed_actions, blocked_actions, execution_context, requires_approval,
                authorized, notes, created_at, updated_at
         FROM external_apps WHERE id = ?",
    )
    .bind(&app_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let caps = fetch_capabilities(pool, &app_id).await;

    let allowed_str: String = row.get("allowed_actions");
    let blocked_str: String = row.get("blocked_actions");

    Ok(ExternalApp {
        id: row.get("id"),
        display_name: row.get("display_name"),
        exe_path: row.get("exe_path"),
        execution_mode: row.get("execution_mode"),
        version_pattern: row.get("version_pattern"),
        script_api: row.get("script_api"),
        allowed_actions: parse_json_vec(&allowed_str),
        blocked_actions: parse_json_vec(&blocked_str),
        execution_context: row.get("execution_context"),
        requires_approval: row.get::<i64, _>("requires_approval") != 0,
        authorized: row.get::<i64, _>("authorized") != 0,
        notes: row.get("notes"),
        capabilities: caps,
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    })
}

#[tauri::command]
pub async fn revoke_external_app(state: State<'_, AppState>, app_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE external_apps SET authorized = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
    )
    .bind(&app_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn restore_external_app(
    state: State<'_, AppState>,
    app_id: String,
) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query(
        "UPDATE external_apps SET authorized = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
    )
    .bind(&app_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_external_app(state: State<'_, AppState>, app_id: String) -> Result<(), String> {
    let pool: &SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM external_apps WHERE id = ?")
        .bind(&app_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn preflight_app_actions(
    state: State<'_, AppState>,
    app_id: String,
    actions: Vec<String>,
) -> Result<PreflightSummary, String> {
    let pool: &SqlitePool = &*state.pool;

    // AUDIT-MED-003: Governance posture check at external-app execution boundary.
    // Blocks all preflight (and therefore execution) when governance is compromised.
    let compromised: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM governance_state WHERE status='tampered' AND user_opted_out=0",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if compromised > 0 {
        return Err(
            "External app preflight blocked: governance posture is 'compromised'. \
             Verify the governance pack in Settings → Governance."
                .to_string(),
        );
    }

    let row = sqlx::query(
        "SELECT display_name, allowed_actions, blocked_actions, requires_approval
         FROM external_apps WHERE id = ? AND authorized = 1",
    )
    .bind(&app_id)
    .fetch_one(pool)
    .await
    .map_err(|_| format!("App '{}' not found or not authorized", app_id))?;

    let app_name: String = row.get("display_name");
    let allowed_str: String = row.get("allowed_actions");
    let blocked_str: String = row.get("blocked_actions");
    let allowed = parse_json_vec(&allowed_str);
    let blocked = parse_json_vec(&blocked_str);
    let requires_approval = row.get::<i64, _>("requires_approval") != 0;

    let blocked_hits: Vec<String> = actions
        .iter()
        .filter(|a| blocked.contains(a))
        .cloned()
        .collect();
    let unknown: Vec<String> = actions
        .iter()
        .filter(|a| !allowed.contains(a) && !blocked.contains(a))
        .cloned()
        .collect();

    // AUDIT-MED-002: Unknown actions are NOT approved — they must be declared in the
    // app's capability contract. Previously unknown actions incorrectly passed because
    // only blocked_hits.is_empty() was checked.
    let approved_by_policy = blocked_hits.is_empty() && unknown.is_empty();

    let warning = if !blocked_hits.is_empty() {
        Some(format!(
            "Blocked actions: {}. These will not execute.",
            blocked_hits.join(", ")
        ))
    } else if !unknown.is_empty() {
        Some(format!(
            "Unknown capabilities: {}. Not declared in this app's contract — execution blocked.",
            unknown.join(", ")
        ))
    } else {
        None
    };

    // AUDIT-MED-002: Issue a one-time intent token when preflight passes and no user
    // approval is required. The token must be passed to log_app_execution.
    let intent_token = if approved_by_policy && !requires_approval {
        Some(issue_intent_token(&app_id))
    } else {
        None
    };

    Ok(PreflightSummary {
        app_id,
        app_name,
        actions,
        blocked: blocked_hits,
        unknown,
        approved_by_policy,
        requires_user_approval: requires_approval,
        warning,
        intent_token,
    })
}

#[tauri::command]
pub async fn log_app_execution(
    state: State<'_, AppState>,
    app_id: String,
    capability_ids: Vec<String>,
    script_text: Option<String>,
    output_path: Option<String>,
    status: String,
    error: Option<String>,
    // AUDIT-MED-002: intent token from preflight_app_actions; required for final statuses.
    intent_token: Option<String>,
) -> Result<String, String> {
    let pool: &SqlitePool = &*state.pool;

    // AUDIT-MED-002: Verify the app is still authorized (cannot be bypassed).
    let authorized: Option<i64> =
        sqlx::query_scalar("SELECT authorized FROM external_apps WHERE id = ?")
            .bind(&app_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .flatten();

    match authorized {
        None => return Err(format!("App '{}' is not registered", app_id)),
        Some(0) => {
            return Err(format!(
                "App '{}' is not authorized — revoked or never approved",
                app_id
            ))
        }
        _ => {}
    }

    // AUDIT-MED-002: Validate intent token for final statuses.
    // Intermediate "running" updates are allowed without a token.
    // Final statuses (completed, succeeded, failed, error, …) require a token.
    let is_final = !matches!(status.as_str(), "running" | "started" | "in_progress");
    if is_final {
        match intent_token.as_deref() {
            None => {
                eprintln!(
                    "[EXT-APPS-AUDIT] log_app_execution: final status '{}' for app '{}' \
                     without intent token — rejected (AUDIT-MED-002)",
                    status, app_id
                );
                return Err(
                    "Intent token required for final status. Call preflight_app_actions first \
                     and pass the returned intent_token."
                        .to_string(),
                );
            }
            Some(tok) => consume_intent_token(tok, &app_id)?,
        }
    }

    let id = Uuid::new_v4().to_string();
    let cap_json = to_json_vec(&capability_ids);

    sqlx::query(
        "INSERT INTO app_executions
           (id, app_id, capability_ids, script_text, output_path, status, error, executed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(&id)
    .bind(&app_id)
    .bind(&cap_json)
    .bind(&script_text)
    .bind(&output_path)
    .bind(&status)
    .bind(&error)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_app_executions(
    state: State<'_, AppState>,
    app_id: String,
    limit: i64,
) -> Result<Vec<AppExecution>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, app_id, capability_ids, script_text, output_path, status, error, executed_at, created_at
         FROM app_executions WHERE app_id = ? ORDER BY created_at DESC LIMIT ?"
    )
    .bind(&app_id).bind(limit).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| AppExecution {
            id: r.get("id"),
            app_id: r.get("app_id"),
            capability_ids: {
                let s: String = r.get("capability_ids");
                parse_json_vec(&s)
            },
            script_text: r.get("script_text"),
            output_path: r.get("output_path"),
            status: r.get("status"),
            error: r.get("error"),
            executed_at: r.get("executed_at"),
            created_at: r.get("created_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn list_all_app_executions(
    state: State<'_, AppState>,
    limit: i64,
) -> Result<Vec<AppExecution>, String> {
    let pool: &SqlitePool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, app_id, capability_ids, script_text, output_path, status, error, executed_at, created_at
         FROM app_executions ORDER BY created_at DESC LIMIT ?"
    )
    .bind(limit).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| AppExecution {
            id: r.get("id"),
            app_id: r.get("app_id"),
            capability_ids: {
                let s: String = r.get("capability_ids");
                parse_json_vec(&s)
            },
            script_text: r.get("script_text"),
            output_path: r.get("output_path"),
            status: r.get("status"),
            error: r.get("error"),
            executed_at: r.get("executed_at"),
            created_at: r.get("created_at"),
        })
        .collect())
}

// ── Phase 30B: Windows registry scanner ──────────────────────────────────────

#[tauri::command]
pub async fn scan_installed_apps() -> Result<Vec<ScannedApp>, String> {
    #[cfg(target_os = "windows")]
    {
        let mut apps: Vec<ScannedApp> = Vec::new();

        let uninstall_paths = [
            (
                winreg::enums::HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            ),
            (
                winreg::enums::HKEY_LOCAL_MACHINE,
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            ),
            (
                winreg::enums::HKEY_CURRENT_USER,
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            ),
        ];

        for (hive, path) in &uninstall_paths {
            let root = RegKey::predef(*hive);
            let Ok(uninstall_key) = root.open_subkey(path) else {
                continue;
            };

            for subkey_name in uninstall_key.enum_keys().flatten() {
                let Ok(subkey) = uninstall_key.open_subkey(&subkey_name) else {
                    continue;
                };

                let name: String = match subkey.get_value("DisplayName") {
                    Ok(v) => v,
                    Err(_) => continue,
                };

                let is_system: u32 = subkey.get_value("SystemComponent").unwrap_or(0);
                if is_system != 0 {
                    continue;
                }
                if name.starts_with("Security Update")
                    || name.starts_with("Update for")
                    || name.starts_with("Hotfix")
                {
                    continue;
                }

                let version: Option<String> = subkey.get_value("DisplayVersion").ok();
                let publisher: Option<String> = subkey.get_value("Publisher").ok();
                let install_location: Option<String> = subkey
                    .get_value("InstallLocation")
                    .ok()
                    .filter(|s: &String| !s.is_empty());

                let exe_path: Option<String> = {
                    let icon: Option<String> = subkey
                        .get_value("DisplayIcon")
                        .ok()
                        .filter(|s: &String| s.to_lowercase().ends_with(".exe"));
                    if icon.is_some() {
                        icon
                    } else if let Some(ref loc) = install_location {
                        let loc_path = std::path::Path::new(loc.trim_end_matches('\\'));
                        let stem = name.replace([' ', '-'], "").to_lowercase();
                        let candidate = loc_path.join(format!("{}.exe", stem));
                        if candidate.exists() {
                            Some(candidate.to_string_lossy().into_owned())
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };

                if let Some(existing) = apps.iter_mut().find(|a| a.name == name) {
                    if exe_path.is_some() && existing.exe_path.is_none() {
                        existing.exe_path = exe_path;
                    }
                    continue;
                }

                apps.push(ScannedApp {
                    name,
                    version,
                    publisher,
                    install_location,
                    exe_path,
                });
            }
        }

        apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(apps)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(vec![])
    }
}
