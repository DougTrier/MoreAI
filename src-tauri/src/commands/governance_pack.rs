// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! governance_pack.rs — Universal Trier OS Governance Pack verification
//! =====================================================================
//! Reads the eight pack files from ./governance/, recomputes SHA-256 of
//! each file's body, compares to the canonical hashes in HASHES.json,
//! and writes per-file verification state to governance_state.
//!
//! Computes a trust posture (high / medium / low / unknown) from the
//! aggregate state. Audit log captures every transition.
//!
//! See PLAN_TRIER_OS_GOVERNANCE_PACK.md.

use crate::AppState;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{Manager, State};

/// Default governance content baked into the binary at compile time.
/// Used for auto-restore when the user's file is missing and the DB backup
/// hasn't been populated yet (e.g. fresh install, DB wiped).
pub const DEFAULT_GOVERNANCE_CONTENT: &str =
    include_str!("../../../governance/MoreAI Governance.md");

const PACK_FILES: &[&str] = &[
    "MoreAI Governance.md",
    "SECURITY.md",
    "STANDARDS.md",
    "DETERMINISM.md",
    "GATES.md",
    "LICENSING.md",
    "PRIVACY.md",
    "INCIDENT.md",
    "CALIBRATION.md",
    "calibration/pack_v1.json",
];

#[derive(Debug, Serialize, Clone)]
pub struct FileStatus {
    pub file_name: String,
    pub status: String,
    pub user_opted_out: bool,
    pub expected_hash: String,
    pub actual_hash: Option<String>,
    pub last_checked_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct GovernanceStatus {
    pub pack_version: String,
    pub trust_posture: String,
    pub files: Vec<FileStatus>,
    pub last_checked_at: String,
    /// True if ~/.more_ai/HASHES.json does not match the bundle-embedded reference.
    /// When true, trust_posture is forced to "compromised" and file-level hashes
    /// are NOT trusted (an attacker may have modified both pack files AND HASHES.json).
    #[serde(default)]
    pub hashes_json_tampered: bool,
}

#[derive(Debug, Serialize)]
pub struct AuditEntry {
    pub id: String,
    pub file_name: String,
    pub event_kind: String,
    pub old_status: Option<String>,
    pub new_status: String,
    pub actor: String,
    pub occurred_at: String,
    pub detail: Option<String>,
}

/// AUDIT-CRIT-011: Canonical HASHES.json embedded into the binary at compile time.
/// This is the tamper-detection root of trust.  Even if an attacker replaces
/// ~/.more_ai/HASHES.json to match their modified pack files, the binary still
/// contains the original reference — verification will detect the divergence and
/// downgrade the posture to "compromised" regardless of per-file results.
///
/// When the governance pack is updated, HASHES.json changes, and the embedded
/// bytes automatically update at the next compile — the reference stays current.
const BUNDLE_HASHES_JSON: &[u8] = include_bytes!("../../../governance/HASHES.json");

#[derive(serde::Deserialize)]
struct HashesJson {
    pack_version: String,
    files: HashMap<String, String>,
}

/// The user-facing governance directory where all pack files live.
/// Always ~/.more_ai/ — files are deployed here on first install so
/// users can read, edit, and understand every governance rule.
fn governance_dir(_app: &tauri::AppHandle) -> PathBuf {
    dirs::home_dir()
        .map(|h| h.join(".more_ai"))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default())
}

/// Resolves the bundle source directory for governance files.
/// Dev layout: cwd/governance/   Production: Tauri resource dir/governance/
fn bundle_governance_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    let dev_path = cwd.join("governance");
    if dev_path.exists() {
        return Some(dev_path);
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let prod_path = resource_dir.join("governance");
        if prod_path.exists() {
            return Some(prod_path);
        }
    }
    None
}

