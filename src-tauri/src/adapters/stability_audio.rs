// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! stability_audio.rs — Stability AI Audio (Stable Audio 2) adapter (Lane D)
//! ===========================================================================
//! Implements the `ProviderAdapter` trait for the Provider Matrix.
//! SEPARATE from Lane A's image `stability.rs` but SHARES the
//! `stability_global` key in keys.db.
//!
//! Auth     : Bearer token.
//! Probe    : GET /v1/user/account — free, returns credit balance.
//! List     : single curated model `stable-audio-2` (only public option today).
//! Liveness : reuses /v1/user/account; generation is paid.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

pub const STABILITY_BASE: &str = "https://api.stability.ai";

pub struct StabilityAudioAdapter;

fn http_to_health(status: u16) -> HealthStatus {
    match status {
        200 => HealthStatus::Verified,
        401 | 403 => HealthStatus::AccessDenied,
        402 => HealthStatus::TierRequired {
            message: "Top up Stability credits".into(),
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

#[async_trait]
impl ProviderAdapter for StabilityAudioAdapter {
    fn id(&self) -> &'static str {
        "stability_audio"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{STABILITY_BASE}/v1/user/account"))
            .bearer_auth(api_key)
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
        Ok(vec![
            ModelInfo {
                id: "stable-audio-2".to_string(),
                display_name: "Stable Audio 2.0".to_string(),
                capability: "music-gen".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
            // Stable Audio 2 is also the engine for short SFX; surface a separate
            // capability row so it appears in the "Sound Effects" table grouping.
            ModelInfo {
                id: "stable-audio-2".to_string(),
                display_name: "Stable Audio 2.0 (SFX)".to_string(),
                capability: "sfx".to_string(),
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
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{STABILITY_BASE}/v1/user/account"))
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        Ok(http_to_health(resp.status().as_u16()))
    }
}
