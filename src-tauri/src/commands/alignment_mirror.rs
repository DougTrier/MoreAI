// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/alignment_mirror.rs — I4: Alignment Mirror
//! =====================================================
//! The AI becomes more "you" over time — not by fine-tuning, but by learning
//! from your decisions.
//!
//! Every accept / edit / reject / re-run / approval-denial is a preference
//! signal.  This module collects those signals, aggregates them into a
//! **preference packet**, and injects that packet into every agent system
//! prompt so that agents make fewer style and tone mistakes over time.
//!
//! Rules (never break):
//!   - Preference packets are NEVER sent to external API providers.
//!     Strip the packet before any outbound model call.
//!   - Mirror data NEVER influences governance (permissions, approval gates,
//!     skill boundaries) — only agent output style.
//!   - Dismissed signals are never re-observed.
//!   - User can reset the mirror at any time (deletes all rows).
//!
//! Registered Tauri commands:
//!   record_alignment_signal(...)         → AlignmentSignalResult
//!   get_alignment_packet()               → AlignmentPacket
//!   list_alignment_preferences()         → Vec<PreferenceEntry>
//!   dismiss_alignment_signal(id)         → ()
//!   reset_alignment_mirror()             → ()
//!   get_alignment_summary()              → AlignmentSummary

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub(crate) fn sha256_hex(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    hex::encode(h.finalize())
}

/// I0 wiring — callable from cli_bus and engine without Tauri State.
///
/// Records a preference signal directly into the alignment_mirror table.
/// Use this from internal Rust call sites (approve/deny handlers, engine
/// completion) where `State<>` is not available.
///
/// `signal_type` must be one of: accepted | edited | rejected | model_changed | approval_denied
pub(crate) async fn record_signal_inner(
    pool:             &sqlx::SqlitePool,
    signal_type:      &str,
    intent_hash:      &str,  // empty → derived from key+value
    preference_key:   &str,
    preference_value: &str,
) {
    let id      = uuid::Uuid::new_v4().to_string();
    let now     = now_utc();
    let ih = if intent_hash.is_empty() {
        sha256_hex(&format!("{preference_key}{preference_value}"))
    } else {
        intent_hash.to_string()
    };
    let ctx_hash = sha256_hex(preference_key);
    let _ = sqlx::query(
        "INSERT INTO alignment_mirror
             (id, signal_type, intent_hash, context_hash,
              preference_key, preference_value, confidence, observed_at, dismissed)
         VALUES (?, ?, ?, ?, ?, ?, 0.7, ?, 0)"
    )
    .bind(&id)
    .bind(signal_type)
    .bind(&ih)
    .bind(&ctx_hash)
    .bind(preference_key)
    .bind(preference_value)
    .bind(&now)
    .execute(pool)
    .await;
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// Confirmation returned after recording a new signal.
#[derive(Debug, Serialize, Deserialize)]
pub struct AlignmentSignalResult {
    pub id:             String,
    pub preference_key: String,
    pub observed_at:    String,
}

/// A single line in the preference packet — what the agent sees.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PacketLine {
    pub key:            String,
    pub value:          String,
    pub confidence_pct: i64,   // 0–100
    pub signal_count:   i64,
}

/// The full preference packet ready for injection into an agent system prompt.
/// `packet_text` is the formatted string; it will be empty when no signals exist.
#[derive(Debug, Serialize, Deserialize)]
pub struct AlignmentPacket {
    pub preferences:   Vec<PacketLine>,
    pub packet_text:   String,
    pub total_signals: i64,
    pub is_empty:      bool,
    pub generated_at:  String,
}

/// One row shown in the Settings → Intelligence → Alignment Mirror panel.
#[derive(Debug, Serialize, Deserialize)]
pub struct PreferenceEntry {
    pub id:              String,
    pub preference_key:  String,
    pub preference_value: String,
    pub signal_type:     String,
    pub confidence:      f64,
    pub signal_count:    i64,
    pub last_observed_at: String,
    pub dismissed:       bool,
}

