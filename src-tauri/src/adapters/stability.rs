// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapters/stability.rs — Stability AI Platform ProviderAdapter (Lane A)
//! =======================================================================
//! Surfaces Stable Fast 3D (their tuned SPAR3D variant) at
//! `POST /v2beta/3d/stable-fast-3d`. Pricing is credit-based: 2 credits per
//! generation, $10 = 1000 credits → roughly $0.02 each.
//!
//! LIVENESS STRATEGY
//! -----------------
//! Stability has no per-model metadata endpoint we can hit cheaply — the only
//! way to confirm `stable-fast-3d` is reachable is to actually submit a job.
//! Since each call burns 2 credits we do NOT run a real liveness ping; instead
//! we re-use `auth_probe` as the cheapest available signal and report
//! `HealthStatus::Verified` if the account endpoint responds. The matrix's
//! deep-scan flow is still cheaper than running a generation.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const API_BASE: &str = "https://api.stability.ai";

pub struct StabilityAdapter;

fn http_client() -> Result<reqwest::Client, AdapterError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AdapterError::NetworkError {
            message: e.to_string(),
        })
}

#[async_trait]
impl ProviderAdapter for StabilityAdapter {
    fn id(&self) -> &'static str {
        "stability"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let resp = http_client()?
            .get(format!("{API_BASE}/v1/user/account"))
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
        // Stable Fast 3D supports both image-to-3d and photo-to-3d. Emit one row
        // per capability to match the matrix's row shape.
        Ok(vec![
            ModelInfo {
                id: "stable-fast-3d".to_string(),
                display_name: "Stable Fast 3D".to_string(),
                capability: "image-to-3d".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["3d".to_string()],
            },
            ModelInfo {
                id: "stable-fast-3d".to_string(),
                display_name: "Stable Fast 3D".to_string(),
                capability: "photo-to-3d".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["3d".to_string()],
            },
        ])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // No free per-model probe. Accept the auth result as proof of liveness
        // for the single curated model. Documented above.
        match self.auth_probe(api_key).await {
            Ok(()) => Ok(HealthStatus::Verified),
            Err(AdapterError::InvalidKey) => Ok(HealthStatus::AccessDenied),
            Err(AdapterError::RateLimited) => Ok(HealthStatus::Errored {
                message: "rate limited".into(),
            }),
            Err(e) => Ok(HealthStatus::Errored {
                message: e.to_string(),
            }),
        }
    }
}
