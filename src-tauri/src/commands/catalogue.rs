// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! catalogue.rs — Dynamic model catalogue commands
//! =================================================
//! Reads and refreshes the `model_catalogue` SQLite table.
//!
//! REFRESH SOURCES
//! ----------------
//! HuggingFace categories (Image / Video / Music Generation):
//!   Queries the public HF Hub API:
//!     GET https://huggingface.co/api/models
//!         ?pipeline_tag=<tag>&sort=downloads&direction=-1&limit=30&full=false
//!   Returns top models by download count. New rows are inserted; existing
//!   pinned rows are never removed. Non-pinned rows from a previous refresh
//!   that no longer appear in the API response are deleted.
//!
//! Ollama categories (Document Creation / Code Creation):
//!   Queries the Ollama registry search endpoint:
//!     GET https://ollama.com/api/search?q=<q>&p=1&per_page=30
//!   This endpoint returns the same JSON the ollama.com website uses.
//!   Pinned seed rows are preserved; new popular models are merged in.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

// ── Public model record returned to the frontend ─────────────────────────────

#[derive(Serialize, Clone)]
pub struct CapabilityEvidence {
    pub status: String,
    pub confidence: String,
    pub source_url: Option<String>,
    pub verified_at: Option<String>,
    pub notes: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct CatalogueModel {
    pub id: String,
    pub category: String,
    pub label: String,
    pub description: String,
    pub size_label: String,
    pub source: String,
    pub hf_repo: Option<String>,
    pub ollama_name: Option<String>,
    pub downloads: i64,
    pub last_refreshed: Option<String>,
    pub pinned: i64,
    pub runtime_target: String,
    pub capability_tags: Vec<String>,
    pub input_modalities: Vec<String>,
    pub output_modalities: Vec<String>,
    pub download_size_bytes: Option<i64>,
    pub installed_size_bytes: Option<i64>,
    pub minimum_ram_mb: Option<i64>,
    pub recommended_ram_mb: Option<i64>,
    pub minimum_vram_mb: Option<i64>,
    pub recommended_vram_mb: Option<i64>,
    pub minimum_disk_gb: Option<i64>,
    pub requires_gpu: bool,
    pub cpu_supported: bool,
    pub best_for: Vec<String>,
    pub quality_tier: String,
    pub source_url: Option<String>,
    pub license_notes: Option<String>,
    pub last_verified_at: Option<String>,
    pub creator: Option<String>,
    pub model_family: Option<String>,
    pub release_date: Option<String>,
    pub registry_summary: Option<String>,
    pub training_notes: Option<String>,
    pub ide_tool_mode: String,
    pub tool_calling_status: String,
    pub tool_calling_notes: Option<String>,
    pub capability_source_url: Option<String>,
    pub capability_verified_at: Option<String>,
    pub capability_matrix: HashMap<String, CapabilityEvidence>,
    pub deprecation_status: String,
    pub recommended_replacement: Option<String>,
    pub refresh_source_url: Option<String>,
    pub manifest_source: String,
}

struct LocalRecommendation {
    label: &'static str,
    model_id: String,
    model_label: String,
    fit: String,
    status: String,
    mode: String,
    hardware: String,
    download_size: Option<i64>,
}

struct OnlineRecommendation {
    label: &'static str,
    display_name: String,
    provider_type: String,
    cost_tier: String,
    configured: bool,
}

#[derive(Serialize, Clone)]
pub struct DugBeeModelRecommendationCard {
    pub id: String,
    pub option_kind: String,
    pub category: String,
    pub title: String,
    pub model_id: Option<String>,
    pub model_label: String,
    pub badge: String,
    pub fit: String,
    pub tool_status: String,
    pub rationale: String,
    pub primary_action: String,
    pub details: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct DugBeeModelRecommendationResponse {
    pub summary: String,
    pub hardware_summary: String,
    pub local_option: Option<DugBeeModelRecommendationCard>,
    pub online_option: Option<DugBeeModelRecommendationCard>,
    pub category_winners: Vec<DugBeeModelRecommendationCard>,
    pub guidance: Vec<String>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct DugBeeModelRecommendationRequest {
    #[serde(default)]
    pub task_types: Vec<String>,
    #[serde(default)]
    pub local_preference: Option<String>,
    #[serde(default)]
    pub online_preference: Option<String>,
    #[serde(default)]
    pub privacy_preference: Option<String>,
    #[serde(default)]
    pub budget_preference: Option<String>,
    #[serde(default)]
    pub tool_use: Option<String>,
    #[serde(default)]
    pub document_use: Option<String>,
    #[serde(default)]
    pub coding_mode: Option<String>,
    #[serde(default)]
    pub modalities: Vec<String>,
    #[serde(default)]
    pub runtime_availability: Option<String>,
    #[serde(default)]
    pub normalized_text: Option<String>,
}

#[derive(Clone, Copy)]
enum DugBeeRecommendationTarget {
    Chat,
    Tools,
    Code,
    Documents,
    Vision,
    Image,
    Audio,
    Video,
}

#[derive(Serialize, Clone)]
pub struct IdeModelRecommendation {
    pub model_id: Option<String>,
    pub label: String,
    pub reason: String,
}

#[derive(Serialize, Clone)]
pub struct IdeModelToolReadiness {
    pub model_id: String,
    pub display_name: String,
    pub model_name: String,
    pub provider_type: String,
    pub source_class: String,
    pub registry_profile_id: Option<String>,
    pub mode_label: String,
    pub ide_tool_mode: String,
    pub tool_calling_status: String,
    pub certification_level: String,
    pub can_start_agent: bool,
    pub can_write: bool,
    pub warning_required: bool,
    pub warning_title: String,
    pub warning_message: String,
    pub evidence_label: String,
    pub evidence_notes: Option<String>,
    pub recommended_local_model: Option<IdeModelRecommendation>,
    pub recommended_online_model: Option<IdeModelRecommendation>,
    pub fallback_action_label: String,
}

#[derive(Serialize, Clone)]
pub struct LocalModelRegistryRefreshRun {
    pub run_id: String,
    pub source_name: String,
    pub source_url: Option<String>,
    pub status: String,
    pub models_seen: i64,
    pub facts_changed: i64,
    pub warnings_json: Option<String>,
    pub started_at: String,
    pub completed_at: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct LocalModelCertificationProbe {
    pub capability_key: String,
    pub result: String,
    pub evidence_label: String,
    pub latency_ms: u64,
}

#[derive(Serialize, Clone)]
pub struct LocalModelCertificationResult {
    pub profile_id: String,
    pub model_id: String,
    pub model_name: String,
    pub route_runtime: String,
    pub runtime_version: Option<String>,
    pub prompt_set_version: String,
    pub probes: Vec<LocalModelCertificationProbe>,
}

#[derive(Serialize, Clone)]
pub struct CatalogueSourceVerificationResult {
    pub model_id: String,
    pub source_url: Option<String>,
    pub status: String,
    pub status_label: String,
    pub checked_at: String,
    pub license_status: String,
    pub checksum_status: String,
    pub stale_reasons: Vec<String>,
    pub can_install: bool,
    pub warnings: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct RegistryRefreshSourceSummary {
    pub source_name: String,
    pub status: String,
    pub models_seen: i64,
    pub facts_changed: i64,
    pub warnings: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct RegistryRefreshJobsResult {
    pub started_at: String,
    pub completed_at: String,
    pub sources: Vec<RegistryRefreshSourceSummary>,
}

#[derive(sqlx::FromRow, Clone)]
struct IdeModelRow {
    id: String,
    display_name: String,
    provider_type: String,
    model_name: String,
    source_class: String,
}

#[derive(sqlx::FromRow, Clone)]
struct CatalogueDbRow {
    pub id: String,
    pub category: String,
    pub label: String,
    pub description: String,
    pub size_label: String,
    pub source: String,
    pub hf_repo: Option<String>,
    pub ollama_name: Option<String>,
    pub downloads: i64,
    pub last_refreshed: Option<String>,
    pub pinned: i64,
    pub deprecation_status: Option<String>,
    pub replacement_model_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct ManifestCapabilityEvidence {
    status: String,
    confidence: Option<String>,
    source_url: Option<String>,
    verified_at: Option<String>,
    notes: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct ManifestModelMeta {
    runtime_target: Option<String>,
    capability_tags: Option<Vec<String>>,
    input_modalities: Option<Vec<String>>,
    output_modalities: Option<Vec<String>>,
    download_size_bytes: Option<i64>,
    installed_size_bytes: Option<i64>,
    minimum_ram_mb: Option<i64>,
    recommended_ram_mb: Option<i64>,
    minimum_vram_mb: Option<i64>,
    recommended_vram_mb: Option<i64>,
    minimum_disk_gb: Option<i64>,
    requires_gpu: Option<bool>,
    cpu_supported: Option<bool>,
    best_for: Option<Vec<String>>,
    quality_tier: Option<String>,
    source_url: Option<String>,
    license_notes: Option<String>,
    last_verified_at: Option<String>,
    creator: Option<String>,
    model_family: Option<String>,
    release_date: Option<String>,
    registry_summary: Option<String>,
    training_notes: Option<String>,
    ide_tool_mode: Option<String>,
    tool_calling_status: Option<String>,
    tool_calling_notes: Option<String>,
    capability_source_url: Option<String>,
    capability_verified_at: Option<String>,
    capability_matrix: Option<HashMap<String, ManifestCapabilityEvidence>>,
    deprecation_status: Option<String>,
    recommended_replacement: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct ManifestModelEntry {
    id: String,
    #[serde(flatten)]
    meta: ManifestModelMeta,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct CuratedModelManifest {
    version: Option<String>,
    last_updated: Option<String>,
    refresh_source_url: Option<String>,
    defaults_by_category: HashMap<String, ManifestModelMeta>,
    models: Vec<ManifestModelEntry>,
}

// ── HF API types ──────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct HfApiModel {
    id: String, // "black-forest-labs/FLUX.1-schnell"
    downloads: Option<i64>,
    #[serde(rename = "cardData")]
    #[allow(dead_code)]
    card_data: Option<HfCardData>,
}

#[derive(Deserialize)]
struct HfCardData {
    #[allow(dead_code)]
    license: Option<String>,
}

// ── Ollama search API types ───────────────────────────────────────────────────

#[derive(Deserialize)]
struct OllamaSearchResult {
    models: Option<Vec<OllamaSearchModel>>,
}

#[derive(Deserialize)]
struct OllamaSearchModel {
    name: String, // e.g. "llama3.1"
    description: Option<String>,
    #[serde(rename = "pulls")]
    pulls: Option<i64>,
    #[serde(rename = "tags")]
    tags: Option<Vec<OllamaTag>>,
}

#[derive(Deserialize)]
struct OllamaTag {
    name: String, // e.g. "8b", "13b", "latest"
    size: Option<i64>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn pipeline_tag_for(category: &str) -> Option<&'static str> {
    match category {
        "Image Generation" => Some("text-to-image"),
        "Video Generation" => Some("text-to-video"),
        "Music Generation" => Some("text-to-audio"),
        _ => None,
    }
}

fn ollama_query_for(category: &str) -> Option<&'static str> {
    match category {
        "Chat Models" => Some(""), // top popular = mostly chat models
        "Document Creation" => Some(""),
        "Code Creation" => Some("code"),
        _ => None,
    }
}

fn format_size(bytes: i64) -> String {
    const GB: i64 = 1_073_741_824;
    const MB: i64 = 1_048_576;
    if bytes >= GB {
        format!("~{:.0} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("~{:.0} MB", bytes as f64 / MB as f64)
    } else {
        "Unknown".to_string()
    }
}

fn slug(s: &str) -> String {
    s.to_lowercase()
        .replace(['/', ' ', '.', ':'], "-")
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-')
        .collect()
}

fn compact_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

fn manifest_candidate_paths(app: &AppHandle) -> Vec<(PathBuf, &'static str)> {
    let mut paths = Vec::new();
    if let Ok(dir) = app.path().app_data_dir() {
        paths.push((dir.join("model_manifest.current.json"), "trusted_refresh"));
    }
    if let Ok(dir) = app.path().resource_dir() {
        paths.push((dir.join("model_manifest.fallback.json"), "bundled_fallback"));
    }
    paths.push((
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("model_manifest.fallback.json"),
        "dev_fallback",
    ));
    paths
}

fn load_curated_model_manifest(app: &AppHandle) -> (CuratedModelManifest, String) {
    for (path, source) in manifest_candidate_paths(app) {
        if !path.exists() {
            continue;
        }
        match fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<CuratedModelManifest>(&raw).ok())
        {
            Some(manifest) => {
                let version = manifest
                    .version
                    .clone()
                    .unwrap_or_else(|| "unknown".to_string());
                return (manifest, format!("{source}:{version}"));
            }
            None => eprintln!(
                "[catalogue] Could not parse model manifest candidate: {}",
                path.display()
            ),
        }
    }
    (
        CuratedModelManifest::default(),
        "generated_defaults".to_string(),
    )
}

fn manifest_by_key(manifest: &CuratedModelManifest) -> HashMap<String, ManifestModelMeta> {
    let mut by_key = HashMap::new();
    for entry in &manifest.models {
        by_key.insert(entry.id.clone(), entry.meta.clone());
        by_key.insert(slug(&entry.id), entry.meta.clone());
        by_key.insert(compact_key(&entry.id), entry.meta.clone());
    }
    by_key
}

fn row_manifest_keys(row: &CatalogueDbRow) -> Vec<String> {
    let mut keys = vec![row.id.clone(), slug(&row.id), compact_key(&row.id)];
    if let Some(name) = &row.ollama_name {
        keys.push(name.clone());
        keys.push(slug(name));
        keys.push(compact_key(name));
        if let Some((family, tag)) = name.split_once(':') {
            keys.push(family.to_string());
            keys.push(slug(family));
            keys.push(format!("{}-{}", slug(family), slug(tag)));
            keys.push(compact_key(family));
        }
    }
    if let Some(repo) = &row.hf_repo {
        keys.push(repo.clone());
        keys.push(slug(repo));
        keys.push(compact_key(repo));
        if let Some(model) = repo.split('/').next_back() {
            keys.push(model.to_string());
            keys.push(slug(model));
            keys.push(compact_key(model));
        }
    }
    keys
}

fn find_manifest_meta<'a>(
    row: &CatalogueDbRow,
    by_key: &'a HashMap<String, ManifestModelMeta>,
) -> Option<&'a ManifestModelMeta> {
    for key in row_manifest_keys(row) {
        if let Some(meta) = by_key.get(&key) {
            return Some(meta);
        }
    }
    None
}

fn default_meta_for_category(category: &str, source: &str) -> ManifestModelMeta {
    let runtime = match category {
        "Image Generation" => "comfyui_or_diffusers",
        "Video Generation" => "comfyui_video",
        "Music Generation" => "audiocraft_or_audio_backend",
        _ if source == "ollama" => "ollama",
        _ => "huggingface_cache",
    };
    let capability = match category {
        "Image Generation" => "image_generation",
        "Video Generation" => "video_generation",
        "Music Generation" => "music_generation",
        "Code Creation" => "code",
        "Document Creation" => "writing",
        _ => "chat",
    };
    let output = match category {
        "Image Generation" => "image",
        "Video Generation" => "video",
        "Music Generation" => "audio",
        "Code Creation" => "code",
        _ => "text",
    };
    let requires_gpu = matches!(
        category,
        "Image Generation" | "Video Generation" | "Music Generation"
    );
    ManifestModelMeta {
        runtime_target: Some(runtime.to_string()),
        capability_tags: Some(vec![capability.to_string()]),
        input_modalities: Some(vec!["text".to_string()]),
        output_modalities: Some(vec![output.to_string()]),
        quality_tier: Some("balanced".to_string()),
        best_for: Some(vec![category.to_lowercase()]),
        minimum_ram_mb: Some(if requires_gpu { 16_384 } else { 8_192 }),
        recommended_ram_mb: Some(if requires_gpu { 32_768 } else { 16_384 }),
        minimum_vram_mb: Some(if requires_gpu { 8_192 } else { 0 }),
        recommended_vram_mb: Some(if requires_gpu { 12_288 } else { 0 }),
        minimum_disk_gb: Some(if requires_gpu { 12 } else { 4 }),
        requires_gpu: Some(requires_gpu),
        cpu_supported: Some(!requires_gpu),
        license_notes: Some(
            "Check the upstream model card or registry page before redistribution.".to_string(),
        ),
        deprecation_status: Some("current".to_string()),
        ..Default::default()
    }
}

fn merge_meta(
    mut base: ManifestModelMeta,
    overlay: Option<&ManifestModelMeta>,
) -> ManifestModelMeta {
    if let Some(specific) = overlay {
        macro_rules! overlay_field {
            ($field:ident) => {
                if specific.$field.is_some() {
                    base.$field = specific.$field.clone();
                }
            };
        }
        overlay_field!(runtime_target);
        overlay_field!(capability_tags);
        overlay_field!(input_modalities);
        overlay_field!(output_modalities);
        overlay_field!(download_size_bytes);
        overlay_field!(installed_size_bytes);
        overlay_field!(minimum_ram_mb);
        overlay_field!(recommended_ram_mb);
        overlay_field!(minimum_vram_mb);
        overlay_field!(recommended_vram_mb);
        overlay_field!(minimum_disk_gb);
        overlay_field!(requires_gpu);
        overlay_field!(cpu_supported);
        overlay_field!(best_for);
        overlay_field!(quality_tier);
        overlay_field!(source_url);
        overlay_field!(license_notes);
        overlay_field!(last_verified_at);
        overlay_field!(creator);
        overlay_field!(model_family);
        overlay_field!(release_date);
        overlay_field!(registry_summary);
        overlay_field!(training_notes);
        overlay_field!(ide_tool_mode);
        overlay_field!(tool_calling_status);
        overlay_field!(tool_calling_notes);
        overlay_field!(capability_source_url);
        overlay_field!(capability_verified_at);
        overlay_field!(capability_matrix);
        overlay_field!(deprecation_status);
        overlay_field!(recommended_replacement);
    }
    base
}

fn parse_size_label_bytes(label: &str) -> Option<i64> {
    let cleaned = label
        .replace(['~', '≈', ','], "")
        .replace("GB", " GB")
        .replace("MB", " MB")
        .replace("gb", " GB")
        .replace("mb", " MB");
    let number: f64 = cleaned
        .split_whitespace()
        .find_map(|part| part.parse::<f64>().ok())?;
    let upper = cleaned.to_ascii_uppercase();
    if upper.contains("GB") {
        Some((number * 1_073_741_824.0).round() as i64)
    } else if upper.contains("MB") {
        Some((number * 1_048_576.0).round() as i64)
    } else {
        None
    }
}

fn default_source_url(row: &CatalogueDbRow) -> Option<String> {
    if let Some(repo) = &row.hf_repo {
        return Some(format!("https://huggingface.co/{repo}"));
    }
    if let Some(name) = &row.ollama_name {
        let family = name.split(':').next().unwrap_or(name);
        return Some(format!("https://ollama.com/library/{family}"));
    }
    None
}

fn normalize_deprecation_status(status: Option<String>) -> String {
    match status
        .unwrap_or_else(|| "current".to_string())
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "active" | "ok" | "recommended" => "current".to_string(),
        "deprecated" => "deprecated".to_string(),
        "sunset" => "sunset".to_string(),
        "preview" => "preview".to_string(),
        other if other.is_empty() => "current".to_string(),
        other => other.to_string(),
    }
}

fn default_capability_matrix(
    row: &CatalogueDbRow,
    meta: &ManifestModelMeta,
    manifest: &CuratedModelManifest,
) -> HashMap<String, CapabilityEvidence> {
    let mut matrix = HashMap::new();
    let source_url = meta
        .capability_source_url
        .clone()
        .or_else(|| meta.source_url.clone())
        .or_else(|| default_source_url(row));
    let verified_at = meta
        .capability_verified_at
        .clone()
        .or_else(|| meta.last_verified_at.clone())
        .or_else(|| manifest.last_updated.clone());
    let confidence = meta
        .tool_calling_status
        .clone()
        .unwrap_or_else(|| "inferred".to_string());

    for tag in meta.capability_tags.clone().unwrap_or_default() {
        matrix.insert(
            tag,
            CapabilityEvidence {
                status: "supported".to_string(),
                confidence: confidence.clone(),
                source_url: source_url.clone(),
                verified_at: verified_at.clone(),
                notes: None,
            },
        );
    }

    if matrix.is_empty() {
        matrix.insert(
            "chat".to_string(),
            CapabilityEvidence {
                status: "unknown".to_string(),
                confidence,
                source_url,
                verified_at,
                notes: Some("No per-mode capability evidence has been curated yet.".to_string()),
            },
        );
    }

    matrix
}

fn merge_capability_matrix(
    row: &CatalogueDbRow,
    meta: &ManifestModelMeta,
    manifest: &CuratedModelManifest,
) -> HashMap<String, CapabilityEvidence> {
    let mut matrix = default_capability_matrix(row, meta, manifest);
    if let Some(curated) = &meta.capability_matrix {
        for (key, evidence) in curated {
            matrix.insert(
                key.clone(),
                CapabilityEvidence {
                    status: evidence.status.clone(),
                    confidence: evidence
                        .confidence
                        .clone()
                        .unwrap_or_else(|| "curated".to_string()),
                    source_url: evidence
                        .source_url
                        .clone()
                        .or_else(|| meta.capability_source_url.clone())
                        .or_else(|| meta.source_url.clone())
                        .or_else(|| default_source_url(row)),
                    verified_at: evidence
                        .verified_at
                        .clone()
                        .or_else(|| meta.capability_verified_at.clone())
                        .or_else(|| meta.last_verified_at.clone())
                        .or_else(|| manifest.last_updated.clone()),
                    notes: evidence.notes.clone(),
                },
            );
        }
    }
    matrix
}

fn enrich_catalogue_row(
    row: CatalogueDbRow,
    manifest: &CuratedModelManifest,
    by_key: &HashMap<String, ManifestModelMeta>,
    manifest_source: &str,
) -> CatalogueModel {
    let category_default = manifest
        .defaults_by_category
        .get(&row.category)
        .cloned()
        .unwrap_or_else(|| default_meta_for_category(&row.category, &row.source));
    let specific = find_manifest_meta(&row, by_key);
    let meta = merge_meta(category_default, specific);
    let parsed_size = parse_size_label_bytes(&row.size_label);
    let download_size = meta.download_size_bytes.or(parsed_size);
    let source_url = meta.source_url.clone().or_else(|| default_source_url(&row));
    let deprecation_status = normalize_deprecation_status(
        row.deprecation_status
            .clone()
            .or(meta.deprecation_status.clone()),
    );
    let requires_gpu = meta.requires_gpu.unwrap_or_else(|| {
        matches!(
            row.category.as_str(),
            "Image Generation" | "Video Generation" | "Music Generation"
        )
    });
    let capability_source_url = meta.capability_source_url.clone().or_else(|| {
        meta.source_url
            .clone()
            .or_else(|| default_source_url(&row))
            .filter(|url| !url.trim().is_empty())
    });
    let capability_verified_at = meta
        .capability_verified_at
        .clone()
        .or_else(|| meta.last_verified_at.clone())
        .or_else(|| manifest.last_updated.clone());
    let capability_matrix = merge_capability_matrix(&row, &meta, manifest);

    CatalogueModel {
        id: row.id,
        category: row.category,
        label: row.label,
        description: row.description,
        size_label: row.size_label,
        source: row.source,
        hf_repo: row.hf_repo,
        ollama_name: row.ollama_name,
        downloads: row.downloads,
        last_refreshed: row.last_refreshed,
        pinned: row.pinned,
        runtime_target: meta.runtime_target.unwrap_or_else(|| "unknown".to_string()),
        capability_tags: meta.capability_tags.unwrap_or_default(),
        input_modalities: meta
            .input_modalities
            .unwrap_or_else(|| vec!["text".to_string()]),
        output_modalities: meta
            .output_modalities
            .unwrap_or_else(|| vec!["text".to_string()]),
        download_size_bytes: download_size,
        installed_size_bytes: meta.installed_size_bytes.or(download_size),
        minimum_ram_mb: meta.minimum_ram_mb,
        recommended_ram_mb: meta.recommended_ram_mb,
        minimum_vram_mb: meta.minimum_vram_mb,
        recommended_vram_mb: meta.recommended_vram_mb,
        minimum_disk_gb: meta.minimum_disk_gb.or_else(|| {
            download_size.map(|bytes| ((bytes as f64 / 1_073_741_824.0).ceil() as i64).max(1))
        }),
        requires_gpu,
        cpu_supported: meta.cpu_supported.unwrap_or(!requires_gpu),
        best_for: meta.best_for.unwrap_or_default(),
        quality_tier: meta.quality_tier.unwrap_or_else(|| "balanced".to_string()),
        source_url,
        license_notes: meta.license_notes,
        last_verified_at: meta
            .last_verified_at
            .clone()
            .or_else(|| manifest.last_updated.clone()),
        creator: meta.creator,
        model_family: meta.model_family,
        release_date: meta.release_date,
        registry_summary: meta.registry_summary,
        training_notes: meta.training_notes,
        ide_tool_mode: meta.ide_tool_mode.unwrap_or_else(|| "unknown".to_string()),
        tool_calling_status: meta
            .tool_calling_status
            .unwrap_or_else(|| "unknown".to_string()),
        tool_calling_notes: meta.tool_calling_notes,
        capability_source_url,
        capability_verified_at,
        capability_matrix,
        deprecation_status,
        recommended_replacement: row.replacement_model_id.or(meta.recommended_replacement),
        refresh_source_url: manifest.refresh_source_url.clone(),
        manifest_source: manifest_source.to_string(),
    }
}

async fn load_enriched_catalogue_models(
    app: &AppHandle,
    pool: &SqlitePool,
) -> Result<Vec<CatalogueModel>, String> {
    let (manifest, manifest_source) = load_curated_model_manifest(app);
    let by_key = manifest_by_key(&manifest);
    let rows = sqlx::query_as::<_, CatalogueDbRow>(
        "SELECT id, category, label, description, size_label, source,
                hf_repo, ollama_name, downloads, last_refreshed, pinned,
                deprecation_status, replacement_model_id
         FROM model_catalogue
         WHERE COALESCE(deprecation_status, 'active') NOT IN ('deprecated', 'sunset')
         ORDER BY category,
                  pinned DESC,
                  CASE WHEN label LIKE '% · Q%' THEN 1 ELSE 0 END,
                  downloads DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| enrich_catalogue_row(row, &manifest, &by_key, &manifest_source))
        .filter(|model| !matches!(model.deprecation_status.as_str(), "deprecated" | "sunset"))
        .collect())
}

async fn sync_local_model_intelligence_from_manifest(
    app: &AppHandle,
    pool: &SqlitePool,
) -> Result<(), String> {
    let models = load_enriched_catalogue_models(app, pool).await?;
    let now = chrono::Utc::now().to_rfc3339();
    let manifest_source = models
        .first()
        .map(|model| model.manifest_source.clone())
        .unwrap_or_else(|| "generated_defaults".to_string());
    let refresh_source_url = models
        .first()
        .and_then(|model| model.refresh_source_url.clone());
    let source_kind = if manifest_source.starts_with("trusted_refresh") {
        "trusted_refresh"
    } else if manifest_source.contains("fallback") {
        "bundled_manifest"
    } else {
        "manifest"
    };
    let mut fact_count = 0i64;

    for model in &models {
        let profile_id = format!("local-profile:{}", model.id);
        let canonical_model_id = model
            .ollama_name
            .clone()
            .or_else(|| model.hf_repo.clone())
            .unwrap_or_else(|| model.id.clone());

        sqlx::query(
            "INSERT INTO local_model_profiles (
                profile_id, catalogue_id, canonical_model_id, display_name, category,
                runtime_target, source, creator, model_family, release_date,
                registry_summary, training_notes, ide_tool_mode, tool_calling_status,
                tool_calling_notes, source_url, license_notes, minimum_ram_mb,
                recommended_ram_mb, minimum_vram_mb, recommended_vram_mb, minimum_disk_gb,
                download_size_bytes, installed_size_bytes, quality_tier, deprecation_status,
                recommended_replacement, refresh_source_url, manifest_source,
                last_manifest_version, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(profile_id) DO UPDATE SET
                catalogue_id = excluded.catalogue_id,
                canonical_model_id = excluded.canonical_model_id,
                display_name = excluded.display_name,
                category = excluded.category,
                runtime_target = excluded.runtime_target,
                source = excluded.source,
                creator = excluded.creator,
                model_family = excluded.model_family,
                release_date = excluded.release_date,
                registry_summary = excluded.registry_summary,
                training_notes = excluded.training_notes,
                ide_tool_mode = excluded.ide_tool_mode,
                tool_calling_status = excluded.tool_calling_status,
                tool_calling_notes = excluded.tool_calling_notes,
                source_url = excluded.source_url,
                license_notes = excluded.license_notes,
                minimum_ram_mb = excluded.minimum_ram_mb,
                recommended_ram_mb = excluded.recommended_ram_mb,
                minimum_vram_mb = excluded.minimum_vram_mb,
                recommended_vram_mb = excluded.recommended_vram_mb,
                minimum_disk_gb = excluded.minimum_disk_gb,
                download_size_bytes = excluded.download_size_bytes,
                installed_size_bytes = excluded.installed_size_bytes,
                quality_tier = excluded.quality_tier,
                deprecation_status = excluded.deprecation_status,
                recommended_replacement = excluded.recommended_replacement,
                refresh_source_url = excluded.refresh_source_url,
                manifest_source = excluded.manifest_source,
                last_manifest_version = excluded.last_manifest_version,
                updated_at = excluded.updated_at",
        )
        .bind(&profile_id)
        .bind(&model.id)
        .bind(&canonical_model_id)
        .bind(&model.label)
        .bind(&model.category)
        .bind(&model.runtime_target)
        .bind(&model.source)
        .bind(&model.creator)
        .bind(&model.model_family)
        .bind(&model.release_date)
        .bind(&model.registry_summary)
        .bind(&model.training_notes)
        .bind(&model.ide_tool_mode)
        .bind(&model.tool_calling_status)
        .bind(&model.tool_calling_notes)
        .bind(&model.source_url)
        .bind(&model.license_notes)
        .bind(model.minimum_ram_mb)
        .bind(model.recommended_ram_mb)
        .bind(model.minimum_vram_mb)
        .bind(model.recommended_vram_mb)
        .bind(model.minimum_disk_gb)
        .bind(model.download_size_bytes)
        .bind(model.installed_size_bytes)
        .bind(&model.quality_tier)
        .bind(&model.deprecation_status)
        .bind(&model.recommended_replacement)
        .bind(&model.refresh_source_url)
        .bind(&model.manifest_source)
        .bind(&manifest_source)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| format!("Local model profile sync failed: {e}"))?;

        for (capability_key, evidence) in &model.capability_matrix {
            let fact_id = format!("fact:{}:{}", profile_id, slug(capability_key));
            let observed_at = evidence
                .verified_at
                .clone()
                .or_else(|| model.last_verified_at.clone())
                .unwrap_or_else(|| now.clone());
            sqlx::query(
                "INSERT INTO local_model_capability_facts (
                    fact_id, profile_id, capability_key, capability_value, confidence,
                    source_kind, source_url, observed_at, verified_at, verifier,
                    runtime_target, runtime_version, notes, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
                 ON CONFLICT(profile_id, capability_key, runtime_target, source_kind) DO UPDATE SET
                    capability_value = excluded.capability_value,
                    confidence = excluded.confidence,
                    source_url = excluded.source_url,
                    observed_at = excluded.observed_at,
                    verified_at = excluded.verified_at,
                    verifier = excluded.verifier,
                    runtime_version = excluded.runtime_version,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at",
            )
            .bind(&fact_id)
            .bind(&profile_id)
            .bind(capability_key)
            .bind(&evidence.status)
            .bind(&evidence.confidence)
            .bind(source_kind)
            .bind(&evidence.source_url)
            .bind(&observed_at)
            .bind(&evidence.verified_at)
            .bind("more_ai_manifest_sync")
            .bind(&model.runtime_target)
            .bind(&evidence.notes)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| format!("Local model capability sync failed: {e}"))?;
            fact_count += 1;
        }
    }

    let run_id = format!("manifest-sync:{}", slug(&manifest_source));
    sqlx::query(
        "INSERT INTO local_model_registry_refresh_runs (
            run_id, source_name, source_url, status, models_seen, facts_changed,
            warnings_json, started_at, completed_at, updated_at
         ) VALUES (?, ?, ?, 'completed', ?, ?, '[]', ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
            source_url = excluded.source_url,
            status = excluded.status,
            models_seen = excluded.models_seen,
            facts_changed = excluded.facts_changed,
            warnings_json = excluded.warnings_json,
            completed_at = excluded.completed_at,
            updated_at = excluded.updated_at",
    )
    .bind(&run_id)
    .bind(&manifest_source)
    .bind(&refresh_source_url)
    .bind(models.len() as i64)
    .bind(fact_count)
    .bind(&now)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Local model registry refresh run sync failed: {e}"))?;

    Ok(())
}

fn fit_rank(fit: &str) -> i32 {
    match fit {
        "good" => 40,
        "acceptable" => 28,
        "risky" => 8,
        _ => -80,
    }
}

fn capability_rank(status: &str) -> i32 {
    match status {
        "supported" | "verified" => 50,
        "source_reported" => 36,
        "fallback" => 30,
        "limited" => 18,
        "unknown" => 2,
        _ => -80,
    }
}

fn quality_rank(tier: &str) -> i32 {
    match tier {
        "advanced" => 12,
        "balanced" => 8,
        "starter" => 4,
        _ => 0,
    }
}

fn source_class_for_catalogue_model(model: &CatalogueModel) -> &'static str {
    match model.category.as_str() {
        "Image Generation" => "local_image",
        "Video Generation" => "local_video",
        "Music Generation" => "local_audio",
        _ => "local_llm",
    }
}

fn capability_for_model(model: &CatalogueModel, keys: &[&str]) -> Option<(String, i32)> {
    keys.iter()
        .filter_map(|key| {
            model.capability_matrix.get(*key).map(|evidence| {
                (
                    evidence.status.clone(),
                    capability_rank(evidence.status.as_str()),
                )
            })
        })
        .max_by_key(|(_, rank)| *rank)
}

fn fit_request_for_catalogue_model(
    model: &CatalogueModel,
) -> crate::commands::hardware_scan::ModelHardwareFitRequest {
    crate::commands::hardware_scan::ModelHardwareFitRequest {
        model_name: model
            .ollama_name
            .clone()
            .or_else(|| model.hf_repo.clone())
            .unwrap_or_else(|| model.label.clone()),
        provider_type: Some(model.source.clone()),
        source_class: Some(source_class_for_catalogue_model(model).to_string()),
        capability: Some(model.category.clone()),
        required_ram_mb: model
            .recommended_ram_mb
            .or(model.minimum_ram_mb)
            .and_then(|v| u32::try_from(v.max(0)).ok()),
        required_vram_mb: model
            .recommended_vram_mb
            .or(model.minimum_vram_mb)
            .and_then(|v| u32::try_from(v.max(0)).ok()),
        required_disk_gb: model
            .minimum_disk_gb
            .and_then(|v| u32::try_from(v.max(0)).ok()),
    }
}

fn select_local_recommendation(
    models: &[CatalogueModel],
    profile: &crate::commands::hardware_scan::SystemProfile,
    label: &'static str,
    keys: &[&str],
    min_capability_rank: i32,
) -> Option<LocalRecommendation> {
    models
        .iter()
        .filter_map(|model| {
            let (status, cap_score) = capability_for_model(model, keys)?;
            if cap_score < min_capability_rank {
                return None;
            }
            let fit = crate::commands::hardware_scan::score_model_hardware_fit_for_profile(
                fit_request_for_catalogue_model(model),
                profile.clone(),
            );
            if fit.fit == "unsupported" {
                return None;
            }
            let mode_bonus = match model.ide_tool_mode.as_str() {
                "native_tool_calling" => 10,
                "printed_tool_fallback" => 6,
                "chat_only" => 1,
                _ => 0,
            };
            let score = cap_score
                + fit_rank(fit.fit.as_str())
                + quality_rank(model.quality_tier.as_str())
                + mode_bonus
                + if model.pinned != 0 { 4 } else { 0 };
            Some((
                score,
                LocalRecommendation {
                    label,
                    model_id: model.id.clone(),
                    model_label: model.label.clone(),
                    fit: fit.fit,
                    status,
                    mode: model.ide_tool_mode.replace('_', " "),
                    hardware: fit.hardware_note,
                    download_size: model.download_size_bytes,
                },
            ))
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, rec)| rec)
}

#[derive(Debug)]
struct ApiRecommendationRow {
    provider_type: String,
    display_name: String,
    performance_rank: i64,
    cost_tier: String,
    supports_vision: bool,
    supports_reasoning: bool,
    task_strengths: Vec<String>,
    configured: bool,
}

fn parse_task_strengths(raw: Option<String>) -> Vec<String> {
    raw.and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|value| value.to_ascii_lowercase())
        .collect()
}

