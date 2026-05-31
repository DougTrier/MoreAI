// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! elevenlabs.rs — ElevenLabs TTS + voice-clone adapter (Lane D)
//! ==============================================================
//! Implements the `ProviderAdapter` trait from `super::mod.rs` for the
//! Provider Matrix model picker.
//!
//! Auth     : `xi-api-key` header (NOT bearer).
//! Probe    : GET /user — free, returns subscription details.
//! List     : GET /voices — returns the catalogue, used to populate ModelInfo.
//! Liveness : per-voice TTS is metered; we use voice metadata as a proxy and
//!            return Verified after listing succeeds. Real TTS pings are gated
//!            by spec §6 — only the auth probe + list_models actually hit the
//!            paid API; per-voice "ping" is a no-op verification.

use super::{AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use async_trait::async_trait;

pub const ELEVENLABS_BASE: &str = "https://api.elevenlabs.io/v1";
pub struct ElevenLabsAdapter;

fn http_to_health(status: u16) -> HealthStatus {
    match status {
        200 => HealthStatus::Verified,
        401 | 403 => HealthStatus::AccessDenied,
        402 => HealthStatus::TierRequired {
            message: "Upgrade plan required".into(),
        },
        404 => HealthStatus::Deprecated,
        429 => HealthStatus::Errored {
            message: "Rate limited".into(),
        },
        s => HealthStatus::Errored {
            message: format!("HTTP {s}"),
        },
    }
}

#[async_trait]
impl ProviderAdapter for ElevenLabsAdapter {
    fn id(&self) -> &'static str {
        "elevenlabs"
    }

    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{ELEVENLABS_BASE}/user"))
            .header("xi-api-key", api_key)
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
        // ElevenLabs' "models" map to (voice catalogue × tts engine). We surface a
        // stable trio: multilingual_v2 (default), turbo_v2_5 (low-latency), and
        // an "instant voice clone" capability slot. The voices catalogue is read
        // for liveness purposes by liveness_ping but is too noisy to expose 1:1.
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{ELEVENLABS_BASE}/voices"))
            .header("xi-api-key", api_key)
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

        Ok(vec![
            ModelInfo {
                id: "eleven_multilingual_v2".to_string(),
                display_name: "Multilingual v2".to_string(),
                capability: "tts".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
            ModelInfo {
                id: "eleven_turbo_v2_5".to_string(),
                display_name: "Turbo v2.5".to_string(),
                capability: "tts".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
            ModelInfo {
                id: "eleven_voice_clone".to_string(),
                display_name: "Instant Voice Clone".to_string(),
                capability: "voice-clone".to_string(),
                context_window: None,
                deprecated: false,
                modalities: vec!["audio".to_string()],
            },
        ])
    }

    async fn liveness_ping(
        &self,
        api_key: &str,
        _model_id: &str,
    ) -> Result<HealthStatus, AdapterError> {
        // Per spec §6: TTS generation is meaningfully metered. Use the cheap
        // `/user` probe as a proxy for liveness — same call as auth_probe.
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        let resp = client
            .get(format!("{ELEVENLABS_BASE}/user"))
            .header("xi-api-key", api_key)
            .send()
            .await
            .map_err(|e| AdapterError::NetworkError {
                message: e.to_string(),
            })?;
        Ok(http_to_health(resp.status().as_u16()))
    }
}
