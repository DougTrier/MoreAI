// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O12 — Adaptive Quantization Advisor
// =====================================
// Recommends the right quantization level for each installed Ollama model
// based on real acceptance rates from dna_model_outcomes and VRAM projections
// from the model size in Ollama /api/tags.
//
// Two recommendation types:
//   upgrade   — a higher quant predicts meaningfully better acceptance (> +3%)
//               at an acceptable VRAM cost (< +4 GB overhead)
//   downgrade — a lower quant predicts similar acceptance (< -3% loss)
//               with a meaningful VRAM saving (> 15% reduction)
//   optimal   — current quant is already the best balance for this hardware/task
//
// Quant quality model (based on GGUF known quality/size trade-offs):
//   Q2     → 0.70 quality  0.35 × Q8 size
//   Q3     → 0.82          0.43 × Q8 size
//   Q4_K_S → 0.87          0.51 × Q8 size
//   Q4_K_M → 0.90          0.53 × Q8 size   (most common default)
//   Q5_K_S → 0.93          0.62 × Q8 size
//   Q5_K_M → 0.95          0.64 × Q8 size
//   Q6_K   → 0.98          0.75 × Q8 size
//   Q8_0   → 1.00          1.00 × Q8 size
//   F16    → 1.00          2.00 × Q8 size
//
// Projected acceptance = current_acceptance × (candidate_quality / current_quality)
// Projected VRAM delta = current_size_bytes × (candidate_vram / current_vram − 1)
//
// Builds on:
//   dna_model_outcomes — acceptance_rate per model (execution_dna.rs)
//   Ollama /api/tags   — installed models with size_bytes
//
// Migration: 0276_quant_recommendations.sql
//
// Tauri commands:
//   analyze_quantization(days?)         → QuantAdvisorReport
//   get_quant_recommendations()         → Vec<QuantRecommendation>
//   dismiss_quant_recommendation(id)    → ()
//   get_quant_advisor_stats()           → QuantAdvisorStats

use serde::Serialize;
use tauri::State;

use super::ollama_server::OLLAMA_BASE;
use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Quality / VRAM factor tables

struct QuantProfile {
    name: &'static str,
    quality: f64,                    // 0–1 proxy for output quality at this quant level
    vram_factor: f64,                // fraction of Q8_0 model size used by this quant
    upgrade: Option<&'static str>,   // next quant up
    downgrade: Option<&'static str>, // next quant down
}

const QUANT_TABLE: &[QuantProfile] = &[
    QuantProfile {
        name: "q2",
        quality: 0.70,
        vram_factor: 0.35,
        upgrade: Some("q3"),
        downgrade: None,
    },
    QuantProfile {
        name: "q3",
        quality: 0.82,
        vram_factor: 0.43,
        upgrade: Some("q4_k_s"),
        downgrade: Some("q2"),
    },
    QuantProfile {
        name: "q4_k_s",
        quality: 0.87,
        vram_factor: 0.51,
        upgrade: Some("q4_k_m"),
        downgrade: Some("q3"),
    },
    QuantProfile {
        name: "q4_k_m",
        quality: 0.90,
        vram_factor: 0.53,
        upgrade: Some("q5_k_m"),
        downgrade: Some("q4_k_s"),
    },
    QuantProfile {
        name: "q4_0",
        quality: 0.87,
        vram_factor: 0.51,
        upgrade: Some("q4_k_m"),
        downgrade: Some("q3"),
    },
    QuantProfile {
        name: "q5_k_s",
        quality: 0.93,
        vram_factor: 0.62,
        upgrade: Some("q5_k_m"),
        downgrade: Some("q4_k_m"),
    },
    QuantProfile {
        name: "q5_k_m",
        quality: 0.95,
        vram_factor: 0.64,
        upgrade: Some("q6_k"),
        downgrade: Some("q5_k_s"),
    },
    QuantProfile {
        name: "q6_k",
        quality: 0.98,
        vram_factor: 0.75,
        upgrade: Some("q8_0"),
        downgrade: Some("q5_k_m"),
    },
    QuantProfile {
        name: "q8_0",
        quality: 1.00,
        vram_factor: 1.00,
        upgrade: None,
        downgrade: Some("q6_k"),
    },
    QuantProfile {
        name: "f16",
        quality: 1.00,
        vram_factor: 2.00,
        upgrade: None,
        downgrade: Some("q8_0"),
    },
    QuantProfile {
        name: "f32",
        quality: 1.00,
        vram_factor: 4.00,
        upgrade: None,
        downgrade: Some("f16"),
    },
];