fn online_cost_rank(cost_tier: &str) -> i32 {
    match cost_tier {
        "free" => 10,
        "cheap" => 8,
        "mid" => 5,
        "premium" => 1,
        _ => 3,
    }
}

fn online_strength_score(row: &ApiRecommendationRow, target: &str) -> i32 {
    let has = |needle: &str| row.task_strengths.iter().any(|s| s == needle);
    match target {
        "chat" => {
            if has("factual") || has("creative") || has("reasoning") {
                35
            } else {
                12
            }
        }
        "tools" => {
            let mut score = 0;
            if row.supports_reasoning {
                score += 16;
            }
            if has("code") {
                score += 12;
            }
            if has("reasoning") {
                score += 12;
            }
            score.max(10)
        }
        "vision" => {
            if row.supports_vision {
                45
            } else {
                -80
            }
        }
        "code" => {
            if has("code") {
                45
            } else if has("reasoning") {
                22
            } else {
                -20
            }
        }
        "documents" => {
            if has("summarization") || has("factual") || has("creative") {
                40
            } else {
                10
            }
        }
        _ => 0,
    }
}

fn select_online_recommendation(
    rows: &[ApiRecommendationRow],
    label: &'static str,
    target: &str,
) -> Option<OnlineRecommendation> {
    rows.iter()
        .filter_map(|row| {
            let strength = online_strength_score(row, target);
            if strength < 0 {
                return None;
            }
            let provider_bonus = match row.provider_type.as_str() {
                "anthropic" | "openai" => 8,
                "google" => 6,
                "deepseek" => 4,
                _ => 0,
            };
            let score = strength
                + if row.configured { 20 } else { 0 }
                + provider_bonus
                + online_cost_rank(row.cost_tier.as_str())
                + (100 - row.performance_rank.min(99) as i32);
            Some((
                score,
                OnlineRecommendation {
                    label,
                    display_name: row.display_name.clone(),
                    provider_type: row.provider_type.clone(),
                    cost_tier: row.cost_tier.clone(),
                    configured: row.configured,
                },
            ))
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, rec)| rec)
}

