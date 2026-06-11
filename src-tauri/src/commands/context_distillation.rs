// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O3 — Semantic Context Distillation
// =====================================
// Compresses context before sending it to the main model using a lightweight
// local Qwen 2.5-1.5B model via Ollama.  The distiller preserves every
// decision-relevant fact while removing boilerplate, comments, repetition,
// and structural padding.
//
// Distillation thresholds (apply_distillation helper):
//   < 1 000 tokens  — pass through unchanged (cost of distilling exceeds gain)
//   1 000–4 000     — distill only when intent_type is analytical
//   > 4 000 tokens  — always distill
//   > model limit   — must distill (caller passes force = true)
//
// Ollama integration:
//   Queries /api/tags to discover an available Qwen model.
//   On success: sends a structured distillation prompt, collects response.
//   On failure (Ollama down / no Qwen installed): rule-based fallback extracts
//     headings, bullet-point lines, first two paragraphs, and deduplicates.
//
// Migration: 0274_context_distillations.sql
//
// Tauri commands:
//   distill_context(session_id, context_text, intent_type?, force?)
//       → DistillationResult
//   get_distillation_stats(days?)
//       → DistillationStats
//   list_distillations(days?, limit?)
//       → Vec<DistillationSummary>
//   check_distillation_model()
//       → DistillationModelStatus

use serde::Serialize;
use tauri::State;

use super::ollama_server::OLLAMA_BASE;
use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Constants

/// Intent types where distillation is applied in the 1 000–4 000 token range.
const ANALYTICAL_INTENTS: &[&str] = &[
    "code_review",
    "analysis",
    "security",
    "architecture",
    "debug",
    "explain",
    "summarise",
    "summarize",
    "audit",
    "general",
];

/// Literal intents where distillation is NEVER applied (would corrupt meaning).
const LITERAL_INTENTS: &[&str] = &["translate", "format", "transcribe", "diff", "patch"];

const MIN_TOKENS_FOR_DISTILLATION: usize = 1_000;
const ALWAYS_DISTILL_THRESHOLD: usize = 4_000;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone)]
pub struct DistillationResult {
    pub id: String,
    pub session_id: String,
    pub intent_type: String,
    pub original_tokens: usize,
    pub distilled_tokens: usize,
    pub tokens_saved: usize,
    pub compression_ratio: f64, // distilled / original — lower is more compressed
    pub model_used: String,
    pub fallback_used: bool,
    pub distilled_text: String,
    pub skipped: bool, // true when below threshold — distilled_text = original
}

#[derive(Debug, Serialize)]
pub struct DistillationStats {
    pub total_runs: i64,
    pub avg_compression: f64, // avg of compression_ratio
    pub total_tokens_saved: i64,
    pub ollama_runs: i64,
    pub fallback_runs: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DistillationSummary {
    pub id: String,
    pub session_id: String,
    pub intent_type: String,
    pub original_tokens: i64,
    pub distilled_tokens: i64,
    pub tokens_saved: i64,
    pub compression_ratio: f64,
    pub model_used: String,
    pub fallback_used: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct DistillationModelStatus {
    pub available: bool,
    pub model_name: String, // empty string when unavailable
    pub ollama_up: bool,
}

// ─────────────────────────────────────────────────────────────────────────────
// Token estimation

fn estimate_tokens(text: &str) -> usize {
    // ~4 chars per token heuristic (same as context_compressor.rs)
    (text.len() / 4).max(1)
}

// ─────────────────────────────────────────────────────────────────────────────
// Distillation eligibility

fn should_distill(token_count: usize, intent_type: &str, force: bool) -> bool {
    if force {
        return true;
    }

    // Never distill literal tasks
    let lit = intent_type.to_lowercase();
    if LITERAL_INTENTS.iter().any(|l| lit.contains(l)) {
        return false;
    }

    if token_count >= ALWAYS_DISTILL_THRESHOLD {
        return true;
    }

    if token_count >= MIN_TOKENS_FOR_DISTILLATION {
        // Only distill analytical intents in the middle band
        let it = intent_type.to_lowercase();
        return ANALYTICAL_INTENTS.iter().any(|a| it.contains(a));
    }

    false
}

// ─────────────────────────────────────────────────────────────────────────────
// Ollama distillation

/// Probe /api/tags for the first available Qwen 2.5 model.
async fn find_qwen_model(client: &reqwest::Client) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct TagsResponse {
        models: Vec<ModelEntry>,
    }
    #[derive(serde::Deserialize)]
    struct ModelEntry {
        name: String,
    }

    let resp = client
        .get(format!("{OLLAMA_BASE}/api/tags"))
        .timeout(std::time::Duration::from_secs(3))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let tags: TagsResponse = resp.json().await.ok()?;

    // Prefer smallest Qwen model (1.5b > 3b > 7b) to keep latency minimal
    let priority = ["qwen2.5:1.5b", "qwen2.5:3b", "qwen2.5:7b", "qwen:1.8b"];
    for preferred in priority {
        if tags.models.iter().any(|m| m.name.starts_with(preferred)) {
            return Some(preferred.to_string());
        }
    }

    // Fallback: any Qwen model available
    tags.models
        .into_iter()
        .find(|m| m.name.to_lowercase().contains("qwen"))
        .map(|m| m.name)
}

/// Build the distillation prompt for a given intent type.
fn build_prompt(context_text: &str, intent_type: &str) -> String {
    format!(
        "You are a context distiller. Your task: compress the following context for a {} task.\n\
         Rules:\n\
         - Preserve ALL decision-relevant facts, values, names, and constraints\n\
         - Remove boilerplate, repetition, comments, and filler text\n\
         - Structure output as concise bullet points under relevant headings\n\
         - Keep specific line numbers, function names, error messages intact\n\
         - Output ONLY the distilled result — no preamble, no explanation\n\
         \n\
         CONTEXT TO DISTIL:\n\
         {context_text}",
        intent_type
    )
}

/// Call Ollama and return the distilled text.  Returns None on any error.
async fn call_ollama_distill(
    client: &reqwest::Client,
    model: &str,
    prompt: &str,
) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct GenerateResponse {
        response: Option<String>,
        done: Option<bool>,
    }

