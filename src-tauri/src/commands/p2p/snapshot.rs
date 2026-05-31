// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use zip::write::FileOptions;
use zip::ZipWriter;

#[derive(Serialize, Deserialize, Clone, Debug, sqlx::FromRow)]
pub struct P2PSnapshot {
    pub snapshot_id: String,
    pub session_id: String,
    pub peer_a_id: String,
    pub peer_b_id: String,
    pub snapshot_path: String,
    pub created_at: String,
}

fn zip_dir(
    it: &mut dyn Iterator<Item = walkdir::DirEntry>,
    prefix: &str,
    writer: File,
    method: zip::CompressionMethod,
) -> zip::result::ZipResult<()> {
    let mut zip = ZipWriter::new(writer);
    let options = FileOptions::<'_, ()>::default().compression_method(method);

    let mut buffer = Vec::new();
    for entry in it {
        let path = entry.path();
        let name = path.strip_prefix(Path::new(prefix)).unwrap();

        if path.is_file() {
            #[allow(deprecated)]
            zip.start_file_from_path(name, options)?;
            let mut f = File::open(path)?;
            f.read_to_end(&mut buffer)?;
            zip.write_all(&*buffer)?;
            buffer.clear();
        } else if name.as_os_str().len() != 0 {
            #[allow(deprecated)]
            zip.add_directory_from_path(name, options)?;
        }
    }
    zip.finish()?;
    Ok(())
}

#[tauri::command]
pub async fn save_session_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    peer_a_id: String,
    peer_b_id: String,
) -> Result<P2PSnapshot, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
    let sandbox_dir = data_dir.join("p2p_workspaces").join(&session_id);

    if !sandbox_dir.exists() {
        return Err("Sandbox does not exist.".to_string());
    }

    let snapshots_dir = data_dir.join("p2p_snapshots");
    fs::create_dir_all(&snapshots_dir)
        .map_err(|e| format!("Failed to create snapshots dir: {}", e))?;

    let snapshot_id = Uuid::new_v4().to_string();
    let zip_path = snapshots_dir.join(format!("{}.zip", snapshot_id));

    let file = File::create(&zip_path).map_err(|e| format!("Failed to create zip file: {}", e))?;

    let walkdir = walkdir::WalkDir::new(&sandbox_dir);
    let it = walkdir.into_iter();

    zip_dir(
        &mut it.filter_map(|e| e.ok()),
        sandbox_dir.to_str().unwrap(),
        file,
        zip::CompressionMethod::Deflated,
    )
    .map_err(|e| format!("Failed to zip directory: {}", e))?;

    let snapshot = P2PSnapshot {
        snapshot_id: snapshot_id.clone(),
        session_id: session_id.clone(),
        peer_a_id,
        peer_b_id,
        snapshot_path: zip_path.to_string_lossy().to_string(),
        created_at: Utc::now().to_rfc3339(),
    };

    sqlx::query(
        "INSERT INTO p2p_snapshots (snapshot_id, session_id, peer_a_id, peer_b_id, snapshot_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&snapshot.snapshot_id)
    .bind(&snapshot.session_id)
    .bind(&snapshot.peer_a_id)
    .bind(&snapshot.peer_b_id)
    .bind(&snapshot.snapshot_path)
    .bind(&snapshot.created_at)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(snapshot)
}

#[tauri::command]
pub async fn get_snapshots_with_peer(
    state: State<'_, AppState>,
    my_peer_id: String,
    their_peer_id: String,
) -> Result<Vec<P2PSnapshot>, String> {
    let rows = sqlx::query_as::<_, P2PSnapshot>(
        "SELECT * FROM p2p_snapshots WHERE (peer_a_id = ? AND peer_b_id = ?) OR (peer_a_id = ? AND peer_b_id = ?) ORDER BY created_at DESC"
    )
    .bind(&my_peer_id)
    .bind(&their_peer_id)
    .bind(&their_peer_id)
    .bind(&my_peer_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows)
}