async fn load_online_recommendation_rows(
    pool: &SqlitePool,
) -> Result<Vec<ApiRecommendationRow>, String> {
    let rows = sqlx::query(
        "SELECT ac.provider_type, ac.model_name, ac.display_name, ac.performance_rank,
                ac.cost_tier, ac.supports_vision, ac.supports_reasoning, ac.task_strengths,
                CASE WHEN EXISTS (
                  SELECT 1 FROM models m
                  WHERE m.enabled = 1
                    AND COALESCE(m.user_deleted, 0) = 0
                    AND m.source_class = 'online_api'
                    AND m.provider_type = ac.provider_type
                    AND (m.model_name = ac.model_name OR m.display_name = ac.display_name)
                ) THEN 1 ELSE 0 END AS configured
         FROM api_catalog ac
         WHERE ac.active = 1
         ORDER BY ac.performance_rank ASC, ac.cost_tier ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading API catalog: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| {
            use sqlx::Row;
            ApiRecommendationRow {
                provider_type: row.try_get("provider_type").unwrap_or_default(),
                display_name: row.try_get("display_name").unwrap_or_default(),
                performance_rank: row.try_get("performance_rank").unwrap_or(99),
                cost_tier: row
                    .try_get("cost_tier")
                    .unwrap_or_else(|_| "mid".to_string()),
                supports_vision: row.try_get::<i64, _>("supports_vision").unwrap_or(0) != 0,
                supports_reasoning: row.try_get::<i64, _>("supports_reasoning").unwrap_or(0) != 0,
                task_strengths: parse_task_strengths(
                    row.try_get::<Option<String>, _>("task_strengths")
                        .ok()
                        .flatten(),
                ),
                configured: row.try_get::<i64, _>("configured").unwrap_or(0) != 0,
            }
        })
        .collect())
}

fn format_bytes_gb(bytes: Option<i64>) -> String {
    match bytes {
        Some(value) if value > 0 => format!("~{:.1} GB download", value as f64 / 1_073_741_824.0),
        _ => "download size unknown".to_string(),
    }
}

fn format_local_recommendation(rec: Option<&LocalRecommendation>, fallback_label: &str) -> String {
    if let Some(rec) = rec {
        format!(
            "{}: {} ({}, {}, {}; {}).",
            rec.label,
            rec.model_label,
            rec.fit,
            rec.status.replace('_', " "),
            rec.mode,
            format_bytes_gb(rec.download_size)
        )
    } else {
        format!("{fallback_label}: no good local fit is registered yet.")
    }
}

fn format_online_recommendation(
    rec: Option<&OnlineRecommendation>,
    fallback_label: &str,
) -> String {
    if let Some(rec) = rec {
        format!(
            "{}: {} via {} ({}, {}).",
            rec.label,
            rec.display_name,
            rec.provider_type,
            rec.cost_tier,
            if rec.configured {
                "configured"
            } else {
                "setup required"
            }
        )
    } else {
        format!("{fallback_label}: no online catalog option is registered yet.")
    }
}

