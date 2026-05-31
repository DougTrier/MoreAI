// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! akool.rs — Akool Provider Adapter (Avatar Studio, Lane C)
//! ==========================================================
//! Talking-head + face-swap + motion-gen via api.akool.com.
//!
//! AUTH: Bearer token (`Authorization: Bearer <key>`).
//! LIVENESS: GET /api/open/v3/getCredit returns the remaining credit balance
//! — the same call the dashboard uses, free of charge.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;
use std::time::Duration;

pub struct AkoolAdapter;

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
impl ProviderAdapter for AkoolAdapter {
    fn id(&self) -> &'static str {
        "akool"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        let resp = client
            .get("https://api.akool.com/api/open/v3/getCredit")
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
        Ok(vec![
            ModelInfo {
                id: "akool_face_swap".to_string(),
                display_name: "Face Swap".to_string(),
                capability: "face-swap".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["image".into(), "video".into()],
            },
            ModelInfo {
                id: "akool_talking_photo".to_string(),
                display_name: "Talking Photo".to_string(),
                capability: "talking-head".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["image".into(), "audio".into(), "video".into()],
            },
            ModelInfo {
                id: "akool_motion".to_string(),
                display_name: "Image Motion".to_string(),
                capability: "motion-gen".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["image".into(), "video".into()],
            },
        ])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        let resp = client
            .get("https://api.akool.com/api/open/v3/getCredit")
            .header("Authorization", format!("Bearer {api_key}"))
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        Ok(map_status(resp.status().as_u16()))
    }
}
