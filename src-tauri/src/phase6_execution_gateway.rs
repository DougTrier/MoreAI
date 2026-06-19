// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 4 & 6: Model Execution Gateway + Provider Discovery — Codex API Standards
// ================================================================================
// Centralizes all model inference through one gateway. Every execution surface
// (Chat, IDE agents, COE/DugBee, workers, browser, consensus, Colosseum, doc gen)
// MUST route through this gateway using offering_id + normalized contract.
//
// The gateway resolves offering → route → adapter → credential in one place.

use eventsource_stream::Eventsource;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tokio_util::sync::CancellationToken;

fn normalize_ollama_base_url(base_url: &str) -> String {
    let mut base = base_url
        .trim()
        .trim_end_matches('/')
        .replace("http://localhost:11434", "http://127.0.0.1:11434");
    for suffix in ["/v1", "/api"] {
        if base.ends_with(suffix) {
            base.truncate(base.len() - suffix.len());
        }
    }
    if base.is_empty() {
        "http://127.0.0.1:11434".to_string()
    } else {
        base
    }
}

async fn wait_for_ollama_ready(client: &reqwest::Client, base_url: &str) -> Result<(), String> {
    let url = format!("{}/api/tags", normalize_ollama_base_url(base_url));
    for attempt in 0..20 {
        if client
            .get(&url)
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            return Ok(());
        }
        if attempt < 19 {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    }
    Err(format!(
        "Ollama is not responding at {url}. Start or restart the local server, then retry."
    ))
}

