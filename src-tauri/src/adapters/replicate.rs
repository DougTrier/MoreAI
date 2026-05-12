// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapters/replicate.rs — Replicate ProviderAdapter (3D Studio Lane A)
//! =====================================================================
//! Replicate hosts hundreds of community models behind a single bearer-token
//! API. For the 3D Studio matrix we hand-curate three production-grade meshes:
//!   - firtoz/trellis              (text-to-3d, image-to-3d)
//!   - tencent-arc/hunyuan3d-2     (text-to-3d, image-to-3d)
//!   - stability-ai/stable-fast-3d (image-to-3d, photo-to-3d)
//!
//! The trait's `ModelInfo.capability` is singular, so we emit one row per
//! (model, capability) pair — matches the rest of the matrix's row schema.
//!
//! LIVENESS STRATEGY
//! -----------------
//! A real Replicate liveness probe means launching a tiny prediction with
//! `wait` enabled — that costs 1–2 cents per call. For a 3-model scan that's
//! up to 6 cents *per page load*, which we consider unacceptable. Instead we
//! hit the public model-metadata endpoint `GET /v1/models/{owner}/{name}`,
//! which is free and returns 200/404 cleanly.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

const API_BASE: &str = "https://api.replicate.com";

/// (id, display_name, capabilities) — capabilities are expanded into separate
/// ModelInfo rows by `list_models`.
const CURATED_MODELS: &[(&str, &str, &[&str])] = &[
    (
        "firtoz/trellis",
        "TRELLIS (Microsoft)",
        &["text-to-3d", "image-to-3d"],
    ),
    (
        "tencent-arc/hunyuan3d-2",
        "Hunyuan3D-2 (Tencent)",
        &["text-to-3d", "image-to-3d"],
    ),
    (
        "stability-ai/stable-fast-3d",
        "Stable Fast 3D (Stability)",
        &["image-to-3d", "photo-to-3d"],
    ),
];

pub struct ReplicateAdapter;

fn http_client() -> Result<reqwest::Client, AdapterError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| AdapterError::NetworkError {
            message: e.to_string(),
        })
}

#[async_trait]
impl ProviderAdapter for ReplicateAdapter {
    fn id(&self) -> &'static str {
        "replicate"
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
            s => Err(AdapterError::Unknown {
                message: format!("HTTP {s}"),
            }),
        }
    }

    async fn list_models(&self, _api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        let mut out: Vec<ModelInfo> = Vec::new();
        for (id, name, caps) in CURATED_MODELS {
            for cap in caps.iter() {
                out.push(ModelInfo {
                    id: (*id).to_string(),
                    display_name: (*name).to_string(),
                    capability: (*cap).to_string(),
                    context_window: None,
                    deprecated: false,
                    modalities: vec!["3d".to_string()],
                });
            }
        }
        Ok(out)
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // Public metadata endpoint: free, no prediction cost.
        let resp = http_client()?
            .get(format!("{API_BASE}/v1/models/{model_id}"))
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;

        Ok(match resp.status().as_u16() {
            200 => HealthStatus::Verified,
            401 | 403 => HealthStatus::AccessDenied,
            402 => HealthStatus::TierRequired {
                message: "Higher tier required".into(),
            },
            404 => HealthStatus::Deprecated,
            429 => HealthStatus::Errored {
                message: "rate limited".into(),
            },
            other => HealthStatus::Errored {
                message: format!("HTTP {other}"),
            },
        })
    }
}