fn local_recommendation_card(
    id: &str,
    rec: Option<&LocalRecommendation>,
    category: &str,
    primary_action: &str,
) -> Option<DugBeeModelRecommendationCard> {
    rec.map(|rec| DugBeeModelRecommendationCard {
        id: id.to_string(),
        option_kind: "local".to_string(),
        category: category.to_string(),
        title: rec.label.to_string(),
        model_id: Some(rec.model_id.clone()),
        model_label: rec.model_label.clone(),
        badge: rec.fit.clone(),
        fit: rec.status.replace('_', " "),
        tool_status: rec.mode.clone(),
        rationale: format!("{}; {}.", rec.hardware, format_bytes_gb(rec.download_size)),
        primary_action: primary_action.to_string(),
        details: vec![
            rec.hardware.clone(),
            format_bytes_gb(rec.download_size),
            format!("Capability route: {}", rec.mode),
        ],
    })
}

fn online_recommendation_card(
    id: &str,
    rec: Option<&OnlineRecommendation>,
    category: &str,
    primary_action: &str,
) -> Option<DugBeeModelRecommendationCard> {
    rec.map(|rec| DugBeeModelRecommendationCard {
        id: id.to_string(),
        option_kind: "online".to_string(),
        category: category.to_string(),
        title: rec.label.to_string(),
        model_id: None,
        model_label: rec.display_name.clone(),
        badge: rec.cost_tier.clone(),
        fit: if rec.configured {
            "configured".to_string()
        } else {
            "setup required".to_string()
        },
        tool_status: format!("Hosted route: {}", rec.provider_type),
        rationale: if rec.configured {
            "Available now through a configured online provider.".to_string()
        } else {
            "Requires provider setup before use.".to_string()
        },
        primary_action: primary_action.to_string(),
        details: vec![
            format!("Provider: {}", rec.provider_type),
            format!("Cost tier: {}", rec.cost_tier),
            if rec.configured {
                "Provider route is configured.".to_string()
            } else {
                "Provider setup is required.".to_string()
            },
        ],
    })
}

fn request_has_task(request: &DugBeeModelRecommendationRequest, task: &str) -> bool {
    request
        .task_types
        .iter()
        .any(|value| value.eq_ignore_ascii_case(task))
}

fn request_has_modality(request: &DugBeeModelRecommendationRequest, modality: &str) -> bool {
    request
        .modalities
        .iter()
        .any(|value| value.eq_ignore_ascii_case(modality))
}

fn dugbee_recommendation_target(
    request: Option<&DugBeeModelRecommendationRequest>,
) -> DugBeeRecommendationTarget {
    let Some(request) = request else {
        return DugBeeRecommendationTarget::Chat;
    };
    let normalized = request.normalized_text.as_deref().unwrap_or("");

    if matches!(request.tool_use.as_deref(), Some("required" | "preferred"))
        || matches!(request.coding_mode.as_deref(), Some("ide_agent"))
        || request_has_task(request, "agent_tools")
        || normalized.contains("agent")
        || normalized.contains("tool")
    {
        return DugBeeRecommendationTarget::Tools;
    }

    if request_has_task(request, "coding")
        || matches!(request.coding_mode.as_deref(), Some("chat_code"))
    {
        return DugBeeRecommendationTarget::Code;
    }

    if matches!(
        request.document_use.as_deref(),
        Some("required" | "possible")
    ) || request_has_task(request, "documents")
        || request_has_task(request, "research")
        || request_has_task(request, "writing")
        || request_has_task(request, "business")
    {
        return DugBeeRecommendationTarget::Documents;
    }

    if request_has_task(request, "image") || request_has_modality(request, "image") {
        return DugBeeRecommendationTarget::Image;
    }

    if request_has_task(request, "audio") || request_has_modality(request, "audio") {
        return DugBeeRecommendationTarget::Audio;
    }

    if request_has_task(request, "video") || request_has_modality(request, "video") {
        return DugBeeRecommendationTarget::Video;
    }

    if request_has_task(request, "vision") || request_has_modality(request, "vision") {
        return DugBeeRecommendationTarget::Vision;
    }

    DugBeeRecommendationTarget::Chat
}

fn dugbee_request_guidance(request: Option<&DugBeeModelRecommendationRequest>) -> Vec<String> {
    let Some(request) = request else {
        return Vec::new();
    };
    let mut guidance = Vec::new();
    if matches!(
        request.runtime_availability.as_deref(),
        Some("offline_required")
    ) || matches!(request.local_preference.as_deref(), Some("required"))
    {
        guidance.push(
            "Because you asked for offline/local use, prefer the local card when hardware fit is acceptable."
                .to_string(),
        );
    }
    if matches!(request.privacy_preference.as_deref(), Some("private")) {
        guidance.push(
            "For private work, keep prompts on local models unless you explicitly choose an online provider."
                .to_string(),
        );
    }
    if matches!(
        request.budget_preference.as_deref(),
        Some("free_or_low_cost")
    ) {
        guidance.push(
            "For free or low-cost use, local models avoid token charges after the download completes."
                .to_string(),
        );
    }
    if matches!(
        request.online_preference.as_deref(),
        Some("required" | "preferred")
    ) {
        guidance.push(
            "Because you allowed online help, the online card is included for stronger hosted reasoning or tool support."
                .to_string(),
        );
    }
    guidance
}

fn source_url_for_catalogue_model(model: &CatalogueModel) -> Option<String> {
    model
        .source_url
        .clone()
        .or_else(|| {
            model
                .hf_repo
                .as_ref()
                .map(|repo| format!("https://huggingface.co/api/models/{repo}"))
        })
        .or_else(|| {
            model.ollama_name.as_ref().map(|name| {
                let family = name
                    .split_once(':')
                    .map(|(family, _)| family)
                    .unwrap_or(name);
                format!("https://ollama.com/library/{family}")
            })
        })
}

async fn record_local_registry_refresh_run(
    pool: &SqlitePool,
    source_name: &str,
    source_url: Option<&str>,
    status: &str,
    models_seen: i64,
    facts_changed: i64,
    warnings: &[String],
) -> Result<(), String> {
    let run_id = format!(
        "registry-refresh:{}:{}",
        slug(source_name),
        uuid::Uuid::new_v4()
    );
    let warnings_json = serde_json::to_string(warnings).unwrap_or_else(|_| "[]".to_string());
    sqlx::query(
        "INSERT INTO local_model_registry_refresh_runs (
            run_id, source_name, source_url, status, models_seen, facts_changed,
            warnings_json, started_at, completed_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?,
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    )
    .bind(run_id)
    .bind(source_name)
    .bind(source_url)
    .bind(status)
    .bind(models_seen)
    .bind(facts_changed)
    .bind(warnings_json)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error recording registry refresh run: {e}"))?;
    Ok(())
}

async fn record_model_registry_source_run(
    pool: &SqlitePool,
    source_id: &str,
    status: &str,
    models_seen: i64,
    artifacts_seen: i64,
    facts_changed: i64,
    warnings: &[String],
    error_message: Option<&str>,
) {
    let warnings_json = serde_json::to_string(warnings).unwrap_or_else(|_| "[]".to_string());
    let _ = sqlx::query(
        "INSERT INTO model_registry_source_runs (
            run_id, source_id, status, models_seen, artifacts_seen, facts_changed,
            aliases_changed, stale_count, warnings_json, error_message, completed_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?,
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    )
    .bind(format!("source-run:{source_id}:{}", uuid::Uuid::new_v4()))
    .bind(source_id)
    .bind(status)
    .bind(models_seen)
    .bind(artifacts_seen)
    .bind(facts_changed)
    .bind(warnings_json)
    .bind(error_message)
    .execute(pool)
    .await;
}

async fn verify_catalogue_model_source_impl(
    app: &AppHandle,
    pool: &SqlitePool,
    model_id: &str,
) -> Result<CatalogueSourceVerificationResult, String> {
    sync_local_model_intelligence_from_manifest(app, pool).await?;
    let models = load_enriched_catalogue_models(app, pool).await?;
    let model = models
        .iter()
        .find(|candidate| candidate.id == model_id)
        .ok_or_else(|| format!("Catalogue model not found: {model_id}"))?;
    let checked_at = chrono::Utc::now().to_rfc3339();
    let source_url = source_url_for_catalogue_model(model);
    let mut stale_reasons = Vec::new();
    let mut warnings = Vec::new();

    if matches!(model.deprecation_status.as_str(), "deprecated" | "sunset") {
        stale_reasons.push(model.deprecation_status.clone());
        return Ok(CatalogueSourceVerificationResult {
            model_id: model.id.clone(),
            source_url,
            status: "deprecated".to_string(),
            status_label: "Source is deprecated or sunset; install is blocked.".to_string(),
            checked_at,
            license_status: model
                .license_notes
                .clone()
                .unwrap_or_else(|| "unknown".to_string()),
            checksum_status: "unknown".to_string(),
            stale_reasons,
            can_install: false,
            warnings,
        });
    }

    let Some(url) = source_url.clone() else {
        warnings.push(
            "No source URL is recorded; install requires explicit operator review.".to_string(),
        );
        return Ok(CatalogueSourceVerificationResult {
            model_id: model.id.clone(),
            source_url,
            status: "unknown".to_string(),
            status_label: "No source URL recorded.".to_string(),
            checked_at,
            license_status: model
                .license_notes
                .clone()
                .unwrap_or_else(|| "unknown".to_string()),
            checksum_status: "not_recorded".to_string(),
            stale_reasons: vec!["source_missing".to_string()],
            can_install: false,
            warnings,
        });
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("MoreAI/1.0 source-verifier")
        .build()
        .map_err(|e| format!("Source verifier client error: {e}"))?;
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Source verification failed: {e}"))?;
    let http_status = response.status();
    let can_install = http_status.is_success();
    let status = if can_install {
        "current"
    } else if http_status.as_u16() == 404 {
        stale_reasons.push("model_missing".to_string());
        "model_missing"
    } else if http_status.as_u16() == 410 {
        stale_reasons.push("source_missing".to_string());
        "source_missing"
    } else {
        stale_reasons.push(format!("http_{}", http_status.as_u16()));
        "unknown"
    };
    if model.license_notes.is_none() {
        warnings.push("License is not recorded in the local registry.".to_string());
    }
    if model.download_size_bytes.is_none() {
        warnings.push(
            "Download size is unknown until source metadata or runtime pull reports it."
                .to_string(),
        );
    }
    if model.source != "ollama" && model.source != "huggingface" {
        warnings.push(
            "Checksum verification depends on the runtime/source connector for this model type."
                .to_string(),
        );
    }
    record_local_registry_refresh_run(
        pool,
        "Source verification",
        Some(&url),
        status,
        1,
        if can_install { 1 } else { 0 },
        &warnings,
    )
    .await?;

    Ok(CatalogueSourceVerificationResult {
        model_id: model.id.clone(),
        source_url: Some(url),
        status: status.to_string(),
        status_label: if can_install {
            "Source exists and is reachable.".to_string()
        } else {
            format!("Source check returned {http_status}; install is blocked until refreshed or reviewed.")
        },
        checked_at,
        license_status: model
            .license_notes
            .clone()
            .unwrap_or_else(|| "unknown".to_string()),
        checksum_status: if model.source == "huggingface" {
            "hf_lfs_hash_checked_during_download".to_string()
        } else if model.source == "ollama" {
            "runtime_manifest_checked_during_pull".to_string()
        } else {
            "unknown".to_string()
        },
        stale_reasons,
        can_install,
        warnings,
    })
}

async fn run_model_registry_refresh_jobs_impl(
    app: &AppHandle,
    pool: &SqlitePool,
) -> Result<RegistryRefreshJobsResult, String> {
    let started_at = chrono::Utc::now().to_rfc3339();
    let mut sources = Vec::new();

    let curated_warnings = match refresh_curated_model_manifest_impl(app).await {
        Ok(_) => {
            sync_local_model_intelligence_from_manifest(app, pool).await?;
            Vec::new()
        }
        Err(e) => vec![format!("Trusted More AI registry refresh skipped: {e}")],
    };
    record_model_registry_source_run(
        pool,
        "source-more-ai-curated",
        if curated_warnings.is_empty() {
            "success"
        } else {
            "partial"
        },
        0,
        0,
        if curated_warnings.is_empty() { 1 } else { 0 },
        &curated_warnings,
        curated_warnings.first().map(String::as_str),
    )
    .await;
    sources.push(RegistryRefreshSourceSummary {
        source_name: "More AI Curated Registry".to_string(),
        status: if curated_warnings.is_empty() {
            "success"
        } else {
            "partial"
        }
        .to_string(),
        models_seen: 0,
        facts_changed: if curated_warnings.is_empty() { 1 } else { 0 },
        warnings: curated_warnings,
    });

    let mut ollama_seen = 0i64;
    let mut ollama_warnings = Vec::new();
    for category in ["Chat Models", "Document Creation", "Code Creation"] {
        if let Some(query) = ollama_query_for(category) {
            match refresh_from_ollama(category, query, pool).await {
                Ok(changed) => ollama_seen += changed as i64,
                Err(e) => ollama_warnings.push(format!("{category}: {e}")),
            }
        }
    }
    record_model_registry_source_run(
        pool,
        "source-ollama-library",
        if ollama_warnings.is_empty() {
            "success"
        } else {
            "partial"
        },
        ollama_seen,
        ollama_seen,
        ollama_seen,
        &ollama_warnings,
        ollama_warnings.first().map(String::as_str),
    )
    .await;
    sources.push(RegistryRefreshSourceSummary {
        source_name: "Ollama Library".to_string(),
        status: if ollama_warnings.is_empty() {
            "success"
        } else {
            "partial"
        }
        .to_string(),
        models_seen: ollama_seen,
        facts_changed: ollama_seen,
        warnings: ollama_warnings,
    });

    let mut hf_seen = 0i64;
    let mut hf_warnings = Vec::new();
    for category in ["Image Generation", "Video Generation", "Music Generation"] {
        if let Some(tag) = pipeline_tag_for(category) {
            match refresh_from_hf(category, tag, pool).await {
                Ok(changed) => hf_seen += changed as i64,
                Err(e) => hf_warnings.push(format!("{category}: {e}")),
            }
        }
    }
    record_model_registry_source_run(
        pool,
        "source-huggingface-hub",
        if hf_warnings.is_empty() {
            "success"
        } else {
            "partial"
        },
        hf_seen,
        hf_seen,
        hf_seen,
        &hf_warnings,
        hf_warnings.first().map(String::as_str),
    )
    .await;
    sources.push(RegistryRefreshSourceSummary {
        source_name: "Hugging Face Hub".to_string(),
        status: if hf_warnings.is_empty() {
            "success"
        } else {
            "partial"
        }
        .to_string(),
        models_seen: hf_seen,
        facts_changed: hf_seen,
        warnings: hf_warnings,
    });

    for (source_id, source_name) in [
        ("source-lm-studio-catalog", "LM Studio Catalog"),
        ("source-github-releases", "GitHub Releases"),
        ("source-bitnet-sources", "BitNet Sources"),
        ("source-openrouter-catalog", "OpenRouter Catalog"),
    ] {
        let warnings = vec![
            "Official connector registered; no brittle page scraping performed in the automatic job.".to_string(),
        ];
        record_model_registry_source_run(
            pool,
            source_id,
            "partial",
            0,
            0,
            0,
            &warnings,
            warnings.first().map(String::as_str),
        )
        .await;
        sources.push(RegistryRefreshSourceSummary {
            source_name: source_name.to_string(),
            status: "partial".to_string(),
            models_seen: 0,
            facts_changed: 0,
            warnings,
        });
    }

    let warnings = sources
        .iter()
        .flat_map(|source| source.warnings.clone())
        .collect::<Vec<_>>();
    record_local_registry_refresh_run(
        pool,
        "All registry sources",
        None,
        if warnings.is_empty() {
            "success"
        } else {
            "partial"
        },
        sources.iter().map(|source| source.models_seen).sum(),
        sources.iter().map(|source| source.facts_changed).sum(),
        &warnings,
    )
    .await?;
    sync_local_model_intelligence_from_manifest(app, pool).await?;

    Ok(RegistryRefreshJobsResult {
        started_at,
        completed_at: chrono::Utc::now().to_rfc3339(),
        sources,
    })
}

fn push_model_lookup_keys(keys: &mut HashSet<String>, value: &str) {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return;
    }
    keys.insert(trimmed.to_ascii_lowercase());
    keys.insert(slug(trimmed));
    keys.insert(compact_key(trimmed));

    if let Some((family, tag)) = trimmed.split_once(':') {
        keys.insert(family.to_ascii_lowercase());
        keys.insert(slug(family));
        keys.insert(compact_key(family));
        keys.insert(format!("{}-{}", slug(family), slug(tag)));
        keys.insert(compact_key(&format!("{family}{tag}")));
    }

    if let Some(last) = trimmed.split('/').next_back() {
        keys.insert(last.to_ascii_lowercase());
        keys.insert(slug(last));
        keys.insert(compact_key(last));
    }
}