    use futures::StreamExt;

    let resp = client
        .post(format!("{OLLAMA_BASE}/api/generate"))
        .timeout(std::time::Duration::from_secs(60))
        .json(&serde_json::json!({
            "model": model,
            "prompt": prompt,
            "stream": true,
            "keep_alive": "30m",
        }))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut output = String::new();

    while let Some(chunk) = stream.next().await {
        // Bug 1 fix: on decode error treat as end-of-stream, return what we have so far.
        let chunk = match chunk {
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

            if let Ok(parsed) = serde_json::from_str::<GenerateResponse>(&line) {
                if let Some(token) = parsed.response.filter(|s| !s.is_empty()) {
                    output.push_str(&token);
                }
                if parsed.done.unwrap_or(false) {
                    return Some(output.trim().to_string());
                }
            }
        }
    }

    if output.is_empty() {
        None
    } else {
        Some(output.trim().to_string())
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Rule-based fallback

/// Lightweight structural distiller used when Ollama is unavailable.
/// Extracts: markdown headings, bullet-point lines, first two paragraphs,
/// code fence declarations (``` lines).  Deduplicates by line.
fn rule_based_distill(text: &str, target_tokens: usize) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    // Priority tiers (higher = keep first when budget runs out)
    let mut tier1: Vec<&str> = Vec::new(); // headings + code fences
    let mut tier2: Vec<&str> = Vec::new(); // bullet/numbered lists
    let mut tier3: Vec<&str> = Vec::new(); // first para lines

    let lines: Vec<&str> = text.lines().collect();
    let mut para_count = 0usize;

    for line in &lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            para_count += 1;
            continue;
        }