fn read_hashes_json(dir: &std::path::Path) -> Result<HashesJson, String> {
    let path = dir.join("HASHES.json");
    let content =
        std::fs::read_to_string(&path).map_err(|e| format!("HASHES.json not readable: {e}"))?;
    serde_json::from_str(&content).map_err(|e| format!("HASHES.json malformed: {e}"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("sha256:{}", hex::encode(hasher.finalize()))
}

fn compute_posture(files: &[FileStatus]) -> &'static str {
    let total = files.len();
    if total == 0 {
        return "unknown";
    }
    let verified = files.iter().filter(|f| f.status == "verified").count();
    let opted_out = files.iter().filter(|f| f.user_opted_out).count();
    let missing_or_modified = files
        .iter()
        .filter(|f| f.status == "missing" || f.status == "modified")
        .count();

    if verified == total {
        "high"
    } else if missing_or_modified == 0 && opted_out > 0 {
        // Only opt-outs, no actual tampering
        "medium"
    } else if missing_or_modified <= 2 {
        "medium"
    } else {
        "low"
    }
}

pub async fn verify_governance_internal(
    app: &tauri::AppHandle,
) -> Result<GovernanceStatus, String> {
    let state = app.state::<AppState>();
    let pool = &*state.pool;
    let dir = governance_dir(app);

    // AUDIT-CRIT-011: Verify HASHES.json against the bundle-embedded reference BEFORE
    // using it as the expected-hash source.  If they differ, an attacker has replaced
    // ~/.more_ai/HASHES.json to cover up modified pack files — return "compromised".
    let user_hashes_raw = std::fs::read(dir.join("HASHES.json")).unwrap_or_default();
    let bundle_hash = sha256_hex(BUNDLE_HASHES_JSON);
    let user_hash = sha256_hex(&user_hashes_raw);
    let hashes_json_tampered = bundle_hash != user_hash;
    if hashes_json_tampered {
        eprintln!(
            "[GOVERNANCE-TAMPER] HASHES.json does not match bundle reference — \
             posture downgraded. bundle_sha256={} user_sha256={}",
            bundle_hash, user_hash
        );
        // Return immediately with a "compromised" posture — do not proceed with
        // file-level verification using a potentially-tampered HASHES.json.
        return Ok(GovernanceStatus {
            trust_posture: "compromised".to_string(),
            pack_version: "unknown".to_string(),
            files: vec![],
            last_checked_at: chrono::Utc::now().to_rfc3339(),
            hashes_json_tampered: true,
        });
    }

    let hashes = read_hashes_json(&dir)?;
    let now = chrono::Utc::now().to_rfc3339();
    let mut file_statuses: Vec<FileStatus> = Vec::with_capacity(PACK_FILES.len());

    for &fname in PACK_FILES {
        let expected = hashes
            .files
            .get(fname)
            .cloned()
            .unwrap_or_else(|| "sha256:UNKNOWN".to_string());
        let path = dir.join(fname);

        // Check user opt-out
        let opted_out: i64 =
            sqlx::query_scalar("SELECT user_opted_out FROM governance_state WHERE file_name = ?")
                .bind(fname)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten()
                .unwrap_or(0);

        let (status_str, actual_hash): (&str, Option<String>) = if opted_out == 1 {
            ("opted_out", None)
        } else if !path.exists() {
            ("missing", None)
        } else {
            match std::fs::read(&path) {
                Ok(bytes) => {
                    let actual = sha256_hex(&bytes);
                    if actual == expected {
                        ("verified", Some(actual))
                    } else {
                        ("modified", Some(actual))
                    }
                }
                Err(_) => ("unknown", None),
            }
        };

        // Fetch previous status for audit-trail comparison
        let prev_status: Option<String> =
            sqlx::query_scalar("SELECT status FROM governance_state WHERE file_name = ?")
                .bind(fname)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten();

        // Upsert state
        let _ = sqlx::query(
            r#"INSERT INTO governance_state
               (file_name, pack_version, file_version, expected_hash, actual_hash, status, user_opted_out, last_checked_at)
               VALUES (?, ?, '1.0.0', ?, ?, ?, ?, ?)
               ON CONFLICT(file_name) DO UPDATE SET
                 pack_version = excluded.pack_version,
                 expected_hash = excluded.expected_hash,
                 actual_hash = excluded.actual_hash,
                 status = excluded.status,
                 user_opted_out = excluded.user_opted_out,
                 last_checked_at = excluded.last_checked_at"#,
        )
        .bind(fname)
        .bind(&hashes.pack_version)
        .bind(&expected)
        .bind(actual_hash.clone().unwrap_or_default())
        .bind(status_str)
        .bind(opted_out)
        .bind(&now)
        .execute(pool)
        .await;

        // Audit transition if changed
        if prev_status.as_deref() != Some(status_str) && prev_status.is_some() {
            let event_kind = match status_str {
                "verified" => "verified",
                "modified" => "modified_detected",
                _ => "verified",
            };
            let _ = sqlx::query(
                r#"INSERT INTO governance_audit
                   (id, file_name, event_kind, old_status, new_status, actor, occurred_at)
                   VALUES (?, ?, ?, ?, ?, 'app:boot', ?)"#,
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(fname)
            .bind(event_kind)
            .bind(&prev_status)
            .bind(status_str)
            .bind(&now)
            .execute(pool)
            .await;
        }

        file_statuses.push(FileStatus {
            file_name: fname.to_string(),
            status: status_str.to_string(),
            user_opted_out: opted_out == 1,
            expected_hash: expected,
            actual_hash,
            last_checked_at: now.clone(),
        });
    }

    let posture = compute_posture(&file_statuses);

    Ok(GovernanceStatus {
        pack_version: hashes.pack_version,
        trust_posture: posture.to_string(),
        files: file_statuses,
        last_checked_at: now,
        hashes_json_tampered: false,
    })
}

#[tauri::command]
pub async fn verify_governance(
    app: tauri::AppHandle,
    _state: State<'_, AppState>,
) -> Result<GovernanceStatus, String> {
    verify_governance_internal(&app).await
}

#[tauri::command]
pub async fn get_trust_posture(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let rows = sqlx::query("SELECT status, user_opted_out FROM governance_state")
        .fetch_all(pool)
        .await
        .unwrap_or_default();
    if rows.is_empty() {
        // Not yet verified — kick off verification, then return result
        let st = verify_governance_internal(&app).await?;
        return Ok(st.trust_posture);
    }
    let statuses: Vec<FileStatus> = rows
        .into_iter()
        .map(|r| FileStatus {
            file_name: String::new(),
            status: r
                .try_get::<String, _>("status")
                .unwrap_or_else(|_| "unknown".into()),
            user_opted_out: r.try_get::<i64, _>("user_opted_out").unwrap_or(0) == 1,
            expected_hash: String::new(),
            actual_hash: None,
            last_checked_at: String::new(),
        })
        .collect();
    Ok(compute_posture(&statuses).to_string())
}

#[tauri::command]
pub async fn opt_out_governance_file(
    file_name: String,
    reason: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE governance_state SET user_opted_out = 1, status = 'opted_out', last_checked_at = ?
         WHERE file_name = ?",
    )
    .bind(&now)
    .bind(&file_name)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let _ = sqlx::query(
        r#"INSERT INTO governance_audit
           (id, file_name, event_kind, new_status, actor, occurred_at, detail)
           VALUES (?, ?, 'opted_out', 'opted_out', 'user:click', ?, ?)"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&file_name)
    .bind(&now)
    .bind(reason)
    .execute(pool)
    .await;

    Ok(())
}

#[tauri::command]
pub async fn restore_governance_file(
    file_name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE governance_state SET user_opted_out = 0, last_checked_at = ?
         WHERE file_name = ?",
    )
    .bind(&now)
    .bind(&file_name)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let _ = sqlx::query(
        r#"INSERT INTO governance_audit
           (id, file_name, event_kind, new_status, actor, occurred_at)
           VALUES (?, ?, 'restored', 'verified', 'user:click', ?)"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&file_name)
    .bind(&now)
    .execute(pool)
    .await;

    Ok(())
}

#[tauri::command]
pub async fn get_governance_audit(
    limit: u32,
    state: State<'_, AppState>,
) -> Result<Vec<AuditEntry>, String> {
    let pool = &*state.pool;
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, file_name, event_kind, old_status, new_status, actor, occurred_at, detail
         FROM governance_audit ORDER BY occurred_at DESC LIMIT ?",
    )
    .bind(limit as i64)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| AuditEntry {
            id: r.try_get("id").unwrap_or_default(),
            file_name: r.try_get("file_name").unwrap_or_default(),
            event_kind: r.try_get("event_kind").unwrap_or_default(),
            old_status: r.try_get("old_status").ok(),
            new_status: r.try_get("new_status").unwrap_or_default(),
            actor: r.try_get("actor").unwrap_or_default(),
            occurred_at: r.try_get("occurred_at").unwrap_or_default(),
            detail: r.try_get("detail").ok(),
        })
        .collect())
}

