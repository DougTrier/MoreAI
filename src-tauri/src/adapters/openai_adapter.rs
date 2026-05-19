// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! openai_adapter.rs — OpenAI-Compatible Streaming Adapter
//! =========================================================
//! Supports text-only and multimodal (image) messages for both
//! Anthropic Messages API and OpenAI-compatible /chat/completions.
//!
//! WHY TWO SEPARATE SSE PARSING PATHS
//! -------------------------------------
//! Anthropic's streaming wire format is completely different from OpenAI's:
//!
//!   Anthropic event sequence (per response):
//!     `message_start`        → fires once, carries `usage.input_tokens`
//!     `content_block_start`  → one per content block (usually one text block)
//!     `content_block_delta`  → fires per token; `delta.type = "text_delta"`, text in `delta.text`
//!     `message_delta`        → fires once near the end, carries `usage.output_tokens`
//!     `message_stop`         → signals end of stream; we break here
//!
//!   OpenAI event sequence:
//!     N × data chunks with `choices[0].delta.content` (the token)
//!     Final chunk has `usage` populated (only when `stream_options.include_usage = true`)
//!     `[DONE]` sentinel terminates the stream
//!
//! The two paths use separate request structs (`AnthropicRequest` vs `ChatRequest`) because
//! the schemas are incompatible: Anthropic puts the system prompt at the top level, uses
//! `x-api-key` auth, and requires `max_tokens`; OpenAI puts it as a `role: "system"` message
//! and uses `Authorization: Bearer`.
//!
//! USAGE EVENT TIMING
//! -------------------
//! Both paths emit `AdapterEvent::Usage` just before `AdapterEvent::Done` so the engine's
//! receiver task can stash the real token counts before writing the final DB record.
//! For OpenAI, `stream_options: { include_usage: true }` is mandatory — without it,
//! the final chunk omits the `usage` field entirely and the engine falls back to estimates.

use super::{ModelAdapter, AdapterEvent, ImageAttachment};
use async_trait::async_trait;
use eventsource_stream::Eventsource;
use futures::StreamExt;
use tokio::sync::mpsc::Sender;

pub struct OpenAIAdapter;

// ── OpenAI-compatible types ──

/// Content is either a plain string or an array of typed parts (multimodal).
#[derive(serde::Serialize)]
#[serde(untagged)]
enum OaiContent {
    Text(String),
    Parts(Vec<OaiPart>),
}

#[derive(serde::Serialize)]
struct OaiMessage {
    role: String,
    content: OaiContent,
}

#[derive(serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OaiPart {
    Text { text: String },
    ImageUrl { image_url: OaiImageUrl },
}

#[derive(serde::Serialize)]
struct OaiImageUrl {
    url: String, // data:image/png;base64,...
}

#[derive(serde::Serialize)]
struct StreamOptions {
    include_usage: bool,
}

#[derive(serde::Serialize)]
struct ChatRequest {
    model: String,
    messages: Vec<OaiMessage>,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    stream_options: Option<StreamOptions>,
}

#[derive(serde::Deserialize)]
struct OaiUsage {
    prompt_tokens: Option<u32>,
    completion_tokens: Option<u32>,
}

#[derive(serde::Deserialize)]
struct ChatChunk {
    choices: Vec<Choice>,
    usage: Option<OaiUsage>,
}

#[derive(serde::Deserialize)]
struct Choice {
    delta: Delta,
}

#[derive(serde::Deserialize)]
struct Delta {
    content: Option<String>,
    // DeepSeek R1 / reasoning models emit chain-of-thought here before content.
    reasoning_content: Option<String>,
}

// ── Anthropic Messages API types ──

#[derive(serde::Serialize)]
#[serde(untagged)]
enum AnthropicContent {
    Text(String),
    Parts(Vec<AnthropicPart>),
}

#[derive(serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum AnthropicPart {
    Text { text: String },
    Image { source: AnthropicImageSource },
}

#[derive(serde::Serialize)]
struct AnthropicImageSource {
    #[serde(rename = "type")]
    source_type: String, // "base64"
    media_type: String,
    data: String,
}

#[derive(serde::Serialize)]
struct AnthropicMessage {
    role: String,
    content: AnthropicContent,
}

