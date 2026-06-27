// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! growth.rs — Phase 13: Growth & Distribution Engine
//!
//! V1 scope: AI-powered worker actions for SEO, repurposing, quality scoring,
//! and structured export packages. All generation is local or via registered
//! cloud model — no external platform publishing in V1.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashMap;
use tauri::State;
use uuid::Uuid;

use crate::key_store;

// ─────────────────────────────────────────────
// Shared LLM call helper (non-streaming)
// ─────────────────────────────────────────────

async fn llm_call(
    system: &str,
    user: &str,
    model_id: &str,
    state: &crate::AppState,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT endpoint_url, model_name, api_key_ref FROM models WHERE id = ?1 LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{}' not found", model_id))?;

    let endpoint: String = row.try_get("endpoint_url").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();

    let api_key = if !api_key_ref.is_empty() {
        key_store::retrieve_key(&api_key_ref)
            .await
            .unwrap_or_default()
    } else {
        String::new()
    };

    let client = reqwest::Client::new();

    if endpoint.contains("anthropic.com") {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 4096,
            "system": system,
            "messages": [{"role": "user", "content": user}]
        });
        let resp = client
            .post(format!("{}/messages", endpoint.trim_end_matches('/')))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["content"][0]["text"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected Anthropic response: {}", json))
    } else {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 4096,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user}
            ]
        });
        let resp = client
            .post(format!(
                "{}/chat/completions",
                endpoint.trim_end_matches('/')
            ))
            .header("Authorization", format!("Bearer {}", api_key))
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected OpenAI response: {}", json))
    }
}

fn strip_fences(s: &str) -> String {
    let s = s.trim();
    let s = if s.starts_with("```json") {
        &s[7..]
    } else if s.starts_with("```") {
        &s[3..]
    } else {
        s
    };
    let s = if s.ends_with("```") {
        &s[..s.len() - 3]
    } else {
        s
    };
    s.trim().to_string()
}

// ─────────────────────────────────────────────
// Run record
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GrowthRun {
    pub id: String,
    pub pipeline: String,
    pub status: String,
    pub inputs_json: String,
    pub steps_json: String,
    pub outputs_json: String,
    pub manifest_json: Option<String>,
    pub export_path: Option<String>,
    pub model_id: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GrowthStep {
    pub step: String,
    pub status: String, // pending | running | completed | failed
    pub output: Option<String>,
    pub error: Option<String>,
    pub duration_ms: Option<u64>,
}

// ─────────────────────────────────────────────
// 13A — Keyword Research (AI-estimated, V1)
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct KeywordResearchResult {
    pub topic_clusters: Vec<String>,
    pub keywords: Vec<KeywordEntry>,
    pub content_angles: Vec<String>,
    // Not in the model's JSON output — set by the handler after parsing.
    #[serde(default)]
    pub data_label: String,
}

#[derive(Serialize, Deserialize)]
pub struct KeywordEntry {
    pub keyword: String,
    pub relevance: String, // high | medium | low
    pub intent: String,    // informational | commercial | navigational | transactional
}

#[tauri::command]
pub async fn keyword_research(
    topic: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<KeywordResearchResult, String> {
    let system = "You are an SEO keyword research expert. You generate structured keyword research based on topic analysis. Respond ONLY with valid JSON — no markdown, no explanation.";
    let user = format!(
        r#"Topic: {}

Generate SEO keyword research. Return JSON with this exact structure:
{{
  "topic_clusters": ["cluster1", "cluster2", "cluster3"],
  "keywords": [
    {{"keyword": "...", "relevance": "high|medium|low", "intent": "informational|commercial|navigational|transactional"}},
    ...10-15 keywords total...
  ],
  "content_angles": ["angle1", "angle2", "angle3", "angle4", "angle5"]
}}"#,
        topic
    );

    let raw = llm_call(&system, &user, &model_id, &state).await?;
    let json_str = strip_fences(&raw);
    let mut result: KeywordResearchResult = serde_json::from_str(&json_str)
        .map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))?;
    result.data_label = "Estimated — AI-generated, no live search API".to_string();
    Ok(result)
}

