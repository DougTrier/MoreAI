// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/intent_clarity.rs — I12: Intent Clarity Engine
//! =========================================================
//! Three capabilities, all local-first with no model call required:
//!
//!   1. Ambiguity Scoring — pattern-match the raw prompt for clarity signals.
//!      If confidence < GATE_THRESHOLD, the frontend shows a pre-submit gate.
//!
//!   2. Architectural Integrity Linting — scan flight_events for target_agents
//!      that are dispatched but never appear as source_agents in completions.
//!      These "quiet" agents are potential dead abstractions.
//!
//!   3. Human Fatigue Detection — analyse intent_clarity_log for the current
//!      session: rapid resubmits, rising ambiguity trend, and high gate-bypass
//!      rate all increase the fatigue score.
//!
//! Registered Tauri commands:
//!   score_intent_clarity(prompt, session_id)  → ClarityScore
//!   log_clarity_outcome(log_id, outcome)       → ()
//!   get_arch_lint_report()                     → ArchLintReport
//!   get_session_fatigue(session_id)            → FatigueReport

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── Constants ────────────────────────────────────────────────────────────────

/// Confidence below this threshold triggers the gate modal.
const GATE_THRESHOLD: f64 = 0.60;

// ─── Return types ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ClarityScore {
    pub log_id: String,
    pub confidence: f64,
    pub ambiguity: f64,
    pub signals: Vec<String>,
    pub gate_required: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DeadAbstraction {
    pub agent: String,
    pub dispatch_count: i64,
    pub completion_count: i64,
    pub last_dispatched_at: String,
    pub risk: String, // "high" | "medium" | "low"
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ArchLintReport {
    pub dead_abstractions: Vec<DeadAbstraction>,
    pub total_agents_seen: i64,
    pub scanned_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FatigueSignal {
    pub name: String,
    pub description: String,
    pub severity: String, // "low" | "medium" | "high"
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FatigueReport {
    pub session_id: String,
    pub fatigue_score: f64,    // 0.0 = fresh → 1.0 = exhausted
    pub fatigue_level: String, // "none" | "mild" | "moderate" | "high"
    pub signals: Vec<FatigueSignal>,
    pub prompt_count: i64,
    pub gate_bypasses: i64,
    pub avg_confidence: f64,
    pub generated_at: String,
}

// ─── Local ambiguity scorer ───────────────────────────────────────────────────

/// Pure function — no I/O.  Examines the prompt text and returns:
///   (ambiguity_score 0.0–1.0, Vec<signal_names>)
///
/// Each triggered signal adds its weight to a running sum; the total is then
/// clamped to 1.0.  The gate threshold is applied by the caller.
fn score_prompt_locally(prompt: &str) -> (f64, Vec<String>) {
    let text = prompt.trim();
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let char_count = text.chars().count();

    let mut signals: Vec<String> = Vec::new();
    let mut weight_sum: f64 = 0.0;

    // ── Signal 1: too short ───────────────────────────────────────────────────
    // A prompt under 20 characters almost certainly lacks enough context.
    if char_count < 20 {
        signals.push("too_short".to_string());
        weight_sum += 0.50;
    }

    // ── Signal 2: vague pronoun in a short prompt ─────────────────────────────
    // "it", "that", "this" etc. without a prior noun are highly ambiguous.
    let vague_words = ["it", "that", "this", "them", "these", "those"];
    let has_vague = words.iter().any(|w| {
        let cleaned = w.trim_matches(|c: char| !c.is_alphanumeric());
        vague_words.contains(&cleaned)
    });
    if has_vague && words.len() < 10 {
        signals.push("vague_pronoun".to_string());
        weight_sum += 0.20;
    }

    // ── Signal 3: hedging language ────────────────────────────────────────────
    // Words like "maybe" or "kind of" indicate the user isn't sure what they want.
    let hedges = [
        "maybe",
        "possibly",
        "might want",
        "perhaps",
        "kind of",
        "sort of",
        "i think",
        "not sure",
        "i guess",
    ];
    if hedges.iter().any(|h| lower.contains(h)) {
        signals.push("hedging_language".to_string());
        weight_sum += 0.15;
    }

    // ── Signal 4: compound questions ──────────────────────────────────────────
    // Two or more "?" in one prompt = multiple distinct questions bundled together.
    let question_count = text.chars().filter(|c| *c == '?').count();
    if question_count >= 2 {
        signals.push("compound_questions".to_string());
        weight_sum += 0.15;
    }

    // ── Signal 5: compound intent markers ────────────────────────────────────
    // "and also", "but also", "and then" signal a multi-intent prompt that may
    // be better split into two separate requests.
    let compound_markers = [
        "and also",
        "but also",
        "and then also",
        "additionally,",
        "on top of that",
        "as well as",
    ];
    if compound_markers.iter().any(|m| lower.contains(m)) {
        signals.push("compound_intent".to_string());
        weight_sum += 0.15;
    }

    // ── Signal 6: urgency without scope ──────────────────────────────────────
    // "asap" / "urgent" in a very short prompt with no context = high ambiguity.
    let urgency_words = ["asap", "urgent", "quick", "fast", "immediately"];
    if urgency_words.iter().any(|u| lower.contains(u)) && words.len() < 8 {
        signals.push("urgency_no_scope".to_string());
        weight_sum += 0.15;
    }

    let ambiguity = weight_sum.min(1.0);
    (ambiguity, signals)
}

/// SHA-256 hex digest of a string — used as the stored `prompt_hash`.
fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Score a prompt for ambiguity, persist the result, and return whether the
/// clarity gate should be shown.  Raw prompt text is hashed before storage.
#[tauri::command]
pub async fn score_intent_clarity(
    state: State<'_, AppState>,
    prompt: String,
    session_id: String,
) -> Result<ClarityScore, String> {
    let (ambiguity, signals) = score_prompt_locally(&prompt);
    let confidence = (1.0 - ambiguity).max(0.0);
    let gate_required = confidence < GATE_THRESHOLD;

    let id = Uuid::new_v4().to_string();
    let hash = sha256_hex(&prompt);
    let len = prompt.chars().count() as i64;
    let signals_json = serde_json::to_string(&signals).unwrap_or_else(|_| "[]".to_string());
    let now = now_utc();
    let gate_shown = if gate_required { 1i64 } else { 0i64 };

    sqlx::query(
        "INSERT INTO intent_clarity_log
             (id, session_id, prompt_hash, prompt_length, ambiguity_score, confidence,
              signals_json, gate_shown, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&session_id)
    .bind(&hash)
    .bind(len)
    .bind(ambiguity)
    .bind(confidence)
    .bind(&signals_json)
    .bind(gate_shown)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ClarityScore {
        log_id: id,
        confidence,
        ambiguity,
        signals,
        gate_required,
    })
}

/// Record how the user responded to the clarity gate.
/// outcome: "sent_anyway" | "refined" | "cancelled"
#[tauri::command]
pub async fn log_clarity_outcome(
    state: State<'_, AppState>,
    log_id: String,
    outcome: String,
) -> Result<(), String> {
    if !matches!(outcome.as_str(), "sent_anyway" | "refined" | "cancelled") {
        return Err("outcome must be sent_anyway, refined, or cancelled".to_string());
    }

    sqlx::query("UPDATE intent_clarity_log SET outcome = ? WHERE id = ?")
        .bind(&outcome)
        .bind(&log_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Scan flight_events for agents that were dispatched but rarely or never
/// completed — these are candidate dead abstractions.
///
/// An agent is considered "quiet" (dead abstraction) when:
///   completion_count / dispatch_count < 0.20
/// and it was dispatched at least 3 times.
#[tauri::command]
pub async fn get_arch_lint_report(state: State<'_, AppState>) -> Result<ArchLintReport, String> {
    let pool = &*state.pool;

    // Count dispatch events per target_agent
    let dispatch_rows = sqlx::query(
        r#"SELECT target_agent, COUNT(*) AS cnt, MAX(dispatched_at) AS last_at
           FROM flight_events
           WHERE event_type = 'dispatch'
             AND target_agent != ''
           GROUP BY target_agent"#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Count completion events per source_agent
    let completion_rows = sqlx::query(
        r#"SELECT source_agent, COUNT(*) AS cnt
           FROM flight_events
           WHERE event_type = 'completion'
             AND source_agent != ''
           GROUP BY source_agent"#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    // Build completion lookup
    let mut completion_map: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    for row in &completion_rows {
        let agent: String = row.try_get("source_agent").unwrap_or_default();
        let cnt: i64 = row.try_get("cnt").unwrap_or(0);
        completion_map.insert(agent, cnt);
    }

    let total_agents_seen = dispatch_rows.len() as i64;
    let mut dead_abstractions: Vec<DeadAbstraction> = Vec::new();

    for row in &dispatch_rows {
        let agent: String = row.try_get("target_agent").unwrap_or_default();
        let dispatch: i64 = row.try_get("cnt").unwrap_or(0);
        let last_at: String = row.try_get("last_at").unwrap_or_default();

        if dispatch < 3 {
            continue;
        } // too few samples

        let completions = *completion_map.get(&agent).unwrap_or(&0);
        let completion_ratio = completions as f64 / dispatch as f64;

        if completion_ratio < 0.20 {
            let risk = if completion_ratio == 0.0 {
                "high"
            } else if completion_ratio < 0.10 {
                "medium"
            } else {
                "low"
            };

            dead_abstractions.push(DeadAbstraction {
                agent,
                dispatch_count: dispatch,
                completion_count: completions,
                last_dispatched_at: last_at,
                risk: risk.to_string(),
            });
        }
    }

    // Sort high risk first, then by dispatch count desc
    dead_abstractions.sort_by(|a, b| {
        let risk_ord = |r: &str| match r {
            "high" => 0,
            "medium" => 1,
            _ => 2,
        };
        risk_ord(&a.risk)
            .cmp(&risk_ord(&b.risk))
            .then(b.dispatch_count.cmp(&a.dispatch_count))
    });

    Ok(ArchLintReport {
        dead_abstractions,
        total_agents_seen,
        scanned_at: now_utc(),
    })
}

/// Analyse intent_clarity_log for the given session and return a fatigue score.
///
/// Fatigue signals:
///   - high_bypass_rate  — >50% of gated prompts were sent anyway  (+0.35)
///   - declining_clarity — last 5 prompts have lower confidence than the first 5  (+0.25)
///   - rapid_resubmit    — >8 prompts in the last 10 minutes  (+0.30)
///   - all_ambiguous     — all recent prompts triggered the gate  (+0.25)
#[tauri::command]
pub async fn get_session_fatigue(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<FatigueReport, String> {
    let pool = &*state.pool;
    let now = now_utc();

    // Pull the last 50 log rows for this session
    let rows = sqlx::query(
        r#"SELECT confidence, gate_shown, outcome, created_at
           FROM intent_clarity_log
           WHERE session_id = ?
           ORDER BY created_at DESC
           LIMIT 50"#,
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let prompt_count = rows.len() as i64;
    if prompt_count == 0 {
        return Ok(FatigueReport {
            session_id,
            fatigue_score: 0.0,
            fatigue_level: "none".to_string(),
            signals: vec![],
            prompt_count: 0,
            gate_bypasses: 0,
            avg_confidence: 1.0,
            generated_at: now,
        });
    }

    let mut confidences: Vec<f64> = Vec::new();
    let mut gate_shown_count: i64 = 0;
    let mut bypass_count: i64 = 0;
    let mut recent_10_min_count: i64 = 0;

    let now_ts = chrono::Utc::now().timestamp();

    for row in &rows {
        let conf: f64 = row.try_get("confidence").unwrap_or(1.0);
        let gate_shown: i64 = row.try_get("gate_shown").unwrap_or(0);
        let outcome: Option<String> = row.try_get("outcome").ok().flatten();
        let created_at: String = row.try_get("created_at").unwrap_or_default();

        confidences.push(conf);
        if gate_shown == 1 {
            gate_shown_count += 1;
        }
        if outcome.as_deref() == Some("sent_anyway") {
            bypass_count += 1;
        }

        // Count prompts in the last 10 minutes
        if let Ok(ts) = chrono::DateTime::parse_from_rfc3339(&created_at.replace('Z', "+00:00")) {
            if now_ts - ts.timestamp() <= 600 {
                recent_10_min_count += 1;
            }
        }
    }

    let avg_confidence = if confidences.is_empty() {
        1.0
    } else {
        confidences.iter().sum::<f64>() / confidences.len() as f64
    };

    let mut weight_sum: f64 = 0.0;
    let mut signals: Vec<FatigueSignal> = Vec::new();

    // Signal: high bypass rate
    if gate_shown_count > 0 {
        let bypass_rate = bypass_count as f64 / gate_shown_count as f64;
        if bypass_rate > 0.50 {
            signals.push(FatigueSignal {
                name: "high_bypass_rate".to_string(),
                description: format!(
                    "{:.0}% of flagged prompts were sent without refinement",
                    bypass_rate * 100.0
                ),
                severity: if bypass_rate > 0.75 { "high" } else { "medium" }.to_string(),
            });
            weight_sum += 0.35;
        }
    }

    // Signal: declining clarity (compare first-half vs second-half averages)
    if confidences.len() >= 6 {
        let half = confidences.len() / 2;
        let recent_avg: f64 = confidences[..half].iter().sum::<f64>() / half as f64;
        let older_avg: f64 =
            confidences[half..].iter().sum::<f64>() / (confidences.len() - half) as f64;
        if older_avg - recent_avg > 0.15 {
            signals.push(FatigueSignal {
                name: "declining_clarity".to_string(),
                description: "Prompt clarity has been decreasing over this session".to_string(),
                severity: "medium".to_string(),
            });
            weight_sum += 0.25;
        }
    }

    // Signal: rapid resubmit
    if recent_10_min_count > 8 {
        signals.push(FatigueSignal {
            name: "rapid_resubmit".to_string(),
            description: format!(
                "{} prompts submitted in the last 10 minutes",
                recent_10_min_count
            ),
            severity: if recent_10_min_count > 15 {
                "high"
            } else {
                "medium"
            }
            .to_string(),
        });
        weight_sum += 0.30;
    }

    // Signal: all recent prompts ambiguous
    if avg_confidence < 0.45 && prompt_count >= 3 {
        signals.push(FatigueSignal {
            name: "all_ambiguous".to_string(),
            description: format!(
                "Average prompt confidence is only {:.0}% — most prompts are unclear",
                avg_confidence * 100.0
            ),
            severity: "high".to_string(),
        });
        weight_sum += 0.25;
    }

    let fatigue_score = weight_sum.min(1.0);
    let fatigue_level = match fatigue_score {
        s if s >= 0.70 => "high",
        s if s >= 0.40 => "moderate",
        s if s >= 0.15 => "mild",
        _ => "none",
    }
    .to_string();

    Ok(FatigueReport {
        session_id,
        fatigue_score,
        fatigue_level,
        signals,
        prompt_count,
        gate_bypasses: bypass_count,
        avg_confidence,
        generated_at: now,
    })
}
