// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct FileReservation {
    pub id: i64,
    pub session_id: String,
    pub file_path: String,
    pub reservation_type: String,
    pub claimed_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ClaimResult {
    pub granted: bool,
    pub reservation: Option<FileReservation>,
    pub blocked_by_session: Option<String>,
    pub message: String,
}

#[tauri::command]
pub async fn claim_file_reservation(
    state: State<'_, AppState>,
    session_id: String,
    file_path: String,
    reservation_type: String,
) -> Result<ClaimResult, String> {
    let pool = &*state.pool;

    // Check for conflicting active reservations on this path
    let conflict = sqlx::query!(
        "SELECT session_id, reservation_type FROM file_reservations
         WHERE file_path = ? AND released_at IS NULL AND session_id != ?",
        file_path,
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(existing) = conflict {
        // read_only vs read_only is fine — anything with exclusive_write blocks
        let blocks =
            existing.reservation_type == "exclusive_write" || reservation_type == "exclusive_write";
        if blocks {
            return Ok(ClaimResult {
                granted: false,
                reservation: None,
                blocked_by_session: Some(existing.session_id),
                message: format!(
                    "File '{}' is reserved by another session with '{}'.",
                    file_path, existing.reservation_type
                ),
            });
        }
    }

    // Upsert: if this session already has a reservation on this file, update it
    sqlx::query!(
        "INSERT INTO file_reservations (session_id, file_path, reservation_type)
         VALUES (?, ?, ?)
         ON CONFLICT(file_path, session_id) DO UPDATE SET
           reservation_type = excluded.reservation_type,
           claimed_at = datetime('now'),
           released_at = NULL",
        session_id,
        file_path,
        reservation_type
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let row = sqlx::query!(
        "SELECT id, session_id, file_path, reservation_type, claimed_at
         FROM file_reservations WHERE file_path = ? AND session_id = ? AND released_at IS NULL",
        file_path,
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ClaimResult {
        granted: true,
        reservation: Some(FileReservation {
            id: row.id.unwrap_or(0),
            session_id: row.session_id,
            file_path: row.file_path,
            reservation_type: row.reservation_type,
            claimed_at: row.claimed_at,
        }),
        blocked_by_session: None,
        message: format!(
            "Reservation granted: '{}' on '{}'.",
            reservation_type, file_path
        ),
    })
}

#[tauri::command]
pub async fn release_file_reservation(
    state: State<'_, AppState>,
    session_id: String,
    file_path: String,
) -> Result<(), String> {
    sqlx::query!(
        "UPDATE file_reservations SET released_at = datetime('now')
         WHERE session_id = ? AND file_path = ? AND released_at IS NULL",
        session_id,
        file_path
    )
    .execute(&*state.pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn release_all_reservations(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<u64, String> {
    let result = sqlx::query!(
        "UPDATE file_reservations SET released_at = datetime('now')
         WHERE session_id = ? AND released_at IS NULL",
        session_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.rows_affected())
}

#[tauri::command]
pub async fn get_file_reservations(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<Vec<FileReservation>, String> {
    let rows = sqlx::query!(
        "SELECT id, session_id, file_path, reservation_type, claimed_at
         FROM file_reservations WHERE file_path = ? AND released_at IS NULL",
        file_path
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| FileReservation {
            id: r.id.unwrap_or(0),
            session_id: r.session_id,
            file_path: r.file_path,
            reservation_type: r.reservation_type,
            claimed_at: r.claimed_at,
        })
        .collect())
}

#[tauri::command]
pub async fn list_active_reservations(
    state: State<'_, AppState>,
) -> Result<Vec<FileReservation>, String> {
    let rows = sqlx::query!(
        "SELECT id, session_id, file_path, reservation_type, claimed_at
         FROM file_reservations WHERE released_at IS NULL ORDER BY claimed_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| FileReservation {
            id: r.id,
            session_id: r.session_id,
            file_path: r.file_path,
            reservation_type: r.reservation_type,
            claimed_at: r.claimed_at,
        })
        .collect())
}
