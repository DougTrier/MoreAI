// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapters/mod.rs — AI Provider Adapter Trait
//! ============================================
//! Defines the common interface for all model providers.
//! Ensures every provider (OpenAI, Anthropic, Bridge, Test)
//! can be driven by the identical execution engine.

pub mod akool;
pub mod d_id;
pub mod elevenlabs;
pub mod heygen;
pub mod ideogram;
pub mod leonardo;
pub mod meshy;
pub mod openai_adapter;
pub mod openai_tts;
pub mod playht;
pub mod recraft;
pub mod replicate;
pub mod scenario;
pub mod stability;
pub mod stability_audio;
pub mod synthesia;
pub mod test_adapter;
pub mod tripo;
pub mod windows_copilot_adapter;

use async_trait::async_trait;

/// Standard stream events emitted by the engine to React
#[derive(Clone, serde::Serialize)]
pub struct StreamChunkPayload {
    pub session_id: String,
    pub model_id: String,
    pub chunk: String,
    pub timestamp: String,
}

#[derive(Clone, serde::Serialize)]
pub struct StreamDonePayload {
    pub session_id: String,
    pub model_id: String,
    pub timestamp: String,
}

#[derive(Clone, serde::Serialize)]
pub struct StreamErrorPayload {
    pub session_id: String,
    pub model_id: String,
    pub error: String,
    pub timestamp: String,
}

#[derive(Debug)]
pub enum AdapterEvent {
    Chunk(String),
    Usage {
        input_tokens: u32,
        output_tokens: u32,
    },
    Done,
    Error(String),
    CacheHit(String),
}

/// An image attachment to include in a multimodal message.
#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub struct ImageAttachment {
    pub media_type: String,  // e.g. "image/png"
    pub base64_data: String, // raw base64, no data: URL prefix
}

// ── Provider health types (used by ProviderAdapter and provider_matrix.rs) ─────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub enum HealthStatus {
    Verified,
    AccessDenied,
    TierRequired { message: String },
    Deprecated,
    RegionBlocked,
    Errored { message: String },
    Unknown,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub enum AdapterError {
    InvalidKey,
    RateLimited,
    NetworkError { message: String },
    Unknown { message: String },
}

impl std::fmt::Display for AdapterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AdapterError::InvalidKey => write!(f, "Invalid API key"),
            AdapterError::RateLimited => write!(f, "Rate limited"),
            AdapterError::NetworkError { message } => write!(f, "Network error: {message}"),
            AdapterError::Unknown { message } => write!(f, "Unknown error: {message}"),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub display_name: String,
    pub capability: String,
    pub context_window: Option<u32>,
    pub deprecated: bool,
    pub modalities: Vec<String>,
}

/// Converts a raw HTTP status code + body snippet into a HealthStatus.
pub fn status_to_health(status: u16, _body: &str) -> HealthStatus {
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

/// SHA-256 fingerprint of an API key — stored in DB instead of the key itself.
pub fn key_fingerprint(key: &str) -> String {
    use std::fmt::Write;
    // Simple djb2-inspired hash as a compact fingerprint (not crypto-grade, just a stable DB key)
    let mut hash: u64 = 5381;
    for byte in key.bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(byte as u64);
    }
    let mut s = String::new();
    let _ = write!(s, "{hash:016x}");
    s
}

/// Trait for provider-specific health probes used by the Provider Matrix.
#[async_trait::async_trait]
pub trait ProviderAdapter: Send + Sync {
    fn id(&self) -> &'static str;
    async fn auth_probe(&self, api_key: &str) -> Result<(), AdapterError>;
    async fn list_models(&self, api_key: &str) -> Result<Vec<ModelInfo>, AdapterError>;
    async fn liveness_ping(
        &self,
        api_key: &str,
        model_id: &str,
    ) -> Result<HealthStatus, AdapterError>;
}

// ── Streaming adapter trait (used by the engine) ───────────────────────────

/// The core trait that all model adapters must implement.
#[async_trait]
pub trait ModelAdapter: Send + Sync {
    async fn stream_prompt(
        &self,
        session_id: String,
        model_id: String,
        prompt: String,
        system_prompt: Option<String>,
        history: Option<Vec<(String, String)>>,
        images: Option<Vec<ImageAttachment>>,
        api_key: Option<String>,
        endpoint_url: String,
        model_name: String,
        cert_fingerprint: Option<String>,
        // Maximum tokens in the completion response.  None = provider default.
        // Swarm runs pass Some(1500) to prevent any single agent from monopolising context.
        max_tokens: Option<u32>,
        cancel_token: tokio_util::sync::CancellationToken,
        tx: tokio::sync::mpsc::Sender<AdapterEvent>,
    ) -> Result<(), String>;
}