// ── Gateway Request Contract ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionRequest {
    pub offering_id: String,
    pub operation_kind: OperationKind,
    pub messages: Vec<Message>,
    pub requested_capabilities: Vec<String>,
    pub system_prompt: Option<String>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
    pub timeout_secs: u64,
    pub cancellation_token: Option<String>, // opaque token for cancellation
    pub trace_id: String,
    pub tools: Option<Vec<Tool>>,
    pub response_format: Option<ResponseFormat>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum OperationKind {
    ChatCompletion,
    TextCompletion,
    Embedding,
    Reranking,
    ImageGeneration,
    AudioGeneration,
    VideoGeneration,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: Vec<ContentBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ContentBlock {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image")]
    Image { url: String, detail: Option<String> },
    #[serde(rename = "tool_use")]
    ToolUse {
        id: String,
        name: String,
        input: serde_json::Value,
    },
    #[serde(rename = "tool_result")]
    ToolResult {
        tool_use_id: String,
        content: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResponseFormat {
    pub format_type: String, // "json_object", "json_schema"
    pub schema: Option<serde_json::Value>,
}

// ── Gateway Response ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionResponse {
    pub offering_id: String,
    pub route_id: String,
    pub content: Vec<ContentBlock>,
    pub usage: NormalizedUsage,
    pub finish_reason: Option<String>,
    pub provider_request_id: Option<String>,
    pub model: String,
    pub adapter_used: String,
    pub latency_ms: u64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GatewayError {
    pub error_type: GatewayErrorType,
    pub message: String,
    pub offering_id: String,
    pub route_id: Option<String>,
    pub adapter: Option<String>,
    pub http_status: Option<u16>,
    pub provider_error_code: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum GatewayErrorType {
    CredentialMissing,
    CredentialInvalid,
    PaymentRequired,
    AccessDenied,
    ModelNotFound,
    RateLimited,
    ServerError,
    Timeout,
    NetworkError,
    Cancelled,
    IncompatibleCapability,
    AdapterError,
    Unknown,
}

// ── Adapter Registry ─────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TransportAdapter {
    OpenAiChatCompletions,
    OpenAiResponses,
    AnthropicMessages,
    GoogleGenerateContent,
    GoogleOpenAiCompatible,
    DeepSeekOpenAiCompatible,
    OpenRouterChatCompletions,
    OllamaNative,
    LlamaCppOpenAiCompatible,
    LmStudioOpenAiCompatible,
    VLlmOpenAiCompatible,
}

impl TransportAdapter {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::OpenAiChatCompletions => "openai_chat_completions",
            Self::OpenAiResponses => "openai_responses",
            Self::AnthropicMessages => "anthropic_messages",
            Self::GoogleGenerateContent => "google_generate_content",
            Self::GoogleOpenAiCompatible => "google_openai_compatible",
            Self::DeepSeekOpenAiCompatible => "deepseek_openai_compatible",
            Self::OpenRouterChatCompletions => "openrouter_chat_completions",
            Self::OllamaNative => "ollama_native",
            Self::LlamaCppOpenAiCompatible => "llama_cpp_openai_compatible",
            Self::LmStudioOpenAiCompatible => "lm_studio_openai_compatible",
            Self::VLlmOpenAiCompatible => "vllm_openai_compatible",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "openai_chat_completions" => Some(Self::OpenAiChatCompletions),
            "openai_responses" => Some(Self::OpenAiResponses),
            "anthropic_messages" => Some(Self::AnthropicMessages),
            "google_generate_content" => Some(Self::GoogleGenerateContent),
            "google_openai_compatible" => Some(Self::GoogleOpenAiCompatible),
            "deepseek_openai_compatible" => Some(Self::DeepSeekOpenAiCompatible),
            "openrouter_chat_completions" => Some(Self::OpenRouterChatCompletions),
            "ollama_native" => Some(Self::OllamaNative),
            "llama_cpp_openai_compatible" => Some(Self::LlamaCppOpenAiCompatible),
            "lm_studio_openai_compatible" => Some(Self::LmStudioOpenAiCompatible),
            "vllm_openai_compatible" => Some(Self::VLlmOpenAiCompatible),
            _ => None,
        }
    }
}

// ── Adapter Capabilities ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdapterCapabilities {
    pub adapter: TransportAdapter,
    pub auth_style: AuthStyle,
    pub supports_streaming: bool,
    pub supports_tool_calling: bool,
    pub supports_parallel_tool_calling: bool,
    pub supports_json_schema: bool,
    pub supports_vision: bool,
    pub supports_audio: bool,
    pub supports_video: bool,
    pub supports_prompt_caching: bool,
    pub supports_reasoning: bool,
    pub native_discovery_endpoint: Option<String>,
    pub native_discovery_method: Option<String>,
    pub rate_limit_header_names: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum AuthStyle {
    BearerToken { header_name: String },
    ApiKey { header_name: String, prefix: String },
    XApiKey { header_name: String },
    QueryParam { param_name: String },
    None,
}

// ── Adapter Registry ─────────────────────────────────────────────────

pub struct AdapterRegistry;

impl AdapterRegistry {
    /// Get the capabilities for each adapter.
    pub fn capabilities(adapter: &TransportAdapter) -> AdapterCapabilities {
        match adapter {
            TransportAdapter::OpenAiChatCompletions => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::BearerToken {
                    header_name: "Authorization".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: true,
                supports_json_schema: true,
                supports_vision: true,
                supports_audio: true,
                supports_video: false,
                supports_prompt_caching: true,
                supports_reasoning: true,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: {
                    let mut m = HashMap::new();
                    m.insert("rpm".to_string(), "x-ratelimit-limit-requests".to_string());
                    m.insert("tpm".to_string(), "x-ratelimit-limit-tokens".to_string());
                    m
                },
            },
            TransportAdapter::AnthropicMessages => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::XApiKey {
                    header_name: "x-api-key".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: true,
                supports_json_schema: false, // Anthropic uses structured content blocks
                supports_vision: true,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: true,
                supports_reasoning: true,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: {
                    let mut m = HashMap::new();
                    m.insert(
                        "rpm".to_string(),
                        "anthropic-ratelimit-requests-limit".to_string(),
                    );
                    m.insert(
                        "tpm".to_string(),
                        "anthropic-ratelimit-tokens-limit".to_string(),
                    );
                    m
                },
            },
            TransportAdapter::GoogleGenerateContent => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::QueryParam {
                    param_name: "key".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: true,
                supports_audio: true,
                supports_video: true,
                supports_prompt_caching: true,
                supports_reasoning: true,
                native_discovery_endpoint: Some("/v1beta/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::GoogleOpenAiCompatible => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::BearerToken {
                    header_name: "Authorization".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: true,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::DeepSeekOpenAiCompatible => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::BearerToken {
                    header_name: "Authorization".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: false,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: true,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::OpenRouterChatCompletions => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::BearerToken {
                    header_name: "Authorization".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: true,
                supports_json_schema: true,
                supports_vision: true,
                supports_audio: true,
                supports_video: true,
                supports_prompt_caching: false,
                supports_reasoning: true,
                native_discovery_endpoint: Some("/api/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::OllamaNative => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::None,
                supports_streaming: true,
                supports_tool_calling: true,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: true,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: Some("/api/tags".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::LlamaCppOpenAiCompatible => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::None,
                supports_streaming: true,
                supports_tool_calling: false,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: false,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::LmStudioOpenAiCompatible => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::None,
                supports_streaming: true,
                supports_tool_calling: false,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: false,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            TransportAdapter::VLlmOpenAiCompatible => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::None,
                supports_streaming: true,
                supports_tool_calling: false,
                supports_parallel_tool_calling: false,
                supports_json_schema: true,
                supports_vision: false,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: Some("/v1/models".to_string()),
                native_discovery_method: Some("GET".to_string()),
                rate_limit_header_names: HashMap::new(),
            },
            _ => AdapterCapabilities {
                adapter: adapter.clone(),
                auth_style: AuthStyle::BearerToken {
                    header_name: "Authorization".to_string(),
                },
                supports_streaming: true,
                supports_tool_calling: false,
                supports_parallel_tool_calling: false,
                supports_json_schema: false,
                supports_vision: false,
                supports_audio: false,
                supports_video: false,
                supports_prompt_caching: false,
                supports_reasoning: false,
                native_discovery_endpoint: None,
                native_discovery_method: None,
                rate_limit_header_names: HashMap::new(),
            },
        }
    }

    /// Map a route_kind and transport_adapter string to the adapter enum.
    pub fn resolve(_route_kind: &str, transport_adapter: &str) -> Option<TransportAdapter> {
        TransportAdapter::parse(transport_adapter)
    }
}

// ── Gateway Execution ────────────────────────────────────────────────

/// The central execution gateway. All inference MUST flow through this.
pub struct ModelExecutionGateway;

#[derive(Debug)]
struct ActiveCancellation {
    token: CancellationToken,
    active_requests: usize,
}

static ACTIVE_CANCELLATIONS: OnceLock<Mutex<HashMap<String, ActiveCancellation>>> = OnceLock::new();

fn cancellation_registry() -> &'static Mutex<HashMap<String, ActiveCancellation>> {
    ACTIVE_CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_cancellation(opaque_token: Option<&String>) -> Option<CancellationToken> {
    let opaque_token = opaque_token?;
    let mut registry = cancellation_registry()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let active = registry
        .entry(opaque_token.clone())
        .or_insert_with(|| ActiveCancellation {
            token: CancellationToken::new(),
            active_requests: 0,
        });
    active.active_requests += 1;
    Some(active.token.child_token())
}

fn release_cancellation(opaque_token: Option<&String>) {
    let Some(opaque_token) = opaque_token else {
        return;
    };
    let mut registry = cancellation_registry()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let remove = if let Some(active) = registry.get_mut(opaque_token) {
        active.active_requests = active.active_requests.saturating_sub(1);
        active.active_requests == 0
    } else {
        false
    };
    if remove {
        registry.remove(opaque_token);
    }
}

fn offering_availability_allows_execution(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "available" | "preview" | "unknown"
    )
}

impl ModelExecutionGateway {
    /// Cancel every active gateway request registered under an opaque token.
    pub fn cancel(cancellation_token: &str) -> bool {
        let registry = cancellation_registry()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(active) = registry.get(cancellation_token) {
            active.token.cancel();
            true
        } else {
            false
        }
    }

    /// Execute an inference request through the gateway.
    ///
    /// Steps:
    /// 1. Resolve offering → route_id, adapter, credential
    /// 2. Check eligibility (credential valid, model available, capabilities match)
    /// 3. Apply adapter-specific URL, headers, request shape
    /// 4. Execute the request
    /// 5. Normalize response and usage
    pub async fn execute(
        pool: &SqlitePool,
        request: &ExecutionRequest,
    ) -> Result<ExecutionResponse, GatewayError> {
        let cancellation = register_cancellation(request.cancellation_token.as_ref());
        let result = Self::execute_inner(pool, request, cancellation.as_ref()).await;
        release_cancellation(request.cancellation_token.as_ref());
        result
    }

    async fn execute_inner(
        pool: &SqlitePool,
        request: &ExecutionRequest,
        cancellation: Option<&CancellationToken>,
    ) -> Result<ExecutionResponse, GatewayError> {
        Self::ensure_not_cancelled(cancellation, &request.offering_id, None, None)?;

        // Step 1: Resolve offering
        let offering = Self::resolve_offering(pool, &request.offering_id).await?;
        if !offering.enabled
            || !offering_availability_allows_execution(&offering.availability_status)
        {
            return Err(GatewayError {
                error_type: GatewayErrorType::ModelNotFound,
                message: format!(
                    "Offering {} is not eligible for execution (enabled={}, availability={})",
                    offering.offering_id, offering.enabled, offering.availability_status
                ),
                offering_id: request.offering_id.clone(),
                route_id: Some(offering.route_id.clone()),
                adapter: None,
                http_status: None,
                provider_error_code: None,
                retryable: false,
            });
        }

        // Step 2: Resolve route
        let route = Self::resolve_route(pool, &offering.route_id).await?;
        if !route.enabled {
            return Err(GatewayError {
                error_type: GatewayErrorType::AccessDenied,
                message: format!("Route {} is disabled", route.route_id),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            });
        }

        // Step 3: Resolve credential
        let credential = Self::resolve_route_credential(pool, &route)
            .await
            .map_err(|e| GatewayError {
                error_type: GatewayErrorType::CredentialMissing,
                message: e,
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            })?;

        if credential.secret.is_empty() && route.billing_class != "free_local" {
            return Err(GatewayError {
                error_type: GatewayErrorType::CredentialMissing,
                message: format!("No credential configured for route {}", route.route_id),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            });
        }

        // Step 4: Get adapter capabilities
        let adapter =
            TransportAdapter::parse(&route.transport_adapter).ok_or_else(|| GatewayError {
                error_type: GatewayErrorType::AdapterError,
                message: format!("Unknown transport adapter '{}'", route.transport_adapter),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            })?;
        let caps = AdapterRegistry::capabilities(&adapter);

        // Step 5: Check capability compatibility
        if request
            .requested_capabilities
            .contains(&"tool_calling".to_string())
            && !caps.supports_tool_calling
        {
            return Err(GatewayError {
                error_type: GatewayErrorType::IncompatibleCapability,
                message: format!(
                    "Adapter {} does not support tool calling",
                    caps.adapter.as_str()
                ),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            });
        }

        // Step 6: Build native request and execute
        // (In production, this dispatches to the actual adapter implementation)
        Self::dispatch_execution(
            pool,
            request,
            &offering,
            &route,
            &credential,
            &caps,
            cancellation,
        )
        .await
    }

    /// Execute a streaming request through the gateway.
    ///
    /// Same resolution as `execute()` (offering → route → credential → adapter)
    /// but dispatches to `ModelAdapter::stream_prompt()` so events are emitted
    /// to `tx` incrementally. This allows the Chat engine to use normalized
    /// catalog resolution while keeping SSE streaming.
    pub async fn execute_streaming(
        pool: &SqlitePool,
        request: &ExecutionRequest,
        tx: tokio::sync::mpsc::Sender<crate::adapters::AdapterEvent>,
        cancel_token: tokio_util::sync::CancellationToken,
    ) -> Result<(), GatewayError> {
        // Resolve offering
        let offering = Self::resolve_offering(pool, &request.offering_id).await?;
        let route = Self::resolve_route(pool, &offering.route_id).await?;

        // Resolve credential
        let credential = Self::resolve_route_credential(pool, &route)
            .await
            .map_err(|e| GatewayError {
                error_type: GatewayErrorType::CredentialMissing,
                message: e,
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            })?;

        if credential.secret.is_empty() && route.billing_class != "free_local" {
            return Err(GatewayError {
                error_type: GatewayErrorType::CredentialMissing,
                message: format!("No credential configured for route {}", route.route_id),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(route.transport_adapter.clone()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            });
        }

        let api_key = if credential.secret.is_empty() {
            None
        } else {
            Some(credential.secret.clone())
        };
        let upstream_model_id = offering.upstream_model_id.clone();

        // Build endpoint URL (same logic as non-streaming dispatch)
        let adapter_type = TransportAdapter::parse(&route.transport_adapter)
            .unwrap_or(TransportAdapter::OpenAiChatCompletions);
        let base = route.base_url.trim_end_matches('/');
        let endpoint_url = match &adapter_type {
            TransportAdapter::AnthropicMessages => base.to_string(),
            TransportAdapter::GoogleGenerateContent => base.to_string(),
            TransportAdapter::OllamaNative => format!("{}/api", normalize_ollama_base_url(base)),
            _ => {
                // OpenAI-compatible: use /v1 base
                if base.ends_with("/v1") || base.contains("/v1/") {
                    base.to_string()
                } else {
                    format!("{base}/v1")
                }
            }
        };

        // Build messages from gateway request format
        let history: Option<Vec<(String, String)>> = if request.messages.len() > 1 {
            Some(
                request.messages[..request.messages.len().saturating_sub(1)]
                    .iter()
                    .filter_map(|m| {
                        let content = m
                            .content
                            .iter()
                            .filter_map(|b| {
                                if let ContentBlock::Text { text } = b {
                                    Some(text.clone())
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("");
                        if content.is_empty() {
                            None
                        } else {
                            Some((m.role.clone(), content))
                        }
                    })
                    .collect(),
            )
        } else {
            None
        };
        let prompt = request
            .messages
            .last()
            .and_then(|m| {
                m.content
                    .iter()
                    .filter_map(|b| {
                        if let ContentBlock::Text { text } = b {
                            Some(text.clone())
                        } else {
                            None
                        }
                    })
                    .next()
            })
            .unwrap_or_default();

        // Dispatch to the correct streaming adapter.
        // For Anthropic native: use a direct streaming call.
        // For all others: use OpenAIAdapter (handles OpenAI-compat, Ollama via v1, etc.)
        match adapter_type {
            TransportAdapter::AnthropicMessages => {
                // Anthropic messages API streaming
                let client = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(request.timeout_secs.max(10)))
                    .build()
                    .map_err(|e| GatewayError {
                        error_type: GatewayErrorType::NetworkError,
                        message: format!("Client error: {e}"),
                        offering_id: request.offering_id.clone(),
                        route_id: Some(route.route_id.clone()),
                        adapter: Some("anthropic_messages".to_string()),
                        http_status: None,
                        provider_error_code: None,
                        retryable: false,
                    })?;

                let mut msgs: Vec<serde_json::Value> = history
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(r, c)| serde_json::json!({"role": r, "content": c}))
                    .collect();
                msgs.push(serde_json::json!({"role": "user", "content": prompt}));

                let body = serde_json::json!({
                    "model": upstream_model_id,
                    "max_tokens": request.max_tokens.unwrap_or(2048),
                    "system": request.system_prompt.as_deref().unwrap_or(""),
                    "messages": msgs,
                    "stream": true,
                });

                let resp = client
                    .post(format!("{endpoint_url}/v1/messages"))
                    .header("x-api-key", api_key.as_deref().unwrap_or(""))
                    .header("anthropic-version", "2023-06-01")
                    .json(&body)
                    .send()
                    .await
                    .map_err(|e| GatewayError {
                        error_type: GatewayErrorType::NetworkError,
                        message: format!("Request failed: {e}"),
                        offering_id: request.offering_id.clone(),
                        route_id: Some(route.route_id.clone()),
                        adapter: Some("anthropic_messages".to_string()),
                        http_status: None,
                        provider_error_code: None,
                        retryable: true,
                    })?;

                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let body_text = resp.text().await.unwrap_or_default();
                    let _ = tx
                        .send(crate::adapters::AdapterEvent::Error(format!(
                            "Anthropic HTTP {status}: {body_text}"
                        )))
                        .await;
                    return Ok(());
                }

                // Stream SSE events from Anthropic
                let mut stream = resp.bytes_stream().eventsource();
                loop {
                    let event_opt = tokio::select! {
                        e = tokio::time::timeout(std::time::Duration::from_secs(120), stream.next()) => e,
                        _ = cancel_token.cancelled() => {
                            // Signal done so the receiver cleans up — no error, just stopped early
                            let _ = tx.send(crate::adapters::AdapterEvent::Done).await;
                            return Ok(());
                        }
                    };
                    let maybe = match event_opt {
                        Ok(m) => m,
                        Err(_) => break,
                    };
                    let event = match maybe {
                        Some(Ok(e)) => e,
                        Some(Err(_)) => continue,
                        None => break,
                    };
                    let data: serde_json::Value = match serde_json::from_str(&event.data) {
                        Ok(v) => v,
                        Err(_) => continue,
                    };
                    if let Some(text) = data["delta"]["text"].as_str() {
                        if !text.is_empty() {
                            let _ = tx
                                .send(crate::adapters::AdapterEvent::Chunk(text.to_string()))
                                .await;
                        }
                    }
                    if event.event == "message_stop" || event.data == "[DONE]" {
                        break;
                    }
                }
                let _ = tx.send(crate::adapters::AdapterEvent::Done).await;
            }
            TransportAdapter::OllamaNative => {
                #[derive(Deserialize)]
                struct OllamaStreamMessage {
                    content: Option<String>,
                }

                #[derive(Deserialize)]
                struct OllamaStreamChunk {
                    message: Option<OllamaStreamMessage>,
                    response: Option<String>,
                    done: Option<bool>,
                    prompt_eval_count: Option<u32>,
                    eval_count: Option<u32>,
                }

                let client = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(request.timeout_secs.max(10)))
                    .build()
                    .map_err(|e| GatewayError {
                        error_type: GatewayErrorType::NetworkError,
                        message: format!("Client error: {e}"),
                        offering_id: request.offering_id.clone(),
                        route_id: Some(route.route_id.clone()),
                        adapter: Some("ollama_native".to_string()),
                        http_status: None,
                        provider_error_code: None,
                        retryable: false,
                    })?;

                let base = normalize_ollama_base_url(&route.base_url);
                wait_for_ollama_ready(&client, &base)
                    .await
                    .map_err(|e| GatewayError {
                        error_type: GatewayErrorType::NetworkError,
                        message: e,
                        offering_id: request.offering_id.clone(),
                        route_id: Some(route.route_id.clone()),
                        adapter: Some("ollama_native".to_string()),
                        http_status: None,
                        provider_error_code: None,
                        retryable: true,
                    })?;
                let url = format!("{base}/api/chat");
                let mut messages: Vec<serde_json::Value> = history
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(r, c)| serde_json::json!({"role": r, "content": c}))
                    .collect();
                if let Some(sp) = &request.system_prompt {
                    if !sp.trim().is_empty() {
                        messages.insert(0, serde_json::json!({"role": "system", "content": sp}));
                    }
                }
                messages.push(serde_json::json!({"role": "user", "content": prompt}));

                let mut body = serde_json::json!({
                    "model": upstream_model_id,
                    "messages": messages,
                    "stream": true,
                    "keep_alive": "30m",
                });
                if let Some(mt) = request.max_tokens {
                    body["options"] = serde_json::json!({ "num_predict": mt });
                }

                // Bug 2 fix: retry the connection up to 3 times with 1 s backoff so a
                // single transient "connection refused" right after ensure_ollama_running
                // does not surface as a hard error.
                let resp = {
                    let mut last_err: Option<GatewayError> = None;
                    let mut result = None;
                    for attempt in 0u8..3 {
                        if attempt > 0 {
                            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                        }
                        match client.post(&url).json(&body).send().await {
                            Ok(r) => {
                                result = Some(r);
                                break;
                            }
                            Err(e) => {
                                last_err = Some(GatewayError {
                                    error_type: GatewayErrorType::NetworkError,
                                    message: format!("Request failed: {e}"),
                                    offering_id: request.offering_id.clone(),
                                    route_id: Some(route.route_id.clone()),
                                    adapter: Some("ollama_native".to_string()),
                                    http_status: None,
                                    provider_error_code: None,
                                    retryable: true,
                                });
                            }
                        }
                    }
                    match result {
                        Some(r) => r,
                        None => return Err(last_err.expect("last_err set on failure")),
                    }
                };

                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let body_text = resp.text().await.unwrap_or_default();
                    let _ = tx
                        .send(crate::adapters::AdapterEvent::Error(format!(
                            "Ollama HTTP {status}: {body_text}"
                        )))
                        .await;
                    return Ok(());
                }

                let mut stream = resp.bytes_stream();
                let mut buf = String::new();
                loop {
                    let chunk_opt = tokio::select! {
                        chunk = stream.next() => chunk,
                        _ = cancel_token.cancelled() => {
                            let _ = tx.send(crate::adapters::AdapterEvent::Done).await;
                            return Ok(());
                        }
                    };
                    let Some(chunk_result) = chunk_opt else {
                        break;
                    };
                    // Bug 1 fix: on a decode error (invalid UTF-8 or abrupt stream end)
                    // treat it as end-of-stream rather than surfacing a hard error to the UI.
                    let chunk = match chunk_result {
                        Ok(c) => c,
                        Err(_) => break,
                    };
                    buf.push_str(&String::from_utf8_lossy(&chunk));
                    while let Some(pos) = buf.find('\n') {
                        let line = buf[..pos].trim().to_string();
                        buf.drain(..=pos);
                        if line.is_empty() {
                            continue;
                        }
                        let parsed: OllamaStreamChunk = match serde_json::from_str(&line) {
                            Ok(v) => v,
                            Err(_) => continue,
                        };
                        let text = parsed
                            .message
                            .and_then(|m| m.content)
                            .or(parsed.response)
                            .unwrap_or_default();
                        if !text.is_empty() {
                            let _ = tx.send(crate::adapters::AdapterEvent::Chunk(text)).await;
                        }
                        if parsed.done.unwrap_or(false) {
                            if parsed.prompt_eval_count.is_some() || parsed.eval_count.is_some() {
                                let _ = tx
                                    .send(crate::adapters::AdapterEvent::Usage {
                                        input_tokens: parsed.prompt_eval_count.unwrap_or(0),
                                        output_tokens: parsed.eval_count.unwrap_or(0),
                                    })
                                    .await;
                            }
                            let _ = tx.send(crate::adapters::AdapterEvent::Done).await;
                            return Ok(());
                        }
                    }
                }
                let _ = tx.send(crate::adapters::AdapterEvent::Done).await;
            }
            _ => {
                // OpenAI-compatible — delegate to OpenAIAdapter::stream_prompt()
                use crate::adapters::openai_adapter::OpenAIAdapter;
                use crate::adapters::ModelAdapter;
                let adapter = OpenAIAdapter;
                adapter
                    .stream_prompt(
                        request.trace_id.clone(),
                        upstream_model_id,
                        prompt,
                        request.system_prompt.clone(),
                        history,
                        None, // images
                        api_key,
                        endpoint_url,
                        offering.upstream_model_id.clone(),
                        None, // cert_fingerprint
                        request.max_tokens,
                        cancel_token,
                        tx,
                    )
                    .await
                    .map_err(|e| GatewayError {
                        error_type: GatewayErrorType::AdapterError,
                        message: e,
                        offering_id: request.offering_id.clone(),
                        route_id: Some(route.route_id.clone()),
                        adapter: Some(route.transport_adapter),
                        http_status: None,
                        provider_error_code: None,
                        retryable: false,
                    })?;
            }
        }

        Ok(())
    }

    async fn resolve_offering(
        pool: &SqlitePool,
        offering_id: &str,
    ) -> Result<OfferingRecord, GatewayError> {
        let row = sqlx::query_as::<_, (String, String, String, String, String, String, i64)>(
            "SELECT offering_id, route_id, upstream_model_id, display_name, modality_class, availability_status, enabled
             FROM model_offerings WHERE offering_id = ?"
        )
        .bind(offering_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| GatewayError {
            error_type: GatewayErrorType::Unknown,
            message: format!("DB error: {e}"),
            offering_id: offering_id.to_string(),
            route_id: None,
            adapter: None,
            http_status: None,
            provider_error_code: None,
            retryable: true,
        })?
        .ok_or_else(|| GatewayError {
            error_type: GatewayErrorType::ModelNotFound,
            message: format!("Offering {offering_id} not found"),
            offering_id: offering_id.to_string(),
            route_id: None,
            adapter: None,
            http_status: Some(404),
            provider_error_code: None,
            retryable: false,
        })?;

        Ok(OfferingRecord {
            offering_id: row.0,
            route_id: row.1,
            upstream_model_id: row.2,
            display_name: row.3,
            modality_class: row.4,
            availability_status: row.5,
            enabled: row.6 != 0,
        })
    }

    async fn resolve_route(pool: &SqlitePool, route_id: &str) -> Result<RouteRecord, GatewayError> {
        let row = sqlx::query_as::<_, (String, String, String, String, String, Option<String>, String, i64)>(
            "SELECT route_id, provider_account_id, route_kind, transport_adapter, base_url, credential_ref_id, billing_class, enabled
             FROM routes WHERE route_id = ?"
        )
        .bind(route_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| GatewayError {
            error_type: GatewayErrorType::Unknown,
            message: format!("DB error: {e}"),
            offering_id: String::new(),
            route_id: Some(route_id.to_string()),
            adapter: None,
            http_status: None,
            provider_error_code: None,
            retryable: true,
        })?
        .ok_or_else(|| GatewayError {
            error_type: GatewayErrorType::Unknown,
            message: format!("Route {route_id} not found"),
            offering_id: String::new(),
            route_id: Some(route_id.to_string()),
            adapter: None,
            http_status: Some(404),
            provider_error_code: None,
            retryable: false,
        })?;

        Ok(RouteRecord {
            route_id: row.0,
            provider_account_id: row.1,
            route_kind: row.2,
            transport_adapter: row.3,
            base_url: row.4,
            credential_ref_id: row.5,
            billing_class: row.6,
            enabled: row.7 != 0,
        })
    }

    async fn resolve_route_credential(
        pool: &SqlitePool,
        route: &RouteRecord,
    ) -> Result<crate::phase2_credential_resolver::ResolvedCredential, String> {
        let mut refs = Vec::new();
        if let Some(credential_ref) = route
            .credential_ref_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            push_unique_ref(&mut refs, credential_ref.to_string());
        }

        if let Some(model_id) = legacy_model_id_from_route(&route.route_id) {
            if let Some((provider_type, api_key_ref)) =
                legacy_model_credential_row(pool, model_id).await?
            {
                if !api_key_ref.trim().is_empty() {
                    push_unique_ref(&mut refs, api_key_ref);
                }

                // Models created by the legacy add-model flow stored their key under the model UUID.
                push_unique_ref(&mut refs, model_id.to_string());

                // Provider-sync flows store keys under stable refs such as direct_key_openai.
                if let Some(provider_ref) = provider_default_key_ref(&provider_type) {
                    push_unique_ref(&mut refs, provider_ref.to_string());
                }
            }
        }

        let mut last_resolved = None;
        for credential_ref in refs {
            let resolved = crate::phase2_credential_resolver::CredentialResolver::resolve(
                pool,
                &credential_ref,
            )
            .await?;
            if !resolved.secret.is_empty() || credential_ref.starts_with("credential:local:") {
                return Ok(resolved);
            }
            last_resolved = Some(resolved);
        }

        if let Some(resolved) = last_resolved {
            return Ok(resolved);
        }

        crate::phase2_credential_resolver::CredentialResolver::resolve(pool, "").await
    }

    /// Real adapter-aware HTTP dispatch.
    async fn dispatch_execution(
        pool: &SqlitePool,
        request: &ExecutionRequest,
        offering: &OfferingRecord,
        route: &RouteRecord,
        credential: &crate::phase2_credential_resolver::ResolvedCredential,
        caps: &AdapterCapabilities,
        cancellation: Option<&CancellationToken>,
    ) -> Result<ExecutionResponse, GatewayError> {
        let start = std::time::Instant::now();

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(request.timeout_secs.max(10)))
            .build()
            .map_err(|e| GatewayError {
                error_type: GatewayErrorType::NetworkError,
                message: format!("Client build failed: {e}"),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(caps.adapter.as_str().to_string()),
                http_status: None,
                provider_error_code: None,
                retryable: false,
            })?;

        let (response_json, latency_ms) = match &caps.adapter {
            TransportAdapter::AnthropicMessages => {
                Self::dispatch_anthropic(
                    &client,
                    request,
                    &offering.upstream_model_id,
                    route,
                    credential,
                    caps,
                    start,
                    cancellation,
                )
                .await?
            }
            TransportAdapter::GoogleGenerateContent => {
                Self::dispatch_google(
                    &client,
                    request,
                    &offering.upstream_model_id,
                    route,
                    credential,
                    caps,
                    start,
                    cancellation,
                )
                .await?
            }
            TransportAdapter::OllamaNative => {
                Self::dispatch_ollama(
                    &client,
                    request,
                    &offering.upstream_model_id,
                    route,
                    caps,
                    start,
                    cancellation,
                )
                .await?
            }
            // All OpenAI-compatible adapters use the same path
            _ => {
                Self::dispatch_openai_compat(
                    &client,
                    request,
                    &offering.upstream_model_id,
                    route,
                    credential,
                    caps,
                    start,
                    cancellation,
                )
                .await?
            }
        };

        // Extract model name from response
        let model = response_json["model"]
            .as_str()
            .unwrap_or("unknown")
            .to_string();
        let finish_reason = response_json["choices"][0]["finish_reason"]
            .as_str()
            .or(response_json["stop_reason"].as_str())
            .map(str::to_string);
        let provider_request_id = response_json["id"].as_str().map(str::to_string);

        // Normalize usage across providers
        let usage = Self::normalize_usage(&response_json, &caps.adapter);
        let cost_usd = Self::estimate_cost(pool, &request.offering_id, &usage).await;

        // Extract content
        let content = Self::extract_content(&response_json, &caps.adapter);

        Ok(ExecutionResponse {
            offering_id: request.offering_id.clone(),
            route_id: route.route_id.clone(),
            content,
            usage,
            finish_reason,
            provider_request_id,
            model,
            adapter_used: caps.adapter.as_str().to_string(),
            latency_ms,
            cost_usd,
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn dispatch_openai_compat(
        client: &reqwest::Client,
        request: &ExecutionRequest,
        upstream_model_id: &str,
        route: &RouteRecord,
        credential: &crate::phase2_credential_resolver::ResolvedCredential,
        caps: &AdapterCapabilities,
        start: std::time::Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(serde_json::Value, u64), GatewayError> {
        let base = route.base_url.trim_end_matches('/');
        let url = if base.ends_with("/chat/completions") {
            base.to_string()
        } else if base.ends_with("/v1") || base.contains("/v1/") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };

        let messages: Vec<serde_json::Value> = Self::build_oai_messages(request);
        let mut body = serde_json::json!({
            "model": upstream_model_id,
            "messages": messages,
        });
        if let Some(mt) = request.max_tokens {
            body["max_tokens"] = serde_json::json!(mt);
        }
        if let Some(t) = request.temperature {
            body["temperature"] = serde_json::json!(t);
        }
        if let Some(sp) = &request.system_prompt {
            if let Some(arr) = body["messages"].as_array_mut() {
                arr.insert(0, serde_json::json!({"role":"system","content": sp}));
            }
        }

        let mut req = client.post(&url).json(&body);
        req = Self::apply_auth(req, &caps.auth_style, &credential.secret);
        // OpenRouter extra headers
        if matches!(caps.adapter, TransportAdapter::OpenRouterChatCompletions) {
            req = req
                .header("HTTP-Referer", "https://trieross.com")
                .header("X-Title", "More AI by Trier OS");
        }

        Self::send_and_parse(
            req,
            &request.offering_id,
            &route.route_id,
            caps.adapter.as_str(),
            start,
            cancellation,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn dispatch_anthropic(
        client: &reqwest::Client,
        request: &ExecutionRequest,
        upstream_model_id: &str,
        route: &RouteRecord,
        credential: &crate::phase2_credential_resolver::ResolvedCredential,
        caps: &AdapterCapabilities,
        start: std::time::Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(serde_json::Value, u64), GatewayError> {
        let base = route.base_url.trim_end_matches('/');
        let url = format!("{base}/v1/messages");

        let mut body = serde_json::json!({
            "model": upstream_model_id,
            "messages": Self::build_oai_messages(request),
            "max_tokens": request.max_tokens.unwrap_or(2048),
        });
        if let Some(sp) = &request.system_prompt {
            body["system"] = serde_json::json!(sp);
        }
        if let Some(t) = request.temperature {
            body["temperature"] = serde_json::json!(t);
        }

        let req = client
            .post(&url)
            .header("x-api-key", &credential.secret)
            .header("anthropic-version", "2023-06-01")
            .json(&body);

        Self::send_and_parse(
            req,
            &request.offering_id,
            &route.route_id,
            caps.adapter.as_str(),
            start,
            cancellation,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn dispatch_google(
        client: &reqwest::Client,
        request: &ExecutionRequest,
        upstream_model_id: &str,
        route: &RouteRecord,
        credential: &crate::phase2_credential_resolver::ResolvedCredential,
        caps: &AdapterCapabilities,
        start: std::time::Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(serde_json::Value, u64), GatewayError> {
        let base = route.base_url.trim_end_matches('/');
        let url = format!(
            "{base}/v1beta/models/{}:generateContent?key={}",
            upstream_model_id, credential.secret
        );

        let contents: Vec<serde_json::Value> = Self::build_oai_messages(request)
            .into_iter()
            .filter(|m| m["role"] != "system")
            .map(|m| {
                serde_json::json!({
                    "role": if m["role"] == "assistant" { "model" } else { "user" },
                    "parts": [{"text": m["content"]}],
                })
            })
            .collect();

        let mut body = serde_json::json!({"contents": contents});
        if let Some(mt) = request.max_tokens {
            body["generationConfig"] = serde_json::json!({"maxOutputTokens": mt});
        }

        let req = client.post(&url).json(&body);
        Self::send_and_parse(
            req,
            &request.offering_id,
            &route.route_id,
            caps.adapter.as_str(),
            start,
            cancellation,
        )
        .await
    }

    async fn dispatch_ollama(
        client: &reqwest::Client,
        request: &ExecutionRequest,
        upstream_model_id: &str,
        route: &RouteRecord,
        caps: &AdapterCapabilities,
        start: std::time::Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(serde_json::Value, u64), GatewayError> {
        Self::ensure_not_cancelled(
            cancellation,
            &request.offering_id,
            Some(&route.route_id),
            Some(caps.adapter.as_str()),
        )?;
        let base = normalize_ollama_base_url(&route.base_url);
        wait_for_ollama_ready(client, &base)
            .await
            .map_err(|e| GatewayError {
                error_type: GatewayErrorType::NetworkError,
                message: e,
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(caps.adapter.as_str().to_string()),
                http_status: None,
                provider_error_code: None,
                retryable: true,
            })?;
        let url = format!("{base}/api/chat");

        let body = serde_json::json!({
            "model": upstream_model_id,
            "messages": Self::build_oai_messages(request),
            "stream": false,
            "keep_alive": "30m",
        });

        // Bug 2 fix: retry the POST up to 3 times with 1 s backoff so a transient
        // connection failure right after ensure_ollama_running doesn't hard-fail.
        let mut last_send_err: Option<reqwest::Error> = None;
        let mut resp_opt: Option<reqwest::Response> = None;
        for attempt in 0u8..3 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            match client.post(&url).json(&body).send().await {
                Ok(r) => {
                    resp_opt = Some(r);
                    break;
                }
                Err(e) => {
                    last_send_err = Some(e);
                }
            }
        }
        let resp = match resp_opt {
            Some(r) => r,
            None => {
                let e = last_send_err.expect("last_send_err set on failure");
                return Err(GatewayError {
                    error_type: if e.is_timeout() {
                        GatewayErrorType::Timeout
                    } else {
                        GatewayErrorType::NetworkError
                    },
                    message: format!("Request failed: {e}"),
                    offering_id: request.offering_id.clone(),
                    route_id: Some(route.route_id.clone()),
                    adapter: Some(caps.adapter.as_str().to_string()),
                    http_status: None,
                    provider_error_code: None,
                    retryable: e.is_timeout() || e.is_connect(),
                });
            }
        };

        let latency_ms = start.elapsed().as_millis() as u64;
        let status = resp.status();
        if !status.is_success() {
            let code = status.as_u16();
            let body_text = resp.text().await.unwrap_or_default();
            let provider_error = serde_json::from_str::<serde_json::Value>(&body_text)
                .ok()
                .and_then(|v| {
                    v["error"]["code"]
                        .as_str()
                        .or(v["type"].as_str())
                        .map(str::to_string)
                });
            let error_type = match code {
                401 => GatewayErrorType::CredentialInvalid,
                402 => GatewayErrorType::PaymentRequired,
                403 => GatewayErrorType::AccessDenied,
                404 => GatewayErrorType::ModelNotFound,
                429 => GatewayErrorType::RateLimited,
                500..=599 => GatewayErrorType::ServerError,
                _ => GatewayErrorType::Unknown,
            };
            return Err(GatewayError {
                error_type,
                message: crate::text_utils::truncate_bytes(&body_text, 500).to_string(),
                offering_id: request.offering_id.clone(),
                route_id: Some(route.route_id.clone()),
                adapter: Some(caps.adapter.as_str().to_string()),
                http_status: Some(code),
                provider_error_code: provider_error,
                retryable: matches!(code, 429 | 500 | 502 | 503 | 504),
            });
        }

        let json: serde_json::Value = resp.json().await.map_err(|e| GatewayError {
            error_type: GatewayErrorType::AdapterError,
            message: format!("Response parse failed: {e}"),
            offering_id: request.offering_id.clone(),
            route_id: Some(route.route_id.clone()),
            adapter: Some(caps.adapter.as_str().to_string()),
            http_status: Some(status.as_u16()),
            provider_error_code: None,
            retryable: false,
        })?;

        Ok((json, latency_ms))
    }

    fn apply_auth(
        req: reqwest::RequestBuilder,
        auth: &AuthStyle,
        secret: &str,
    ) -> reqwest::RequestBuilder {
        match auth {
            AuthStyle::BearerToken { .. } => req.bearer_auth(secret),
            AuthStyle::XApiKey { header_name } => req.header(header_name.as_str(), secret),
            AuthStyle::ApiKey {
                header_name,
                prefix,
            } => req.header(header_name.as_str(), format!("{prefix}{secret}")),
            AuthStyle::QueryParam { .. } | AuthStyle::None => req,
        }
    }

    fn build_oai_messages(request: &ExecutionRequest) -> Vec<serde_json::Value> {
        request.messages.iter().map(|m| {
            let content = m.content.iter().map(|block| match block {
                ContentBlock::Text { text } => serde_json::json!({"type":"text","text":text}),
                ContentBlock::Image { url, detail } =>
                    serde_json::json!({"type":"image_url","image_url":{"url":url,"detail":detail}}),
                ContentBlock::ToolUse { id, name, input } =>
                    serde_json::json!({"type":"tool_use","id":id,"name":name,"input":input}),
                ContentBlock::ToolResult { tool_use_id, content } =>
                    serde_json::json!({"type":"tool_result","tool_use_id":tool_use_id,"content":content}),
            }).collect::<Vec<_>>();
            // Flatten single text block to string for provider compatibility
            let content_val = if content.len() == 1 {
                if let Some(t) = content[0]["text"].as_str() {
                    serde_json::Value::String(t.to_string())
                } else { serde_json::Value::Array(content) }
            } else { serde_json::Value::Array(content) };
            serde_json::json!({"role": m.role, "content": content_val})
        }).collect()
    }

    async fn send_and_parse(
        req: reqwest::RequestBuilder,
        offering_id: &str,
        route_id: &str,
        adapter: &str,
        start: std::time::Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(serde_json::Value, u64), GatewayError> {
        Self::ensure_not_cancelled(cancellation, offering_id, Some(route_id), Some(adapter))?;
        let response = async {
            req.send().await.map_err(|e| GatewayError {
                error_type: if e.is_timeout() {
                    GatewayErrorType::Timeout
                } else {
                    GatewayErrorType::NetworkError
                },
                message: format!("Request failed: {e}"),
                offering_id: offering_id.to_string(),
                route_id: Some(route_id.to_string()),
                adapter: Some(adapter.to_string()),
                http_status: None,
                provider_error_code: None,
                retryable: e.is_timeout() || e.is_connect(),
            })
        };
        let resp = if let Some(cancellation) = cancellation {
            tokio::select! {
                _ = cancellation.cancelled() => {
                    return Err(Self::cancelled_error(offering_id, Some(route_id), Some(adapter)));
                }
                response = response => response?,
            }
        } else {
            response.await?
        };

        let status = resp.status();
        let latency_ms = start.elapsed().as_millis() as u64;

        if !status.is_success() {
            let code = status.as_u16();
            let body_text = resp.text().await.unwrap_or_default();
            let provider_error = serde_json::from_str::<serde_json::Value>(&body_text)
                .ok()
                .and_then(|v| {
                    v["error"]["code"]
                        .as_str()
                        .or(v["type"].as_str())
                        .map(str::to_string)
                });
            let error_type = match code {
                401 => GatewayErrorType::CredentialInvalid,
                402 => GatewayErrorType::PaymentRequired,
                403 => GatewayErrorType::AccessDenied,
                404 => GatewayErrorType::ModelNotFound,
                429 => GatewayErrorType::RateLimited,
                500..=599 => GatewayErrorType::ServerError,
                _ => GatewayErrorType::Unknown,
            };
            return Err(GatewayError {
                error_type,
                message: crate::text_utils::truncate_bytes(&body_text, 500).to_string(),
                offering_id: offering_id.to_string(),
                route_id: Some(route_id.to_string()),
                adapter: Some(adapter.to_string()),
                http_status: Some(code),
                provider_error_code: provider_error,
                retryable: matches!(code, 429 | 500 | 502 | 503 | 504),
            });
        }

        let json: serde_json::Value = resp.json().await.map_err(|e| GatewayError {
            error_type: GatewayErrorType::AdapterError,
            message: format!("Response parse failed: {e}"),
            offering_id: offering_id.to_string(),
            route_id: Some(route_id.to_string()),
            adapter: Some(adapter.to_string()),
            http_status: Some(status.as_u16()),
            provider_error_code: None,
            retryable: false,
        })?;

        Ok((json, latency_ms))
    }

    #[allow(clippy::result_large_err)]
    fn ensure_not_cancelled(
        cancellation: Option<&CancellationToken>,
        offering_id: &str,
        route_id: Option<&str>,
        adapter: Option<&str>,
    ) -> Result<(), GatewayError> {
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            Err(Self::cancelled_error(offering_id, route_id, adapter))
        } else {
            Ok(())
        }
    }

    fn cancelled_error(
        offering_id: &str,
        route_id: Option<&str>,
        adapter: Option<&str>,
    ) -> GatewayError {
        GatewayError {
            error_type: GatewayErrorType::Cancelled,
            message: "Gateway execution was cancelled".to_string(),
            offering_id: offering_id.to_string(),
            route_id: route_id.map(str::to_string),
            adapter: adapter.map(str::to_string),
            http_status: None,
            provider_error_code: None,
            retryable: false,
        }
    }

    fn normalize_usage(json: &serde_json::Value, adapter: &TransportAdapter) -> NormalizedUsage {
        match adapter {
            TransportAdapter::AnthropicMessages => NormalizedUsage {
                input_tokens: json["usage"]["input_tokens"].as_u64().unwrap_or(0),
                output_tokens: json["usage"]["output_tokens"].as_u64().unwrap_or(0),
                cache_read_tokens: json["usage"]["cache_read_input_tokens"]
                    .as_u64()
                    .unwrap_or(0),
                cache_write_tokens: json["usage"]["cache_creation_input_tokens"]
                    .as_u64()
                    .unwrap_or(0),
                total_tokens: json["usage"]["input_tokens"].as_u64().unwrap_or(0)
                    + json["usage"]["output_tokens"].as_u64().unwrap_or(0),
            },
            TransportAdapter::GoogleGenerateContent => NormalizedUsage {
                input_tokens: json["usageMetadata"]["promptTokenCount"]
                    .as_u64()
                    .unwrap_or(0),
                output_tokens: json["usageMetadata"]["candidatesTokenCount"]
                    .as_u64()
                    .unwrap_or(0),
                cache_read_tokens: json["usageMetadata"]["cachedContentTokenCount"]
                    .as_u64()
                    .unwrap_or(0),
                cache_write_tokens: 0,
                total_tokens: json["usageMetadata"]["totalTokenCount"]
                    .as_u64()
                    .unwrap_or(0),
            },
            TransportAdapter::OllamaNative => NormalizedUsage {
                input_tokens: json["prompt_eval_count"].as_u64().unwrap_or(0),
                output_tokens: json["eval_count"].as_u64().unwrap_or(0),
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                total_tokens: json["prompt_eval_count"].as_u64().unwrap_or(0)
                    + json["eval_count"].as_u64().unwrap_or(0),
            },
            // OpenAI-compatible shape
            _ => NormalizedUsage {
                input_tokens: json["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
                output_tokens: json["usage"]["completion_tokens"].as_u64().unwrap_or(0),
                cache_read_tokens: json["usage"]["prompt_tokens_details"]["cached_tokens"]
                    .as_u64()
                    .unwrap_or(0),
                cache_write_tokens: 0,
                total_tokens: json["usage"]["total_tokens"].as_u64().unwrap_or(0),
            },
        }
    }

    async fn estimate_cost(pool: &SqlitePool, offering_id: &str, usage: &NormalizedUsage) -> f64 {
        let rows = sqlx::query_as::<_, (String, i64, i64)>(
            "SELECT price_key, price_amount, unit_denominator
             FROM model_price_facts
             WHERE offering_id = ?
               AND (effective_from IS NULL OR effective_from <= datetime('now'))
               AND (effective_until IS NULL OR effective_until > datetime('now'))
             ORDER BY observed_at DESC",
        )
        .bind(offering_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        let mut input_rate = None;
        let mut output_rate = None;
        for (price_key, price_amount, unit_denominator) in rows {
            let rate = (price_amount as f64 / 1_000_000.0) / unit_denominator.max(1) as f64;
            match price_key.as_str() {
                "input_tokens" if input_rate.is_none() => input_rate = Some(rate),
                "output_tokens" if output_rate.is_none() => output_rate = Some(rate),
                _ => {}
            }
        }

        usage.input_tokens as f64 * input_rate.unwrap_or(0.0)
            + usage.output_tokens as f64 * output_rate.unwrap_or(0.0)
    }

    fn extract_content(json: &serde_json::Value, adapter: &TransportAdapter) -> Vec<ContentBlock> {
        match adapter {
            TransportAdapter::AnthropicMessages => json["content"]
                .as_array()
                .unwrap_or(&vec![])
                .iter()
                .filter_map(|block| match block["type"].as_str()? {
                    "text" => Some(ContentBlock::Text {
                        text: block["text"].as_str()?.to_string(),
                    }),
                    _ => None,
                })
                .collect(),
            TransportAdapter::GoogleGenerateContent => json["candidates"][0]["content"]["parts"]
                .as_array()
                .unwrap_or(&vec![])
                .iter()
                .filter_map(|p| {
                    p["text"].as_str().map(|t| ContentBlock::Text {
                        text: t.to_string(),
                    })
                })
                .collect(),
            TransportAdapter::OllamaNative => {
                vec![ContentBlock::Text {
                    text: json["message"]["content"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                }]
            }
            _ => {
                let text = json["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("");
                vec![ContentBlock::Text {
                    text: text.to_string(),
                }]
            }
        }
    }
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
struct OfferingRecord {
    offering_id: String,
    route_id: String,
    upstream_model_id: String,
    display_name: String,
    modality_class: String,
    availability_status: String,
    enabled: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
struct RouteRecord {
    route_id: String,
    provider_account_id: String,
    route_kind: String,
    transport_adapter: String,
    base_url: String,
    credential_ref_id: Option<String>,
    billing_class: String,
    enabled: bool,
}

fn legacy_model_id_from_route(route_id: &str) -> Option<&str> {
    route_id
        .strip_prefix("route:legacy:")
        .filter(|model_id| !model_id.trim().is_empty())
}

fn provider_default_key_ref(provider_type: &str) -> Option<&'static str> {
    match provider_type {
        "openai" => Some("direct_key_openai"),
        "anthropic" => Some("direct_key_anthropic"),
        "google" => Some("direct_key_google"),
        "deepseek" => Some("direct_key_deepseek"),
        "openrouter" | "custom_openai" => Some("direct_key_openrouter"),
        _ => None,
    }
}

fn push_unique_ref(refs: &mut Vec<String>, credential_ref: String) {
    if !credential_ref.trim().is_empty() && !refs.iter().any(|existing| existing == &credential_ref)
    {
        refs.push(credential_ref);
    }
}

async fn legacy_model_credential_row(
    pool: &SqlitePool,
    model_id: &str,
) -> Result<Option<(String, String)>, String> {
    sqlx::query_as::<_, (String, String)>(
        "SELECT provider_type, COALESCE(api_key_ref, '') FROM models WHERE id = ? LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to resolve legacy model credential refs: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_adapters_can_resolve() {
        let adapters = [
            "openai_chat_completions",
            "anthropic_messages",
            "google_generate_content",
            "deepseek_openai_compatible",
            "openrouter_chat_completions",
            "ollama_native",
            "llama_cpp_openai_compatible",
            "lm_studio_openai_compatible",
            "vllm_openai_compatible",
        ];
        for a in &adapters {
            let resolved = TransportAdapter::parse(a);
            assert!(resolved.is_some(), "Failed to resolve adapter: {a}");
            assert_eq!(resolved.unwrap().as_str(), *a);
        }
    }

    #[test]
    fn test_adapter_roundtrip() {
        let ad = TransportAdapter::AnthropicMessages;
        assert_eq!(TransportAdapter::parse(ad.as_str()), Some(ad));
    }

    #[test]
    fn test_all_adapters_have_capabilities() {
        let adapters = [
            TransportAdapter::OpenAiChatCompletions,
            TransportAdapter::AnthropicMessages,
            TransportAdapter::GoogleGenerateContent,
            TransportAdapter::DeepSeekOpenAiCompatible,
            TransportAdapter::OpenRouterChatCompletions,
            TransportAdapter::OllamaNative,
            TransportAdapter::LlamaCppOpenAiCompatible,
        ];
        for ad in &adapters {
            let caps = AdapterRegistry::capabilities(ad);
            assert_eq!(caps.adapter, *ad);
        }
    }

    #[test]
    fn test_auth_styles_are_distinct() {
        let openai = AdapterRegistry::capabilities(&TransportAdapter::OpenAiChatCompletions);
        let anthropic = AdapterRegistry::capabilities(&TransportAdapter::AnthropicMessages);
        let google = AdapterRegistry::capabilities(&TransportAdapter::GoogleGenerateContent);

        // Anthropic uses x-api-key, not Bearer
        assert!(matches!(anthropic.auth_style, AuthStyle::XApiKey { .. }));
        // Google uses query param
        assert!(matches!(google.auth_style, AuthStyle::QueryParam { .. }));
        // OpenAI uses Bearer
        assert!(matches!(openai.auth_style, AuthStyle::BearerToken { .. }));
    }

    #[test]
    fn test_local_adapters_have_no_auth() {
        let ollama = AdapterRegistry::capabilities(&TransportAdapter::OllamaNative);
        let llama = AdapterRegistry::capabilities(&TransportAdapter::LlamaCppOpenAiCompatible);
        assert!(matches!(ollama.auth_style, AuthStyle::None));
        assert!(matches!(llama.auth_style, AuthStyle::None));
    }

    #[test]
    fn execution_allows_unprobed_unknown_offerings() {
        assert!(offering_availability_allows_execution("available"));
        assert!(offering_availability_allows_execution("preview"));
        assert!(offering_availability_allows_execution("unknown"));
        assert!(offering_availability_allows_execution(" UNKNOWN "));
        assert!(!offering_availability_allows_execution("unavailable"));
        assert!(!offering_availability_allows_execution("deprecated"));
    }

    #[test]
    fn test_cancel_signals_active_gateway_request_children() {
        let opaque = format!("test-cancellation-{}", uuid::Uuid::new_v4());
        let first = register_cancellation(Some(&opaque)).expect("first child should register");
        let second = register_cancellation(Some(&opaque)).expect("second child should register");
        assert!(!first.is_cancelled());
        assert!(!second.is_cancelled());

        assert!(ModelExecutionGateway::cancel(&opaque));
        assert!(first.is_cancelled());
        assert!(second.is_cancelled());

        release_cancellation(Some(&opaque));
        release_cancellation(Some(&opaque));
        assert!(!ModelExecutionGateway::cancel(&opaque));
    }

    #[test]
    fn legacy_route_id_extracts_model_uuid() {
        assert_eq!(
            legacy_model_id_from_route("route:legacy:3bdb810a-a86c-4346-86a1-223ed2820601"),
            Some("3bdb810a-a86c-4346-86a1-223ed2820601")
        );
        assert_eq!(legacy_model_id_from_route("route:catalog:openai"), None);
    }

    #[test]
    fn provider_default_key_ref_maps_chat_providers() {
        assert_eq!(
            provider_default_key_ref("openai"),
            Some("direct_key_openai")
        );
        assert_eq!(
            provider_default_key_ref("anthropic"),
            Some("direct_key_anthropic")
        );
        assert_eq!(
            provider_default_key_ref("google"),
            Some("direct_key_google")
        );
        assert_eq!(
            provider_default_key_ref("deepseek"),
            Some("direct_key_deepseek")
        );
        assert_eq!(provider_default_key_ref("ollama"), None);
    }

    #[test]
    fn push_unique_ref_keeps_order_without_duplicates() {
        let mut refs = Vec::new();
        push_unique_ref(&mut refs, "direct_key_openai".to_string());
        push_unique_ref(&mut refs, "direct_key_openai".to_string());
        push_unique_ref(&mut refs, "model-id".to_string());
        assert_eq!(refs, vec!["direct_key_openai", "model-id"]);
    }
}