fn catalogue_model_lookup_keys(model: &CatalogueModel) -> HashSet<String> {
    let mut keys = HashSet::new();
    push_model_lookup_keys(&mut keys, &model.id);
    push_model_lookup_keys(&mut keys, &model.label);
    if let Some(value) = &model.ollama_name {
        push_model_lookup_keys(&mut keys, value);
    }
    if let Some(value) = &model.hf_repo {
        push_model_lookup_keys(&mut keys, value);
    }
    if let Some(value) = &model.model_family {
        push_model_lookup_keys(&mut keys, value);
    }
    keys
}

fn ide_model_lookup_keys(model: &IdeModelRow) -> HashSet<String> {
    let mut keys = HashSet::new();
    push_model_lookup_keys(&mut keys, &model.id);
    push_model_lookup_keys(&mut keys, &model.display_name);
    push_model_lookup_keys(&mut keys, &model.model_name);
    keys
}

fn find_catalogue_model_for_ide<'a>(
    models: &'a [CatalogueModel],
    selected: &IdeModelRow,
) -> Option<&'a CatalogueModel> {
    let selected_keys = ide_model_lookup_keys(selected);
    models.iter().find(|model| {
        let catalogue_keys = catalogue_model_lookup_keys(model);
        selected_keys.iter().any(|key| catalogue_keys.contains(key))
    })
}

fn is_local_llm_route(model: &IdeModelRow) -> bool {
    model.source_class == "local_llm"
        || matches!(
            model.provider_type.as_str(),
            "ollama" | "llama_cpp" | "lm_studio" | "vllm" | "bitnet" | "bridge"
        )
}

fn online_route_supports_tools(provider_type: &str) -> bool {
    matches!(
        provider_type,
        "anthropic" | "openai" | "openrouter" | "google" | "deepseek" | "mistral" | "xai" | "groq"
    )
}

#[derive(Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaTagEntry>,
}

#[derive(Deserialize)]
struct OllamaTagEntry {
    name: String,
}

fn ollama_tag_matches_model_name(tag: &str, model_name: &str) -> bool {
    let tag = tag.trim();
    let model_name = model_name.trim();
    tag.eq_ignore_ascii_case(model_name)
        || (!model_name.contains(':') && tag.eq_ignore_ascii_case(&format!("{model_name}:latest")))
}

async fn live_ollama_model_names() -> Option<Vec<String>> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .ok()?;
    let tags = client
        .get(format!("{}/api/tags", super::ollama_server::OLLAMA_BASE))
        .send()
        .await
        .ok()?
        .json::<OllamaTagsResponse>()
        .await
        .ok()?;
    Some(tags.models.into_iter().map(|model| model.name).collect())
}

fn format_installed_ollama_tags(tags: &[String]) -> String {
    if tags.is_empty() {
        return "No live Ollama tags were returned.".to_string();
    }
    let mut sorted = tags.to_vec();
    sorted.sort_by_key(|tag| tag.to_ascii_lowercase());
    let shown = sorted
        .iter()
        .take(8)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if sorted.len() > 8 {
        format!("{shown}, and {} more", sorted.len() - 8)
    } else {
        shown
    }
}

fn evidence_supports(status: &str) -> bool {
    matches!(
        status,
        "supported" | "verified" | "source_reported" | "fallback" | "limited"
    )
}

fn local_recommendation_to_ide(rec: Option<LocalRecommendation>) -> Option<IdeModelRecommendation> {
    rec.map(|rec| IdeModelRecommendation {
        model_id: Some(rec.model_id),
        label: rec.model_label,
        reason: format!(
            "{} hardware fit; {} tool path; {}.",
            rec.fit, rec.mode, rec.hardware
        ),
    })
}

fn online_recommendation_to_ide(
    rec: Option<OnlineRecommendation>,
) -> Option<IdeModelRecommendation> {
    rec.map(|rec| IdeModelRecommendation {
        model_id: None,
        label: rec.display_name,
        reason: format!(
            "{} via {}; {}.",
            rec.cost_tier,
            rec.provider_type,
            if rec.configured {
                "already configured"
            } else {
                "setup required"
            }
        ),
    })
}

async fn has_passing_tool_certification(
    pool: &SqlitePool,
    profile_id: &str,
    selected: &IdeModelRow,
) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(1)
         FROM local_model_runtime_certifications
         WHERE profile_id = ?
           AND capability_key IN ('native_tool_calling', 'multi_tool_calling', 'agent_loop')
           AND result = 'pass'
           AND certification_level IN ('more_ai_tested', 'certified_native_tool_agent')
           AND (route_runtime = ? OR route_runtime = 'any')
           AND (model_name IS NULL OR model_name = '' OR model_name = ?)
           AND (model_tag IS NULL OR model_tag = '' OR model_tag = ?)",
    )
    .bind(profile_id)
    .bind(&selected.provider_type)
    .bind(&selected.model_name)
    .bind(&selected.model_name)
    .fetch_one(pool)
    .await
    .unwrap_or(0)
        > 0
}

async fn has_passing_tool_certification_for_profile(pool: &SqlitePool, profile_id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(1)
         FROM local_model_runtime_certifications
         WHERE profile_id = ?
           AND capability_key IN ('native_tool_calling', 'multi_tool_calling', 'agent_loop')
           AND result = 'pass'
           AND certification_level IN ('more_ai_tested', 'certified_native_tool_agent')",
    )
    .bind(profile_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0)
        > 0
}

async fn select_certified_local_tool_recommendation(
    pool: &SqlitePool,
    models: &[CatalogueModel],
    profile: &crate::commands::hardware_scan::SystemProfile,
) -> Option<LocalRecommendation> {
    let mut best: Option<(i32, LocalRecommendation)> = None;
    for model in models {
        let profile_id = format!("local-profile:{}", model.id);
        if !has_passing_tool_certification_for_profile(pool, &profile_id).await {
            continue;
        }
        let Some((status, cap_score)) = capability_for_model(
            model,
            &["native_tool_calling", "multi_tool_calling", "agent_loop"],
        ) else {
            continue;
        };
        let fit = crate::commands::hardware_scan::score_model_hardware_fit_for_profile(
            fit_request_for_catalogue_model(model),
            profile.clone(),
        );
        if fit.fit == "unsupported" {
            continue;
        }
        let score = cap_score
            + fit_rank(fit.fit.as_str())
            + quality_rank(model.quality_tier.as_str())
            + if model.pinned != 0 { 4 } else { 0 }
            + 40;
        let rec = LocalRecommendation {
            label: "Certified local tool agent",
            model_id: model.id.clone(),
            model_label: model.label.clone(),
            fit: fit.fit,
            status,
            mode: "certified native tool agent".to_string(),
            hardware: fit.hardware_note,
            download_size: model.download_size_bytes,
        };
        if best
            .as_ref()
            .map(|(best_score, _)| score > *best_score)
            .unwrap_or(true)
        {
            best = Some((score, rec));
        }
    }
    best.map(|(_, rec)| rec)
}

fn ollama_model_name_for_certification(model: &CatalogueModel) -> Option<String> {
    model
        .ollama_name
        .clone()
        .or_else(|| {
            if model.runtime_target == "ollama" {
                Some(model.id.clone())
            } else {
                None
            }
        })
        .filter(|name| !name.trim().is_empty())
}

async fn read_ollama_runtime_version(client: &reqwest::Client) -> Option<String> {
    let response = client
        .get(format!("{}/api/version", super::ollama_server::OLLAMA_BASE))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response
        .json::<serde_json::Value>()
        .await
        .ok()
        .and_then(|value| value["version"].as_str().map(str::to_string))
}

fn certification_result_from_bool(passed: bool) -> String {
    if passed {
        "pass".to_string()
    } else {
        "fail".to_string()
    }
}

fn response_text_excerpt(value: &serde_json::Value) -> String {
    value["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(240)
        .collect()
}

fn blocked_certification_probe(
    capability_key: &str,
    evidence_label: impl Into<String>,
) -> LocalModelCertificationProbe {
    LocalModelCertificationProbe {
        capability_key: capability_key.to_string(),
        result: "blocked".to_string(),
        evidence_label: evidence_label.into(),
        latency_ms: 0,
    }
}

async fn run_ollama_text_contains_probe(
    client: &reqwest::Client,
    model_name: &str,
    capability_key: &str,
    prompt: &str,
    expected_terms: &[&str],
) -> Result<LocalModelCertificationProbe, String> {
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{"role": "user", "content": prompt}],
        "options": {"temperature": 0, "num_predict": 220}
    });
    let start = std::time::Instant::now();
    let value = client
        .post(format!("{}/api/chat", super::ollama_server::OLLAMA_BASE))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama {capability_key} probe failed: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Ollama {capability_key} probe returned invalid JSON: {e}"))?;
    let excerpt = response_text_excerpt(&value);
    let lower = excerpt.to_ascii_lowercase();
    let passed = expected_terms
        .iter()
        .all(|term| lower.contains(&term.to_ascii_lowercase()));
    Ok(LocalModelCertificationProbe {
        capability_key: capability_key.to_string(),
        result: certification_result_from_bool(passed),
        evidence_label: if passed {
            format!("Model response satisfied the {capability_key} certification probe.")
        } else {
            format!("{capability_key} probe did not include expected terms. Text: {excerpt}")
        },
        latency_ms: start.elapsed().as_millis() as u64,
    })
}

async fn run_ollama_chat_probe(
    client: &reqwest::Client,
    model_name: &str,
) -> Result<LocalModelCertificationProbe, String> {
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{"role": "user", "content": "Reply with exactly: more-ai-cert-ok"}],
        "options": {"temperature": 0, "num_predict": 32}
    });
    let start = std::time::Instant::now();
    let value = client
        .post(format!("{}/api/chat", super::ollama_server::OLLAMA_BASE))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama chat probe failed: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Ollama chat probe returned invalid JSON: {e}"))?;
    let excerpt = response_text_excerpt(&value);
    let passed = excerpt.to_ascii_lowercase().contains("more-ai-cert-ok");
    Ok(LocalModelCertificationProbe {
        capability_key: "chat".to_string(),
        result: certification_result_from_bool(passed),
        evidence_label: if passed {
            "Model returned the exact chat certification phrase.".to_string()
        } else {
            format!("Unexpected chat response: {excerpt}")
        },
        latency_ms: start.elapsed().as_millis() as u64,
    })
}

async fn run_ollama_structured_json_probe(
    client: &reqwest::Client,
    model_name: &str,
) -> Result<LocalModelCertificationProbe, String> {
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{"role": "user", "content": "Return only this JSON object: {\"more_ai_cert\":true,\"kind\":\"structured_json\"}"}],
        "format": "json",
        "options": {"temperature": 0, "num_predict": 80}
    });
    let start = std::time::Instant::now();
    let value = client
        .post(format!("{}/api/chat", super::ollama_server::OLLAMA_BASE))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama JSON probe failed: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Ollama JSON probe returned invalid JSON: {e}"))?;
    let content = response_text_excerpt(&value);
    let parsed = serde_json::from_str::<serde_json::Value>(&content).ok();
    let passed = parsed
        .as_ref()
        .and_then(|json| json["more_ai_cert"].as_bool())
        .unwrap_or(false);
    Ok(LocalModelCertificationProbe {
        capability_key: "structured_json".to_string(),
        result: certification_result_from_bool(passed),
        evidence_label: if passed {
            "Model returned parseable certification JSON.".to_string()
        } else {
            format!("JSON probe did not parse as expected: {content}")
        },
        latency_ms: start.elapsed().as_millis() as u64,
    })
}