        if trimmed.starts_with('#') || trimmed.starts_with("```") {
            tier1.push(trimmed);
        } else if trimmed.starts_with('-')
            || trimmed.starts_with('*')
            || trimmed.starts_with("  -")
            || (trimmed.len() > 2
                && trimmed
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_digit())
                    .unwrap_or(false))
        {
            tier2.push(trimmed);
        } else if para_count < 2 {
            tier3.push(trimmed);
        }
    }

    // Fill kept list respecting budget
    let mut budget = target_tokens;
    for line in tier1.iter().chain(tier2.iter()).chain(tier3.iter()) {
        let cost = estimate_tokens(line);
        if budget < cost {
            break;
        }
        if seen.insert(*line) {
            kept.push(line);
            budget = budget.saturating_sub(cost);
        }
    }

    kept.join("\n")
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Distil the provided context text.
/// When below threshold and `force` is false the text is returned unchanged
/// with `skipped = true` and nothing is written to the database.
#[tauri::command]
pub async fn distill_context(
    state: State<'_, AppState>,
    session_id: String,
    context_text: String,
    intent_type: Option<String>,
    force: Option<bool>,
) -> Result<DistillationResult, String> {
    let pool = &*state.pool;
    let intent = intent_type.unwrap_or_else(|| "general".into());
    let force_flag = force.unwrap_or(false);
    let orig_tokens = estimate_tokens(&context_text);

    // Below threshold and not forced — skip
    if !should_distill(orig_tokens, &intent, force_flag) {
        return Ok(DistillationResult {
            id: String::new(),
            session_id,
            intent_type: intent,
            original_tokens: orig_tokens,
            distilled_tokens: orig_tokens,
            tokens_saved: 0,
            compression_ratio: 1.0,
            model_used: "none".into(),
            fallback_used: false,
            distilled_text: context_text,
            skipped: true,
        });
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(65))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let (distilled, model_used, fallback_used) = if let Some(model) = find_qwen_model(&client).await
    {
        let prompt = build_prompt(&context_text, &intent);
        match call_ollama_distill(&client, &model, &prompt).await {
            Some(text) => (text, model, false),
            None => {
                // Qwen found but call failed — rule-based fallback
                let target = (orig_tokens / 3).max(200);
                (
                    rule_based_distill(&context_text, target),
                    "fallback".into(),
                    true,
                )
            }
        }
    } else {
        // Ollama not available — rule-based fallback
        let target = (orig_tokens / 3).max(200);
        (
            rule_based_distill(&context_text, target),
            "fallback".into(),
            true,
        )
    };

    let dist_tokens = estimate_tokens(&distilled);
    let tokens_saved = orig_tokens.saturating_sub(dist_tokens);
    let ratio = dist_tokens as f64 / orig_tokens as f64;

    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO context_distillations
             (id, session_id, intent_type, original_tokens, distilled_tokens, tokens_saved,
              compression_ratio, model_used, fallback_used, distilled_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))",
    )
    .bind(&id)
    .bind(&session_id)
    .bind(&intent)
    .bind(orig_tokens as i64)
    .bind(dist_tokens as i64)
    .bind(tokens_saved as i64)
    .bind(ratio)
    .bind(&model_used)
    .bind(fallback_used as i64)
    .bind(&distilled)
    .execute(pool)
    .await
    .map_err(|e| format!("DB insert error: {e}"))?;

    Ok(DistillationResult {
        id,
        session_id,
        intent_type: intent,
        original_tokens: orig_tokens,
        distilled_tokens: dist_tokens,
        tokens_saved,
        compression_ratio: ratio,
        model_used,
        fallback_used,
        distilled_text: distilled,
        skipped: false,
    })
}

/// Aggregate statistics over recent distillation runs.
#[tauri::command]
pub async fn get_distillation_stats(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<DistillationStats, String> {
    let pool = &*state.pool;
    let days = days.unwrap_or(30).max(1);

    #[derive(sqlx::FromRow)]
    struct StatsRow {
        total_runs: i64,
        avg_compression: f64,
        total_tokens_saved: i64,
        ollama_runs: i64,
        fallback_runs: i64,
    }

    let row = sqlx::query_as::<_, StatsRow>(
        "SELECT
             COUNT(*)                                                 AS total_runs,
             COALESCE(AVG(compression_ratio), 0.0)                   AS avg_compression,
             COALESCE(SUM(tokens_saved), 0)                          AS total_tokens_saved,
             SUM(CASE WHEN fallback_used = 0 THEN 1 ELSE 0 END)      AS ollama_runs,
             SUM(CASE WHEN fallback_used = 1 THEN 1 ELSE 0 END)      AS fallback_runs
         FROM context_distillations
         WHERE created_at >= datetime('now', ? || ' days')",
    )
    .bind(format!("-{days}"))
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(DistillationStats {
        total_runs: row.total_runs,
        avg_compression: row.avg_compression,
        total_tokens_saved: row.total_tokens_saved,
        ollama_runs: row.ollama_runs,
        fallback_runs: row.fallback_runs,
    })
}

/// List recent distillation records (without the full distilled_text to keep response small).
#[tauri::command]
pub async fn list_distillations(
    state: State<'_, AppState>,
    days: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<DistillationSummary>, String> {
    let pool = &*state.pool;
    let days = days.unwrap_or(30).max(1);
    let limit = limit.unwrap_or(50).min(200);

    let rows = sqlx::query_as::<_, DistillationSummary>(
        "SELECT id, session_id, intent_type, original_tokens, distilled_tokens,
                tokens_saved, compression_ratio, model_used, fallback_used, created_at
         FROM context_distillations
         WHERE created_at >= datetime('now', ? || ' days')
         ORDER BY created_at DESC
         LIMIT ?",
    )
    .bind(format!("-{days}"))
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows)
}

/// Check whether an Ollama Qwen model is available for distillation.
#[tauri::command]
pub async fn check_distillation_model() -> Result<DistillationModelStatus, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // Check if Ollama is reachable at all
    let ollama_up = client
        .get(format!("{OLLAMA_BASE}/api/tags"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    if !ollama_up {
        return Ok(DistillationModelStatus {
            available: false,
            model_name: String::new(),
            ollama_up: false,
        });
    }

    match find_qwen_model(&client).await {
        Some(name) => Ok(DistillationModelStatus {
            available: true,
            model_name: name,
            ollama_up: true,
        }),
        None => Ok(DistillationModelStatus {
            available: false,
            model_name: String::new(),
            ollama_up: true,
        }),
    }
}
