// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O8 — Streaming Merge Pipeline
// ================================
// Provides incremental synthesis of swarm outputs as each model finishes.
// The frontend calls get_partial_merge after each stream:done event and
// displays the building synthesis with per-section agreement confidence.
//
// No new migration — reads from existing session_responses + sessions tables.
//
// Merge algorithm:
//   1. Fetch all session_responses for the session_id (complete + streaming).
//   2. Split each completed model's content into paragraph chunks
//      (split on double-newline; fall back to ~250-word blocks).
//   3. For each chunk from the first model, compute Jaccard word-overlap with
//      the closest chunk from every other completed model.
//   4. agreement_count = models where best_jaccard > AGREE_THRESHOLD (0.30).
//   5. Return MergeSection list ordered by source position; each section
//      carries the representative text + agreement_count + total_models.
//
// Tauri commands:
//   get_partial_merge(session_id)   → PartialMerge
//   list_merge_sessions(limit?)     → Vec<MergeSessionSummary>

use serde::Serialize;
use std::collections::HashSet;
use tauri::State;

use crate::AppState;

// Minimum Jaccard similarity to count a model as "agreeing" on a section.
const AGREE_THRESHOLD: f64 = 0.30;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone)]
pub struct MergeSection {
    pub text:            String,
    pub agreement_count: usize,  // how many models agree on this section
    pub total_models:    usize,  // total models that have completed
    pub confidence:      f64,    // agreement_count / total_models
}

#[derive(Debug, Serialize)]
pub struct PartialMerge {
    pub session_id:       String,
    pub completed_models: usize,
    pub streaming_models: usize,
    pub total_models:     usize,
    pub is_final:         bool,   // true when all models have finished
    pub sections:         Vec<MergeSection>,
}

#[derive(Debug, Serialize, Clone)]
pub struct MergeSessionSummary {
    pub session_id:      String,
    pub prompt_preview:  String,
    pub model_count:     i64,
    pub completed_count: i64,
    pub status:          String,
    pub created_at:      String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Merge algorithm

/// Word-tokenise a text: lowercase, strip punctuation, return word HashSet.
fn word_set(text: &str) -> HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(|w| w.to_lowercase())
        .filter(|w| w.len() >= 3)
        .collect()
}

/// Jaccard similarity between two word sets.
fn jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() && b.is_empty() { return 1.0; }
    let inter = a.intersection(b).count() as f64;
    let union = a.union(b).count() as f64;
    if union == 0.0 { 0.0 } else { inter / union }
}

/// Split a model output into paragraph chunks.
/// Primary split: blank lines (double newline). If the result is < 2 chunks,
/// fall back to splitting at sentence boundaries every ~250 words.
fn split_into_chunks(text: &str) -> Vec<String> {
    // Primary: paragraph splits
    let paragraphs: Vec<String> = text
        .split("\n\n")
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 20)
        .collect();

    if paragraphs.len() >= 2 {
        return paragraphs;
    }

    // Fallback: sentence-boundary chunks (~250 words each)
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() { return vec![text.trim().to_string()]; }

    let chunk_size = 250.min(words.len());
    words
        .chunks(chunk_size)
        .map(|c| c.join(" "))
        .filter(|s| !s.is_empty())
        .collect()
}