async fn run_ollama_tool_probe(
    client: &reqwest::Client,
    model_name: &str,
) -> Result<LocalModelCertificationProbe, String> {
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{"role": "user", "content": "Use the provided tool to report certification status."}],
        "tools": [{
            "type": "function",
            "function": {
                "name": "more_ai_cert_echo",
                "description": "Report certification status for More AI local model testing.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "status": {"type": "string"},
                        "reason": {"type": "string"}
                    },
                    "required": ["status"]
                }
            }
        }],
        "options": {"temperature": 0, "num_predict": 120}
    });
    let start = std::time::Instant::now();
    let value = client
        .post(format!("{}/api/chat", super::ollama_server::OLLAMA_BASE))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama tool probe failed: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Ollama tool probe returned invalid JSON: {e}"))?;
    let tool_calls = value["message"]["tool_calls"]
        .as_array()
        .map(|calls| calls.len())
        .unwrap_or(0);
    Ok(LocalModelCertificationProbe {
        capability_key: "native_tool_calling".to_string(),
        result: certification_result_from_bool(tool_calls > 0),
        evidence_label: if tool_calls > 0 {
            format!("Ollama returned {tool_calls} native tool call(s).")
        } else {
            format!(
                "Ollama returned no native tool calls. Text: {}",
                response_text_excerpt(&value)
            )
        },
        latency_ms: start.elapsed().as_millis() as u64,
    })
}

async fn run_ollama_multi_tool_probe(
    client: &reqwest::Client,
    model_name: &str,
) -> Result<LocalModelCertificationProbe, String> {
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{"role": "user", "content": "Use both provided tools, first report the plan and then report the action."}],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "more_ai_cert_plan",
                    "description": "Report a certification plan.",
                    "parameters": {
                        "type": "object",
                        "properties": {"plan": {"type": "string"}},
                        "required": ["plan"]
                    }
                }
            },
            {
                "type": "function",
                "function": {
                    "name": "more_ai_cert_action",
                    "description": "Report a certification action.",
                    "parameters": {
                        "type": "object",
                        "properties": {"action": {"type": "string"}},
                        "required": ["action"]
                    }
                }
            }
        ],
        "options": {"temperature": 0, "num_predict": 160}
    });
    let start = std::time::Instant::now();
    let value = client
        .post(format!("{}/api/chat", super::ollama_server::OLLAMA_BASE))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama multi-tool probe failed: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Ollama multi-tool probe returned invalid JSON: {e}"))?;
    let tool_calls = value["message"]["tool_calls"]
        .as_array()
        .map(|calls| calls.len())
        .unwrap_or(0);
    Ok(LocalModelCertificationProbe {
        capability_key: "multi_tool_calling".to_string(),
        result: certification_result_from_bool(tool_calls >= 2),
        evidence_label: if tool_calls >= 2 {
            format!("Ollama returned {tool_calls} tool calls for a chained probe.")
        } else {
            format!(
                "Ollama returned {tool_calls} tool call(s). Text: {}",
                response_text_excerpt(&value)
            )
        },
        latency_ms: start.elapsed().as_millis() as u64,
    })
}

fn run_llama_cpp_printed_tool_probe() -> LocalModelCertificationProbe {
    blocked_certification_probe(
        "printed_tool_fallback",
        "llama.cpp/BitNet exact-route printed-tool probe is registered but requires a selected llama.cpp route before execution.",
    )
}

fn run_lmstudio_tool_probe() -> LocalModelCertificationProbe {
    blocked_certification_probe(
        "native_tool_calling",
        "LM Studio exact-route tool probe is registered but requires a live LM Studio server route before execution.",
    )
}

fn run_hosted_tool_probe() -> LocalModelCertificationProbe {
    blocked_certification_probe(
        "native_tool_calling",
        "Hosted exact-route tool probe is registered but requires explicit paid/API approval before execution.",
    )
}

async fn store_certification_probe(
    pool: &SqlitePool,
    profile_id: &str,
    route_runtime: &str,
    runtime_version: Option<&str>,
    model_name: &str,
    prompt_set_version: &str,
    hardware_profile_json: &str,
    probe: &LocalModelCertificationProbe,
) -> Result<(), String> {
    let model_tag = model_name.split_once(':').map(|(_, tag)| tag).unwrap_or("");
    let evidence_json = serde_json::json!({
        "evidence_label": probe.evidence_label,
        "latency_ms": probe.latency_ms,
        "runner": "more_ai_local_certification_runner"
    })
    .to_string();
    sqlx::query(
        "INSERT INTO local_model_runtime_certifications
           (certification_id, profile_id, route_runtime, runtime_version, model_name, model_tag,
            hardware_profile_json, prompt_set_version, capability_key, result,
            certification_level, evidence_json, tested_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'more_ai_tested', ?,
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    )
    .bind(format!(
        "cert:{}:{}:{}",
        profile_id,
        probe.capability_key,
        uuid::Uuid::new_v4()
    ))
    .bind(profile_id)
    .bind(route_runtime)
    .bind(runtime_version.unwrap_or(""))
    .bind(model_name)
    .bind(model_tag)
    .bind(hardware_profile_json)
    .bind(prompt_set_version)
    .bind(&probe.capability_key)
    .bind(&probe.result)
    .bind(evidence_json)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error storing certification probe: {e}"))?;
    Ok(())
}

async fn run_local_model_certification_impl(
    app: &AppHandle,
    pool: &SqlitePool,
    model_id: &str,
) -> Result<LocalModelCertificationResult, String> {
    sync_local_model_intelligence_from_manifest(app, pool).await?;
    let models = load_enriched_catalogue_models(app, pool).await?;
    let model = models
        .iter()
        .find(|candidate| candidate.id == model_id)
        .ok_or_else(|| format!("Local model profile not found: {model_id}"))?;
    let model_name = ollama_model_name_for_certification(model).ok_or_else(|| {
        format!(
            "Certification runner currently supports exact Ollama routes. {} uses {}.",
            model.label, model.runtime_target
        )
    })?;
    let profile_id = format!("local-profile:{}", model.id);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let status = super::ollama::check_ollama_status().await?;
    if status != "running" {
        return Err(format!(
            "Ollama must be running before certification. Current status: {status}"
        ));
    }
    let runtime_version = read_ollama_runtime_version(&client).await;
    let hardware = crate::commands::hardware_scan::latest_or_detect_system_profile(pool).await?;
    let hardware_profile_json = serde_json::json!({
        "ram_total_mb": hardware.ram_total_mb,
        "has_gpu": hardware.has_gpu,
        "vram_total_mb": hardware.vram_total_mb,
        "gpu_name": hardware.gpu_name
    })
    .to_string();
    let prompt_set_version = "local-cert-v1";

    let mut probes = Vec::new();
    probes.push(run_ollama_chat_probe(&client, &model_name).await?);
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "code_chat",
            "Write a tiny JavaScript function named add that returns a + b. Return only the function.",
            &["function", "add"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "code_refactor",
            "Refactor this JavaScript into clearer code and include the word refactored: function x(a,b){return a+b}",
            &["refactored"],
        )
        .await?,
    );
    probes.push(run_ollama_structured_json_probe(&client, &model_name).await?);
    probes.push(run_ollama_tool_probe(&client, &model_name).await?);
    probes.push(run_ollama_multi_tool_probe(&client, &model_name).await?);
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "agent_loop",
            "Describe a two-step agent loop and include the words observe and act.",
            &["observe", "act"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "planning",
            "Make a numbered three-step plan and include the word plan.",
            &["plan"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "repository_audit",
            "Give a brief code repository audit checklist and include the words risk and test.",
            &["risk", "test"],
        )
        .await?,
    );
    probes.push(blocked_certification_probe(
        "vision",
        "Vision certification requires an image-capable route and image payload; this local text route is blocked honestly.",
    ));
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "rag",
            "Using only this context: More AI stores registry facts locally. Answer what More AI stores and include the word locally.",
            &["locally"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "long_context",
            "Summarize this repeated marker in one sentence: alpha beta gamma. Include alpha and gamma.",
            &["alpha", "gamma"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "voice_assistant",
            "Write one short sentence suitable for text-to-speech and include the word ready.",
            &["ready"],
        )
        .await?,
    );
    probes.push(
        run_ollama_text_contains_probe(
            &client,
            &model_name,
            "swarm_participation",
            "Describe how one agent should hand work to another and include the word handoff.",
            &["handoff"],
        )
        .await?,
    );
    let mut route_probes: Vec<(&str, LocalModelCertificationProbe)> =
        probes.drain(..).map(|probe| ("ollama", probe)).collect();
    route_probes.push(("llama_cpp", run_llama_cpp_printed_tool_probe()));
    route_probes.push(("lm_studio", run_lmstudio_tool_probe()));
    route_probes.push(("hosted_api", run_hosted_tool_probe()));

    for (route_runtime, probe) in &route_probes {
        store_certification_probe(
            pool,
            &profile_id,
            route_runtime,
            runtime_version.as_deref(),
            &model_name,
            prompt_set_version,
            &hardware_profile_json,
            probe,
        )
        .await?;
    }
    let probes = route_probes.into_iter().map(|(_, probe)| probe).collect();

    Ok(LocalModelCertificationResult {
        profile_id,
        model_id: model.id.clone(),
        model_name,
        route_runtime: "ollama".to_string(),
        runtime_version,
        prompt_set_version: prompt_set_version.to_string(),
        probes,
    })
}

async fn build_ide_model_tool_readiness(
    app: &AppHandle,
    pool: &SqlitePool,
    model_id: &str,
) -> Result<IdeModelToolReadiness, String> {
    sync_local_model_intelligence_from_manifest(app, pool).await?;

    let selected = sqlx::query_as::<_, IdeModelRow>(
        "SELECT id, display_name, provider_type, model_name, source_class
         FROM models
         WHERE id = ?",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading selected IDE model: {e}"))?
    .ok_or_else(|| format!("IDE model not found: {model_id}"))?;

    let models = load_enriched_catalogue_models(app, pool).await?;
    let profile = crate::commands::hardware_scan::latest_or_detect_system_profile(pool).await?;
    let online_rows = load_online_recommendation_rows(pool)
        .await
        .unwrap_or_default();
    let recommended_local_model = local_recommendation_to_ide(
        select_certified_local_tool_recommendation(pool, &models, &profile)
            .await
            .or_else(|| {
                select_local_recommendation(
                    &models,
                    &profile,
                    "Local agent/tools",
                    &["native_tool_calling", "printed_tool_fallback"],
                    25,
                )
            }),
    );
    let recommended_online_model = online_recommendation_to_ide(select_online_recommendation(
        &online_rows,
        "Online agent/tools",
        "tools",
    ));

    let matched = find_catalogue_model_for_ide(&models, &selected);
    let profile_id = matched.map(|model| format!("local-profile:{}", model.id));
    let certified = match profile_id.as_deref() {
        Some(id) => has_passing_tool_certification(pool, id, &selected).await,
        None => false,
    };
    let is_local = is_local_llm_route(&selected);

    if selected.provider_type == "ollama" {
        if let Some(installed_tags) = live_ollama_model_names().await {
            if !installed_tags
                .iter()
                .any(|tag| ollama_tag_matches_model_name(tag, &selected.model_name))
            {
                let installed_summary = format_installed_ollama_tags(&installed_tags);
                let display_name = selected.display_name.clone();
                let model_name = selected.model_name.clone();
                let display_name_for_message = display_name.clone();
                return Ok(IdeModelToolReadiness {
                    model_id: selected.id,
                    display_name,
                    model_name: model_name.clone(),
                    provider_type: selected.provider_type,
                    source_class: selected.source_class,
                    registry_profile_id: profile_id,
                    mode_label: "Ollama tag missing".to_string(),
                    ide_tool_mode: "not_installed".to_string(),
                    tool_calling_status: "not_installed".to_string(),
                    certification_level: "not_installed".to_string(),
                    can_start_agent: false,
                    can_write: false,
                    warning_required: true,
                    warning_title: "Ollama model tag is not installed".to_string(),
                    warning_message: format!(
                        "More AI has a registry entry for '{}', but the running Ollama server does not list the exact tag '{}'. Select an installed tag or pull/import this model first.",
                        display_name_for_message, model_name
                    ),
                    evidence_label: format!("Live Ollama tags: {installed_summary}."),
                    evidence_notes: Some(
                        "Being visible in More AI means the model is known to the registry; Agent Mode still needs the exact runnable Ollama tag to exist in /api/tags.".to_string(),
                    ),
                    recommended_local_model,
                    recommended_online_model,
                    fallback_action_label: "Switch to Chat Coding".to_string(),
                });
            }
        }
    }

    if !is_local {
        let supports_tools = online_route_supports_tools(&selected.provider_type);
        let mode_label = if supports_tools {
            "Native Tool Agent"
        } else {
            "Chat Coding"
        };
        return Ok(IdeModelToolReadiness {
            model_id: selected.id,
            display_name: selected.display_name,
            model_name: selected.model_name,
            provider_type: selected.provider_type.clone(),
            source_class: selected.source_class,
            registry_profile_id: None,
            mode_label: mode_label.to_string(),
            ide_tool_mode: if supports_tools {
                "native_tool_calling".to_string()
            } else {
                "chat_only".to_string()
            },
            tool_calling_status: if supports_tools {
                "provider_route".to_string()
            } else {
                "unknown".to_string()
            },
            certification_level: if supports_tools {
                "online_provider_tools".to_string()
            } else {
                "chat_only".to_string()
            },
            can_start_agent: supports_tools,
            can_write: supports_tools,
            warning_required: !supports_tools,
            warning_title: "IDE tool support is not available".to_string(),
            warning_message: "This model can code in chat, but it is not certified to use IDE tools. Switch to Chat Coding mode or choose a tool-capable model."
                .to_string(),
            evidence_label: if supports_tools {
                "Hosted provider route supports tool calls."
            } else {
                "No tool-call route is registered for this provider."
            }
            .to_string(),
            evidence_notes: None,
            recommended_local_model,
            recommended_online_model,
            fallback_action_label: "Switch to Chat Coding".to_string(),
        });
    }

    let matched = matched.cloned();
    let ide_tool_mode = matched
        .as_ref()
        .map(|model| model.ide_tool_mode.clone())
        .unwrap_or_else(|| "chat_only".to_string());
    let tool_calling_status = matched
        .as_ref()
        .map(|model| model.tool_calling_status.clone())
        .unwrap_or_else(|| "unknown".to_string());
    let native_evidence = matched
        .as_ref()
        .and_then(|model| model.capability_matrix.get("native_tool_calling"));
    let fallback_evidence = matched
        .as_ref()
        .and_then(|model| model.capability_matrix.get("printed_tool_fallback"));
    let native_source_reported = native_evidence
        .map(|evidence| evidence_supports(evidence.status.as_str()))
        .unwrap_or(false);
    let guarded_fallback = ide_tool_mode == "printed_tool_fallback"
        || fallback_evidence
            .map(|evidence| evidence_supports(evidence.status.as_str()))
            .unwrap_or(false);

    let tool_notes = matched
        .as_ref()
        .and_then(|model| model.tool_calling_notes.clone())
        .or_else(|| fallback_evidence.and_then(|evidence| evidence.notes.clone()))
        .or_else(|| native_evidence.and_then(|evidence| evidence.notes.clone()));

    let (
        mode_label,
        certification_level,
        can_start_agent,
        can_write,
        warning_required,
        evidence_label,
        warning_message,
    ) = if certified {
        (
            "Certified Native Tool Agent",
            "certified_native_tool_agent",
            true,
            true,
            false,
            "More AI has a passing exact-route IDE tool certification for this model.",
            "",
        )
    } else if guarded_fallback {
        (
            "Guarded Tool Fallback",
            "guarded_tool_fallback",
            true,
            true,
            true,
            "Native IDE tools are not certified; More AI will use a slower one-action-at-a-time fallback.",
            "This model can code in chat, but it is not certified to use IDE tools. More AI can still try guarded fallback, where the model proposes one constrained action at a time.",
        )
    } else if native_source_reported {
        (
            "Agent Trial (source-reported tools)",
            "source_reported_unverified",
            true,
            true,
            true,
            "The source reports tool support, but this exact local route has not yet proved itself in the IDE.",
            "This model is not pre-certified, but you can test it directly in Agent Mode. If it fails, More AI will ask whether to remember it as chat-coding only.",
        )
    } else {
        (
            "Agent Trial (unverified)",
            "unverified_agent_trial",
            true,
            true,
            true,
            "No prior IDE tool evidence is registered for this local model.",
            "This model has not been tested in the IDE yet. You can try Agent Mode now; if it fails, More AI will ask whether to remember it as chat-coding only.",
        )
    };

    Ok(IdeModelToolReadiness {
        model_id: selected.id,
        display_name: selected.display_name,
        model_name: selected.model_name,
        provider_type: selected.provider_type,
        source_class: selected.source_class,
        registry_profile_id: profile_id,
        mode_label: mode_label.to_string(),
        ide_tool_mode,
        tool_calling_status,
        certification_level: certification_level.to_string(),
        can_start_agent,
        can_write,
        warning_required,
        warning_title: if can_start_agent {
            "IDE tool support is unverified".to_string()
        } else {
            "Use Chat Coding for this model".to_string()
        },
        warning_message: warning_message.to_string(),
        evidence_label: evidence_label.to_string(),
        evidence_notes: tool_notes,
        recommended_local_model,
        recommended_online_model,
        fallback_action_label: "Switch to Chat Coding".to_string(),
    })
}

