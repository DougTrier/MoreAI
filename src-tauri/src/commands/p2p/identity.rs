// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! identity.rs — ECDSA key generation and storage

use p256::ecdsa::SigningKey;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey};
use rand::rngs::OsRng;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::key_store;
use crate::AppState;
use tauri::State;

/// Ensure identity keys exist on startup or first access.
pub async fn ensure_identity_keys(pool: &sqlx::SqlitePool) -> Result<(), String> {
    let priv_key_str = key_store::retrieve_key("p2p_identity_private")
        .await
        .unwrap_or_default();

    if priv_key_str.is_empty() {
        // Generate new ECDSA P-256 keypair
        let signing_key = SigningKey::random(&mut OsRng);
        let priv_pem = signing_key
            .to_pkcs8_pem(Default::default())
            .map_err(|e| format!("Failed to encode private key: {}", e))?
            .to_string();

        let verifying_key = signing_key.verifying_key();
        let pub_hex = hex::encode(verifying_key.to_sec1_bytes());

        // Derive stable UUID from public key hash
        let mut hasher = Sha256::new();
        hasher.update(verifying_key.to_sec1_bytes());
        let hash = hasher.finalize();
        let mut uuid_bytes = [0u8; 16];
        uuid_bytes.copy_from_slice(&hash[0..16]);
        // Set UUID v4 variants
        uuid_bytes[6] = (uuid_bytes[6] & 0x0f) | 0x40; // Version 4
        uuid_bytes[8] = (uuid_bytes[8] & 0x3f) | 0x80; // Variant 1
        let peer_id = Uuid::from_bytes(uuid_bytes).to_string();

        // Store private key
        key_store::store_key("p2p_identity_private", &priv_pem).await?;

        let now = chrono::Utc::now().to_rfc3339();

        // Store self in p2p_peers
        sqlx::query(
            "INSERT OR REPLACE INTO p2p_peers (peer_id, public_key, display_name, display_abbrev, color, last_seen, trusted) 
             VALUES (?, ?, 'Me', 'ME', '#5b6ef5', ?, 1)"
        )
        .bind(&peer_id)
        .bind(&pub_hex)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to store self peer: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn get_p2p_public_key(state: State<'_, AppState>) -> Result<String, String> {
    ensure_identity_keys(&state.pool).await?;
    
    let priv_key_str = key_store::retrieve_key("p2p_identity_private").await?;
    if priv_key_str.is_empty() {
        return Err("Identity key not found after ensure".to_string());
    }

    let signing_key = SigningKey::from_pkcs8_pem(&priv_key_str)
        .map_err(|e| format!("Failed to parse private key: {}", e))?;
    let verifying_key = signing_key.verifying_key();
    
    Ok(hex::encode(verifying_key.to_sec1_bytes()))
}

#[tauri::command]
pub async fn get_p2p_peer_id(state: State<'_, AppState>) -> Result<String, String> {
    let pub_hex = get_p2p_public_key(state).await?;
    let pub_bytes = hex::decode(&pub_hex).map_err(|e| format!("Invalid hex: {}", e))?;
    
    let mut hasher = Sha256::new();
    hasher.update(&pub_bytes);
    let hash = hasher.finalize();
    
    let mut uuid_bytes = [0u8; 16];
    uuid_bytes.copy_from_slice(&hash[0..16]);
    uuid_bytes[6] = (uuid_bytes[6] & 0x0f) | 0x40;
    uuid_bytes[8] = (uuid_bytes[8] & 0x3f) | 0x80;
    
    Ok(Uuid::from_bytes(uuid_bytes).to_string())
}

#[derive(serde::Serialize)]
pub struct TrustedPeer {
    pub peer_id: String,
    pub public_key: String,
    pub display_name: String,
    pub last_seen_at: Option<String>,
}

#[tauri::command]
pub async fn trust_peer(
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    sqlx::query("UPDATE p2p_peers SET trusted = 1 WHERE peer_id = ?")
        .bind(&peer_id)
        .execute(&pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn get_trusted_peers(
    state: State<'_, AppState>,
) -> Result<Vec<TrustedPeer>, String> {
    let pool = (*state.inner().pool).clone();
    
    // Exclude self — self-entry is seeded with display_name='Me' and must never appear in the friend list
    let self_id = get_p2p_peer_id(state.clone()).await.unwrap_or_default();
    let rows = sqlx::query(
        "SELECT peer_id, public_key, display_name, last_seen FROM p2p_peers WHERE trusted = 1 AND peer_id != ?"
    )
    .bind(&self_id)
    .fetch_all(&pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    let mut peers = Vec::new();
    for r in rows {
        use sqlx::Row;
        peers.push(TrustedPeer {
            peer_id: r.try_get("peer_id").unwrap_or_default(),
            public_key: r.try_get("public_key").unwrap_or_default(),
            display_name: r.try_get("display_name").unwrap_or_default(),
            last_seen_at: r.try_get("last_seen").ok(),
        });
    }
    
    Ok(peers)
}

#[tauri::command]
pub async fn connect_to_trusted_peer(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let row = sqlx::query("SELECT trusted FROM p2p_peers WHERE peer_id = ? AND trusted = 1")
        .bind(&peer_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    if row.is_none() {
        return Err("Peer is not trusted or does not exist".to_string());
    }

    use tauri::Emitter;
    let _ = app.emit("p2p:connecting", peer_id.clone());
    Ok(())
}

#[tauri::command]
pub async fn remove_trusted_peer(
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    sqlx::query("UPDATE p2p_peers SET trusted = 0 WHERE peer_id = ?")
        .bind(&peer_id)
        .execute(&pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;
    Ok(())
}