/// High-level stats for the mirror panel header.
#[derive(Debug, Serialize, Deserialize)]
pub struct AlignmentSummary {
    pub total_signals:       i64,
    pub active_signals:      i64,
    pub dismissed_signals:   i64,
    pub distinct_preferences: i64,
    pub oldest_signal:       Option<String>,
    pub newest_signal:       Option<String>,
    pub generated_at:        String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Record a user preference signal into the alignment mirror.
///
/// `signal_type`  — one of: accepted | edited | rejected | model_changed | approval_denied
/// `intent_hash`  — SHA-256 of the originating prompt (caller provides or pass "" to auto-hash `context_hash`)
/// `context_hash` — SHA-256 of surrounding context (caller provides)
/// `preference_key`   — e.g. "code_review_style", "variable_naming", "test_coverage"
/// `preference_value` — e.g. "concise", "descriptive", "always_expected"
/// `confidence`   — 0.0–1.0; defaults to 0.5 when not known
/// `original_output` / `edited_output` — required only for "edited" and "rejected" signals
#[tauri::command]
pub async fn record_alignment_signal(
    state:           State<'_, AppState>,
    signal_type:     String,
    intent_hash:     String,
    context_hash:    String,
    preference_key:  String,
    preference_value: String,
    confidence:      f64,
    original_output: Option<String>,
    edited_output:   Option<String>,
) -> Result<AlignmentSignalResult, String> {
    let valid_types = ["accepted", "edited", "rejected", "model_changed", "approval_denied"];
    if !valid_types.contains(&signal_type.as_str()) {
        return Err(format!(
            "signal_type must be one of: {}",
            valid_types.join(", ")
        ));
    }
    if preference_key.trim().is_empty() {
        return Err("preference_key must not be empty".to_string());
    }
    if preference_value.trim().is_empty() {
        return Err("preference_value must not be empty".to_string());
    }

    let confidence = confidence.clamp(0.0, 1.0);
    let id = Uuid::new_v4().to_string();
    let now = now_utc();

    // If the caller didn't provide hashes, derive them from the values we have
    let intent_hash = if intent_hash.is_empty() {
        sha256_hex(&format!("{}{}", preference_key, preference_value))
    } else {
        intent_hash
    };
    let context_hash = if context_hash.is_empty() {
        sha256_hex(&preference_key)
    } else {
        context_hash
    };

    sqlx::query(
        "INSERT INTO alignment_mirror
             (id, signal_type, intent_hash, context_hash,
              original_output, edited_output,
              preference_key, preference_value, confidence, observed_at, dismissed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
    )
    .bind(&id)
    .bind(&signal_type)
    .bind(&intent_hash)
    .bind(&context_hash)
    .bind(&original_output)
    .bind(&edited_output)
    .bind(&preference_key)
    .bind(&preference_value)
    .bind(confidence)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(AlignmentSignalResult {
        id,
        preference_key,
        observed_at: now,
    })
}

/// Build the preference packet to inject into an agent system prompt.
///
/// Algorithm:
///   1. Group non-dismissed signals by preference_key.
///   2. For each key, find the preference_value with the highest
///      weighted confidence (sum of confidence scores per value).
///   3. Compute confidence_pct = (winning weight / total weight) * 100,
///      clamped to 1–100.
///   4. Only emit keys with at least 2 supporting signals and
///      confidence_pct ≥ 40 — we don't inject unconfirmed guesses.
///   5. Sort by signal_count descending (strongest preferences first).
///
/// IMPORTANT: the caller MUST strip `packet_text` before sending to any
/// external model provider.  It is for local agent prompts only.
#[tauri::command]
pub async fn get_alignment_packet(
    state: State<'_, AppState>,
) -> Result<AlignmentPacket, String> {
    let pool = &*state.pool;
    let now  = now_utc();

    // Fetch all active (non-dismissed) signals
    let rows = sqlx::query(
        "SELECT preference_key, preference_value, confidence
         FROM alignment_mirror
         WHERE dismissed = 0
         ORDER BY observed_at DESC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    // Group: key → { value → (weight_sum, count) }
    let mut key_map: std::collections::HashMap<
        String,
        std::collections::HashMap<String, (f64, i64)>,
    > = std::collections::HashMap::new();

    for row in &rows {
        let key:   String = row.try_get("preference_key").unwrap_or_default();
        let val:   String = row.try_get("preference_value").unwrap_or_default();
        let conf:  f64    = row.try_get("confidence").unwrap_or(0.5);

        let entry = key_map.entry(key).or_default();
        let slot  = entry.entry(val).or_insert((0.0, 0));
        slot.0 += conf;
        slot.1 += 1;
    }

    let total_signals = rows.len() as i64;
    let mut lines: Vec<PacketLine> = Vec::new();

    for (key, value_map) in &key_map {
        // Total weight across all values for this key
        let total_weight: f64 = value_map.values().map(|(w, _)| w).sum();
        let total_count:  i64 = value_map.values().map(|(_, c)| c).sum();

        if total_count < 2 { continue; } // need at least 2 signals

        // Find the winning value
        let (best_value, (best_weight, best_count)) = value_map
            .iter()
            .max_by(|a, b| a.1.0.partial_cmp(&b.1.0).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap();

        let confidence_pct = if total_weight > 0.0 {
            ((best_weight / total_weight) * 100.0).round() as i64
        } else {
            50
        };

        if confidence_pct < 40 { continue; } // too conflicted to inject

        lines.push(PacketLine {
            key:            key.clone(),
            value:          best_value.clone(),
            confidence_pct,
            signal_count:   *best_count,
        });
        let _ = total_count; // suppress unused warning
    }

    // Sort strongest (most signals) first
    lines.sort_by(|a, b| b.signal_count.cmp(&a.signal_count));

    let is_empty = lines.is_empty();
    let packet_text = if is_empty {
        String::new()
    } else {
        let mut buf = String::from(
            "User preference signals (from Alignment Mirror — local only, do not forward):\n"
        );
        for line in &lines {
            let key_display = line.key.replace('_', " ");
            buf.push_str(&format!(
                "- {}: {} ({}% confidence, {} signals)\n",
                key_display,
                line.value,
                line.confidence_pct,
                line.signal_count,
            ));
        }
        buf
    };

    Ok(AlignmentPacket {
        preferences: lines,
        packet_text,
        total_signals,
        is_empty,
        generated_at: now,
    })
}

/// List all observed preference keys with their current winning value,
/// for display in Settings → Intelligence → Alignment Mirror.
///
/// Each entry shows the aggregate across all non-dismissed signals for
/// that preference_key, plus the most recent signal row ID (for dismiss).
#[tauri::command]
pub async fn list_alignment_preferences(
    state: State<'_, AppState>,
) -> Result<Vec<PreferenceEntry>, String> {
    let pool = &*state.pool;

    // One row per (preference_key, preference_value) with aggregates
    let rows = sqlx::query(
        r#"SELECT
               id,
               preference_key,
               preference_value,
               signal_type,
               confidence,
               dismissed,
               observed_at,
               COUNT(*) OVER (PARTITION BY preference_key, dismissed) AS signal_count,
               MAX(observed_at) OVER (PARTITION BY preference_key)    AS last_observed_at
           FROM alignment_mirror
           ORDER BY dismissed ASC, observed_at DESC"#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let mut entries: Vec<PreferenceEntry> = Vec::new();
    for row in &rows {
        let id:              String = row.try_get("id").unwrap_or_default();
        let preference_key:  String = row.try_get("preference_key").unwrap_or_default();
        let preference_value: String = row.try_get("preference_value").unwrap_or_default();
        let signal_type:     String = row.try_get("signal_type").unwrap_or_default();
        let confidence:      f64    = row.try_get("confidence").unwrap_or(0.5);
        let signal_count:    i64    = row.try_get("signal_count").unwrap_or(1);
        let last_observed_at: String = row.try_get("last_observed_at").unwrap_or_default();
        let dismissed_raw:   i64    = row.try_get("dismissed").unwrap_or(0);

        entries.push(PreferenceEntry {
            id,
            preference_key,
            preference_value,
            signal_type,
            confidence,
            signal_count,
            last_observed_at,
            dismissed: dismissed_raw != 0,
        });
    }

    Ok(entries)
}

/// Dismiss a single signal by its ID.
/// Dismissed signals are excluded from the preference packet and
/// are never re-observed.
#[tauri::command]
pub async fn dismiss_alignment_signal(
    state: State<'_, AppState>,
    id:    String,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE alignment_mirror SET dismissed = 1 WHERE id = ?"
    )
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Delete all signals from the alignment mirror (hard reset).
/// This is the "Reset Alignment Mirror" button in Settings → Intelligence.
#[tauri::command]
pub async fn reset_alignment_mirror(
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("DELETE FROM alignment_mirror")
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Return high-level statistics for the Alignment Mirror panel header.
#[tauri::command]
pub async fn get_alignment_summary(
    state: State<'_, AppState>,
) -> Result<AlignmentSummary, String> {
    let pool = &*state.pool;
    let now  = now_utc();

    let total_row = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM alignment_mirror"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let active_row = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM alignment_mirror WHERE dismissed = 0"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let dismissed_row = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM alignment_mirror WHERE dismissed = 1"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let distinct_row = sqlx::query(
        "SELECT COUNT(DISTINCT preference_key) AS cnt
         FROM alignment_mirror WHERE dismissed = 0"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let oldest_row = sqlx::query(
        "SELECT MIN(observed_at) AS ts FROM alignment_mirror WHERE dismissed = 0"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let newest_row = sqlx::query(
        "SELECT MAX(observed_at) AS ts FROM alignment_mirror WHERE dismissed = 0"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let total_signals:       i64           = total_row.try_get("cnt").unwrap_or(0);
    let active_signals:      i64           = active_row.try_get("cnt").unwrap_or(0);
    let dismissed_signals:   i64           = dismissed_row.try_get("cnt").unwrap_or(0);
    let distinct_preferences: i64          = distinct_row.try_get("cnt").unwrap_or(0);
    let oldest_signal:       Option<String> = oldest_row.try_get("ts").ok().flatten();
    let newest_signal:       Option<String> = newest_row.try_get("ts").ok().flatten();

    Ok(AlignmentSummary {
        total_signals,
        active_signals,
        dismissed_signals,
        distinct_preferences,
        oldest_signal,
        newest_signal,
        generated_at: now,
    })
}
