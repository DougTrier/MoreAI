// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/models.rs — Model Registry Tauri Commands
//! ====================================================
//! Implements all CRUD operations for the Model Registry. Every model
//! connection is stored in SQLite. API keys are routed through key_store,
//! which uses the OS credential vault (SEC-18 primary) or encrypted
//! SQLite fallback — never React state, never Tauri events.
//!
//! Test connection validates URL structure and performs a lightweight
//! HTTP HEAD request to the base endpoint. It does NOT call any AI
//! provider API in Phase 1C — adapter layer is Phase 1D.
//!
//! RULES (AI-1, AI-3, AI-6, SEC-1 through SEC-5):
//! - api_key is accepted once from the form and immediately stored
//! - api_key is NEVER returned to React in any command response
//! - api_key_ref is a reference string only, safe to expose
//! - All DB access uses parameterized queries (SEC-16)
//!
//! -- COMMANDS --
//!   list_models()                    -> Vec<ModelRecord>
//!   create_model(input)              -> ModelRecord
//!   update_model(id, input)          -> ModelRecord
//!   delete_model(id)                 -> ()
//!   toggle_model_enabled(id, enabled)-> ()
//!   test_model_connection(id)        -> ConnectionTestResult

use crate::{key_store, AppState};
use serde::{Deserialize, Serialize};
use tauri::{State, Emitter};

// ── Public types returned to React ──────────────────────────────────────────

/// A model record safe to send to React. Never includes the raw API key.
#[derive(Debug, Serialize, Clone)]
pub struct ModelRecord {
    pub id: String,
    pub display_name: String,
    pub provider_type: String,
    pub endpoint_url: String,
    pub source_class: String,
    pub api_key_ref: String,  // lookup ref only — never the key
    pub key_hint: String,     // e.g. "...4f2a" for display
    pub model_name: String,
    pub enabled: bool,
    pub supports_streaming: bool,
    pub cert_fingerprint: Option<String>,
    pub health_status: Option<String>,
    pub last_seen_at: Option<String>,
    pub last_latency_ms: Option<i64>,
    pub cost_tier: String,
    pub shareable: bool,
    pub max_context_tokens: Option<i64>,
    pub supports_vision: bool,
    pub pricing_url: Option<String>,
    pub input_cost_per_mtok: Option<f64>,
    pub output_cost_per_mtok: Option<f64>,
    pub created_at: String,
    pub updated_at: String,
}

/// Result of a test connection attempt.
#[derive(Debug, Serialize)]
pub struct ConnectionTestResult {
    pub model_id: String,
    pub valid_config: bool,
    pub reachable: Option<bool>,
    pub status_code: Option<u16>,
    pub error: Option<String>,
}

// ── Input types received from React ─────────────────────────────────────────

