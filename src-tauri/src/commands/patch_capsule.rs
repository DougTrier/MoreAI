// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/patch_capsule.rs — I10: Patch Capsule
//! ================================================
//! A Console-Aware Repair Agent.  When activated, it reads build / runtime errors,
//! maps failures to source files, and delivers a sealed repair folder:
//!
//!   repairs/YYYY-MM-DD_HHMM_slug/
//!     diagnosis.md        — error, root cause, risk level, proposed fix
//!     patch.diff          — the actual code changes
//!     apply_patch.ps1     — backs up touched files, applies the diff
//!     rollback.ps1        — restores pre-patch state from backup
//!     verification.ps1    — cargo build + npm build + npx tsc
//!     repair_manifest.json
//!     touched_files_backup/ (created empty; apply_patch.ps1 populates it)
//!     proof_log.md        (written by verification.ps1 after it runs)
//!
//! The agent proposes.  You decide.  The rollback is already written before you run anything.
//!
//! Governance:
//!   - BLOCKED risk level = capsule is NOT created; explanation written to DB only
//!   - apply_patch.ps1 is the ONLY path that touches source files; it runs manually
//!   - Migration / governance contract files are refused at classification time
//!   - All data stays local — capsule folder is in app data dir, never transmitted
//!
//! Registered Tauri commands:
//!   create_patch_capsule(...)      → PatchCapsuleRecord
//!   update_capsule_status(...)     → ()
//!   record_capsule_outcome(...)    → ()
//!   list_patch_capsules(...)       → Vec<PatchCapsuleRecord>
//!   get_patch_capsule(...)         → PatchCapsuleRecord
//!   get_repair_memory()            → RepairMemory

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tauri::{Manager, State};
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn sha256_hex(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

/// Derive the base repairs directory from the Tauri app data dir.
/// Falls back to the process current directory if the resolver returns an error.
fn repairs_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        .join("repairs")
}

/// Slugify the first N chars of a string for use in a folder name.
fn slug(s: &str, max_len: usize) -> String {
    s.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .filter(|&c| c != ' ')
        .take(max_len)
        .collect::<String>()
        .trim_matches('_')
        .to_string()
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// Full record of a patch capsule as stored in the DB.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PatchCapsuleRecord {
    pub id: String,
    pub capsule_path: String,
    pub error_signature: String,
    pub error_text: String,
    pub root_cause: String,
    pub risk_level: String, // low|medium|high|blocked
    pub files_affected: serde_json::Value,
    pub backup_hashes: serde_json::Value,
    pub patch_hash: String,
    pub model_id: String,
    pub debt_item_id: String,
    pub status: String, // pending|applied|verified|rolled_back|dismissed
    pub applied_at: String,
    pub verified_at: String,
    pub rolled_back_at: String,
    pub outcome: String, // pass|fail|partial|""
    pub created_at: String,
}

