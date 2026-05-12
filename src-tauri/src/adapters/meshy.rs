// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapters/meshy.rs — Meshy ProviderAdapter (Lane A)
//! ===================================================
//! Meshy offers `text-to-3d` and `image-to-3d` via a single bearer-token API.
//! Free tier: 200 credits/month. Paid: ~$0.10/generation. We surface a single
//! model row (`meshy-4`) — the actual model selection happens server-side
//! when the user submits a task.
//!
//! LIVENESS STRATEGY
//! -----------------
//! Meshy has no public per-model metadata endpoint. The cheapest verification
//! is `GET /v1/account` which confirms auth + remaining credits. We re-use
//! `auth_probe` for the liveness call so deep-scan does NOT burn credits.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const API_BASE: &str = "https://api.meshy.ai";

pub struct MeshyAdapter;

fn http_client() -> Result<reqwest::Client, AdapterError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AdapterError::NetworkError {
            message: e.to_string(),
        })
}

#[async_trait]
impl ProviderAdapter for MeshyAdapter {
    fn id(&self) -> &'static str {
        "meshy"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let resp = http_client()?
            .get(format!("{API_BASE}/v1/account"))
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
            // Meshy has occasionally returned 404 for legacy keys; accept any
            // 2xx as good.
            s if (200..300).contains(&s) => Ok(()),
            s => Err(AdapterError::Unknown {
                message: format!("HTTP {s}"),
            }),
        }
    }

    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        Ok(vec![
            ModelInfo {
                id: "meshy-4".to_string(),
                display_name: "Meshy-4".to_string(),
                capability: "text-to-3d".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["3d".to_string()],
            },
            ModelInfo {
                id: "meshy-4".to_string(),
                display_name: "Meshy-4".to_string(),
                capability: "image-to-3d".to_string(),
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
        // No free per-model endpoint; trust the account probe. Documented above.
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
