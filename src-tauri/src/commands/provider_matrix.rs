// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! provider_matrix.rs — Provider Matrix & Model Health Verification
//! ==================================================================
//! Drives the per-studio model picker. Surfaces models with verified
//! health from cheap-to-expensive probes. Stores results in
//! more_ai.db.provider_model_health, keyed by SHA-256 of the API key
//! so cache survives key re-entry but doesn't leak the key itself.
//!
//! See PLAN_PROVIDER_MATRIX.md for the full architecture.

use crate::adapters::{key_fingerprint, AdapterError, HealthStatus, ModelInfo, ProviderAdapter};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use tauri::State;

// ── Provider registry ──────────────────────────────────────────────────────
// Maps provider id → adapter instance. Initialized lazily on first access.
// Stage 1: only OpenAI is wired up. Stage 2 agents add their own adapters.

type AdapterMap = HashMap<&'static str, Box<dyn ProviderAdapter>>;
static PROVIDERS: OnceLock<AdapterMap> = OnceLock::new();

fn registry() -> &'static AdapterMap {
    PROVIDERS.get_or_init(|| {
        let mut map: AdapterMap = HashMap::new();
        // OpenAIAdapter implements ModelAdapter (streaming), not ProviderAdapter (health probe).
        // Lane A — 3D Studio
        map.insert(
            "replicate",
            Box::new(crate::adapters::replicate::ReplicateAdapter),
        );
        map.insert(
            "stability",
            Box::new(crate::adapters::stability::StabilityAdapter),
        );
        map.insert("meshy", Box::new(crate::adapters::meshy::MeshyAdapter));
        map.insert("tripo", Box::new(crate::adapters::tripo::TripoAdapter));
        // Lane B — Game Studio
        map.insert(
            "leonardo",
            Box::new(crate::adapters::leonardo::LeonardoAdapter),
        );
        map.insert(
            "scenario",
            Box::new(crate::adapters::scenario::ScenarioAdapter),
        );
        map.insert(
            "recraft",
            Box::new(crate::adapters::recraft::RecraftAdapter),
        );
        map.insert(
            "ideogram",
            Box::new(crate::adapters::ideogram::IdeogramAdapter),
        );
        // Lane C — Avatar Studio
        map.insert("d_id", Box::new(crate::adapters::d_id::DIdAdapter));
        map.insert("heygen", Box::new(crate::adapters::heygen::HeyGenAdapter));
        map.insert(
            "synthesia",
            Box::new(crate::adapters::synthesia::SynthesiaAdapter),
        );
        map.insert("akool", Box::new(crate::adapters::akool::AkoolAdapter));
        // Lane D — Music / Voice
        map.insert(
            "elevenlabs",
            Box::new(crate::adapters::elevenlabs::ElevenLabsAdapter),
        );
        map.insert("playht", Box::new(crate::adapters::playht::PlayHTAdapter));
        map.insert(
            "openai_tts",
            Box::new(crate::adapters::openai_tts::OpenAITtsAdapter),
        );
        map.insert(
            "stability_audio",
            Box::new(crate::adapters::stability_audio::StabilityAudioAdapter),
        );
        map
    })
}

/// `key_storage_id` mapping (Lane D): providers that share an existing key with
/// another adapter (so the user only enters it once) declare it here. Otherwise
/// the default is `<provider_id>_global` — handled directly in `refresh_health`
/// and `test_provider_connection` for backward compatibility with Stage 1.
fn key_storage_id_for(provider_id: &str) -> String {
    match provider_id {
        "openai_tts" => "openai_global".to_string(),
        "stability_audio" => "stability_global".to_string(),
        other => format!("{other}_global"),
    }
}

pub fn get_adapter(provider_id: &str) -> Result<&'static dyn ProviderAdapter, String> {
    registry()
        .get(provider_id)
        .map(|b| b.as_ref())
        .ok_or_else(|| format!("Unknown provider: {provider_id}"))
}

