// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapters/tripo.rs — Tripo3D ProviderAdapter (Lane A)
//! =====================================================
//! Tripo3D offers `text-to-3d` and `image-to-3d`. Free tier: 600 credits per
//! 30 days. Paid: ~$0.05/generation. The auth probe is the credit-balance
//! endpoint at `/v2/openapi/user/balance`.
//!
//! LIVENESS STRATEGY
//! -----------------
//! Same as Stability/Meshy — no free per-model metadata route, so liveness
//! reuses the auth probe and reports `Verified` on success.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const API_BASE: &str = "https://api.tripo3d.ai";

pub struct TripoAdapter;

fn http_client() -> Result<reqwest::Client, AdapterError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AdapterError::NetworkError {
            message: e.to_string(),
        })
}

#[async_trait]
impl ProviderAdapter for TripoAdapter {
    fn id(&self) -> &'static str {
        "tripo"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let resp = http_client()?
            .get(format!("{API_BASE}/v2/openapi/user/balance"))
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
                id: "tripo-v2".to_string(),
                display_name: "Tripo v2".to_string(),
                capability: "text-to-3d".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["3d".to_string()],
            },
            ModelInfo {
                id: "tripo-v2".to_string(),
                display_name: "Tripo v2".to_string(),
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
