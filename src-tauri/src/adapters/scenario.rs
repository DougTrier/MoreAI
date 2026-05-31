// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! scenario.rs — Scenario.gg ProviderAdapter
//! Game-art specialist (sprites, textures, 2D). Bearer auth.

use super::{status_to_health, AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const ENDPOINT_BASE: &str = "https://api.cloud.scenario.com/v1";

pub struct ScenarioAdapter;

#[async_trait]
impl ProviderAdapter for ScenarioAdapter {
    fn id(&self) -> &'static str {
        "scenario"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{ENDPOINT_BASE}/me"))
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
        let mk = |id: &str, name: &str, cap: &str| ModelInfo {
            id: id.to_string(),
            display_name: name.to_string(),
            capability: cap.to_string(),
            context_window: None,
            deprecated: false,
            modalities: vec!["image".to_string()],
        };
        Ok(vec![
            mk("scenario-flux-1-pro", "Scenario Flux 1 Pro", "image-gen"),
            mk(
                "scenario-flux-1-pro-sprite",
                "Scenario Flux 1 Pro Sprite",
                "sprite-gen",
            ),
            mk("scenario-pixel", "Scenario Pixel Art", "sprite-gen"),
            mk(
                "scenario-texture-pbr",
                "Scenario PBR Texture",
                "texture-gen",
            ),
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
            .get(format!("{ENDPOINT_BASE}/me"))
            .bearer_auth(api_key)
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
