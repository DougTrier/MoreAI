// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! openai_tts.rs — OpenAI Speech (TTS + STT) adapter (Lane D)
//! ============================================================
//! Implements the `ProviderAdapter` trait for the Provider Matrix.
//! SEPARATE from `openai_adapter.rs` (chat) but SHARES the `openai_global`
//! key in keys.db — the user only enters the OpenAI key once.
//!
//! Auth     : Bearer token (Authorization header).
//! Probe    : GET /v1/models — same call the chat adapter uses; cheap.
//! List     : filters /v1/models for tts-1, tts-1-hd, whisper-1.
//! Liveness : per spec §6 — falls back to Verified after auth_probe; we do
//!            NOT issue paid TTS pings.
//!
//! Distinct provider id ("openai_tts") vs the chat adapter ("openai") so the
//! Provider Matrix table groups Speech rows separately from Chat rows.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

pub const OPENAI_BASE: &str = "https://api.openai.com/v1";

pub struct OpenAITtsAdapter;

#[derive(serde::Deserialize)]
struct OaiModelsList {
    data: Vec<OaiModelEntry>,
}

#[derive(serde::Deserialize)]
struct OaiModelEntry {
    id: String,
}

fn classify(id: &str) -> Option<&'static str> {
    let l = id.to_lowercase();
    if l.starts_with("tts-") {
        Some("tts")
    } else if l.starts_with("whisper") {
        Some("stt")
    } else {
        None
    }
}

#[async_trait]
impl ProviderAdapter for OpenAITtsAdapter {
    fn id(&self) -> &'static str {
        "openai_tts"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{OPENAI_BASE}/models"))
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

    async fn list_models(&self, api_key: &str) -> Result<Vec<ModelInfo>, AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{OPENAI_BASE}/models"))
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        if !resp.status().is_success() {
            return Err(AdapterError::Unknown {
                message: format!("HTTP {}", resp.status()),
            });
        }
        let body: OaiModelsList = resp.json().await.map_err(|e| AdapterError::Unknown {
            message: format!("Parse: {e}"),
        })?;
        Ok(body
            .data
            .into_iter()
            .filter_map(|m| {
                classify(&m.id).map(|cap| ModelInfo {
                    id: m.id.clone(),
                    display_name: m.id,
                    capability: cap.to_string(),
                    context_window: None,
                    deprecated: false,
                    modalities: vec!["audio".to_string()],
                })
            })
            .collect())
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // Spec §6 — TTS generation is metered; reuse cheap /models probe.
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{OPENAI_BASE}/models"))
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
                message: "Top up OpenAI balance".into(),
            },
            404 => HealthStatus::Deprecated,
            429 => HealthStatus::Errored {
                message: "Rate limited".into(),
            },
            s => HealthStatus::Errored {
                message: format!("HTTP {s}"),
            },
        })
    }
}
