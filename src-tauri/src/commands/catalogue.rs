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
use tauri::State;

// ── Public model record returned to the frontend ─────────────────────────────

#[derive(Serialize, sqlx::FromRow, Clone)]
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

// ── Commands ──────────────────────────────────────────────────────────────────

/// Return all catalogue models grouped by category, sorted by pinned-first then downloads.
#[tauri::command]
pub async fn list_catalogue_models(
    state: State<'_, AppState>,
) -> Result<Vec<CatalogueModel>, String> {
    sqlx::query_as::<_, CatalogueModel>(
        "SELECT id, category, label, description, size_label, source,
                hf_repo, ollama_name, downloads, last_refreshed, pinned
         FROM model_catalogue
         ORDER BY category,
                  pinned DESC,
                  CASE WHEN label LIKE '% · Q%' THEN 1 ELSE 0 END,
                  downloads DESC",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))
}

/// Refresh one category from its upstream source (HF Hub or Ollama library).
/// Returns the number of new models added.
#[tauri::command]
pub async fn refresh_catalogue_category(
    category: String,
    state: State<'_, AppState>,
) -> Result<usize, String> {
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
pub async fn search_ollama_library(query: String) -> Result<Vec<CatalogueModel>, String> {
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
            out.push(CatalogueModel {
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
            });
        }
    }

    Ok(out)
}