// ─────────────────────────────────────────────
// 13A — SEO Optimize
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct SeoOptimizeResult {
    pub title_variants: Vec<String>,
    pub meta_description: String,
    pub tags: Vec<String>,
    pub keyword_density_notes: String,
    pub h1_suggestion: String,
}

#[tauri::command]
pub async fn optimize_seo(
    content: String,
    keywords: Vec<String>,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<SeoOptimizeResult, String> {
    let kw_list = keywords.join(", ");
    let system = "You are an expert SEO optimizer. Respond ONLY with valid JSON — no markdown, no explanation.";
    let user = format!(
        r#"Content:
---
{}
---
Target keywords: {}

Generate SEO optimization. Return JSON:
{{
  "title_variants": ["title1", "title2", "title3"],
  "meta_description": "...(max 160 chars)...",
  "tags": ["tag1", "tag2", ...up to 12 tags...],
  "keyword_density_notes": "brief note on keyword placement",
  "h1_suggestion": "Best H1 heading for this content"
}}"#,
        crate::text_utils::truncate_bytes(&content, 3000),
        kw_list
    );

    let raw = llm_call(&system, &user, &model_id, &state).await?;
    let json_str = strip_fences(&raw);
    serde_json::from_str(&json_str).map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))
}

// ─────────────────────────────────────────────
// 13B — Content Repurposing
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct RepurposeResult {
    pub article: Option<String>,
    pub linkedin_post: Option<String>,
    pub twitter_thread: Option<Vec<String>>,
    pub email_newsletter: Option<String>,
    pub youtube_description: Option<String>,
}

#[tauri::command]
pub async fn repurpose_content(
    content: String,
    formats: Vec<String>, // ["article","linkedin","twitter","email","youtube_description"]
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<RepurposeResult, String> {
    let formats_spec = formats.iter().map(|f| match f.as_str() {
        "article"            => r#""article": "full SEO article (600-800 words)""#,
        "linkedin"           => r#""linkedin_post": "LinkedIn post max 3000 chars, professional tone""#,
        "twitter"            => r#""twitter_thread": ["tweet1 (max 280 chars)", "tweet2", ...]  (3-7 tweets)""#,
        "email"              => r#""email_newsletter": "plain text email with subject line embedded as first line""#,
        "youtube_description"=> r#""youtube_description": "YouTube description with chapters template and tags section""#,
        _                    => "",
    }).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(",\n  ");

    let system = "You are a content repurposing expert. Transform source content into the requested formats. Respond ONLY with valid JSON — no markdown wrapper.";
    let user = format!(
        r#"Source content:
---
{}
---

Repurpose into these formats. Return JSON with only the requested keys:
{{
  {}
}}"#,
        crate::text_utils::truncate_bytes(&content, 4000),
        formats_spec
    );

    let raw = llm_call(&system, &user, &model_id, &state).await?;
    let json_str = strip_fences(&raw);
    serde_json::from_str(&json_str).map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))
}

// ─────────────────────────────────────────────
// 13G — Content Quality Scoring
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct QualityScore {
    pub overall: f32, // 0.0–1.0
    pub seo: f32,
    pub readability: f32,
    pub brand_alignment: f32,
    pub ai_search_structure: f32,
    pub improvements: Vec<ImprovementNote>,
    pub passed_gate: bool, // overall >= threshold
    pub threshold_used: f32,
}

#[derive(Serialize, Deserialize)]
pub struct ImprovementNote {
    pub dimension: String,
    pub priority: String, // high | medium | low
    pub note: String,
}