/// Returns the path to the user's governance folder (~/.more_ai/).
/// This is where MoreAI Governance.md lives at runtime.
#[tauri::command]
pub fn get_governance_folder_path() -> Result<String, String> {
    let path = dirs::home_dir()
        .map(|h| h.join(".more_ai"))
        .ok_or_else(|| "Cannot resolve home directory".to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Opens the governance folder (~/.more_ai/) in the OS file explorer.
/// Creates the folder first if it doesn't exist.
#[tauri::command]
pub fn open_governance_folder() -> Result<(), String> {
    let folder = dirs::home_dir()
        .map(|h| h.join(".more_ai"))
        .ok_or_else(|| "Cannot resolve home directory".to_string())?;

    if !folder.exists() {
        std::fs::create_dir_all(&folder)
            .map_err(|e| format!("Failed to create governance folder: {e}"))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(folder.as_os_str())
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(folder.as_os_str())
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(folder.as_os_str())
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {e}"))?;
    }

    Ok(())
}

/// All files that belong in ~/.more_ai/ — deployed on first install and on restore.
/// HASHES.json and PACK_VERSION are included so verification works from the user folder.
const ALL_GOVERNANCE_FILES: &[&str] = &[
    "MoreAI Governance.md",
    "SECURITY.md",
    "STANDARDS.md",
    "DETERMINISM.md",
    "GATES.md",
    "LICENSING.md",
    "PRIVACY.md",
    "INCIDENT.md",
    "CALIBRATION.md",
    "calibration/pack_v1.json",
    "HASHES.json",
    "PACK_VERSION",
];

/// Deploys all governance files to ~/.more_ai/ on first install.
/// Also ensures ~/.more_ai/governance/ exists with at least one rule file —
/// this subdirectory is what get_governance_state() checks to allow execution.
/// Skips any file that is already present — preserves user edits.
/// Called once at app startup.
pub fn ensure_governance_file_deployed(app: &tauri::AppHandle) {
    let dest_dir = match dirs::home_dir() {
        Some(h) => h.join(".more_ai"),
        None => return,
    };

    if let Err(e) = std::fs::create_dir_all(&dest_dir) {
        eprintln!("governance: failed to create ~/.more_ai: {e}");
        return;
    }

    let src_dir = bundle_governance_dir(app);

    // Files that are authoritative pack data — always overwrite to keep in sync with the bundle.
    // User-authored execution rules live in ~/.more_ai/governance/ (not listed here).
    const ALWAYS_OVERWRITE: &[&str] = &["HASHES.json", "PACK_VERSION", "MoreAI Governance.md"];

    for fname in ALL_GOVERNANCE_FILES {
        let dest = dest_dir.join(fname);
        let always_overwrite = ALWAYS_OVERWRITE.contains(fname);
        if dest.exists() && !always_overwrite {
            continue; // Already present — do not overwrite user edits
        }
        // Ensure parent directory exists (handles calibration/pack_v1.json subdir)
        if let Some(parent) = dest.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // Try bundle source first
        if let Some(ref src) = src_dir {
            let src_file = src.join(fname);
            if src_file.exists() {
                let _ = std::fs::copy(&src_file, &dest);
                continue;
            }
        }
        // Binary const fallbacks — files baked into the binary at compile time
        if *fname == "MoreAI Governance.md" {
            let _ = std::fs::write(&dest, DEFAULT_GOVERNANCE_CONTENT);
        } else if *fname == "calibration/pack_v1.json" {
            let _ = std::fs::write(&dest, crate::score_store::CALIBRATION_PACK_V1.as_bytes());
        }
    }

    // Ensure ~/.more_ai/governance/ exists — get_governance_state() checks this
    // subdirectory for user execution rules and blocks execution if it's absent.
    let rules_dir = dest_dir.join("governance");
    if let Err(e) = std::fs::create_dir_all(&rules_dir) {
        eprintln!("governance: failed to create ~/.more_ai/governance: {e}");
        return;
    }

    // Seed with default_rules.md if the folder is empty (fresh install only).
    let default_rules = rules_dir.join("default_rules.md");
    if !default_rules.exists() {
        let _ = std::fs::write(
            &default_rules,
            "## Default Governance Rules\n\nMore AI by Trier OS — execution is governed by this file.\nAll actions are subject to the Trier OS governance pack.\n",
        );
    }

    // Seed boundaries.json if missing — required by create_default_governance_folder.
    let boundaries = rules_dir.join("boundaries.json");
    if !boundaries.exists() {
        let _ = std::fs::write(
            &boundaries,
            r#"{
  "max_context_file_size_bytes": 1048576,
  "blocked_file_patterns": ["*.env","*.pem","*.key","*.pfx","*.p12","id_rsa","id_ed25519"],
  "local_only_paths": [],
  "blocked_cloud_paths": []
}
"#,
        );
    }
}

/// Saves the default governance content to the DB backup table.
/// Called once at app startup so a DB-level copy always exists.
pub async fn save_governance_defaults_to_db(pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        r#"INSERT INTO governance_defaults (file_name, content, stored_at)
           VALUES ('MoreAI Governance.md', ?, ?)
           ON CONFLICT(file_name) DO NOTHING"#,
    )
    .bind(DEFAULT_GOVERNANCE_CONTENT)
    .bind(&now)
    .execute(pool)
    .await;
}

