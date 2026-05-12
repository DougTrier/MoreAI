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

const PACK_FILES: &[&str] = &[
    "ANTIGRAVITY.md",
    "SECURITY.md",
    "STANDARDS.md",
    "DETERMINISM.md",
    "GATES.md",
    "LICENSING.md",
    "PRIVACY.md",
    "INCIDENT.md",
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

#[derive(serde::Deserialize)]
struct HashesJson {
    pack_version: String,
    files: HashMap<String, String>,
}

fn governance_dir(app: &tauri::AppHandle) -> PathBuf {
    // Look in the project root first (development); then in resource path (release).
    let cwd = std::env::current_dir().unwrap_or_default();
    let dev_path = cwd.join("governance");
    if dev_path.exists() {
        return dev_path;
    }
    // Tauri resource path for production builds
    if let Ok(resource_dir) = app.path().resource_dir() {
        let prod_path = resource_dir.join("governance");
        if prod_path.exists() {
            return prod_path;
        }
    }
    dev_path
}

fn read_hashes_json(dir: &std::path::Path) -> Result<HashesJson, String> {
    let path = dir.join("HASHES.json");
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("HASHES.json not readable: {e}"))?;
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

pub async fn verify_governance_internal(app: &tauri::AppHandle) -> Result<GovernanceStatus, String> {
    let state = app.state::<AppState>();
    let pool = &*state.pool;
    let dir = governance_dir(app);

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
        use sqlx::Row;
        let opted_out: i64 = sqlx::query_scalar(
            "SELECT user_opted_out FROM governance_state WHERE file_name = ?",
        )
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
        let prev_status: Option<String> = sqlx::query_scalar(
            "SELECT status FROM governance_state WHERE file_name = ?",
        )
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
            status: r.try_get::<String, _>("status").unwrap_or_else(|_| "unknown".into()),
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