#[tauri::command]
pub async fn score_content(
    content: String,
    keywords: Vec<String>,
    threshold: f32,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<QualityScore, String> {
    let kw_list = keywords.join(", ");
    let system = "You are a content quality evaluator. Score content across four dimensions and produce specific improvement notes. Respond ONLY with valid JSON.";
    let user = format!(
        r#"Content to score:
---
{}
---
Target keywords: {}
Quality threshold: {}

Score this content. Return JSON:
{{
  "overall": 0.00-1.00,
  "seo": 0.00-1.00,
  "readability": 0.00-1.00,
  "brand_alignment": 0.00-1.00,
  "ai_search_structure": 0.00-1.00,
  "improvements": [
    {{"dimension": "seo|readability|brand_alignment|ai_search_structure", "priority": "high|medium|low", "note": "specific actionable fix"}}
  ]
}}

Scoring criteria:
- seo: keyword presence in title/H1/first 100 words, meta-worthy length, tag-worthy content
- readability: sentence length variance, active voice, clear structure, appropriate grade level
- brand_alignment: professional tone, consistent voice, audience-appropriate language
- ai_search_structure: key points early, question-phrased subheadings, scannable format"#,
        crate::text_utils::truncate_bytes(&content, 3000),
        kw_list,
        threshold
    );

    let raw = llm_call(&system, &user, &model_id, &state).await?;
    let json_str = strip_fences(&raw);
    let mut result: serde_json::Value = serde_json::from_str(&json_str)
        .map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))?;

    let overall = result["overall"].as_f64().unwrap_or(0.0) as f32;
    result["passed_gate"] = serde_json::json!(overall >= threshold);
    result["threshold_used"] = serde_json::json!(threshold);

    serde_json::from_value(result).map_err(|e| e.to_string())
}

// ─────────────────────────────────────────────
// 13G — Generate Variants
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct VariantResult {
    pub variants: Vec<ContentVariant>,
}

#[derive(Serialize, Deserialize)]
pub struct ContentVariant {
    pub label: String, // FORMAL | CASUAL | CURIOUS | URGENT
    pub text: String,
    pub score: Option<f32>,
}

#[tauri::command]
pub async fn generate_variants(
    content: String,
    element: String, // "headline" | "hook" | "cta" | "intro"
    count: u32,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<VariantResult, String> {
    let n = count.min(10).max(2);
    let system = "You are a copywriting expert specializing in A/B test variants. Respond ONLY with valid JSON.";
    let user = format!(
        r#"Source {element}:
---
{content}
---

Generate {n} variants of this {element} for A/B testing.
Use these style labels: FORMAL, CASUAL, CURIOUS, URGENT (cycle through them).
Return JSON:
{{
  "variants": [
    {{"label": "FORMAL", "text": "..."}},
    {{"label": "CASUAL", "text": "..."}},
    ...
  ]
}}"#
    );

    let raw = llm_call(&system, &user, &model_id, &state).await?;
    let json_str = strip_fences(&raw);
    serde_json::from_str(&json_str).map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))
}

// ─────────────────────────────────────────────
// 13E — Export Package
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct ExportPackageInput {
    pub campaign_slug: String,
    pub pipeline: String,
    pub outputs: HashMap<String, String>, // filename → content
    pub model_id: Option<String>,
    pub run_id: String,
}

#[derive(Serialize, Deserialize)]
pub struct ExportPackageResult {
    pub export_path: String,
    pub manifest: serde_json::Value,
    pub file_count: usize,
}

#[tauri::command]
pub async fn export_growth_package(
    input: ExportPackageInput,
    state: State<'_, crate::AppState>,
) -> Result<ExportPackageResult, String> {
    let pool = &*state.pool;

    // Resolve export root: ~/Documents/MoreAI/Growth/{slug}/
    let home = dirs::document_dir()
        .or_else(dirs::home_dir)
        .ok_or("Cannot resolve home directory")?;
    let slug = input
        .campaign_slug
        .to_lowercase()
        .replace(|c: char| !c.is_alphanumeric() && c != '-', "_");
    let timestamp = chrono::Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let folder_name = format!("{}_{}", slug, timestamp);
    let export_dir = home.join("MoreAI").join("Growth").join(&folder_name);

    std::fs::create_dir_all(&export_dir).map_err(|e| e.to_string())?;

    let mut file_entries: Vec<serde_json::Value> = Vec::new();

    for (filename, content) in &input.outputs {
        // Determine sub-folder from extension/name convention
        let sub = if filename.ends_with(".mp4") {
            "video"
        } else if filename.ends_with(".png") || filename.ends_with(".jpg") {
            "thumbnail"
        } else if filename.contains("seo")
            || filename.contains("keyword")
            || filename.contains("meta")
        {
            "seo"
        } else if filename.ends_with(".srt") {
            "transcript"
        } else {
            "copy"
        };

        let sub_dir = export_dir.join(sub);
        std::fs::create_dir_all(&sub_dir).map_err(|e| e.to_string())?;
        let file_path = sub_dir.join(filename);
        std::fs::write(&file_path, content).map_err(|e| e.to_string())?;

        file_entries.push(serde_json::json!({
            "file": format!("{}/{}", sub, filename),
            "source_step": sub,
            "data_label": "AI-generated",
            "run_id": input.run_id
        }));
    }

    let now = chrono::Utc::now().to_rfc3339();
    let manifest = serde_json::json!({
        "run_id": input.run_id,
        "pipeline": input.pipeline,
        "campaign_slug": input.campaign_slug,
        "model_id": input.model_id,
        "generated_at": now,
        "data_label": "AI-generated — verify all factual claims before publishing",
        "files": file_entries
    });

    let manifest_path = export_dir.join("manifest.json");
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .map_err(|e| e.to_string())?;

    let export_path = export_dir.to_string_lossy().to_string();
    let file_count = input.outputs.len() + 1;

    // Persist export path to DB
    sqlx::query(
        "UPDATE growth_runs SET export_path = ?1, manifest_json = ?2, status = 'completed', completed_at = ?3 WHERE id = ?4"
    )
    .bind(&export_path)
    .bind(manifest.to_string())
    .bind(&now)
    .bind(&input.run_id)
    .execute(pool)
    .await
    .ok();

    Ok(ExportPackageResult {
        export_path,
        manifest,
        file_count,
    })
}

