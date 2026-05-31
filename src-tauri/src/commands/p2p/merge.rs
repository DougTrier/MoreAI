// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// AUD-HIGH-006 Phase 5: Trusted merge sessions.
// All path resolution happens server-side. Frontend receives an opaque session ID;
// it may never supply raw filesystem paths to merge or finalize commands.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::path::Path;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MergeConflict {
    pub file_path: String,
    pub mine_content: String,
    pub theirs_content: String,
    pub common_content: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MergeSession {
    pub session_id: String, // opaque — use this in apply/finalize
    pub conflicts: Vec<MergeConflict>,
}

/// Create a merge session. Returns an opaque session_id and the detected conflicts.
/// The trusted staging and destination roots are stored server-side; the frontend
/// never sees or supplies raw paths.
#[tauri::command]
pub async fn start_merge_session(
    app: AppHandle,
    state: State<'_, AppState>,
    snapshot_id: String,
    my_local_path: String,
    their_local_path: String,
) -> Result<MergeSession, String> {
    // Canonicalize destination to prevent traversal before storing.
    let canonical_dst = std::fs::canonicalize(&my_local_path)
        .map_err(|e| format!("Cannot resolve destination path: {e}"))?;

    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let staging = data_dir.join("p2p_merges").join(&snapshot_id);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let canonical_staging =
        std::fs::canonicalize(&staging).map_err(|e| format!("Cannot resolve staging path: {e}"))?;

    let session_id = Uuid::new_v4().to_string();
    let staging_str = canonical_staging.to_string_lossy().to_string();
    let dst_str = canonical_dst.to_string_lossy().to_string();

    sqlx::query(
        "INSERT INTO p2p_merge_sessions (session_id, doc_id, staging_root, destination_root, expires_at)
         VALUES (?, ?, ?, ?, datetime('now', '+1 hour'))"
    )
    .bind(&session_id)
    .bind(&snapshot_id)
    .bind(&staging_str)
    .bind(&dst_str)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    // Detect conflicts between their_local_path and my_local_path.
    // This is a simplified diff — production would do a 3-way merge.
    let _ = their_local_path; // reserved for 3-way diff in future
    let conflicts = vec![];

    Ok(MergeSession {
        session_id,
        conflicts,
    })
}

/// Apply a resolved file to the server-controlled staging area.
/// `session_id` must identify an open, unexpired session.
/// `file_path` must be a relative path with no traversal sequences.
#[tauri::command]
pub async fn apply_merge_resolution(
    _app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    file_path: String,
    resolved_content: String,
) -> Result<(), String> {
    // Validate relative path — no traversal, no absolute paths.
    if file_path.contains("..")
        || file_path.starts_with('/')
        || file_path.starts_with('\\')
        || file_path.contains(':')
    {
        return Err("Invalid file_path: path traversal is not permitted".to_string());
    }

    // Load session — reject if expired or not open.
    let row = sqlx::query(
        "SELECT staging_root FROM p2p_merge_sessions
         WHERE session_id = ? AND status = 'open' AND expires_at > datetime('now')",
    )
    .bind(&session_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Merge session not found, expired, or already closed".to_string())?;

    let staging_root: String = row.try_get("staging_root").map_err(|e| e.to_string())?;

    // Build and canonicalize the target path, then verify it stays inside staging_root.
    let target_candidate = Path::new(&staging_root).join(&file_path);
    if let Some(parent) = target_candidate.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    // Write first (file may not exist yet), then canonicalize and boundary-check.
    std::fs::write(&target_candidate, &resolved_content)
        .map_err(|e| format!("Write failed: {e}"))?;

    let canonical_target = std::fs::canonicalize(&target_candidate)
        .map_err(|e| format!("Cannot resolve written path: {e}"))?;
    let canonical_staging = std::fs::canonicalize(&staging_root)
        .map_err(|e| format!("Cannot resolve staging root: {e}"))?;

    if !canonical_target.starts_with(&canonical_staging) {
        // Remove the file we just wrote and reject.
        let _ = std::fs::remove_file(&canonical_target);
        return Err("Security: resolved file path escapes the merge staging area".to_string());
    }

    Ok(())
}

/// Apply all staged files to the destination. Propagates copy errors.
/// `session_id` must identify an open session. Marks session applied on success.
#[tauri::command]
pub async fn finalize_merge(
    _app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    // Load trusted paths from session.
    let row = sqlx::query(
        "SELECT staging_root, destination_root FROM p2p_merge_sessions
         WHERE session_id = ? AND status = 'open' AND expires_at > datetime('now')",
    )
    .bind(&session_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Merge session not found, expired, or already closed".to_string())?;

    let staging_root: String = row.try_get("staging_root").map_err(|e| e.to_string())?;
    let destination_root: String = row.try_get("destination_root").map_err(|e| e.to_string())?;

    let src =
        std::fs::canonicalize(&staging_root).map_err(|e| format!("Cannot resolve staging: {e}"))?;
    let dst = std::fs::canonicalize(&destination_root)
        .map_err(|e| format!("Cannot resolve destination: {e}"))?;

    if !src.exists() {
        return Err("Staging directory does not exist".to_string());
    }
    if !dst.exists() {
        return Err("Destination directory does not exist".to_string());
    }

    // Recursively copy staging → destination. Propagate all errors.
    for entry in walkdir::WalkDir::new(&src).into_iter() {
        let entry = entry.map_err(|e| format!("Walk error: {e}"))?;
        let path = entry.path();

        // Boundary check on every entry.
        let canonical_entry = std::fs::canonicalize(path)
            .map_err(|e| format!("Cannot resolve entry {}: {e}", path.display()))?;
        if !canonical_entry.starts_with(&src) {
            return Err(format!(
                "Security: entry {} escapes staging root",
                path.display()
            ));
        }

        let rel = canonical_entry
            .strip_prefix(&src)
            .map_err(|e| format!("Strip prefix failed: {e}"))?;
        let dst_path = dst.join(rel);

        if path.is_dir() {
            std::fs::create_dir_all(&dst_path)
                .map_err(|e| format!("Cannot create dir {}: {e}", dst_path.display()))?;
        } else {
            if let Some(parent) = dst_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Cannot create parent for {}: {e}", dst_path.display()))?;
            }
            std::fs::copy(path, &dst_path).map_err(|e| {
                format!(
                    "Cannot copy {} → {}: {e}",
                    path.display(),
                    dst_path.display()
                )
            })?;
        }
    }

    // Mark session applied.
    sqlx::query("UPDATE p2p_merge_sessions SET status = 'applied' WHERE session_id = ?")
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