pub(crate) async fn build_dugbee_model_recommendation(
    app: &AppHandle,
    pool: &SqlitePool,
) -> Result<String, String> {
    sync_local_model_intelligence_from_manifest(app, pool).await?;
    let models = load_enriched_catalogue_models(app, pool).await?;
    let profile = crate::commands::hardware_scan::latest_or_detect_system_profile(pool).await?;
    let online_rows = load_online_recommendation_rows(pool)
        .await
        .unwrap_or_default();

    let local_chat = select_local_recommendation(&models, &profile, "Local chat", &["chat"], 30);
    let local_tools = select_local_recommendation(
        &models,
        &profile,
        "Local agent/tools",
        &["native_tool_calling", "printed_tool_fallback"],
        25,
    );
    let local_code =
        select_local_recommendation(&models, &profile, "Local coding", &["code_chat"], 30);
    let local_docs =
        select_local_recommendation(&models, &profile, "Local documents", &["document_chat"], 25);
    let local_vision =
        select_local_recommendation(&models, &profile, "Local vision", &["vision"], 30);
    let local_image =
        select_local_recommendation(&models, &profile, "Local image", &["image_generation"], 30);
    let local_audio = select_local_recommendation(
        &models,
        &profile,
        "Local audio/music",
        &["music_generation"],
        30,
    );
    let local_video =
        select_local_recommendation(&models, &profile, "Local video", &["video_generation"], 30);

    let online_chat = select_online_recommendation(&online_rows, "Online chat", "chat");
    let online_tools = select_online_recommendation(&online_rows, "Online agent/tools", "tools");
    let online_code = select_online_recommendation(&online_rows, "Online coding", "code");
    let online_docs = select_online_recommendation(&online_rows, "Online documents", "documents");
    let online_vision = select_online_recommendation(&online_rows, "Online vision", "vision");

    let hardware_note = local_chat
        .as_ref()
        .or(local_code.as_ref())
        .or(local_tools.as_ref())
        .map(|rec| rec.hardware.clone())
        .unwrap_or_else(|| {
            if profile.has_gpu {
                format!(
                    "{} GB RAM, {} GB VRAM",
                    profile.ram_total_mb / 1024,
                    profile.vram_total_mb / 1024
                )
            } else {
                format!(
                    "{} GB RAM, CPU-only or no discrete GPU detected",
                    profile.ram_total_mb / 1024
                )
            }
        });

    let vision_note = if local_vision.is_none() {
        "Local vision: no general local vision LLM is registered as a good fit; use the online vision option for visual Q&A, or add a curated VLM."
            .to_string()
    } else {
        format_local_recommendation(local_vision.as_ref(), "Local vision")
    };
    let media_online_note =
        "Online media: the current online catalog is LLM-focused; use configured hosted media providers when added, otherwise prefer the local image/audio/video models above.";

    Ok(format!(
        "I checked your Local Model Registry against this hardware: {hardware_note}.\n\n\
Local picks for this computer:\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\n\
Online LLM options:\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\
- {}\n\n\
Guidance:\n\
- Start with the good-fit local chat/code/tool model first.\n\
- Add image, audio, or video only when the hardware fit is good or acceptable.\n\
- Tool calls not verified means the model may code in chat but should not be trusted for full IDE automation until certification passes.\n\
- {media_online_note}",
        format_local_recommendation(local_chat.as_ref(), "Local chat"),
        format_local_recommendation(local_tools.as_ref(), "Local agent/tools"),
        format_local_recommendation(local_code.as_ref(), "Local coding"),
        format_local_recommendation(local_docs.as_ref(), "Local documents"),
        vision_note,
        format_local_recommendation(local_image.as_ref(), "Local image"),
        format_local_recommendation(local_audio.as_ref(), "Local audio/music"),
        format_local_recommendation(local_video.as_ref(), "Local video"),
        format_online_recommendation(online_chat.as_ref(), "Online chat"),
        format_online_recommendation(online_tools.as_ref(), "Online agent/tools"),
        format_online_recommendation(online_code.as_ref(), "Online coding"),
        format_online_recommendation(online_docs.as_ref(), "Online documents"),
        format_online_recommendation(online_vision.as_ref(), "Online vision"),
    ))
}

async fn build_dugbee_model_recommendation_cards(
    app: &AppHandle,
    pool: &SqlitePool,
    request: Option<&DugBeeModelRecommendationRequest>,
) -> Result<DugBeeModelRecommendationResponse, String> {
    sync_local_model_intelligence_from_manifest(app, pool).await?;
    let models = load_enriched_catalogue_models(app, pool).await?;
    let profile = crate::commands::hardware_scan::latest_or_detect_system_profile(pool).await?;
    let online_rows = load_online_recommendation_rows(pool)
        .await
        .unwrap_or_default();
    let target = dugbee_recommendation_target(request);

    let local_chat =
        select_local_recommendation(&models, &profile, "Best local chat", &["chat"], 30);
    let local_tools = select_local_recommendation(
        &models,
        &profile,
        "Best local tool/agent",
        &["native_tool_calling", "printed_tool_fallback"],
        25,
    );
    let local_code =
        select_local_recommendation(&models, &profile, "Best local coding", &["code_chat"], 30);
    let local_docs = select_local_recommendation(
        &models,
        &profile,
        "Best local documents",
        &["document_chat"],
        25,
    );
    let local_vision =
        select_local_recommendation(&models, &profile, "Best local vision", &["vision"], 30);
    let local_image = select_local_recommendation(
        &models,
        &profile,
        "Best local image",
        &["image_generation"],
        30,
    );
    let local_audio = select_local_recommendation(
        &models,
        &profile,
        "Best local audio/music",
        &["music_generation"],
        30,
    );
    let local_video = select_local_recommendation(
        &models,
        &profile,
        "Best local video",
        &["video_generation"],
        30,
    );

    let online_chat = select_online_recommendation(&online_rows, "Best online chat", "chat");
    let online_tools =
        select_online_recommendation(&online_rows, "Best online tool/agent", "tools");
    let online_code = select_online_recommendation(&online_rows, "Best online coding", "code");
    let online_docs =
        select_online_recommendation(&online_rows, "Best online documents", "documents");
    let online_vision = select_online_recommendation(&online_rows, "Best online vision", "vision");

    let hardware_summary = if profile.has_gpu {
        format!(
            "{} GB RAM, {} GB VRAM detected.",
            profile.ram_total_mb / 1024,
            profile.vram_total_mb / 1024
        )
    } else {
        format!(
            "{} GB RAM, CPU-only or no discrete GPU detected.",
            profile.ram_total_mb / 1024
        )
    };

    let (local_primary, local_category) = match target {
        DugBeeRecommendationTarget::Tools => (
            local_tools
                .as_ref()
                .or(local_code.as_ref())
                .or(local_chat.as_ref()),
            "Local Tool Agent",
        ),
        DugBeeRecommendationTarget::Code => (
            local_code
                .as_ref()
                .or(local_tools.as_ref())
                .or(local_chat.as_ref()),
            "Local Coding",
        ),
        DugBeeRecommendationTarget::Documents => (
            local_docs.as_ref().or(local_chat.as_ref()),
            "Local Documents",
        ),
        DugBeeRecommendationTarget::Vision => (
            local_vision.as_ref().or(local_chat.as_ref()),
            "Local Vision",
        ),
        DugBeeRecommendationTarget::Image => {
            (local_image.as_ref().or(local_chat.as_ref()), "Local Image")
        }
        DugBeeRecommendationTarget::Audio => (
            local_audio.as_ref().or(local_chat.as_ref()),
            "Local Audio/Music",
        ),
        DugBeeRecommendationTarget::Video => {
            (local_video.as_ref().or(local_chat.as_ref()), "Local Video")
        }
        DugBeeRecommendationTarget::Chat => (
            local_chat
                .as_ref()
                .or(local_tools.as_ref())
                .or(local_code.as_ref()),
            "Local Chat",
        ),
    };
    let (online_primary, online_category) = match target {
        DugBeeRecommendationTarget::Tools => (
            online_tools
                .as_ref()
                .or(online_code.as_ref())
                .or(online_chat.as_ref()),
            "Online Tool Agent",
        ),
        DugBeeRecommendationTarget::Code => (
            online_code
                .as_ref()
                .or(online_tools.as_ref())
                .or(online_chat.as_ref()),
            "Online Coding",
        ),
        DugBeeRecommendationTarget::Documents => (
            online_docs.as_ref().or(online_chat.as_ref()),
            "Online Documents",
        ),
        DugBeeRecommendationTarget::Vision => (
            online_vision.as_ref().or(online_chat.as_ref()),
            "Online Vision",
        ),
        DugBeeRecommendationTarget::Image
        | DugBeeRecommendationTarget::Audio
        | DugBeeRecommendationTarget::Video
        | DugBeeRecommendationTarget::Chat => (online_chat.as_ref(), "Online Chat"),
    };

    let local_option = local_recommendation_card(
        "local-primary",
        local_primary,
        local_category,
        "Use Local Instead",
    );
    let online_option = online_recommendation_card(
        "online-primary",
        online_primary,
        online_category,
        "Use Online Instead",
    );

    let category_winners: Vec<_> = [
        local_recommendation_card("local-chat", local_chat.as_ref(), "Chat", "Install"),
        local_recommendation_card("local-tools", local_tools.as_ref(), "Tool Agent", "Install"),
        local_recommendation_card("local-code", local_code.as_ref(), "Coding", "Install"),
        local_recommendation_card("local-docs", local_docs.as_ref(), "Documents", "Install"),
        local_recommendation_card("local-vision", local_vision.as_ref(), "Vision", "Install"),
        local_recommendation_card("local-image", local_image.as_ref(), "Image", "Install"),
        local_recommendation_card(
            "local-audio",
            local_audio.as_ref(),
            "Audio/Music",
            "Install",
        ),
        local_recommendation_card("local-video", local_video.as_ref(), "Video", "Install"),
        online_recommendation_card(
            "online-tools",
            online_tools.as_ref(),
            "Online Tool Agent",
            "Use Online Instead",
        ),
        online_recommendation_card(
            "online-docs",
            online_docs.as_ref(),
            "Online Documents",
            "Use Online Instead",
        ),
        online_recommendation_card(
            "online-vision",
            online_vision.as_ref(),
            "Online Vision",
            "Use Online Instead",
        ),
    ]
    .into_iter()
    .flatten()
    .collect();

    let summary = format!(
        "I checked your Local Model Registry and online catalog against this hardware: {hardware_summary}"
    );
    let mut guidance = dugbee_request_guidance(request);
    guidance.extend(vec![
        "Start with a good-fit local model when privacy, offline use, or zero token cost matters."
            .to_string(),
        "Use the online option when you need stronger reasoning, verified tool calling, or the local hardware fit is weak."
            .to_string(),
        "Coding skill is not the same as IDE tool certification; write-capable automation needs a passing probe."
            .to_string(),
    ]);

    Ok(DugBeeModelRecommendationResponse {
        summary,
        hardware_summary,
        local_option,
        online_option,
        category_winners,
        guidance,
    })
}