// ── Public types ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PricingInfo {
    pub input: Option<String>,
    pub output: Option<String>,
    pub unit: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MatrixRow {
    pub model_id: String,
    pub display_name: String,
    pub provider: String,
    pub backend: String, // 'local' | 'hosted'
    pub capability: String,
    pub status: String,
    pub last_verified_at: Option<String>,
    pub pricing: Option<PricingInfo>,
    pub quality_strengths: Option<String>,
    pub setup_required: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct VerificationReport {
    pub provider: String,
    pub key_valid: bool,
    pub models_total: u32,
    pub models_verified: u32,
    pub models_denied: u32,
    pub models_tier_required: u32,
    pub models_deprecated: u32,
    pub models_errored: u32,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WizardStep {
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub field_label: Option<String>,
    #[serde(default)]
    pub field_placeholder: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub deep: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WizardConfig {
    pub id: String,
    pub display_name: String,
    pub homepage: String,
    pub pricing_page: String,
    pub pricing_verified_at: String,
    pub auth_type: String,
    pub free_tier: String,
    pub capabilities: Vec<String>,
    pub quality_strengths: String,
    pub setup_steps: Vec<WizardStep>,
    #[serde(default)]
    pub models: Vec<ModelConfigEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelConfigEntry {
    pub id: String,
    pub display_name: String,
    pub capability: String,
    #[serde(default)]
    pub quality_strengths: Option<String>,
    #[serde(default)]
    pub pricing: Option<serde_json::Value>,
}

// ── Tauri commands ─────────────────────────────────────────────────────────

/// Returns matrix rows for a studio: one row per (model, backend) pair the
/// studio surfaces, with health/pricing/quality info pre-resolved.
#[tauri::command]
pub async fn list_provider_matrix(
    studio_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<MatrixRow>, String> {
    let pool = &*state.pool;

    let capabilities: Vec<String> = sqlx::query_scalar(
        "SELECT capability FROM studio_capabilities WHERE studio_id = ? ORDER BY sort_order",
    )
    .bind(&studio_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading studio capabilities: {e}"))?;

    if capabilities.is_empty() {
        return Ok(Vec::new());
    }

    let mut rows: Vec<MatrixRow> = Vec::new();

    for cap in &capabilities {
        let health_rows = sqlx::query_as::<_, HealthRow>(
            "SELECT provider, model_id, status, last_verified_at, pricing_input, pricing_output, pricing_unit
             FROM provider_model_health WHERE capability = ?",
        )
        .bind(cap)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error reading provider_model_health: {e}"))?;

        for hr in health_rows {
            let pricing = match (
                hr.pricing_input.clone(),
                hr.pricing_output.clone(),
                hr.pricing_unit.clone(),
            ) {
                (None, None, None) => None,
                (input, output, Some(unit)) => Some(PricingInfo {
                    input,
                    output,
                    unit,
                }),
                _ => None,
            };

            rows.push(MatrixRow {
                model_id: hr.model_id.clone(),
                display_name: hr.model_id.clone(),
                provider: hr.provider.clone(),
                backend: "hosted".to_string(),
                capability: cap.clone(),
                status: hr.status,
                last_verified_at: Some(hr.last_verified_at),
                pricing,
                quality_strengths: None,
                setup_required: false,
            });
        }
    }

    Ok(rows)
}

#[derive(sqlx::FromRow)]
struct HealthRow {
    provider: String,
    model_id: String,
    status: String,
    last_verified_at: String,
    pricing_input: Option<String>,
    pricing_output: Option<String>,
    pricing_unit: Option<String>,
}

/// Run the verification ladder: auth → list models → optional liveness ping.
/// Persists results to provider_model_health. Never logs the raw key.
#[tauri::command]
pub async fn verify_provider_key(
    provider: String,
    api_key: String,
    deep: bool,
    state: State<'_, AppState>,
) -> Result<VerificationReport, String> {
    let pool = &*state.pool;
    let adapter = get_adapter(&provider)?;
    let fingerprint = key_fingerprint(&api_key);

    // Step 1 — auth probe
    if let Err(e) = adapter.auth_probe(&api_key).await {
        return Ok(VerificationReport {
            provider: provider.clone(),
            key_valid: false,
            models_total: 0,
            models_verified: 0,
            models_denied: 0,
            models_tier_required: 0,
            models_deprecated: 0,
            models_errored: 0,
            error_message: Some(e.to_string()),
        });
    }

    // Step 2 — list models with metadata
    let models: Vec<ModelInfo> = adapter
        .list_models(&api_key)
        .await
        .map_err(|e| e.to_string())?;

    let total = models.len() as u32;
    let now = chrono::Utc::now().to_rfc3339();

    // Step 3 — optional liveness ping per model (concurrency 8)
    let mut verified = 0u32;
    let mut denied = 0u32;
    let mut tier = 0u32;
    let mut deprecated_count = 0u32;
    let mut errored = 0u32;

    if deep {
        use futures::stream::{self, StreamExt};
        let results: Vec<(ModelInfo, Result<HealthStatus, AdapterError>)> =
            stream::iter(models.iter().cloned())
                .map(|m| {
                    let key = api_key.clone();
                    let adapter_ref = adapter;
                    async move {
                        let r = adapter_ref.liveness_ping(&key, &m.id).await;
                        (m, r)
                    }
                })
                .buffer_unordered(8)
                .collect()
                .await;

        for (m, r) in results {
            let status_str = match (m.deprecated, &r) {
                (true, _) => "deprecated".to_string(),
                (_, Ok(HealthStatus::Verified)) => "verified".to_string(),
                (_, Ok(HealthStatus::AccessDenied)) => "access_denied".to_string(),
                (_, Ok(HealthStatus::TierRequired { .. })) => "tier_required".to_string(),
                (_, Ok(HealthStatus::RegionBlocked)) => "region_blocked".to_string(),
                (_, Ok(HealthStatus::Deprecated)) => "deprecated".to_string(),
                (_, Ok(HealthStatus::Errored { .. })) => "errored".to_string(),
                (_, Ok(HealthStatus::Unknown)) => "unknown".to_string(),
                (_, Err(_)) => "errored".to_string(),
            };

            let err_msg: Option<String> = match &r {
                Ok(HealthStatus::TierRequired { message }) => Some(message.clone()),
                Ok(HealthStatus::Errored { message }) => Some(message.clone()),
                Err(e) => Some(e.to_string()),
                _ => None,
            };

            match status_str.as_str() {
                "verified" => verified += 1,
                "access_denied" => denied += 1,
                "tier_required" => tier += 1,
                "deprecated" => deprecated_count += 1,
                _ => errored += 1,
            }

            let _ = sqlx::query(
                "INSERT INTO provider_model_health
                   (provider, key_fingerprint, model_id, capability, status, error_message,
                    context_window, last_verified_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(provider, key_fingerprint, model_id, capability) DO UPDATE SET
                   status = excluded.status,
                   error_message = excluded.error_message,
                   context_window = excluded.context_window,
                   last_verified_at = excluded.last_verified_at",
            )
            .bind(&provider)
            .bind(&fingerprint)
            .bind(&m.id)
            .bind(&m.capability)
            .bind(&status_str)
            .bind(&err_msg)
            .bind(m.context_window.map(|n| n as i64))
            .bind(&now)
            .execute(pool)
            .await;
        }
    } else {
        // Shallow scan: mark all listed models as 'untested'
        for m in &models {
            let _ = sqlx::query(
                "INSERT INTO provider_model_health
                   (provider, key_fingerprint, model_id, capability, status, last_verified_at)
                 VALUES (?, ?, ?, ?, 'untested', ?)
                 ON CONFLICT(provider, key_fingerprint, model_id, capability) DO UPDATE SET
                   last_verified_at = excluded.last_verified_at",
            )
            .bind(&provider)
            .bind(&fingerprint)
            .bind(&m.id)
            .bind(&m.capability)
            .bind(&now)
            .execute(pool)
            .await;
        }
    }

    Ok(VerificationReport {
        provider,
        key_valid: true,
        models_total: total,
        models_verified: verified,
        models_denied: denied,
        models_tier_required: tier,
        models_deprecated: deprecated_count,
        models_errored: errored,
        error_message: None,
    })
}

/// Returns the wizard config (setup steps + model list + pricing) for a provider.
/// Reads from src-tauri/src/provider_configs/{provider}.json compiled at build time.
#[tauri::command]
pub async fn get_setup_wizard(provider: String) -> Result<WizardConfig, String> {
    let json = match provider.as_str() {
        "openai" => include_str!("../provider_configs/openai.json"),
        // Lane A — 3D Studio
        "replicate" => include_str!("../provider_configs/replicate.json"),
        "stability" => include_str!("../provider_configs/stability.json"),
        "meshy" => include_str!("../provider_configs/meshy.json"),
        "tripo" => include_str!("../provider_configs/tripo.json"),
        // Lane B — Game Studio
        "leonardo" => include_str!("../provider_configs/leonardo.json"),
        "scenario" => include_str!("../provider_configs/scenario.json"),
        "recraft" => include_str!("../provider_configs/recraft.json"),
        "ideogram" => include_str!("../provider_configs/ideogram.json"),
        // Lane C — Avatar Studio
        "d_id" => include_str!("../provider_configs/d_id.json"),
        "heygen" => include_str!("../provider_configs/heygen.json"),
        "synthesia" => include_str!("../provider_configs/synthesia.json"),
        "akool" => include_str!("../provider_configs/akool.json"),
        // Lane D — Music / Voice
        "elevenlabs" => include_str!("../provider_configs/elevenlabs.json"),
        "playht" => include_str!("../provider_configs/playht.json"),
        "openai_tts" => include_str!("../provider_configs/openai_tts.json"),
        "stability_audio" => include_str!("../provider_configs/stability_audio.json"),
        _ => return Err(format!("No wizard config for provider: {provider}")),
    };
    serde_json::from_str(json).map_err(|e| format!("Wizard config parse failed: {e}"))
}

/// Re-run the verification ladder for a provider that already has a stored key.
#[tauri::command]
pub async fn refresh_health(
    provider: String,
    state: State<'_, AppState>,
) -> Result<VerificationReport, String> {
    // Look up the stored key — `key_storage_id_for` lets shared providers
    // (openai_tts → openai_global, stability_audio → stability_global) reuse
    // a single key entry across capabilities.
    let model_id = key_storage_id_for(&provider);
    let api_key = crate::key_store::retrieve_key(&model_id).await?;
    if api_key.is_empty() {
        return Err(format!(
            "No API key stored for {provider}. Run setup wizard first."
        ));
    }
    verify_provider_key(provider, api_key, true, state).await
}

/// Cheap reachability check that returns true/false without writing DB rows.
#[tauri::command]
pub async fn test_provider_connection(provider: String) -> Result<bool, String> {
    let model_id = key_storage_id_for(&provider);
    let api_key = crate::key_store::retrieve_key(&model_id).await?;
    if api_key.is_empty() {
        return Ok(false);
    }
    let adapter = get_adapter(&provider)?;
    Ok(adapter.auth_probe(&api_key).await.is_ok())
}
