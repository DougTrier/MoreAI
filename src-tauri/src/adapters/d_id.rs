// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! d_id.rs — D-ID Provider Adapter (Avatar Studio, Lane C)
//! ========================================================
//! Talking-head + face-gen via api.d-id.com.
//!
//! AUTH: HTTP Basic. The user enters their API key as `username:password`
//! (D-ID's published credential format). The adapter base64-encodes for the
//! Authorization header. Verified via GET /credits.
//!
//! WHY NOT REAL GENERATION FOR LIVENESS
//! -------------------------------------
//! A talking-head clip is ~$0.20/minute. Even a 5-second test would charge
//! the user every time the matrix renders. The /credits endpoint is the
//! correct cheap proxy, returning HTTP 200 with remaining credits when the
//! key is valid. Per spec §6: real-generation verification is deferred to
//! the first studio run.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use std::time::Duration;

pub struct DIdAdapter;

fn map_status(status: u16) -> HealthStatus {
    match status {
        200..=299 => HealthStatus::Verified,
        401 | 403 => HealthStatus::AccessDenied,
        402 => HealthStatus::TierRequired {
            message: "Plan upgrade required".to_string(),
        },
        404 => HealthStatus::Deprecated,
        429 => HealthStatus::Errored {
            message: "Rate limited".to_string(),
        },
        s => HealthStatus::Errored {
            message: format!("HTTP {s}"),
        },
    }
}

fn map_status_to_err(status: u16) -> AdapterError {
    match status {
        401 | 403 => AdapterError::InvalidKey,
        429 => AdapterError::RateLimited,
        s => AdapterError::Unknown {
            message: format!("HTTP {s}"),
        },
    }
}

#[async_trait]
impl ProviderAdapter for DIdAdapter {
    fn id(&self) -> &'static str {
        "d_id"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        // D-ID expects HTTP Basic. Stored key form: "username:password".
        let auth = B64.encode(api_key.as_bytes());
        let resp = client
            .get("https://api.d-id.com/credits")
            .header("Authorization", format!("Basic {auth}"))
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        match resp.status().as_u16() {
            200..=299 => Ok(()),
            s => Err(map_status_to_err(s)),
        }
    }

    /// D-ID has no public "list models" endpoint — the catalogue is fixed and
    /// surfaced from the wizard config. We hand-roll the two known models.
    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        Ok(vec![
            ModelInfo {
                id: "d_id_clip".to_string(),
                display_name: "Clips API (Premium+)".to_string(),
                capability: "talking-head".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["image".into(), "audio".into(), "video".into()],
            },
            ModelInfo {
                id: "d_id_talk".to_string(),
                display_name: "Talks API (Standard)".to_string(),
                capability: "talking-head".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["image".into(), "audio".into(), "video".into()],
            },
        ])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // Real generation is too expensive — re-use the auth probe response.
        // Per-model verification is deferred to first studio run; see header.
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        let auth = B64.encode(api_key.as_bytes());
        let resp = client
            .get("https://api.d-id.com/credits")
            .header("Authorization", format!("Basic {auth}"))
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        Ok(map_status(resp.status().as_u16()))
    }
}