async fn refresh_curated_model_manifest_impl(app: &AppHandle) -> Result<String, String> {
    let (current, _) = load_curated_model_manifest(app);
    let source_url = current
        .refresh_source_url
        .ok_or_else(|| "No trusted manifest refresh URL is configured.".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("MoreAI/1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let raw = client
        .get(&source_url)
        .send()
        .await
        .map_err(|e| format!("Model manifest refresh failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Model manifest download failed: {e}"))?;
    let parsed: CuratedModelManifest =
        serde_json::from_str(&raw).map_err(|e| format!("Model manifest parse failed: {e}"))?;
    if parsed.models.is_empty() || parsed.defaults_by_category.is_empty() {
        return Err("Downloaded model manifest did not contain usable model metadata.".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data directory: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create app data directory: {e}"))?;
    let target = dir.join("model_manifest.current.json");
    fs::write(&target, raw).map_err(|e| format!("Could not save model manifest: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Return all catalogue models grouped by category, sorted by pinned-first then downloads.
#[tauri::command]
pub async fn list_catalogue_models(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<CatalogueModel>, String> {
    sync_local_model_intelligence_from_manifest(&app, &state.pool).await?;
    let (manifest, manifest_source) = load_curated_model_manifest(&app);
    let by_key = manifest_by_key(&manifest);
    let rows = sqlx::query_as::<_, CatalogueDbRow>(
        "SELECT id, category, label, description, size_label, source,
                hf_repo, ollama_name, downloads, last_refreshed, pinned,
                deprecation_status, replacement_model_id
         FROM model_catalogue
         WHERE COALESCE(deprecation_status, 'active') NOT IN ('deprecated', 'sunset')
         ORDER BY category,
                  pinned DESC,
                  CASE WHEN label LIKE '% · Q%' THEN 1 ELSE 0 END,
                  downloads DESC",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| enrich_catalogue_row(row, &manifest, &by_key, &manifest_source))
        .filter(|model| !matches!(model.deprecation_status.as_str(), "deprecated" | "sunset"))
        .collect())
}

#[tauri::command]
pub async fn dugbee_recommend_models_for_system(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    build_dugbee_model_recommendation(&app, &state.pool).await
}

#[tauri::command]
pub async fn dugbee_recommend_model_cards_for_system(
    app: AppHandle,
    state: State<'_, AppState>,
    request: Option<DugBeeModelRecommendationRequest>,
) -> Result<DugBeeModelRecommendationResponse, String> {
    build_dugbee_model_recommendation_cards(&app, &state.pool, request.as_ref()).await
}

#[tauri::command]
pub async fn get_ide_model_tool_readiness(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<IdeModelToolReadiness, String> {
    build_ide_model_tool_readiness(&app, &state.pool, &model_id).await
}

#[tauri::command]
pub async fn run_local_model_certification(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<LocalModelCertificationResult, String> {
    run_local_model_certification_impl(&app, &state.pool, &model_id).await
}

#[tauri::command]
pub async fn list_local_model_registry_refresh_runs(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LocalModelRegistryRefreshRun>, String> {
    sync_local_model_intelligence_from_manifest(&app, &state.pool).await?;
    let rows = sqlx::query(
        "SELECT run_id, source_name, source_url, status, models_seen, facts_changed,
                warnings_json, started_at, completed_at
         FROM local_model_registry_refresh_runs
         ORDER BY COALESCE(completed_at, started_at) DESC
         LIMIT 12",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error reading registry refresh runs: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| {
            use sqlx::Row;
            LocalModelRegistryRefreshRun {
                run_id: row.try_get("run_id").unwrap_or_default(),
                source_name: row.try_get("source_name").unwrap_or_default(),
                source_url: row.try_get("source_url").ok().flatten(),
                status: row
                    .try_get("status")
                    .unwrap_or_else(|_| "unknown".to_string()),
                models_seen: row.try_get("models_seen").unwrap_or(0),
                facts_changed: row.try_get("facts_changed").unwrap_or(0),
                warnings_json: row.try_get("warnings_json").ok().flatten(),
                started_at: row.try_get("started_at").unwrap_or_default(),
                completed_at: row.try_get("completed_at").ok().flatten(),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn verify_catalogue_model_source(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<CatalogueSourceVerificationResult, String> {
    verify_catalogue_model_source_impl(&app, &state.pool, &model_id).await
}

#[tauri::command]
pub async fn run_model_registry_refresh_jobs(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RegistryRefreshJobsResult, String> {
    run_model_registry_refresh_jobs_impl(&app, &state.pool).await
}

/// Refresh the trusted curated model manifest into app data. The bundled fallback
/// remains available for offline installs and failed refreshes.
#[tauri::command]
pub async fn refresh_curated_model_manifest(app: AppHandle) -> Result<String, String> {
    refresh_curated_model_manifest_impl(&app).await
}

/// Refresh one category from its upstream source (HF Hub or Ollama library).
/// Returns the number of new models added.
#[tauri::command]
pub async fn refresh_catalogue_category(
    app: AppHandle,
    category: String,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    if let Err(e) = refresh_curated_model_manifest_impl(&app).await {
        eprintln!("[catalogue] Curated model manifest refresh skipped: {e}");
    }
    if let Some(tag) = pipeline_tag_for(&category) {
        refresh_from_hf(&category, tag, &state.pool).await
    } else if let Some(q) = ollama_query_for(&category) {
        refresh_from_ollama(&category, q, &state.pool).await
    } else {
        Err(format!("Unknown category: {category}"))
    }
}

async fn refresh_from_hf(
    category: &str,
    pipeline_tag: &str,
    pool: &SqlitePool,
) -> Result<usize, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("MoreAI/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!(
        "https://huggingface.co/api/models?pipeline_tag={}&sort=downloads&direction=-1&limit=30&full=false",
        pipeline_tag
    );

    let models: Vec<HfApiModel> = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("HF API unreachable: {e}"))?
        .json()
        .await
        .map_err(|e| format!("HF API parse error: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    let mut added = 0usize;

    // Collect IDs returned by this refresh
    let mut returned_ids: Vec<String> = Vec::new();

    for m in &models {
        let id = slug(&m.id);
        returned_ids.push(id.clone());

        // Author/model-name split for label
        let label =
            m.id.split('/')
                .next_back()
                .unwrap_or(&m.id)
                .replace(['-', '_'], " ")
                .split_whitespace()
                .map(|w| {
                    let mut c = w.chars();
                    match c.next() {
                        None => String::new(),
                        Some(f) => f.to_uppercase().to_string() + c.as_str(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");

        let downloads = m.downloads.unwrap_or(0);

        let rows = sqlx::query(
            "INSERT INTO model_catalogue (id, category, label, description, size_label, source, hf_repo, downloads, last_refreshed, pinned)
             VALUES (?, ?, ?, '', '', 'huggingface', ?, ?, ?, 0)
             ON CONFLICT(id, category) DO UPDATE SET
               downloads      = excluded.downloads,
               last_refreshed = excluded.last_refreshed
             WHERE pinned = 0"
        )
        .bind(&id).bind(category).bind(&label).bind(&m.id).bind(downloads).bind(&now)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

        if rows.rows_affected() > 0 {
            added += 1;
        }
    }

    // Remove stale non-pinned rows that no longer appear in the API response
    if !returned_ids.is_empty() {
        let placeholders = returned_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let query_str = format!(
            "DELETE FROM model_catalogue WHERE category = ? AND pinned = 0 AND id NOT IN ({})",
            placeholders
        );
        let mut q = sqlx::query(&query_str).bind(category);
        for id in &returned_ids {
            q = q.bind(id);
        }
        q.execute(pool)
            .await
            .map_err(|e| format!("DB cleanup error: {e}"))?;
    }

    Ok(added)
}

async fn refresh_from_ollama(
    category: &str,
    query: &str,
    pool: &SqlitePool,
) -> Result<usize, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("MoreAI/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!("https://ollama.com/api/search?q={}&p=1&per_page=30", query);

    let result: OllamaSearchResult = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Ollama library unreachable: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Ollama library parse error: {e}"))?;

    let models = result.models.unwrap_or_default();
    let now = chrono::Utc::now().to_rfc3339();
    let mut added = 0usize;
    let mut returned_ids: Vec<String> = Vec::new();

    for m in &models {
        // Each Ollama model may have multiple size tags — create one row per tag
        let tags = m.tags.as_deref().unwrap_or_default();
        let non_cloud: Vec<_> = tags.iter().filter(|t| !t.name.contains("cloud")).collect();
        if !tags.is_empty() && non_cloud.is_empty() {
            continue;
        }
        let effective_tags: Vec<_> = if non_cloud.is_empty() {
            vec![("latest".to_string(), 0i64)]
        } else {
            non_cloud
                .iter()
                .map(|t| (t.name.clone(), t.size.unwrap_or(0)))
                .collect()
        };

        for (tag, size_bytes) in &effective_tags {
            let ollama_name = format!("{}:{}", m.name, tag);
            let id = slug(&ollama_name);
            returned_ids.push(id.clone());

            let label = if *tag == "latest" {
                m.name
                    .replace(['-', '_'], " ")
                    .split_whitespace()
                    .map(|w| {
                        let mut c = w.chars();
                        match c.next() {
                            None => String::new(),
                            Some(f) => f.to_uppercase().to_string() + c.as_str(),
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                format!("{} {}", m.name.replace(['-', '_'], " "), tag.to_uppercase())
            };

            let description = m.description.clone().unwrap_or_default();
            let size_label = if *size_bytes > 0 {
                format_size(*size_bytes)
            } else {
                String::new()
            };
            let downloads = m.pulls.unwrap_or(0);

            let rows = sqlx::query(
                "INSERT INTO model_catalogue (id, category, label, description, size_label, source, ollama_name, downloads, last_refreshed, pinned)
                 VALUES (?, ?, ?, ?, ?, 'ollama', ?, ?, ?, 0)
                 ON CONFLICT(id, category) DO UPDATE SET
                   downloads      = excluded.downloads,
                   last_refreshed = excluded.last_refreshed
                 WHERE pinned = 0"
            )
            .bind(&id).bind(category).bind(&label).bind(&description).bind(&size_label)
            .bind(&ollama_name).bind(downloads).bind(&now)
            .execute(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?;

            if rows.rows_affected() > 0 {
                added += 1;
            }
        }
    }

    // Remove stale non-pinned rows
    if !returned_ids.is_empty() {
        let placeholders = returned_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let query_str = format!(
            "DELETE FROM model_catalogue WHERE category = ? AND pinned = 0 AND id NOT IN ({})",
            placeholders
        );
        let mut q = sqlx::query(&query_str).bind(category);
        for id in &returned_ids {
            q = q.bind(id);
        }
        q.execute(pool)
            .await
            .map_err(|e| format!("DB cleanup error: {e}"))?;
    }

    Ok(added)
}

/// Search the Ollama library live. Returns transient CatalogueModel records — not persisted to DB.
/// Cloud-hosted models (tag names containing "cloud") are excluded.
#[tauri::command]
pub async fn search_ollama_library(
    app: AppHandle,
    query: String,
) -> Result<Vec<CatalogueModel>, String> {
    let (manifest, manifest_source) = load_curated_model_manifest(&app);
    let by_key = manifest_by_key(&manifest);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("MoreAI/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let result: OllamaSearchResult = client
        .get("https://ollama.com/api/search")
        .query(&[("q", query.as_str()), ("p", "1"), ("per_page", "30")])
        .send()
        .await
        .map_err(|e| format!("Ollama library unreachable: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Ollama library parse error: {e}"))?;

    let models = result.models.unwrap_or_default();
    let mut out: Vec<CatalogueModel> = Vec::new();

    for m in &models {
        let tags = m.tags.as_deref().unwrap_or_default();
        let non_cloud: Vec<_> = tags.iter().filter(|t| !t.name.contains("cloud")).collect();
        if !tags.is_empty() && non_cloud.is_empty() {
            continue;
        }
        let effective_tags: Vec<_> = if non_cloud.is_empty() {
            vec![("latest".to_string(), 0i64)]
        } else {
            non_cloud
                .iter()
                .map(|t| (t.name.clone(), t.size.unwrap_or(0)))
                .collect()
        };

        for (tag, size_bytes) in &effective_tags {
            let ollama_name = format!("{}:{}", m.name, tag);
            let id = slug(&ollama_name);
            let label = if *tag == "latest" {
                m.name
                    .replace(['-', '_'], " ")
                    .split_whitespace()
                    .map(|w| {
                        let mut c = w.chars();
                        match c.next() {
                            None => String::new(),
                            Some(f) => f.to_uppercase().to_string() + c.as_str(),
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                format!("{} {}", m.name.replace(['-', '_'], " "), tag.to_uppercase())
            };
            let description = m.description.clone().unwrap_or_default();
            let size_label = if *size_bytes > 0 {
                format_size(*size_bytes)
            } else {
                String::new()
            };
            let downloads = m.pulls.unwrap_or(0);
            let row = CatalogueDbRow {
                id,
                category: "Chat Models".to_string(),
                label,
                description,
                size_label,
                source: "ollama".to_string(),
                hf_repo: None,
                ollama_name: Some(ollama_name),
                downloads,
                last_refreshed: None,
                pinned: 0,
                deprecation_status: Some("active".to_string()),
                replacement_model_id: None,
            };
            out.push(enrich_catalogue_row(
                row,
                &manifest,
                &by_key,
                &manifest_source,
            ));
        }
    }

    Ok(out)
}