#[derive(serde::Serialize)]
struct AnthropicRequest {
    model: String,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<String>,
    messages: Vec<AnthropicMessage>,
    stream: bool,
}

#[derive(serde::Deserialize)]
struct AnthropicUsageData {
    input_tokens: Option<u32>,
    output_tokens: Option<u32>,
}

#[derive(serde::Deserialize)]
struct AnthropicStartMessage {
    usage: Option<AnthropicUsageData>,
}

#[derive(serde::Deserialize)]
struct AnthropicStreamEvent {
    #[serde(rename = "type")]
    event_type: String,
    delta: Option<AnthropicDelta>,
    message: Option<AnthropicStartMessage>,
    usage: Option<AnthropicUsageData>,
    // Present when Anthropic sends an `error` event mid-stream (e.g. overload).
    error: Option<serde_json::Value>,
}

#[derive(serde::Deserialize)]
struct AnthropicDelta {
    #[serde(rename = "type")]
    delta_type: Option<String>,
    text: Option<String>,
}

/// Returns true if this is a Google image-generation model that requires the native
/// Gemini generateContent API (the OpenAI-compat endpoint rejects image-gen modalities).
fn is_google_image_model(model_name: &str) -> bool {
    let bare = model_name.trim_start_matches("models/").to_lowercase();
    bare.starts_with("imagen")
        || bare.contains("nano-banana")
        || bare.contains("imagegeneration")
}

/// Returns true if this endpoint/model is known to support vision (multimodal) input.
/// Non-vision models receive a graceful text fallback — the image is NOT sent and the
/// model is told it received an image it cannot see. This prevents silent data loss
/// where images are submitted to a text-only model and simply ignored.
fn is_vision_capable(endpoint_url: &str, model_name: &str) -> bool {
    if endpoint_url.contains("api.anthropic.com") {
        return true; // all Claude models support vision
    }
    let m = model_name.to_lowercase();
    m.contains("gpt-4o")
        || m.contains("gpt-4-vision")
        || m.contains("gpt-4-turbo")
        || m.contains("vision")
        || m.starts_with("claude-")
        || m.contains("gemini")
        || m.contains("llava")
        || m.contains("bakllava")
        || m.contains("moondream")
        || m.contains("minicpm-v")
        || m.contains("deepseek-vl")
        || m.contains("qwen-vl")
        || m.contains("internvl")
        || m.contains("cogvlm")
}

fn build_anthropic_content(text: String, images: &[ImageAttachment]) -> AnthropicContent {
    if images.is_empty() {
        return AnthropicContent::Text(text);
    }
    let mut parts: Vec<AnthropicPart> = images.iter().map(|img| {
        AnthropicPart::Image {
            source: AnthropicImageSource {
                source_type: "base64".to_string(),
                media_type: img.media_type.clone(),
                data: img.base64_data.clone(),
            },
        }
    }).collect();
    parts.push(AnthropicPart::Text { text });
    AnthropicContent::Parts(parts)
}

fn build_oai_content(text: String, images: &[ImageAttachment], vision_capable: bool) -> OaiContent {
    if images.is_empty() {
        return OaiContent::Text(text);
    }
    if !vision_capable {
        // Graceful fallback: tell the model images were attached but it can't see them
        return OaiContent::Text(format!(
            "{}\n\n[Note: {} image{} attached — this model does not support vision input.]",
            text,
            images.len(),
            if images.len() == 1 { " was" } else { "s were" }
        ));
    }
    let mut parts: Vec<OaiPart> = images.iter().map(|img| {
        OaiPart::ImageUrl {
            image_url: OaiImageUrl {
                url: format!("data:{};base64,{}", img.media_type, img.base64_data),
            },
        }
    }).collect();
    parts.push(OaiPart::Text { text });
    OaiContent::Parts(parts)
}