/// Input for creating or updating a model. api_key is accepted here and
/// immediately routed to key_store — it is NEVER stored in AppState.
#[derive(Debug, Deserialize)]
pub struct ModelInput {
    pub display_name: String,
    pub provider_type: String,
    pub endpoint_url: String,
    pub source_class: String,
    pub api_key: Option<String>,  // None = no change on update; "" = clear key
    pub model_name: String,
    pub enabled: bool,
    pub supports_streaming: bool,
    pub cert_fingerprint: Option<String>,
    pub cost_tier: String,
    pub shareable: bool,
    pub max_context_tokens: Option<i64>,
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// List all models in the registry. Keys are never included.
#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> Result<Vec<ModelRecord>, String> {
    let rows = sqlx::query!(
        "SELECT id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                 model_name, enabled, supports_streaming, cert_fingerprint, health_status, last_seen_at, last_latency_ms, cost_tier, shareable, max_context_tokens, supports_vision,
                 pricing_url, input_cost_per_mtok, output_cost_per_mtok,
                 created_at, updated_at
         FROM models
         ORDER BY COALESCE(input_cost_per_mtok, 999) ASC, display_name ASC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to list models: {e}"))?;

    let mut records = Vec::new();
    for row in rows {
        let hint = key_store::get_key_hint(&row.id).await;

        records.push(ModelRecord {
            id: row.id,
            display_name: row.display_name,
            provider_type: row.provider_type,
            endpoint_url: row.endpoint_url,
            source_class: row.source_class,
            api_key_ref: row.api_key_ref,
            key_hint: hint,
            model_name: row.model_name,
            enabled: row.enabled != 0,
            supports_streaming: row.supports_streaming != 0,
            cert_fingerprint: row.cert_fingerprint,
            health_status: row.health_status,
            last_seen_at: row.last_seen_at,
            last_latency_ms: row.last_latency_ms,
            cost_tier: row.cost_tier,
            shareable: row.shareable != 0,
            max_context_tokens: row.max_context_tokens,
            supports_vision: row.supports_vision != 0,
            pricing_url: row.pricing_url,
            input_cost_per_mtok: row.input_cost_per_mtok,
            output_cost_per_mtok: row.output_cost_per_mtok,
            created_at: row.created_at,
            updated_at: row.updated_at,
        });
    }
    Ok(records)
}

/// Create a new model. Stores the API key immediately via key_store.
/// Returns the new record — never includes the raw key.
#[tauri::command]
pub async fn create_model(
    input: ModelInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<ModelRecord, String> {
    validate_provider_type(&input.provider_type)?;
    validate_url(&input.endpoint_url)?;

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let enabled_int = if input.enabled { 1 } else { 0 };
    let streaming_int = if input.supports_streaming { 1 } else { 0 };

    let shareable_int = if input.shareable { 1 } else { 0 };

    sqlx::query!(
        "INSERT INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cert_fingerprint, cost_tier, shareable, max_context_tokens, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        input.display_name,
        input.provider_type,
        input.endpoint_url,
        input.source_class,
        input.model_name,
        enabled_int,
        streaming_int,
        input.cert_fingerprint,
        input.cost_tier,
        shareable_int,
        input.max_context_tokens,
        now,
        now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to create model: {e}"))?;

    let key_hint = if let Some(ref key) = input.api_key {
        if !key.is_empty() {
            key_store::store_key(&id, key).await?;
            key_store::key_hint(key)
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    let record = ModelRecord {
        id: id.clone(),
        display_name: input.display_name,
        provider_type: input.provider_type,
        endpoint_url: input.endpoint_url,
        source_class: input.source_class,
        api_key_ref: id.clone(),
        key_hint,
        model_name: input.model_name,
        enabled: input.enabled,
        supports_streaming: input.supports_streaming,
        cert_fingerprint: input.cert_fingerprint,
        health_status: None,
        last_seen_at: None,
        last_latency_ms: None,
        cost_tier: input.cost_tier,
        shareable: input.shareable,
        max_context_tokens: input.max_context_tokens,
        supports_vision: false,
        pricing_url: None,
        input_cost_per_mtok: None,
        output_cost_per_mtok: None,
        created_at: now.clone(),
        updated_at: now,
    };
    let _ = app.emit("models:updated", ());
    Ok(record)
}

/// Update an existing model. If api_key is provided and non-empty,
/// replaces the stored key. If None, key is unchanged.
#[tauri::command]
pub async fn update_model(
    id: String,
    input: ModelInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<ModelRecord, String> {
    validate_provider_type(&input.provider_type)?;
    validate_url(&input.endpoint_url)?;

    let now = chrono::Utc::now().to_rfc3339();
    let enabled_int = if input.enabled { 1 } else { 0 };
    let streaming_int = if input.supports_streaming { 1 } else { 0 };

    let shareable_int = if input.shareable { 1 } else { 0 };

    let rows_affected = sqlx::query!(
        "UPDATE models SET
           display_name = ?, provider_type = ?, endpoint_url = ?, source_class = ?,
           model_name = ?, enabled = ?, supports_streaming = ?, cert_fingerprint = ?,
           cost_tier = ?, shareable = ?, max_context_tokens = ?, updated_at = ?
         WHERE id = ?",
        input.display_name,
        input.provider_type,
        input.endpoint_url,
        input.source_class,
        input.model_name,
        enabled_int,
        streaming_int,
        input.cert_fingerprint,
        input.cost_tier,
        shareable_int,
        input.max_context_tokens,
        now,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to update model: {e}"))?
    .rows_affected();

    if rows_affected == 0 {
        return Err(format!("Model not found: {id}"));
    }

    let key_hint = if let Some(ref key) = input.api_key {
        if !key.is_empty() {
            key_store::store_key(&id, key).await?;
            key_store::key_hint(key)
        } else {
            key_store::get_key_hint(&id).await
        }
    } else {
        key_store::get_key_hint(&id).await
    };

    let record = ModelRecord {
        id: id.clone(),
        display_name: input.display_name,
        provider_type: input.provider_type,
        endpoint_url: input.endpoint_url,
        source_class: input.source_class,
        api_key_ref: id,
        key_hint,
        model_name: input.model_name,
        enabled: input.enabled,
        supports_streaming: input.supports_streaming,
        cert_fingerprint: input.cert_fingerprint,
        health_status: None,
        last_seen_at: None,
        last_latency_ms: None,
        cost_tier: input.cost_tier,
        shareable: input.shareable,
        max_context_tokens: input.max_context_tokens,
        supports_vision: false,
        pricing_url: None,
        input_cost_per_mtok: None,
        output_cost_per_mtok: None,
        created_at: String::new(),
        updated_at: now,
    };
    let _ = app.emit("models:updated", ());
    Ok(record)
}

/// Clear all stored API keys from keys.db and OS vault.
/// Does NOT delete models — only the keys. Models will show "no key" until re-entered.
#[tauri::command]
pub async fn clear_all_api_keys(_state: State<'_, AppState>, app: tauri::AppHandle) -> Result<u64, String> {
    let deleted = key_store::clear_all_keys().await
        .map_err(|e| format!("Failed to clear API keys: {e}"))?;
    let _ = app.emit("models:updated", ());
    Ok(deleted)
}

/// Delete ALL models and their associated API keys from all backends.
#[tauri::command]
pub async fn clear_all_models(state: State<'_, AppState>, app: tauri::AppHandle) -> Result<u64, String> {
    key_store::clear_all_keys().await
        .map_err(|e| format!("Failed to clear API keys: {e}"))?;

    let deleted = sqlx::query!("DELETE FROM models")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to clear models: {e}"))?
        .rows_affected();

    let _ = app.emit("models:updated", ());
    Ok(deleted)
}

/// Delete a model and its associated API key from all backends.
#[tauri::command]
pub async fn delete_model(id: String, state: State<'_, AppState>, app: tauri::AppHandle) -> Result<(), String> {
    // Delete key first (CASCADE will also remove api_keys row, but belt + suspenders)
    let _ = key_store::delete_key(&id).await;

    let rows_affected = sqlx::query!("DELETE FROM models WHERE id = ?", id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to delete model: {e}"))?
        .rows_affected();

    if rows_affected == 0 {
        return Err(format!("Model not found: {id}"));
    }
    let _ = app.emit("models:updated", ());
    Ok(())
}

/// Enable or disable a model without touching other fields.
#[tauri::command]
pub async fn toggle_model_enabled(
    id: String,
    enabled: bool,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let enabled_int = if enabled { 1 } else { 0 };
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query!(
        "UPDATE models SET enabled = ?, updated_at = ? WHERE id = ?",
        enabled_int,
        now,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to toggle model: {e}"))?;
    let _ = app.emit("models:updated", ());
    Ok(())
}

/// Inferred capabilities for a single model returned by the scan.
/// Serialised and sent to the frontend so the UI can display accurate badges.
#[derive(serde::Serialize, Clone)]
pub struct ScannedModel {
    pub id:        String,
    /// Functional category: "chat" | "reasoning" | "embedding" | "image_gen" | "audio" | "moderation" | "unknown"
    pub kind:      String,
    pub vision:    bool,
    pub tools:     bool,
    pub streaming: bool,
    /// Approximate context window in thousands of tokens, if known.
    pub context_k: Option<u32>,
    /// Human-readable note shown below the model name (deprecation warning, quirk, etc.)
    pub note:      Option<String>,
}

impl ScannedModel {
    fn chat(id: &str, vision: bool, tools: bool, streaming: bool, context_k: Option<u32>, note: Option<&str>) -> Self {
        Self { id: id.to_string(), kind: "chat".into(), vision, tools, streaming, context_k, note: note.map(str::to_string) }
    }
    fn reasoning(id: &str, vision: bool, streaming: bool, context_k: Option<u32>, note: Option<&str>) -> Self {
        Self { id: id.to_string(), kind: "reasoning".into(), vision, tools: true, streaming, context_k, note: note.map(str::to_string) }
    }
    fn embedding(id: &str) -> Self {
        Self { id: id.to_string(), kind: "embedding".into(), vision: false, tools: false, streaming: false, context_k: None, note: Some("Vector embeddings — not a chat model".into()) }
    }
    fn image_gen(id: &str) -> Self {
        Self { id: id.to_string(), kind: "image_gen".into(), vision: false, tools: false, streaming: false, context_k: None, note: Some("Image generation — not a chat model".into()) }
    }
    fn audio(id: &str, note: &str) -> Self {
        Self { id: id.to_string(), kind: "audio".into(), vision: false, tools: false, streaming: false, context_k: None, note: Some(note.into()) }
    }
    fn moderation(id: &str) -> Self {
        Self { id: id.to_string(), kind: "moderation".into(), vision: false, tools: false, streaming: false, context_k: None, note: Some("Content moderation API — not a chat model".into()) }
    }
    fn unknown(id: &str) -> Self {
        Self { id: id.to_string(), kind: "unknown".into(), vision: false, tools: false, streaming: true, context_k: None, note: None }
    }
}

/// Infer the capabilities of a model from its ID and the provider endpoint.
/// This is pattern-based — providers don't return capability metadata in /v1/models.
fn infer_capabilities(endpoint_url: &str, model_id: &str) -> ScannedModel {
    let id = model_id.to_lowercase();

    // ── OpenAI ──────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.openai.com") {
        if id.starts_with("text-embedding") || id.contains("-embedding-") {
            return ScannedModel::embedding(model_id);
        }
        if id.starts_with("dall-e") || id.starts_with("gpt-image") {
            return ScannedModel::image_gen(model_id);
        }
        if id.starts_with("whisper") {
            return ScannedModel::audio(model_id, "Speech-to-text transcription only");
        }
        if id.starts_with("tts-") {
            return ScannedModel::audio(model_id, "Text-to-speech synthesis only");
        }
        if id.starts_with("text-moderation") || id.starts_with("omni-moderation") {
            return ScannedModel::moderation(model_id);
        }
        if id.starts_with("o1") || id.starts_with("o3") || id.starts_with("o4") {
            let ctx = if id.contains("mini") { Some(128) } else { Some(200) };
            let note = if id.starts_with("o1") {
                Some("Extended reasoning — older o1 versions don't support streaming or system prompts")
            } else { None };
            return ScannedModel::reasoning(model_id, true, !id.starts_with("o1"), ctx, note);
        }
        if id.starts_with("gpt-4o") || id.starts_with("chatgpt-4o") {
            return ScannedModel::chat(model_id, true, true, true, Some(128), None);
        }
        if id.starts_with("gpt-4") {
            let vision = id.contains("vision") || id.contains("turbo") || id.contains("0125") || id.contains("0409");
            return ScannedModel::chat(model_id, vision, true, true, Some(128), None);
        }
        if id.starts_with("gpt-3.5") {
            return ScannedModel::chat(model_id, false, true, true, Some(16), None);
        }
        if id == "davinci-002" || id == "babbage-002" || id.starts_with("text-davinci") || id.starts_with("text-babbage") || id.starts_with("text-curie") || id.starts_with("text-ada") {
            return ScannedModel::chat(model_id, false, false, false, Some(4), Some("Legacy completion model — limited capability; consider GPT-3.5 or newer"));
        }
        if id.contains("realtime") {
            return ScannedModel::chat(model_id, false, true, true, Some(128), Some("Realtime API — requires WebSocket, not standard /v1/chat/completions"));
        }
        // gpt-audio-* family (audio I/O, not chat completions)
        if id.starts_with("gpt-audio") || id.contains("-audio-") {
            return ScannedModel::audio(model_id, "Audio input/output model — voice conversations via Realtime API");
        }
        // Generic gpt-N / gpt-N.N catch-all — covers gpt-5.x, gpt-6, etc.
        // Pattern: "gpt-" followed by a digit
        let gpt_rest = id.strip_prefix("gpt-").unwrap_or("");
        if gpt_rest.chars().next().map_or(false, |c| c.is_ascii_digit()) {
            // Codex variants are still chat-capable
            // Gen 5+ assumed to have vision and tools by default (OpenAI's consistent direction)
            let gen: u32 = gpt_rest.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            return ScannedModel::chat(model_id, gen >= 4, true, true, None, None);
        }
        return ScannedModel::unknown(model_id);
    }

    // ── Anthropic ────────────────────────────────────────────────────────────
    if endpoint_url.contains("anthropic.com") {
        if id.starts_with("claude-3-5") {
            return ScannedModel::chat(model_id, true, true, true, Some(200), None);
        }
        if id.starts_with("claude-3") {
            let vision = !id.contains("haiku") || id.contains("claude-3-haiku");
            return ScannedModel::chat(model_id, vision, true, true, Some(200), None);
        }
        if id.starts_with("claude-2") {
            return ScannedModel::chat(model_id, false, true, true, Some(100), Some("Previous generation — consider Claude 3 or newer"));
        }
        if id.starts_with("claude-instant") {
            return ScannedModel::chat(model_id, false, false, true, Some(100), Some("Legacy — deprecated by Anthropic; use Haiku instead"));
        }
        return ScannedModel::chat(model_id, false, true, true, None, None);
    }

    // ── Google Gemini ────────────────────────────────────────────────────────
    if endpoint_url.contains("generativelanguage.googleapis.com") {
        if id.contains("embedding") || id.contains("embed") {
            return ScannedModel::embedding(model_id);
        }
        if id.starts_with("gemini-2") || id.starts_with("gemini-1.5") {
            return ScannedModel::chat(model_id, true, true, true, Some(1000), None);
        }
        return ScannedModel::chat(model_id, true, true, true, Some(32), None);
    }

    // ── Groq ─────────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.groq.com") {
        if id.starts_with("whisper") {
            return ScannedModel::audio(model_id, "Speech-to-text transcription via Whisper");
        }
        return ScannedModel::chat(model_id, false, true, true, None, None);
    }

    // ── Mistral ───────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.mistral.ai") {
        if id.contains("embed") {
            return ScannedModel::embedding(model_id);
        }
        let vision = id.contains("pixtral") || id.contains("vision");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── xAI (Grok) ────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.x.ai") {
        let vision = id.contains("vision") || id.contains("grok-2v") || id.contains("grok-vision");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── DeepSeek ──────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.deepseek.com") {
        if id.contains("reasoner") || id.contains("r1") {
            return ScannedModel::reasoning(model_id, false, true, Some(64), Some("Extended reasoning — may produce long thinking chains before final answer"));
        }
        return ScannedModel::chat(model_id, false, true, true, Some(64), None);
    }

    // ── Together AI ───────────────────────────────────────────────────────────
    if endpoint_url.contains("api.together.xyz") {
        if id.contains("embed") || id.contains("embedding") {
            return ScannedModel::embedding(model_id);
        }
        let vision = id.contains("vision") || id.contains("llava") || id.contains("qwen2-vl");
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── Perplexity ────────────────────────────────────────────────────────────
    if endpoint_url.contains("api.perplexity.ai") {
        return ScannedModel::chat(model_id, false, false, true, None, Some("Perplexity search-augmented model — includes live web context"));
    }

    // ── OpenRouter ────────────────────────────────────────────────────────────
    // OpenRouter hosts many providers — best-effort inference only
    if endpoint_url.contains("openrouter.ai") {
        if id.contains("embed") { return ScannedModel::embedding(model_id); }
        if id.contains("whisper") { return ScannedModel::audio(model_id, "Speech-to-text"); }
        let vision = id.contains("vision") || id.contains("llava") || id.contains("claude-3") || id.contains("gpt-4o") || id.contains("gemini");
        let reasoning = id.contains("o1") || id.contains("o3") || id.contains("r1") || id.contains("reasoner") || id.contains("thinking");
        if reasoning {
            return ScannedModel::reasoning(model_id, vision, true, None, None);
        }
        return ScannedModel::chat(model_id, vision, true, true, None, None);
    }

    // ── Generic fallback ─────────────────────────────────────────────────────
    if id.contains("embed") { return ScannedModel::embedding(model_id); }
    if id.contains("whisper") { return ScannedModel::audio(model_id, "Audio transcription"); }
    ScannedModel::chat(model_id, false, false, true, None, None)
}

/// Query a provider's /v1/models endpoint and return available models with inferred capabilities.
/// Used by the "Scan Available Models" button in the Add Model modal.
/// The raw api_key is passed in from the form — it is never stored here.
#[tauri::command]
pub async fn fetch_available_models(
    endpoint_url: String,
    api_key: String,
) -> Result<Vec<ScannedModel>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let base = endpoint_url.trim_end_matches('/');
    let models_url = if base.contains("/v1") {
        format!("{}/models", base)
    } else {
        format!("{}/v1/models", base)
    };

    let is_anthropic = endpoint_url.contains("anthropic.com");
    let is_azure     = endpoint_url.contains("openai.azure.com");
    let mut req = client.get(&models_url);
    if is_anthropic {
        req = req
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01");
    } else if is_azure {
        req = req.header("api-key", &api_key);
    } else {
        req = req.bearer_auth(&api_key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({}): {}", status, body));
    }

    #[derive(serde::Deserialize)]
    struct ModelsResp { data: Vec<ModelEntry> }
    #[derive(serde::Deserialize)]
    struct ModelEntry { id: String }

    let body: ModelsResp = resp.json().await
        .map_err(|e| format!("Could not parse response: {e}"))?;

    let mut models: Vec<ScannedModel> = body.data
        .into_iter()
        .map(|m| infer_capabilities(&endpoint_url, &m.id))
        .collect();

    // Sort: chat/reasoning first (alphabetically), then others alphabetically by kind then id
    models.sort_by(|a, b| {
        let rank = |k: &str| match k { "chat" => 0, "reasoning" => 1, _ => 2 };
        rank(&a.kind).cmp(&rank(&b.kind)).then(a.id.cmp(&b.id))
    });

    Ok(models)
}

// ── Per-model probe ───────────────────────────────────────────────────────

/// Result of probing one model with a real minimal API call.
#[derive(serde::Serialize, Clone)]
pub struct ProbeResult {
    pub id:        String,
    /// Model responded 200 to a chat completions request.
    pub reachable: bool,
    /// Confirmed chat-capable (got a 200 or a 429 rate-limit, meaning it exists and accepts chat).
    pub is_chat:   bool,
    /// Short human-readable reason if unreachable.
    pub error:     Option<String>,
}

fn extract_api_error(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(msg) = v.pointer("/error/message").and_then(|m| m.as_str()) {
            let s = msg.to_string();
            return if s.len() > 180 { s[..180].to_string() } else { s };
        }
    }
    let s = body.trim().to_string();
    if s.len() > 180 { s[..180].to_string() } else { s }
}

/// Build the chat-completions URL from the base endpoint.
fn chat_completions_url(endpoint_url: &str) -> String {
    let base = endpoint_url.trim_end_matches('/');
    if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else if base.contains("/v1/") {
        // strip any sub-path after /v1/ and replace with chat/completions
        let prefix = &base[..base.find("/v1/").unwrap_or(base.len()) + 3];
        format!("{prefix}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

async fn probe_one(
    client: std::sync::Arc<reqwest::Client>,
    endpoint_url: std::sync::Arc<String>,
    api_key: std::sync::Arc<String>,
    model_id: String,
) -> ProbeResult {
    let is_anthropic = endpoint_url.contains("anthropic.com");
    let is_azure     = endpoint_url.contains("openai.azure.com");

    let url = if is_anthropic {
        let base = endpoint_url.trim_end_matches('/');
        if base.ends_with("/v1") { format!("{base}/messages") } else { format!("{base}/v1/messages") }
    } else {
        chat_completions_url(&endpoint_url)
    };

    let body = serde_json::json!({
        "model": model_id,
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 1
    });

    let mut req = client.post(&url).json(&body);
    if is_anthropic {
        req = req.header("x-api-key", api_key.as_str())
                 .header("anthropic-version", "2023-06-01");
    } else if is_azure {
        req = req.header("api-key", api_key.as_str());
    } else {
        req = req.bearer_auth(api_key.as_str());
    }

    let resp = match req.send().await {
        Ok(r)  => r,
        Err(e) => return ProbeResult { id: model_id, reachable: false, is_chat: false, error: Some(format!("Network: {e}")) },
    };

    let status = resp.status().as_u16();
    let body_text = resp.text().await.unwrap_or_default();

    match status {
        200 => ProbeResult { id: model_id, reachable: true, is_chat: true, error: None },
        // Rate-limited: exists and accepted our request type — count as reachable
        429 => ProbeResult { id: model_id, reachable: true, is_chat: true, error: Some("Rate limited — model exists".into()) },
        400 => {
            // 400 can mean "this model doesn't do chat" OR just a bad-request for another reason
            let lower = body_text.to_lowercase();
            let wrong_type = lower.contains("not a chat model")
                || lower.contains("does not support chat")
                || lower.contains("embedding model")
                || lower.contains("cannot be used with")
                || lower.contains("is not supported");
            if wrong_type {
                ProbeResult { id: model_id, reachable: true, is_chat: false, error: Some(extract_api_error(&body_text)) }
            } else {
                // Ambiguous — treat as reachable, possibly chat
                ProbeResult { id: model_id, reachable: true, is_chat: true, error: Some(extract_api_error(&body_text)) }
            }
        }
        401 | 403 => ProbeResult {
            id: model_id, reachable: false, is_chat: false,
            error: Some("API key not authorized for this model".into())
        },
        404 => ProbeResult {
            id: model_id, reachable: false, is_chat: false,
            error: Some("Model not found — may have been removed or renamed".into())
        },
        _ => ProbeResult {
            id: model_id, reachable: false, is_chat: false,
            error: Some(format!("HTTP {status}: {}", extract_api_error(&body_text)))
        },
    }
}

/// Probe each model in `model_ids` with a real minimal API call.
/// Up to 8 requests run concurrently; each has an 8-second timeout.
/// Returns one ProbeResult per model in arbitrary order.
#[tauri::command]
pub async fn probe_models(
    endpoint_url: String,
    api_key:      String,
    model_ids:    Vec<String>,
) -> Result<Vec<ProbeResult>, String> {
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    let client = Arc::new(
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .map_err(|e| e.to_string())?
    );
    let sem          = Arc::new(Semaphore::new(8));
    let endpoint_url = Arc::new(endpoint_url);
    let api_key      = Arc::new(api_key);

    let mut handles = Vec::with_capacity(model_ids.len());
    for id in model_ids {
        let client       = client.clone();
        let sem          = sem.clone();
        let endpoint_url = endpoint_url.clone();
        let api_key      = api_key.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await
                .map_err(|e| format!("Semaphore closed: {e}"));
            probe_one(client, endpoint_url, api_key, id).await
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(r) = h.await { results.push(r); }
    }
    Ok(results)
}

/// Test a model connection. Phase 1C scope:
/// - Validates URL is well-formed
/// - Validates all required fields are present
/// - Performs a backend-only HTTP HEAD to the base endpoint URL
/// Does NOT call any AI provider API endpoint (adapter layer is Phase 1D).
#[tauri::command]
pub async fn test_model_connection(
    id: String,
    state: State<'_, AppState>,
) -> Result<ConnectionTestResult, String> {
    let row = sqlx::query!(
        "SELECT endpoint_url, provider_type, cert_fingerprint, source_class FROM models WHERE id = ?",
        id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Model not found: {id}"))?;

    // Config validation
    if let Err(e) = validate_url(&row.endpoint_url) {
        // Special case: test_adapter doesn't require a valid URL
        if row.provider_type != "test_adapter" {
            return Ok(ConnectionTestResult {
                model_id: id,
                valid_config: false,
                reachable: None,
                status_code: None,
                error: Some(e),
            });
        }
    }

    // Special case for test_adapter
    if row.provider_type == "test_adapter" {
        return Ok(ConnectionTestResult {
            model_id: id,
            valid_config: true,
            reachable: Some(true),
            status_code: Some(200),
            error: None,
        });
    }

    let mut client_builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5));
        
    let extracted_fingerprint = std::sync::Arc::new(std::sync::Mutex::new(None));

    if row.provider_type == "bridge" && row.endpoint_url.starts_with("https://") {
        if let Some(pinned) = &row.cert_fingerprint {
            let config = rustls::ClientConfig::builder()
                .dangerous()
                .with_custom_certificate_verifier(std::sync::Arc::new(crate::tls::PinnedCertVerifier {
                    expected_fingerprint: pinned.clone(),
                }))
                .with_no_client_auth();
            client_builder = client_builder.use_preconfigured_tls(config);
        } else {
            let config = rustls::ClientConfig::builder()
                .dangerous()
                .with_custom_certificate_verifier(std::sync::Arc::new(crate::tls::ExtractCertVerifier {
                    fingerprint: extracted_fingerprint.clone(),
                }))
                .with_no_client_auth();
            client_builder = client_builder.use_preconfigured_tls(config);
        }
    }
    
    let client = client_builder.build()
        .map_err(|e| format!("HTTP client build failed: {e}"))?;

    // Special case for Bridge node
    if row.provider_type == "bridge" {
        // 1. Call /health without token
        let health_url = if row.endpoint_url.ends_with("/v1/chat/completions") {
            row.endpoint_url.replace("/v1/chat/completions", "/health")
        } else {
            let mut base = row.endpoint_url.clone();
            if base.ends_with('/') {
                base.pop();
            }
            format!("{base}/health")
        };
        
        let health_res = client.get(&health_url).send().await;
        if health_res.is_err() {
             return Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(false),
                status_code: None,
                error: Some(format!("Bridge unreachable at {health_url}")),
            });
        }

        // 2. Call protected endpoint with token
        let api_key = crate::key_store::retrieve_key(&id).await
            .unwrap_or_default();
            
        let chat_url = if row.endpoint_url.ends_with("/v1/chat/completions") {
            row.endpoint_url.clone()
        } else {
            let mut base = row.endpoint_url.clone();
            if base.ends_with('/') {
                base.pop();
            }
            format!("{base}/v1/chat/completions")
        };

        match client.post(&chat_url).bearer_auth(&api_key).json(&serde_json::json!({})).send().await {
            Ok(resp) => {
                let status = resp.status();
                if status == reqwest::StatusCode::UNAUTHORIZED {
                    return Ok(ConnectionTestResult {
                        model_id: id,
                        valid_config: true,
                        reachable: Some(true),
                        status_code: Some(status.as_u16()),
                        error: Some("Invalid Bridge API Key".to_string()),
                    });
                }
                
                let fp_opt = extracted_fingerprint.lock().unwrap_or_else(|e| e.into_inner()).clone();
                if let Some(fp) = fp_opt {
                    let _ = sqlx::query!("UPDATE models SET cert_fingerprint = ? WHERE id = ?", fp, id)
                        .execute(&*state.pool).await;
                }
                
                return Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(true),
                    status_code: Some(status.as_u16()),
                    error: None,
                });
            }
            Err(e) => {
                let error_msg = if e.is_builder() || e.is_request() {
                    format!("Bridge protected endpoint unreachable: {e}")
                } else {
                    format!("Bridge TLS error (Fingerprint mismatch?): {e}")
                };
                return Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(false),
                    status_code: None,
                    error: Some(error_msg),
                });
            }
        }
    }

    // For online API models: verify the stored key by calling /models with auth.
    // For local models (ollama, lm_studio, etc.): plain HEAD check is sufficient.
    let is_online_api = matches!(
        row.source_class.as_str(),
        "online_api"
    );

    if is_online_api {
        let api_key = crate::key_store::retrieve_key(&id).await.ok();

        // Build the models URL: preserve any sub-path (e.g. /v1beta/openai → /v1beta/openai/models)
        let base = row.endpoint_url.trim_end_matches('/');
        let models_url = if base.contains("/v1") {
            format!("{}/models", base)
        } else {
            format!("{}/v1/models", base)
        };

        // Per-provider auth — each cloud API uses a different scheme
        let url = &row.endpoint_url;
        let is_anthropic = url.contains("anthropic.com");
        let is_azure     = url.contains("openai.azure.com") || row.provider_type == "azure_openai";

        let mut req = client.get(&models_url);
        if let Some(ref key) = api_key {
            if !key.is_empty() {
                if is_anthropic {
                    req = req
                        .header("x-api-key", key.as_str())
                        .header("anthropic-version", "2023-06-01");
                } else if is_azure {
                    req = req.header("api-key", key.as_str());
                } else {
                    req = req.bearer_auth(key);
                }
            }
        }

        return match req.send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let (reachable, error) = if status == 401 {
                    (true, Some(if api_key.as_deref().unwrap_or("").is_empty() {
                        "No API key stored — enter your key in Edit".to_string()
                    } else {
                        "API key rejected (401) — re-enter the key in Edit".to_string()
                    }))
                } else {
                    (true, None)
                };
                Ok(ConnectionTestResult {
                    model_id: id,
                    valid_config: true,
                    reachable: Some(reachable),
                    status_code: Some(status),
                    error,
                })
            }
            Err(e) => Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(false),
                status_code: None,
                error: Some(format!("Endpoint unreachable: {e}")),
            }),
        };
    }

    // Local model: plain HEAD to base URL
    match client.head(&row.endpoint_url).send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            Ok(ConnectionTestResult {
                model_id: id,
                valid_config: true,
                reachable: Some(true),
                status_code: Some(status),
                error: None,
            })
        }
        Err(e) => Ok(ConnectionTestResult {
            model_id: id,
            valid_config: true,
            reachable: Some(false),
            status_code: None,
            error: Some(format!("Endpoint unreachable: {e}")),
        }),
    }
}