fn find_quant(name: &str) -> Option<&'static QuantProfile> {
    let lc = name.to_lowercase();
    QUANT_TABLE.iter().find(|p| lc.contains(p.name))
}

// ─────────────────────────────────────────────────────────────────────────────
// Model name parsing

/// Split a model tag like `qwen2.5:7b-instruct-q4_K_M` into
/// (base = `qwen2.5:7b-instruct`, quant = `q4_k_m`).
fn split_model_quant(model_name: &str) -> Option<(String, String)> {
    let lower = model_name.to_lowercase();
    // Patterns to search for, longest first to prefer specific matches
    let markers = [
        "-q2_k", "-q3_k", "-q4_0", "-q4_k_s", "-q4_k_m", "-q4_k", "-q5_k_s", "-q5_k_m", "-q5_k",
        "-q6_k", "-q8_0", "-q8_k", "-q2", "-q3", "-q4", "-q5", "-q6", "-q8", "-f16", "-f32",
    ];
    for marker in markers {
        if let Some(pos) = lower.find(marker) {
            let base = model_name[..pos].to_string();
            let quant = lower[pos + 1..].to_string(); // strip leading '-'
            if !base.is_empty() {
                return Some((base, quant));
            }
        }
    }
    None
}

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone, sqlx::FromRow)]
pub struct QuantRecommendation {
    pub id: String,
    pub model_base: String,
    pub current_quant: String,
    pub recommended_quant: String,
    pub current_size_bytes: Option<i64>,
    pub current_acceptance: f64,
    pub predicted_acceptance: f64,
    pub acceptance_delta: f64,
    pub vram_delta_bytes: i64,
    pub inference_speed_delta: f64,
    pub recommendation_type: String,
    pub reason: String,
    pub dismissed: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct QuantAdvisorReport {
    pub models_scanned: usize,
    pub recommendations: usize,
    pub upgrades: usize,
    pub downgrades: usize,
    pub total_vram_saveable_bytes: i64,
}

#[derive(Debug, Serialize)]
pub struct QuantAdvisorStats {
    pub total_recommendations: i64,
    pub upgrades: i64,
    pub downgrades: i64,
    pub dismissed: i64,
    pub total_vram_saveable: i64,
    pub avg_acceptance_gain: f64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Ollama model list helper

#[derive(serde::Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaTagModel>,
}
#[derive(serde::Deserialize)]
struct OllamaTagModel {
    name: String,
    size: u64,
}

async fn fetch_ollama_models(client: &reqwest::Client) -> Vec<OllamaTagModel> {
    let resp = client
        .get(format!("{OLLAMA_BASE}/api/tags"))
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await;
    match resp {
        Ok(r) if r.status().is_success() => r
            .json::<OllamaTagsResponse>()
            .await
            .map(|t| t.models)
            .unwrap_or_default(),
        _ => vec![],
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Scan installed Ollama models + DNA acceptance rates; generate and upsert
/// quantization recommendations.
#[tauri::command]
pub async fn analyze_quantization(
    state: State<'_, AppState>,
    _days: Option<i64>,
) -> Result<QuantAdvisorReport, String> {
    let pool = &*state.pool;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // ── 1. Get installed Ollama models ────────────────────────────────────────
    let ollama_models = fetch_ollama_models(&client).await;

    // ── 2. Pull acceptance rates from dna_model_outcomes ─────────────────────
    use sqlx::Row;

    let dna_rows = sqlx::query(
        "SELECT model_id, acceptance_rate, run_count
         FROM dna_model_outcomes
         WHERE run_count >= 3
           AND acceptance_rate > 0",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    // Build map: model_id (as stored) → acceptance_rate
    let mut acceptance_map: std::collections::HashMap<String, f64> = dna_rows
        .iter()
        .filter_map(|r| {
            let id: String = r.try_get("model_id").ok()?;
            let rate: f64 = r.try_get("acceptance_rate").ok()?;
            Some((id.to_lowercase(), rate))
        })
        .collect();

    // Also build a name-only lookup (strip provider prefix)
    let name_only: std::collections::HashMap<String, f64> = acceptance_map
        .iter()
        .map(|(k, v)| {
            let stripped = k.trim_start_matches("ollama:").to_string();
            (stripped, *v)
        })
        .collect();
    acceptance_map.extend(name_only);

    // ── 3. For each model with a parseable quant, generate recommendations ────
    let mut models_scanned = 0usize;
    let mut total_recs = 0usize;
    let mut upgrades = 0usize;
    let mut downgrades = 0usize;
    let mut vram_saveable = 0i64;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    for model in &ollama_models {
        let Some((base, current_quant)) = split_model_quant(&model.name) else {
            continue;
        };
        let Some(cur_profile) = find_quant(&current_quant) else {
            continue;
        };
        models_scanned += 1;

        // Look up acceptance rate
        let model_lower = model.name.to_lowercase();
        let acceptance = acceptance_map
            .get(&model_lower)
            .or_else(|| acceptance_map.get(model_lower.trim_start_matches("ollama:")))
            .copied()
            .unwrap_or(0.5); // no data yet — assume 50%

        let size_bytes = model.size as i64;

        // ── Generate up to two candidates (upgrade + downgrade) ───────────────
        let candidates: Vec<(&'static str, &str)> = [
            cur_profile.upgrade.map(|u| (u, "upgrade")),
            cur_profile.downgrade.map(|d| (d, "downgrade")),
        ]
        .into_iter()
        .flatten()
        .collect();

        for (candidate_quant, direction) in candidates {
            let Some(cand_profile) = find_quant(candidate_quant) else {
                continue;
            };

            // Project quality
            let quality_ratio = cand_profile.quality / cur_profile.quality;
            let pred_acceptance = (acceptance * quality_ratio).min(0.99);
            let acceptance_delta = pred_acceptance - acceptance;

            // Project VRAM delta
            let vram_ratio = cand_profile.vram_factor / cur_profile.vram_factor;
            let vram_delta = ((size_bytes as f64) * (vram_ratio - 1.0)) as i64;

            // Speed heuristic: VRAM factor correlates with inference time
            let speed_delta = (vram_ratio - 1.0) * 100.0; // % change

            // Filter: only recommend if the change is meaningful
            let should_recommend = match direction {
                "upgrade" => {
                    acceptance_delta >= 0.03   // ≥ 3% acceptance gain
                    && vram_delta < 4_000_000_000 // < 4 GB extra VRAM cost
                }
                "downgrade" => {
                    acceptance_delta >= -0.05  // ≤ 5% acceptance loss
                    && vram_delta < -((size_bytes as f64 * 0.10) as i64) // saves ≥ 10% VRAM
                }
                _ => false,
            };

            let rec_type = if should_recommend {
                direction
            } else {
                "optimal"
            };

            if should_recommend {
                if direction == "upgrade" {
                    upgrades += 1;
                }
                if direction == "downgrade" {
                    downgrades += 1;
                    vram_saveable = vram_saveable.saturating_add(-vram_delta);
                }
                total_recs += 1;
            }

            let reason = build_reason(
                direction,
                acceptance,
                pred_acceptance,
                acceptance_delta,
                vram_delta,
                speed_delta,
            );

            let id = uuid::Uuid::new_v4().to_string();
            let _ = sqlx::query(
                "INSERT INTO quant_recommendations
                     (id, model_base, current_quant, recommended_quant,
                      current_size_bytes, current_acceptance, predicted_acceptance,
                      acceptance_delta, vram_delta_bytes, inference_speed_delta,
                      recommendation_type, reason, dismissed, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                 ON CONFLICT(model_base, current_quant, recommended_quant) DO UPDATE SET
                     current_size_bytes    = excluded.current_size_bytes,
                     current_acceptance    = excluded.current_acceptance,
                     predicted_acceptance  = excluded.predicted_acceptance,
                     acceptance_delta      = excluded.acceptance_delta,
                     vram_delta_bytes      = excluded.vram_delta_bytes,
                     inference_speed_delta = excluded.inference_speed_delta,
                     recommendation_type   = excluded.recommendation_type,
                     reason                = excluded.reason,
                     created_at            = excluded.created_at",
            )
            .bind(&id)
            .bind(&base)
            .bind(&current_quant)
            .bind(candidate_quant)
            .bind(size_bytes)
            .bind(acceptance)
            .bind(pred_acceptance)
            .bind(acceptance_delta)
            .bind(vram_delta)
            .bind(speed_delta)
            .bind(rec_type)
            .bind(&reason)
            .bind(&now)
            .execute(pool)
            .await;
        }
    }

    Ok(QuantAdvisorReport {
        models_scanned,
        recommendations: total_recs,
        upgrades,
        downgrades,
        total_vram_saveable_bytes: vram_saveable,
    })
}

fn build_reason(
    direction: &str,
    current_rate: f64,
    pred_rate: f64,
    acceptance_delta: f64,
    vram_delta: i64,
    speed_delta: f64,
) -> String {
    let delta_pct = (acceptance_delta * 100.0).abs();
    let vram_gb = vram_delta.abs() as f64 / 1_073_741_824.0;
    let speed_sign = if speed_delta > 0.0 { "+" } else { "-" };

    match direction {
        "upgrade" => format!(
            "+{delta_pct:.1}% acceptance ({:.0}% → {:.0}%), \
             +{vram_gb:.1} GB VRAM, {speed_sign}{:.0}% inference time",
            current_rate * 100.0,
            pred_rate * 100.0,
            speed_delta.abs()
        ),
        "downgrade" => format!(
            "-{vram_gb:.1} GB VRAM, {speed_sign}{:.0}% inference time, \
             only -{delta_pct:.1}% acceptance ({:.0}% → {:.0}%)",
            speed_delta.abs(),
            current_rate * 100.0,
            pred_rate * 100.0
        ),
        _ => format!(
            "Current {:.0}% acceptance; no significant improvement available",
            current_rate * 100.0
        ),
    }
}

/// Return all non-dismissed recommendations, ordered by |acceptance_delta| DESC.
#[tauri::command]
pub async fn get_quant_recommendations(
    state: State<'_, AppState>,
) -> Result<Vec<QuantRecommendation>, String> {
    let pool = &*state.pool;

    sqlx::query_as::<_, QuantRecommendation>(
        "SELECT id, model_base, current_quant, recommended_quant,
                current_size_bytes, current_acceptance, predicted_acceptance,
                acceptance_delta, vram_delta_bytes, inference_speed_delta,
                recommendation_type, reason, dismissed, created_at
         FROM quant_recommendations
         WHERE dismissed = 0
           AND recommendation_type != 'optimal'
         ORDER BY ABS(acceptance_delta) DESC
         LIMIT 100",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))
}

/// Dismiss a recommendation so it no longer appears in the panel.
#[tauri::command]
pub async fn dismiss_quant_recommendation(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE quant_recommendations SET dismissed = 1 WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|e| format!("DB error: {e}"))
}

/// Aggregate stats for the advisor stats cards.
#[tauri::command]
pub async fn get_quant_advisor_stats(
    state: State<'_, AppState>,
) -> Result<QuantAdvisorStats, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct StatsRow {
        total: i64,
        upgrades: i64,
        downgrades: i64,
        dismissed: i64,
        total_vram_save: i64,
        avg_accept_gain: f64,
    }

    let row = sqlx::query_as::<_, StatsRow>(
        "SELECT
             COUNT(*)                                                        AS total,
             SUM(CASE WHEN recommendation_type = 'upgrade'   THEN 1 ELSE 0 END) AS upgrades,
             SUM(CASE WHEN recommendation_type = 'downgrade' THEN 1 ELSE 0 END) AS downgrades,
             SUM(CASE WHEN dismissed = 1 THEN 1 ELSE 0 END)                 AS dismissed,
             COALESCE(
                 SUM(CASE WHEN vram_delta_bytes < 0 AND dismissed = 0
                          THEN -vram_delta_bytes ELSE 0 END), 0)            AS total_vram_save,
             COALESCE(
                 AVG(CASE WHEN recommendation_type = 'upgrade' AND dismissed = 0
                          THEN acceptance_delta ELSE NULL END), 0.0)        AS avg_accept_gain
         FROM quant_recommendations",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(QuantAdvisorStats {
        total_recommendations: row.total,
        upgrades: row.upgrades,
        downgrades: row.downgrades,
        dismissed: row.dismissed,
        total_vram_saveable: row.total_vram_save,
        avg_acceptance_gain: row.avg_accept_gain,
    })
}
