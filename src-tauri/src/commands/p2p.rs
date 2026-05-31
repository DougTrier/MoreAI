// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use url::Url;

pub mod audio;
pub mod chat;
pub mod crdt;
pub mod discovery;
pub mod documents;
pub mod encryption;
pub mod handshake;
pub mod identity;
pub mod lan_server;
pub mod merge;
pub mod pooling;
pub mod presence;
pub mod recording;
pub mod sandbox;
pub mod session;
pub mod snapshot;
pub mod streaming;
pub mod sync;
pub mod transport;

#[derive(Serialize, Deserialize, Debug)]
pub struct BridgeInvite {
    pub endpoint: String,
    pub fingerprint: String,
    pub display_name: String,
    pub token: String,
    pub allowed_models: Option<Vec<String>>,
    // M-010: Optional metadata encoded by invite generator. If absent, defaults apply.
    pub shareable: Option<bool>,
    pub cost_tier: Option<String>,
}

#[tauri::command]
pub async fn generate_bridge_invite(
    app: AppHandle,
    endpoint: String,
    fingerprint: String,
    display_name: String,
    token: String,
    allowed_models: Option<Vec<String>>,
) -> Result<String, String> {
    let mut url = Url::parse("bridge://import").map_err(|e| format!("URL error: {}", e))?;
    url.query_pairs_mut()
        .append_pair("endpoint", &endpoint)
        .append_pair("fingerprint", &fingerprint)
        .append_pair("name", &display_name)
        .append_pair("token", &token);

    if let Some(models) = allowed_models {
        url.query_pairs_mut()
            .append_pair("models", &models.join(","));
    }

    let _ = app.emit("p2p:invite_generated", ());

    Ok(url.to_string())
}

#[tauri::command]
pub async fn parse_bridge_invite(app: AppHandle, uri: String) -> Result<BridgeInvite, String> {
    let url = Url::parse(&uri).map_err(|e| {
        let _ = app.emit("p2p:invite_rejected:malformed_uri", ());
        format!("Invalid invite URI: {}", e)
    })?;
    if url.scheme() != "bridge" {
        let _ = app.emit("p2p:invite_rejected:invalid_scheme", ());
        return Err("Invalid scheme. Expected bridge://".into());
    }

    let mut endpoint = String::new();
    let mut fingerprint = String::new();
    let mut display_name = String::new();
    let mut token = String::new();
    let mut allowed_models = None;
    let mut shareable: Option<bool> = None;
    let mut cost_tier: Option<String> = None;

    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "endpoint" => endpoint = v.to_string(),
            "fingerprint" => fingerprint = v.to_string(),
            "name" => display_name = v.to_string(),
            "token" => token = v.to_string(),
            "models" => allowed_models = Some(v.split(',').map(|s| s.to_string()).collect()),
            // M-010: Parse optional metadata fields when present in invite URL.
            "shareable" => shareable = Some(v.as_ref() == "true"),
            "cost_tier" => cost_tier = Some(v.to_string()),
            _ => {}
        }
    }

    if endpoint.is_empty() || fingerprint.is_empty() || token.is_empty() {
        let _ = app.emit("p2p:invite_rejected:missing_fields", ());
        return Err("Missing required fields in invite URI".into());
    }
    if !endpoint.starts_with("https://") {
        let _ = app.emit("p2p:invite_rejected:insecure_endpoint", ());
        return Err("Endpoint must use https://".into());
    }
    // Fingerprint must be a 64-character lowercase hex SHA-256 string.
    if fingerprint.len() != 64 || !fingerprint.chars().all(|c| c.is_ascii_hexdigit()) {
        let _ = app.emit("p2p:invite_rejected:invalid_fingerprint", ());
        return Err("Fingerprint must be a 64-character hex SHA-256 string".into());
    }

    Ok(BridgeInvite {
        endpoint,
        fingerprint,
        display_name,
        token,
        allowed_models,
        shareable,
        cost_tier,
    })
}

#[tauri::command]
pub async fn import_bridge_invite(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    uri: String,
) -> Result<crate::commands::models::ModelRecord, String> {
    let invite = parse_bridge_invite(app.clone(), uri).await?;

    let model_name = invite
        .allowed_models
        .unwrap_or_default()
        .first()
        .cloned()
        .unwrap_or_else(|| "local_llm".to_string());

    let input = crate::commands::models::ModelInput {
        display_name: invite.display_name,
        provider_type: "bridge".into(),
        endpoint_url: invite.endpoint,
        source_class: "bridge".into(),
        api_key: Some(invite.token),
        model_name,
        enabled: true,
        supports_streaming: true,
        cert_fingerprint: Some(invite.fingerprint),
        // M-010: Use metadata from invite if present; fall back to safe defaults.
        // shareable defaults false — non-shareable is the safer interpretation when absent.
        cost_tier: invite.cost_tier.unwrap_or_else(|| "free".to_string()),
        shareable: invite.shareable.unwrap_or(false),
        max_context_tokens: None,
    };
    let record = crate::commands::models::create_model(input, state, app.clone()).await?;
    let _ = app.emit("p2p:invite_imported", ());
    Ok(record)
}

#[tauri::command]
pub async fn revoke_bridge_pairing(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    model_id: String,
) -> Result<(), String> {
    // Delete token from keychain
    let _ = crate::key_store::delete_key(&model_id).await;

    // Disable model and mark revoked
    sqlx::query(
        "UPDATE models SET enabled = 0, display_name = display_name || ' (Revoked)' WHERE id = ?",
    )
    .bind(&model_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    let _ = app.emit("p2p:pair_revoked", ());

    Ok(())
}