// ── Validation helpers ───────────────────────────────────────────────────────

fn validate_provider_type(pt: &str) -> Result<(), String> {
    const VALID: &[&str] = &[
        "openai",
        "azure_openai",
        "deepseek",
        "openrouter",
        "groq",
        "together",
        "mistral",
        "perplexity",
        "xai",
        "ollama",
        "lm_studio",
        "vllm",
        "llama_cpp",
        "anthropic",
        "google",
        "bridge",
        "test_adapter",
        "custom_openai",
        "local_diffusion",
    ];
    if VALID.contains(&pt) {
        Ok(())
    } else {
        Err(format!("Invalid provider_type: '{pt}'. Must be one of: {}", VALID.join(", ")))
    }
}

// ── HuggingFace token commands ────────────────────────────────────────────────

const HF_TOKEN_ID: &str = "__hf_token__";

/// Save a HuggingFace access token (needed for gated models).
/// The raw token is stored encrypted in key_store and never returned to the frontend.
#[tauri::command]
pub async fn store_hf_token(token: String, _state: State<'_, AppState>) -> Result<(), String> {
    key_store::store_key(HF_TOKEN_ID, &token).await
}

/// Return the last-4-chars hint of the stored HF token, or an empty string if none is saved.
#[tauri::command]
pub async fn get_hf_token_hint(_state: State<'_, AppState>) -> Result<String, String> {
    let key = key_store::retrieve_key(HF_TOKEN_ID).await?;
    if key.is_empty() {
        Ok(String::new())
    } else {
        Ok(key_store::key_hint(&key))
    }
}

/// Delete the stored HF token.
#[tauri::command]
pub async fn clear_hf_token(_state: State<'_, AppState>) -> Result<(), String> {
    key_store::delete_key(HF_TOKEN_ID).await
}

fn validate_url(url: &str) -> Result<(), String> {
    if url.is_empty() {
        return Err("Endpoint URL is required".to_string());
    }
    // Handle the test_adapter special internal values
    if url == "test://normal" || url == "test://delay" || url == "test://error" || url == "test" {
        return Ok(());
    }
    let parsed = url::Url::parse(url).map_err(|_| format!("Invalid URL: '{url}'"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("URL must use http or https scheme, got: '{}'", parsed.scheme()));
    }
    Ok(())
}