// ─────────────────────────────────────────────
// Run lifecycle — save / list / get
// ─────────────────────────────────────────────

#[tauri::command]
pub async fn create_growth_run(
    pipeline: String,
    inputs_json: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO growth_runs (id, pipeline, status, inputs_json, model_id) VALUES (?1, ?2, 'running', ?3, ?4)"
    )
    .bind(&id)
    .bind(&pipeline)
    .bind(&inputs_json)
    .bind(&model_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn update_growth_run(
    id: String,
    steps_json: String,
    outputs_json: String,
    status: String,
    error: Option<String>,
    state: State<'_, crate::AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    let completed_at = if status == "completed" || status == "failed" {
        Some(now.clone())
    } else {
        None
    };
    sqlx::query(
        "UPDATE growth_runs SET steps_json=?1, outputs_json=?2, status=?3, error=?4, completed_at=?5 WHERE id=?6"
    )
    .bind(&steps_json)
    .bind(&outputs_json)
    .bind(&status)
    .bind(&error)
    .bind(&completed_at)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn list_growth_runs(state: State<'_, crate::AppState>) -> Result<Vec<GrowthRun>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, pipeline, status, inputs_json, steps_json, outputs_json, manifest_json, export_path, model_id, error, created_at, completed_at FROM growth_runs ORDER BY created_at DESC LIMIT 100"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| GrowthRun {
            id: r.try_get("id").unwrap_or_default(),
            pipeline: r.try_get("pipeline").unwrap_or_default(),
            status: r.try_get("status").unwrap_or_default(),
            inputs_json: r.try_get("inputs_json").unwrap_or_default(),
            steps_json: r.try_get("steps_json").unwrap_or_default(),
            outputs_json: r.try_get("outputs_json").unwrap_or_default(),
            manifest_json: r.try_get("manifest_json").ok(),
            export_path: r.try_get("export_path").ok(),
            model_id: r.try_get("model_id").ok(),
            error: r.try_get("error").ok(),
            created_at: r.try_get("created_at").unwrap_or_default(),
            completed_at: r.try_get("completed_at").ok(),
        })
        .collect())
}

#[tauri::command]
pub async fn add_growth_feedback(
    run_id: String,
    signal: String,
    notes: Option<String>,
    state: State<'_, crate::AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO growth_feedback (id, run_id, signal, notes) VALUES (?1, ?2, ?3, ?4)")
        .bind(&id)
        .bind(&run_id)
        .bind(&signal)
        .bind(&notes)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Generate free-form text content via any registered model.
/// Used by Growth pipelines for article and newsletter generation.
#[tauri::command]
pub async fn generate_content(
    system_prompt: String,
    user_prompt: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    llm_call(&system_prompt, &user_prompt, &model_id, &state).await
}

#[tauri::command]
pub async fn open_export_folder(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}