/// For a single reference chunk, find the best matching chunk from another model's output.
/// Returns the maximum Jaccard similarity found.
fn best_match(ref_words: &HashSet<String>, candidate_chunks: &[Vec<String>]) -> f64 {
    // candidate_chunks is a pre-split chunk list, each chunk already as a word vec
    let mut best: f64 = 0.0;
    for chunk_words_str in candidate_chunks {
        // We receive strings here; recompute word set inline
        let cw: HashSet<String> = chunk_words_str
            .iter()
            .map(|w| w.to_lowercase())
            .filter(|w| w.len() >= 3)
            .collect();
        let j = jaccard(ref_words, &cw);
        if j > best { best = j; }
    }
    best
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Build the current partial merge for `session_id`.
/// Returns sections ordered by position in the reference model's output,
/// each annotated with how many completed models agree.
#[tauri::command]
pub async fn get_partial_merge(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<PartialMerge, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct ResponseRow {
        content: String,
        status:  String,
    }

    let responses = sqlx::query_as::<_, ResponseRow>(
        "SELECT content, status
         FROM session_responses
         WHERE session_id = ?
         ORDER BY model_id ASC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    if responses.is_empty() {
        return Ok(PartialMerge {
            session_id,
            completed_models: 0,
            streaming_models: 0,
            total_models: 0,
            is_final: false,
            sections: vec![],
        });
    }

    let total_models    = responses.len();
    let completed: Vec<&ResponseRow> = responses.iter()
        .filter(|r| r.status == "complete")
        .collect();
    let streaming_count = responses.iter()
        .filter(|r| r.status == "streaming")
        .count();
    let completed_count = completed.len();
    let is_final        = streaming_count == 0 && completed_count == total_models;

    if completed.is_empty() {
        return Ok(PartialMerge {
            session_id,
            completed_models: 0,
            streaming_models: streaming_count,
            total_models,
            is_final,
            sections: vec![],
        });
    }

    // ── Build per-model chunk lists ──────────────────────────────────────────
    // Use first completed model as the reference; compare all others against it.
    let reference = &completed[0];
    let ref_chunks: Vec<String> = split_into_chunks(&reference.content);

    // Pre-split all other models' outputs into word bags per chunk
    // Vec<Vec<Vec<String>>>: model index → chunk index → word list
    let other_chunk_bags: Vec<Vec<Vec<String>>> = completed[1..]
        .iter()
        .map(|resp| {
            split_into_chunks(&resp.content)
                .into_iter()
                .map(|chunk| {
                    chunk
                        .split(|c: char| !c.is_alphanumeric())
                        .map(|w| w.to_lowercase())
                        .filter(|w| w.len() >= 3)
                        .map(String::from)
                        .collect::<Vec<_>>()
                })
                .collect()
        })
        .collect();

    // ── Score each reference chunk against all other models ──────────────────
    let mut sections: Vec<MergeSection> = Vec::new();

    for ref_chunk in &ref_chunks {
        let ref_words = word_set(ref_chunk);

        // Count how many other models have a chunk that agrees with this one
        let agree_from_others = other_chunk_bags
            .iter()
            .filter(|bags| {
                let score = best_match(&ref_words, bags);
                score >= AGREE_THRESHOLD
            })
            .count();

        // +1 for the reference model itself always agreeing
        let agreement_count = agree_from_others + 1;
        let confidence = agreement_count as f64 / completed_count as f64;

        sections.push(MergeSection {
            text: ref_chunk.clone(),
            agreement_count,
            total_models: completed_count,
            confidence,
        });
    }

    // If only one model has completed and it has a lot of chunks, cap to keep
    // the UI readable until more models contribute.
    if completed_count == 1 && sections.len() > 6 {
        sections.truncate(6);
    }

    Ok(PartialMerge {
        session_id,
        completed_models: completed_count,
        streaming_models: streaming_count,
        total_models,
        is_final,
        sections,
    })
}

/// Return recent sessions with their merge status (for session picker in the panel).
#[tauri::command]
pub async fn list_merge_sessions(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<MergeSessionSummary>, String> {
    let pool  = &*state.pool;
    let limit = limit.unwrap_or(20).min(100);

    #[derive(sqlx::FromRow)]
    struct Row {
        id:              String,
        prompt:          String,
        status:          String,
        created_at:      String,
        model_count:     i64,
        completed_count: i64,
    }

    let q = format!(
        "SELECT s.id, s.prompt, s.status, s.created_at,
                COUNT(sr.id)                                                    AS model_count,
                SUM(CASE WHEN sr.status = 'complete' THEN 1 ELSE 0 END)         AS completed_count
         FROM sessions s
         LEFT JOIN session_responses sr ON sr.session_id = s.id
         GROUP BY s.id
         HAVING model_count > 1
         ORDER BY s.created_at DESC
         LIMIT {limit}"
    );

    let rows = sqlx::query_as::<_, Row>(&q)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error listing sessions: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| {
            let preview: String = r.prompt.chars().take(80).collect();
            let preview = if r.prompt.len() > 80 {
                format!("{preview}…")
            } else {
                preview
            };
            MergeSessionSummary {
                session_id:      r.id,
                prompt_preview:  preview,
                model_count:     r.model_count,
                completed_count: r.completed_count,
                status:          r.status,
                created_at:      r.created_at,
            }
        })
        .collect())
}