#[async_trait]
impl ModelAdapter for OpenAIAdapter {
    async fn stream_prompt(
        &self,
        _session_id: String,
        _model_id: String,
        prompt: String,
        system_prompt: Option<String>,
        history: Option<Vec<(String, String)>>,
        images: Option<Vec<ImageAttachment>>,
        api_key: Option<String>,
        endpoint_url: String,
        model_name: String,
        cert_fingerprint: Option<String>,
        cancel_token: tokio_util::sync::CancellationToken,
        tx: Sender<AdapterEvent>,
    ) -> Result<(), String> {
        let mut client_builder = reqwest::Client::builder()
            // Connect within 30 s; no total timeout — streams can be long.
            .connect_timeout(std::time::Duration::from_secs(30));
        // Only apply cert pinning when the fingerprint is a non-empty string.
        // OR catalog models store cert_fingerprint = "" (not NULL) — treating that
        // as Some("") would spin up PinnedCertVerifier with an empty expected value,
        // causing every TLS handshake to fail with "fingerprint mismatch".
        if let Some(pinned) = cert_fingerprint.filter(|p| !p.is_empty()) {
            if endpoint_url.starts_with("https://") {
                let _ = rustls::crypto::ring::default_provider().install_default();
                let config = rustls::ClientConfig::builder()
                    .dangerous()
                    .with_custom_certificate_verifier(std::sync::Arc::new(crate::tls::PinnedCertVerifier {
                        expected_fingerprint: pinned,
                    }))
                    .with_no_client_auth();
                client_builder = client_builder.use_preconfigured_tls(config);
            }
        }
        let client = client_builder.build().map_err(|e| e.to_string())?;

        let imgs = images.unwrap_or_default();
        let is_anthropic = endpoint_url.contains("api.anthropic.com");
        let is_google_image = endpoint_url.contains("googleapis.com") && is_google_image_model(&model_name);
        let vision_ok = is_vision_capable(&endpoint_url, &model_name);

        if is_google_image {
            // Native Gemini generateContent API — the OpenAI-compat endpoint can't handle
            // image-gen response modalities; must call the native path.
            let bare_model = model_name.trim_start_matches("models/");
            let key = api_key.unwrap_or_default();
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
                bare_model, key
            );

            let mut contents: Vec<serde_json::Value> = Vec::new();
            if let Some(hist) = &history {
                for (role, text) in hist {
                    contents.push(serde_json::json!({
                        "role": role,
                        "parts": [{"text": text}]
                    }));
                }
            }
            let mut user_parts: Vec<serde_json::Value> = vec![serde_json::json!({"text": prompt})];
            for img in &imgs {
                user_parts.push(serde_json::json!({
                    "inlineData": { "mimeType": img.media_type, "data": img.base64_data }
                }));
            }
            contents.push(serde_json::json!({ "role": "user", "parts": user_parts }));

            let request_body = serde_json::json!({
                "contents": contents,
                "generationConfig": { "responseModalities": ["IMAGE", "TEXT"] }
            });

            let response = client
                .post(&url)
                .json(&request_body)
                .send()
                .await
                .map_err(|e| format!("HTTP request failed: {}", e))?;

            if !response.status().is_success() {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(format!("API error ({}): {}", status, body));
            }

            let resp: serde_json::Value = response.json().await
                .map_err(|e| format!("Failed to parse Gemini response: {}", e))?;

            if let Some(parts) = resp["candidates"][0]["content"]["parts"].as_array() {
                for part in parts {
                    if let Some(inline) = part.get("inlineData") {
                        let mime = inline["mimeType"].as_str().unwrap_or("image/jpeg");
                        let data = inline["data"].as_str().unwrap_or("");
                        if !data.is_empty() {
                            let md = format!("![Generated Image](data:{};base64,{})\n", mime, data);
                            if tx.send(AdapterEvent::Chunk(md)).await.is_err() {
                                return Err("Channel closed".to_string());
                            }
                        }
                    } else if let Some(text) = part["text"].as_str() {
                        if !text.is_empty() && tx.send(AdapterEvent::Chunk(text.to_string())).await.is_err() {
                            return Err("Channel closed".to_string());
                        }
                    }
                }
            }

            if let Some(usage) = resp.get("usageMetadata") {
                let input = usage["promptTokenCount"].as_u64().unwrap_or(0) as u32;
                let output = usage["candidatesTokenCount"].as_u64().unwrap_or(0) as u32;
                if input > 0 || output > 0 {
                    let _ = tx.send(AdapterEvent::Usage { input_tokens: input, output_tokens: output }).await;
                }
            }
        } else if is_anthropic {
            let base = endpoint_url.trim_end_matches('/');
            let url = format!("{}/v1/messages", base);

            let mut messages: Vec<AnthropicMessage> = Vec::new();
            if let Some(hist) = history.clone() {
                for (role, content) in hist {
                    messages.push(AnthropicMessage {
                        role,
                        content: AnthropicContent::Text(content),
                    });
                }
            }
            messages.push(AnthropicMessage {
                role: "user".to_string(),
                content: build_anthropic_content(prompt, &imgs),
            });

            let request_body = AnthropicRequest {
                model: model_name,
                max_tokens: 4096,
                system: system_prompt,
                messages,
                stream: true,
            };

            let key = api_key.unwrap_or_default();
            let response = client
                .post(&url)
                .header("x-api-key", &key)
                .header("anthropic-version", "2023-06-01")
                .json(&request_body)
                .send()
                .await
                .map_err(|e| format!("HTTP request failed: {}", e))?;

            if !response.status().is_success() {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(format!("API error ({}): {}", status, body));
            }

            let mut stream = response.bytes_stream().eventsource();
            let mut anthropic_input_tokens: u32 = 0;
            let mut anthropic_output_tokens: u32 = 0;

            while let Some(event_res) = stream.next().await {
                if cancel_token.is_cancelled() {
                    return Err("Cancelled by user".to_string());
                }
                match event_res {
                    Ok(event) => {
                        if let Ok(ev) = serde_json::from_str::<AnthropicStreamEvent>(&event.data) {
                            match ev.event_type.as_str() {
                                "message_start" => {
                                    if let Some(msg) = ev.message {
                                        if let Some(usage) = msg.usage {
                                            anthropic_input_tokens = usage.input_tokens.unwrap_or(0);
                                        }
                                    }
                                }
                                "message_delta" => {
                                    if let Some(usage) = ev.usage {
                                        anthropic_output_tokens = usage.output_tokens.unwrap_or(0);
                                    }
                                }
                                "content_block_delta" => {
                                    if let Some(delta) = ev.delta {
                                        if delta.delta_type.as_deref() == Some("text_delta") {
                                            if let Some(text) = delta.text {
                                                if tx.send(AdapterEvent::Chunk(text)).await.is_err() {
                                                    return Err("Channel closed".to_string());
                                                }
                                            }
                                        }
                                    }
                                }
                                "message_stop" => break,
                                "error" => {
                                    // Anthropic sends {"type":"error","error":{"type":"...","message":"..."}}
                                    // mid-stream on overload or auth failures. Without this arm
                                    // the loop waits forever for message_stop.
                                    let msg = ev.error
                                        .as_ref()
                                        .and_then(|e| e.get("message"))
                                        .and_then(|m| m.as_str())
                                        .unwrap_or("Anthropic stream error");
                                    return Err(format!("API error: {}", msg));
                                }
                                _ => {}
                            }
                        }
                    }
                    Err(e) => return Err(format!("Stream error: {}", e)),
                }
            }

            // Emit Usage just before Done. input_tokens comes from `message_start`,
            // output_tokens from `message_delta`. Both are 0 only if the API returned no
            // usage data at all (e.g., network truncation before message_start).
            if anthropic_input_tokens > 0 || anthropic_output_tokens > 0 {
                let _ = tx.send(AdapterEvent::Usage {
                    input_tokens: anthropic_input_tokens,
                    output_tokens: anthropic_output_tokens,
                }).await;
            }
        } else {
            // ── OpenAI-compatible API ──
            let is_google_compat = endpoint_url.contains("googleapis.com");
            let url = if endpoint_url.ends_with("/chat/completions") {
                endpoint_url
            } else if endpoint_url.contains("/v1") {
                let base = endpoint_url.trim_end_matches('/');
                format!("{}/chat/completions", base)
            } else {
                let base = endpoint_url.trim_end_matches('/');
                format!("{}/v1/chat/completions", base)
            };

            let mut messages = Vec::new();
            if let Some(sys_prompt) = system_prompt {
                messages.push(OaiMessage {
                    role: "system".to_string(),
                    content: OaiContent::Text(sys_prompt),
                });
            }
            if let Some(hist) = history {
                for (role, content) in hist {
                    messages.push(OaiMessage {
                        role,
                        content: OaiContent::Text(content),
                    });
                }
            }
            messages.push(OaiMessage {
                role: "user".to_string(),
                content: build_oai_content(prompt, &imgs, vision_ok),
            });

            // Google's OpenAI-compat endpoint at /v1beta/openai/ expects model names
            // WITHOUT the "models/" prefix that Google's own API returns when listing models.
            let effective_model = if is_google_compat {
                model_name.trim_start_matches("models/").to_string()
            } else {
                model_name
            };
            let request_body = ChatRequest {
                model: effective_model,
                messages,
                stream: true,
                stream_options: Some(StreamOptions { include_usage: true }),
            };

            let mut req = client.post(&url).json(&request_body);
            if let Some(key) = api_key {
                if !key.is_empty() {
                    req = req.bearer_auth(key);
                }
            }
            // Required by OpenRouter free-tier models; harmless for all other providers.
            req = req
                .header("HTTP-Referer", "https://more-ai.trier.os")
                .header("X-Title", "More AI by Trier OS");

            let response = req.send().await.map_err(|e| {
                // Log the full error chain so we can diagnose connection failures
                eprintln!("[OAI_ADAPTER] send error: {:#?}", e);
                format!("HTTP request failed: {}", e)
            })?;

            if !response.status().is_success() {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(format!("API error ({}): {}", status, body));
            }

            let mut stream = response.bytes_stream().eventsource();
            let mut oai_usage: Option<(u32, u32)> = None;

            loop {
                if cancel_token.is_cancelled() {
                    return Err("Cancelled by user".to_string());
                }
                // 90-second idle timeout per chunk — converts silent hangs (rate limit,
                // dropped connection, misconfigured OR model) into a visible error.
                let next = tokio::time::timeout(
                    std::time::Duration::from_secs(90),
                    stream.next(),
                ).await;
                let event_res = match next {
                    Err(_) => return Err(
                        "Model did not respond within 90 s — possible rate limit, \
                         network issue, or unsupported model. Check your API key and \
                         try again.".to_string()
                    ),
                    Ok(None) => break,
                    Ok(Some(r)) => r,
                };
                match event_res {
                    Ok(event) => {
                        let data = event.data;
                        if data == "[DONE]" { break; }
                        if let Ok(chunk) = serde_json::from_str::<ChatChunk>(&data) {
                            if let Some(usage) = chunk.usage {
                                oai_usage = Some((
                                    usage.prompt_tokens.unwrap_or(0),
                                    usage.completion_tokens.unwrap_or(0),
                                ));
                            }
                            if let Some(choice) = chunk.choices.first() {
                                // Reasoning models (DeepSeek R1, o3) emit chain-of-thought
                                // in reasoning_content before populating content. Emit both
                                // so the user sees something instead of a blank panel.
                                if let Some(rc) = &choice.delta.reasoning_content {
                                    if !rc.is_empty() && tx.send(AdapterEvent::Chunk(rc.clone())).await.is_err() {
                                        return Err("Channel closed".to_string());
                                    }
                                }
                                if let Some(content) = &choice.delta.content {
                                    if tx.send(AdapterEvent::Chunk(content.clone())).await.is_err() {
                                        return Err("Channel closed".to_string());
                                    }
                                }
                            }
                        } else if let Ok(val) = serde_json::from_str::<serde_json::Value>(&data) {
                            // Not a valid ChatChunk — check for an error object embedded in
                            // the stream (Google, DeepSeek, and others do this on auth/quota
                            // failures). Without this we silently skip and hang waiting for [DONE].
                            if let Some(err) = val.get("error") {
                                let msg = err.get("message")
                                    .and_then(|m| m.as_str())
                                    .unwrap_or("API stream error");
                                return Err(format!("API error: {}", msg));
                            }
                        }
                    }
                    Err(e) => return Err(format!("Stream error: {}", e)),
                }
            }

            // Emit Usage just before Done. oai_usage is populated only from the final
            // SSE chunk (the one that has `usage` populated alongside an empty delta).
            // If `stream_options.include_usage` was not sent in the request, this will
            // always be None and the engine will fall back to byte-based estimates.
            if let Some((input, output)) = oai_usage {
                let _ = tx.send(AdapterEvent::Usage { input_tokens: input, output_tokens: output }).await;
            }
        }

        let _ = tx.send(AdapterEvent::Done).await;
        Ok(())
    }
}