/// Reads the default governance content: DB backup first, binary const as fallback.
pub async fn get_default_content_from_db(pool: &sqlx::SqlitePool) -> String {
    let row: Option<String> = sqlx::query_scalar(
        "SELECT content FROM governance_defaults WHERE file_name = 'MoreAI Governance.md'",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    row.unwrap_or_else(|| DEFAULT_GOVERNANCE_CONTENT.to_string())
}

/// Restores all governance files in ~/.more_ai/ to their shipped defaults.
/// Only removes governance-related files — leaves database, bridge config, etc. untouched.
/// Called by the "Restore Default Governance" button.
#[tauri::command]
pub async fn restore_governance_to_default(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let dest_dir = dirs::home_dir()
        .map(|h| h.join(".more_ai"))
        .ok_or_else(|| "Cannot resolve home directory".to_string())?;

    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("Failed to create ~/.more_ai: {e}"))?;

    let src_dir = bundle_governance_dir(&app);

    // Remove and redeploy only the known governance files — do not touch other app data
    for fname in ALL_GOVERNANCE_FILES {
        let dest = dest_dir.join(fname);
        let _ = std::fs::remove_file(&dest); // ignore error if file doesn't exist

        // Ensure parent directory exists (handles calibration/pack_v1.json subdir)
        if let Some(parent) = dest.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let mut deployed = false;

        // Bundle source (dev or production)
        if let Some(ref src) = src_dir {
            let src_file = src.join(fname);
            if src_file.exists() {
                deployed = std::fs::copy(&src_file, &dest).is_ok();
            }
        }

        // Binary const fallbacks
        if !deployed {
            if *fname == "MoreAI Governance.md" {
                let content = get_default_content_from_db(&state.pool).await;
                let _ = std::fs::write(&dest, &content);
            } else if *fname == "calibration/pack_v1.json" {
                let _ = std::fs::write(&dest, crate::score_store::CALIBRATION_PACK_V1.as_bytes());
            }
        }
    }

    // Log the restore to audit
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        r#"INSERT INTO governance_audit
           (id, file_name, event_kind, new_status, actor, occurred_at, detail)
           VALUES (?, 'all', 'restored_to_default', 'verified', 'user:restore', ?,
                   'Full restore — all 8 governance files redeployed from bundle')"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&now)
    .execute(pool)
    .await;

    // Clear stale governance_state so next verify re-reads all files fresh
    let _ = sqlx::query("DELETE FROM governance_state")
        .execute(pool)
        .await;

    Ok(())
}
