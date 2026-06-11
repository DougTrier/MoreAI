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
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

// ── Public model record returned to the frontend ─────────────────────────────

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
    pub deprecation_status: String,
    pub recommended_replacement: Option<String>,
    pub refresh_source_url: Option<String>,
    pub manifest_source: String,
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
        if let Some(model) = repo.split('/').last() {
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
    let source_url = meta.source_url.or_else(|| default_source_url(&row));
    let deprecation_status =
        normalize_deprecation_status(row.deprecation_status.clone().or(meta.deprecation_status));
    let requires_gpu = meta.requires_gpu.unwrap_or_else(|| {
        matches!(
            row.category.as_str(),
            "Image Generation" | "Video Generation" | "Music Generation"
        )
    });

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
            .or_else(|| manifest.last_updated.clone()),
        deprecation_status,
        recommended_replacement: row.replacement_model_id.or(meta.recommended_replacement),
        refresh_source_url: manifest.refresh_source_url.clone(),
        manifest_source: manifest_source.to_string(),
    }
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
                .last()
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
