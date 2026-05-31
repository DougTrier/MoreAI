// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ideogram.rs — Ideogram ProviderAdapter
//! Image generation strong on text-in-image. Uses Api-Key header (NOT bearer).

use super::{status_to_health, AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const ENDPOINT_BASE: &str = "https://api.ideogram.ai";

pub struct IdeogramAdapter;

#[async_trait]
impl ProviderAdapter for IdeogramAdapter {
    fn id(&self) -> &'static str {
        "ideogram"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        // Ideogram has no /me; we use HEAD on the generate endpoint to verify auth.
        let resp = client
            .head(format!("{ENDPOINT_BASE}/generate"))
            .header("Api-Key", api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        match resp.status().as_u16() {
            // 200/405 = endpoint reachable + auth accepted (HEAD often 405 but auth checked first)
            200 | 405 => Ok(()),
            401 | 403 => Err(AdapterError::InvalidKey),
            429 => Err(AdapterError::RateLimited),
            s => Err(AdapterError::Unknown {
                message: format!("HTTP {s}"),
            }),
        }
    }

    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        let mk = |id: &str, name: &str, cap: &str| ModelInfo {
            id: id.to_string(),
            display_name: name.to_string(),
            capability: cap.to_string(),
            context_window: None,
            deprecated: false,
            modalities: vec!["image".to_string()],
        };
        Ok(vec![
            mk("ideogram-v2", "Ideogram v2", "image-gen"),
            mk("ideogram-v2-turbo", "Ideogram v2 Turbo", "image-gen"),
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
            .head(format!("{ENDPOINT_BASE}/generate"))
            .header("Api-Key", api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        Ok(status_to_health(status, &body))
    }
}
