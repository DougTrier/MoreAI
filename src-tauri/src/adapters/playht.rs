// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! playht.rs — PlayHT TTS + voice-clone adapter (Lane D)
//! ======================================================
//! Implements the `ProviderAdapter` trait for the Provider Matrix.
//!
//! Auth     : Bearer token + `X-USER-ID` header (BOTH required by PlayHT).
//!            Stored as `USER_ID:SECRET_KEY` in keys.db (single string per id),
//!            split on first `:` at probe time.
//! Probe    : GET /voices — free; cheaper proxy than running TTS.
//! List     : same /voices endpoint; returns ModelInfo for the engine variants.
//! Liveness : same /voices probe (per spec §6 — generation is paid).

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

pub const PLAYHT_BASE: &str = "https://api.play.ht/api/v2";
pub const PLAYHT_USER_ID_DELIM: char = ':';

pub struct PlayHTAdapter;

fn http_to_health(status: u16) -> HealthStatus {
    match status {
        200 => HealthStatus::Verified,
        401 | 403 => HealthStatus::AccessDenied,
        402 => HealthStatus::TierRequired {
            message: "Creator plan required".into(),
        },
        404 => HealthStatus::Deprecated,
        429 => HealthStatus::Errored {
            message: "Rate limited".into(),
        },
        s => HealthStatus::Errored {
            message: format!("HTTP {s}"),
        },
    }
}

fn split_combined(combined: &str) -> Option<(&str, &str)> {
    let mut it = combined.splitn(2, PLAYHT_USER_ID_DELIM);
    let user = it.next()?;
    let key = it.next()?;
    if user.is_empty() || key.is_empty() {
        None
    } else {
        Some((user, key))
    }
}

#[async_trait]
impl ProviderAdapter for PlayHTAdapter {
    fn id(&self) -> &'static str {
        "playht"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let Some((user_id, key)) = split_combined(api_key) else {
            return Err(AdapterError::InvalidKey);
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{PLAYHT_BASE}/voices"))
            .bearer_auth(key)
            .header("X-USER-ID", user_id)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        match resp.status().as_u16() {
            200 => Ok(()),
            401 | 403 => Err(AdapterError::InvalidKey),
            429 => Err(AdapterError::RateLimited),
            s => Err(AdapterError::Unknown {
                message: format!("HTTP {s}"),
            }),
        }
    }

    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        // PlayHT exposes voice engines (Play3.0-mini, PlayHT2.0) rather than discrete
        // models. Surface a curated stable trio aligned with the Provider Matrix UI.
        Ok(vec![
            ModelInfo {
                id: "Play3.0-mini".to_string(),
                display_name: "Play 3.0-mini".to_string(),
                capability: "tts".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
            ModelInfo {
                id: "PlayHT2.0".to_string(),
                display_name: "PlayHT 2.0".to_string(),
                capability: "tts".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
            ModelInfo {
                id: "playht_voice_clone".to_string(),
                display_name: "Voice Clone (instant)".to_string(),
                capability: "voice-clone".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
        ])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        let Some((user_id, key)) = split_combined(api_key) else {
            return Ok(HealthStatus::AccessDenied);
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{PLAYHT_BASE}/voices"))
            .bearer_auth(key)
            .header("X-USER-ID", user_id)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        Ok(http_to_health(resp.status().as_u16()))
    }
}
