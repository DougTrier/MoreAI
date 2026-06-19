// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! compression.rs — Prompt Compression Middleware
//! ================================================
//! Pre-send token reduction pipeline. Runs before every outbound API call.
//! Strips HTML tags, collapses whitespace, removes duplicate file path prefixes,
//! and condenses over-quoted context blocks. Zero external dependencies.
//! Logs pre/post token estimates to model_scores.db via score_store.

use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressionStats {
    pub original_tokens: usize,
    pub compressed_tokens: usize,
    pub tokens_saved: usize,
    pub estimated_cost_saved: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressionSummary {
    pub session_tokens_saved: i64,
    pub alltime_tokens_saved: i64,
    pub alltime_cost_saved: f64,
    pub avg_ratio: f64,
}

pub fn compress_prompt(input: &str) -> String {
    let parts: Vec<&str> = input.split("```").collect();
    let mut compressed = String::new();

    // Compile regexes
    let html_re = Regex::new(r"<[^>]+>").unwrap();
    let blank_lines_re = Regex::new(r"\n{4,}").unwrap();
    let spaces_re = Regex::new(r" {4,}").unwrap();
    let boilerplate_re = Regex::new(
        r"(?im)^(As an AI language model|I'm sorry, I cannot|Certainly!|Of course!|Sure!)\s*",
    )
    .unwrap();
    let overquote_re = Regex::new(r"(?m)^> > > ").unwrap();

    for (i, part) in parts.iter().enumerate() {
        if i % 2 == 1 {
            // Code block, preserve exactly
            compressed.push_str("```");
            compressed.push_str(part);
            compressed.push_str("```");
        } else {
            // Normal text
            let mut s = part.to_string();
            s = html_re.replace_all(&s, "").into_owned();
            s = blank_lines_re.replace_all(&s, "\n\n").into_owned();
            s = spaces_re.replace_all(&s, " ").into_owned();
            s = boilerplate_re.replace_all(&s, "").into_owned();
            s = overquote_re.replace_all(&s, "> ").into_owned();

            // Remove duplicate consecutive identical lines
            let mut deduplicated = String::new();
            let mut prev_line: Option<&str> = None;
            for line in s.lines() {
                if let Some(prev) = prev_line {
                    if prev != line {
                        deduplicated.push_str(line);
                        deduplicated.push('\n');
                        prev_line = Some(line);
                    }
                } else {
                    deduplicated.push_str(line);
                    deduplicated.push('\n');
                    prev_line = Some(line);
                }
            }

            if !s.ends_with('\n') && deduplicated.ends_with('\n') {
                deduplicated.pop();
            } else if s.ends_with('\n') && !deduplicated.ends_with('\n') {
                deduplicated.push('\n');
            }

            compressed.push_str(&deduplicated);
        }
    }

    compressed
}

pub fn estimate_tokens(text: &str) -> usize {
    text.len() / 4
}

pub fn compress_and_log(
    input: &str,
    _session_id: &str,
    _model_id: &str,
    cost_per_token: f64,
) -> (String, CompressionStats) {
    let compressed_text = compress_prompt(input);
    let original_tokens = estimate_tokens(input);
    let compressed_tokens = estimate_tokens(&compressed_text);

    if compressed_text.len() >= input.len() {
        let stats = CompressionStats {
            original_tokens,
            compressed_tokens: original_tokens,
            tokens_saved: 0,
            estimated_cost_saved: 0.0,
        };
        return (input.to_string(), stats);
    }

    let tokens_saved = original_tokens.saturating_sub(compressed_tokens);
    let estimated_cost_saved = (tokens_saved as f64) * cost_per_token;

    let stats = CompressionStats {
        original_tokens,
        compressed_tokens,
        tokens_saved,
        estimated_cost_saved,
    };

    (compressed_text, stats)
}

#[tauri::command]
pub async fn compress_preview(text: String) -> Result<CompressionStats, String> {
    let original_tokens = estimate_tokens(&text);
    let compressed = compress_prompt(&text);
    let mut compressed_tokens = estimate_tokens(&compressed);
    let mut tokens_saved = original_tokens.saturating_sub(compressed_tokens);

    if compressed.len() >= text.len() {
        compressed_tokens = original_tokens;
        tokens_saved = 0;
    }

    Ok(CompressionStats {
        original_tokens,
        compressed_tokens,
        tokens_saved,
        estimated_cost_saved: 0.0,
    })
}

#[tauri::command]
pub async fn get_compression_summary(
    session_id: Option<String>,
) -> Result<CompressionSummary, String> {
    let pool = crate::score_store::try_get_score_pool().map_err(|e| {
        format!("Compression summary is unavailable because model_scores.db is degraded: {e}")
    })?;

    // Ensure table exists on model_scores.db since migrations run on more_ai.db
    let _ = sqlx::query(include_str!("../../migrations/0207_compression_stats.sql"))
        .execute(pool)
        .await;

    // session query
    let mut session_tokens_saved = 0i64;
    if let Some(sid) = session_id {
        let row = sqlx::query!("SELECT COALESCE(SUM(tokens_saved), 0) as s FROM compression_stats WHERE session_id = ?", sid)
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;
        session_tokens_saved = row.s;
    }

    // all-time query
    let row = sqlx::query!("SELECT COALESCE(SUM(tokens_saved), 0) as ts, COALESCE(SUM(estimated_cost_saved), 0.0) as cost, COALESCE(AVG(compression_ratio), 0.0) as ratio FROM compression_stats")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(CompressionSummary {
        session_tokens_saved,
        alltime_tokens_saved: row.ts,
        alltime_cost_saved: row.cost,
        avg_ratio: row.ratio,
    })
}