/// Aggregate repair memory — error signatures, frequently patched files, model quality.
#[derive(Debug, Serialize, Deserialize)]
pub struct RepairMemory {
    /// Error signatures that have at least one verified pass.
    pub known_fix_signatures: Vec<KnownFix>,
    /// Files that appear most frequently in files_affected.
    pub hot_files: Vec<HotFile>,
    /// Total capsules created.
    pub total_capsules: i64,
    /// Capsules that passed verification on first attempt (outcome = "pass").
    pub first_attempt_passes: i64,
    /// Capsules that required rollback.
    pub rollback_count: i64,
    pub generated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KnownFix {
    pub error_signature: String,
    pub error_text_preview: String,
    pub verified_count: i64,
    pub rollback_count: i64,
    pub last_seen: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct HotFile {
    pub file_path: String,
    pub patch_count: i64,
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

fn parse_capsule_row(row: &sqlx::sqlite::SqliteRow) -> PatchCapsuleRecord {
    use sqlx::Row;
    let files_json: String = row
        .try_get("files_affected")
        .unwrap_or_else(|_| "[]".to_string());
    let hashes_json: String = row
        .try_get("backup_hashes")
        .unwrap_or_else(|_| "{}".to_string());
    PatchCapsuleRecord {
        id: row.try_get("id").unwrap_or_default(),
        capsule_path: row.try_get("capsule_path").unwrap_or_default(),
        error_signature: row.try_get("error_signature").unwrap_or_default(),
        error_text: row.try_get("error_text").unwrap_or_default(),
        root_cause: row.try_get("root_cause").unwrap_or_default(),
        risk_level: row.try_get("risk_level").unwrap_or_default(),
        files_affected: serde_json::from_str(&files_json).unwrap_or_default(),
        backup_hashes: serde_json::from_str(&hashes_json).unwrap_or_default(),
        patch_hash: row.try_get("patch_hash").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        debt_item_id: row.try_get("debt_item_id").unwrap_or_default(),
        status: row.try_get("status").unwrap_or_default(),
        applied_at: row.try_get("applied_at").unwrap_or_default(),
        verified_at: row.try_get("verified_at").unwrap_or_default(),
        rolled_back_at: row.try_get("rolled_back_at").unwrap_or_default(),
        outcome: row.try_get("outcome").unwrap_or_default(),
        created_at: row.try_get("created_at").unwrap_or_default(),
    }
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Create a new patch capsule: write the repair folder to disk and store metadata.
///
/// `risk_level` — low|medium|high|blocked
///   BLOCKED capsules: folder is NOT written.  A DB record is still created so the
///   panel can display the refusal explanation.  All script fields are stored empty.
///
/// `files_affected_json` — JSON array of relative file paths touched by the patch
/// `diagnosis_md`        — markdown written by the LLM explaining root cause and fix
/// `patch_diff`          — unified diff (empty string if BLOCKED)
/// `apply_script`        — content of apply_patch.ps1 (empty if BLOCKED)
/// `rollback_script`     — content of rollback.ps1 (empty if BLOCKED)
/// `verification_script` — content of verification.ps1 (empty if BLOCKED)
#[tauri::command]
pub async fn create_patch_capsule(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    error_text: String,
    root_cause: String,
    risk_level: String,
    files_affected_json: String,
    patch_diff: String,
    diagnosis_md: String,
    apply_script: String,
    rollback_script: String,
    verification_script: String,
    model_id: String,
    debt_item_id: String,
) -> Result<PatchCapsuleRecord, String> {
    let valid_risks = ["low", "medium", "high", "blocked"];
    if !valid_risks.contains(&risk_level.as_str()) {
        return Err(format!(
            "risk_level must be one of: {}",
            valid_risks.join(", ")
        ));
    }

    // Validate files_affected_json is valid JSON
    let _: serde_json::Value = serde_json::from_str(&files_affected_json)
        .map_err(|_| "files_affected_json must be valid JSON array".to_string())?;

    let id = Uuid::new_v4().to_string();
    let now = now_utc();
    let error_signature = sha256_hex(&format!("{}|{}", error_text, files_affected_json));
    let patch_hash = if patch_diff.is_empty() {
        String::new()
    } else {
        sha256_hex(&patch_diff)
    };

    // Build capsule folder path
    let ts_slug = chrono::Utc::now().format("%Y-%m-%d_%H%M").to_string();
    let err_slug = slug(&error_text, 30);
    let folder_name = format!("{}_{}", ts_slug, err_slug);
    let capsule_path_rel = format!("repairs/{}/", folder_name);

    // Write repair folder (skip for BLOCKED)
    if risk_level != "blocked" && !patch_diff.is_empty() {
        let base = repairs_dir(&app);
        let capsule = base.join(&folder_name);
        std::fs::create_dir_all(&capsule)
            .map_err(|e| format!("Failed to create capsule dir: {}", e))?;

        // Create empty touched_files_backup subdir
        std::fs::create_dir_all(capsule.join("touched_files_backup"))
            .map_err(|e| format!("Failed to create backup dir: {}", e))?;

        // Write text files
        std::fs::write(capsule.join("diagnosis.md"), &diagnosis_md)
            .map_err(|e| format!("diagnosis.md write failed: {}", e))?;
        std::fs::write(capsule.join("patch.diff"), &patch_diff)
            .map_err(|e| format!("patch.diff write failed: {}", e))?;
        std::fs::write(capsule.join("apply_patch.ps1"), &apply_script)
            .map_err(|e| format!("apply_patch.ps1 write failed: {}", e))?;
        std::fs::write(capsule.join("rollback.ps1"), &rollback_script)
            .map_err(|e| format!("rollback.ps1 write failed: {}", e))?;
        std::fs::write(capsule.join("verification.ps1"), &verification_script)
            .map_err(|e| format!("verification.ps1 write failed: {}", e))?;

        // Write repair_manifest.json
        let manifest = serde_json::json!({
            "capsule_id":       &id,
            "created_at":       &now,
            "error_signature":  &error_signature,
            "risk_level":       &risk_level,
            "files_affected":   serde_json::from_str::<serde_json::Value>(&files_affected_json)
                                    .unwrap_or_default(),
            "patch_hash":       &patch_hash,
            "model_id":         &model_id,
            "debt_item_id":     &debt_item_id
        });
        let manifest_str =
            serde_json::to_string_pretty(&manifest).unwrap_or_else(|_| "{}".to_string());
        std::fs::write(capsule.join("repair_manifest.json"), manifest_str)
            .map_err(|e| format!("repair_manifest.json write failed: {}", e))?;

        // AUD-MED-010: proof_log.md is explicitly labeled verification_pending.
        // This capsule must NOT be presented as verified until verification.ps1 runs
        // and records a successful result here.
        std::fs::write(
            capsule.join("proof_log.md"),
            "# Proof Log\n\nstatus: verification_pending\n\n\
             _Verification has not run. Execute verification.ps1 to populate this file._\n\
             _This capsule is NOT verified. Do not treat it as confirmed repair evidence._\n",
        )
        .map_err(|e| format!("proof_log.md write failed: {}", e))?;
    }

    // Insert into DB
    let pool = &*state.pool;
    sqlx::query(
        "INSERT INTO patch_capsules
             (id, capsule_path, error_signature, error_text, root_cause, risk_level,
              files_affected, backup_hashes, patch_hash, model_id, debt_item_id,
              status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(&capsule_path_rel)
    .bind(&error_signature)
    .bind(&error_text)
    .bind(&root_cause)
    .bind(&risk_level)
    .bind(&files_affected_json)
    .bind(&patch_hash)
    .bind(&model_id)
    .bind(&debt_item_id)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    get_patch_capsule(state, id).await
}

/// Move a capsule to a new status.
/// Valid transitions:
///   pending     → applied | dismissed
///   applied     → verified | rolled_back
///   verified    → dismissed (archive)
///   rolled_back → dismissed (archive)
#[tauri::command]
pub async fn update_capsule_status(
    state: State<'_, AppState>,
    capsule_id: String,
    new_status: String,
) -> Result<(), String> {
    let valid = ["pending", "applied", "verified", "rolled_back", "dismissed"];
    if !valid.contains(&new_status.as_str()) {
        return Err(format!("status must be one of: {}", valid.join(", ")));
    }

    let pool = &*state.pool;
    let now = now_utc();

    // Set the appropriate timestamp column
    let ts_col = match new_status.as_str() {
        "applied" => "applied_at",
        "verified" => "verified_at",
        "rolled_back" => "rolled_back_at",
        _ => "",
    };

    if !ts_col.is_empty() {
        let sql = format!(
            "UPDATE patch_capsules SET status = ?, {} = ? WHERE id = ?",
            ts_col
        );
        sqlx::query(&sql)
            .bind(&new_status)
            .bind(&now)
            .bind(&capsule_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        sqlx::query("UPDATE patch_capsules SET status = ? WHERE id = ?")
            .bind(&new_status)
            .bind(&capsule_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Record the final outcome of a capsule after verification or rollback.
/// `outcome` — pass|fail|partial
/// Also advances status to "verified" (pass/partial) or "rolled_back" (fail).
#[tauri::command]
pub async fn record_capsule_outcome(
    state: State<'_, AppState>,
    capsule_id: String,
    outcome: String,
) -> Result<(), String> {
    if !["pass", "fail", "partial"].contains(&outcome.as_str()) {
        return Err("outcome must be pass, fail, or partial".to_string());
    }

    let new_status = if outcome == "fail" {
        "rolled_back"
    } else {
        "verified"
    };
    let pool = &*state.pool;
    let now = now_utc();

    let ts_col = if outcome == "fail" {
        "rolled_back_at"
    } else {
        "verified_at"
    };
    let sql = format!(
        "UPDATE patch_capsules SET outcome = ?, status = ?, {} = ? WHERE id = ?",
        ts_col
    );
    sqlx::query(&sql)
        .bind(&outcome)
        .bind(new_status)
        .bind(&now)
        .bind(&capsule_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Return capsules filtered by status.  Pass "" to return all statuses.
/// Results are ordered newest first.
#[tauri::command]
pub async fn list_patch_capsules(
    state: State<'_, AppState>,
    status_filter: String,
    limit: i64,
) -> Result<Vec<PatchCapsuleRecord>, String> {
    let limit = limit.clamp(1, 500);
    let pool = &*state.pool;

    let rows = if status_filter.is_empty() {
        sqlx::query(
            "SELECT id, capsule_path, error_signature, error_text, root_cause, risk_level,
                    files_affected, backup_hashes, patch_hash, model_id, debt_item_id,
                    status, applied_at, verified_at, rolled_back_at, outcome, created_at
             FROM patch_capsules
             ORDER BY created_at DESC
             LIMIT ?",
        )
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query(
            "SELECT id, capsule_path, error_signature, error_text, root_cause, risk_level,
                    files_affected, backup_hashes, patch_hash, model_id, debt_item_id,
                    status, applied_at, verified_at, rolled_back_at, outcome, created_at
             FROM patch_capsules
             WHERE status = ?
             ORDER BY created_at DESC
             LIMIT ?",
        )
        .bind(&status_filter)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    Ok(rows.iter().map(parse_capsule_row).collect())
}

/// Fetch a single capsule by ID.
#[tauri::command]
pub async fn get_patch_capsule(
    state: State<'_, AppState>,
    capsule_id: String,
) -> Result<PatchCapsuleRecord, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT id, capsule_path, error_signature, error_text, root_cause, risk_level,
                files_affected, backup_hashes, patch_hash, model_id, debt_item_id,
                status, applied_at, verified_at, rolled_back_at, outcome, created_at
         FROM patch_capsules WHERE id = ?",
    )
    .bind(&capsule_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Capsule not found: {}", capsule_id))?;

    Ok(parse_capsule_row(&row))
}

/// Return aggregate repair memory — which error patterns have known fixes,
/// which files are patched most often, first-attempt pass rates.
///
/// This data feeds back into I1 (DNA model selector) and I7 (debt signals).
/// LOCAL ONLY — never forwarded to external providers.
#[tauri::command]
pub async fn get_repair_memory(state: State<'_, AppState>) -> Result<RepairMemory, String> {
    let pool = &*state.pool;

    use sqlx::Row;

    // Totals
    let totals_row = sqlx::query(
        "SELECT
             COUNT(*)                                                    AS total,
             SUM(CASE WHEN outcome = 'pass'    THEN 1 ELSE 0 END)       AS passes,
             SUM(CASE WHEN status  = 'rolled_back' THEN 1 ELSE 0 END)   AS rollbacks
         FROM patch_capsules",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total_capsules: i64 = totals_row.try_get("total").unwrap_or(0);
    let first_attempt_passes: i64 = totals_row.try_get("passes").unwrap_or(0);
    let rollback_count: i64 = totals_row.try_get("rollbacks").unwrap_or(0);

    // Known-fix signatures (error sigs with at least one verified pass)
    let sig_rows = sqlx::query(
        "SELECT
             error_signature,
             error_text,
             SUM(CASE WHEN outcome = 'pass' OR outcome = 'partial' THEN 1 ELSE 0 END) AS verified_count,
             SUM(CASE WHEN status = 'rolled_back' THEN 1 ELSE 0 END)                  AS rollback_count,
             MAX(created_at) AS last_seen
         FROM patch_capsules
         GROUP BY error_signature
         HAVING verified_count > 0
         ORDER BY verified_count DESC
         LIMIT 50"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let known_fix_signatures: Vec<KnownFix> = sig_rows
        .iter()
        .map(|row| {
            let text: String = row.try_get("error_text").unwrap_or_default();
            KnownFix {
                error_signature: row.try_get("error_signature").unwrap_or_default(),
                error_text_preview: text.chars().take(120).collect(),
                verified_count: row.try_get("verified_count").unwrap_or(0),
                rollback_count: row.try_get("rollback_count").unwrap_or(0),
                last_seen: row.try_get("last_seen").unwrap_or_default(),
            }
        })
        .collect();

    // Hot files — extract individual paths from files_affected JSON arrays
    // SQLite JSON functions: json_each(files_affected) iterates JSON arrays
    let hot_rows = sqlx::query(
        "SELECT json_each.value AS file_path, COUNT(*) AS patch_count
         FROM patch_capsules, json_each(patch_capsules.files_affected)
         GROUP BY file_path
         ORDER BY patch_count DESC
         LIMIT 20",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let hot_files: Vec<HotFile> = hot_rows
        .iter()
        .map(|row| HotFile {
            file_path: row.try_get("file_path").unwrap_or_default(),
            patch_count: row.try_get("patch_count").unwrap_or(0),
        })
        .collect();

    Ok(RepairMemory {
        known_fix_signatures,
        hot_files,
        total_capsules,
        first_attempt_passes,
        rollback_count,
        generated_at: now_utc(),
    })
}
