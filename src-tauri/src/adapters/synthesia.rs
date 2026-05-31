// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! synthesia.rs — Synthesia Provider Adapter (Avatar Studio, Lane C)
//! ==================================================================
//! Studio-grade talking-head via api.synthesia.io/v2.
//!
//! AUTH: Bearer token (`Authorization: Bearer <key>`).
//!
//! LIVENESS NOTE — DEFERRED VERIFICATION
//! --------------------------------------
//! Synthesia does NOT publish a free credit/balance endpoint on its public API.
//! The cheapest reliable probe is GET /v2/avatars (lists studio avatars), which
//! is rate-limited but free of generation cost. Real generation ($1.50/minute)
//! is what would actually confirm the key can submit jobs, but that verification
//! is deferred to the first real run — per spec §6 last paragraph.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;
use std::time::Duration;

pub struct SynthesiaAdapter;

fn map_status(status: u16) -> HealthStatus {
    match status {
        200..=299 => HealthStatus::Verified,
        401 | 403 => HealthStatus::AccessDenied,
        402 => HealthStatus::TierRequired {
            message: "Enterprise plan required".to_string(),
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
impl ProviderAdapter for SynthesiaAdapter {
    fn id(&self) -> &'static str {
        "synthesia"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        let resp = client
            .get("https://api.synthesia.io/v2/avatars")
            .header("Authorization", format!("Bearer {api_key}"))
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

    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        Ok(vec![ModelInfo {
            id: "synthesia_studio".to_string(),
            display_name: "Studio Avatar".to_string(),
            capability: "talking-head".to_string(),
            context_window: None,
            deprecated: false,
            modalities: vec!["image".into(), "audio".into(), "video".into()],
        }])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // Reuse /avatars — Synthesia exposes no cheaper probe; deferred deep verification.
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        let resp = client
            .get("https://api.synthesia.io/v2/avatars")
            .header("Authorization", format!("Bearer {api_key}"))
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        Ok(map_status(resp.status().as_u16()))
    }
}
