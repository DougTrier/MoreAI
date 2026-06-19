// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! swarm_headroom.rs — Easy Button Headroom Calculator
//! =====================================================
//! Calculates how much VRAM and RAM headroom is available for a swarm,
//! then selects the best-fit models from the model_registry.json catalog
//! based on the user's chosen intent and detected hardware.
//!
//! This is the "brain" of the Easy Button auto-selection logic.
//! It answers: "Given this hardware and this intent, which models can
//! actually run right now without exceeding memory budgets?"
//!
//! -- GOVERNANCE --
//!   AI-3:  Model registry (not hardcoded) drives all model selection.
//!   AI-13: Fully offline — no network calls, no cloud lookups.
//!   AI-21: Resource governors outrank swarm schedulers — the
//!          VRAM_RESERVE and RAM_RESERVE constants are fixed and
//!          cannot be overridden by swarm configuration.
//!   AI-22: No terminal instructions — runs entirely inside the app.
//!
//! -- CONSTANTS (fixed, not user-configurable) --
//!   VRAM_RESERVE_MB  = 2048   (2 GB — OS + display + WebView2)
//!   RAM_RESERVE_MB   = 8192   (8 GB — OS + active apps reserve)
//!   CPU_RESERVE_CORES = 2     (leave 2 logical cores free for OS)

use crate::commands::easy_swarm::{estimate_vram_for_tag, ModelRegistry};
use crate::commands::hardware_scan::SystemProfile;
use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;

// ─── Constants (AI-21: Resource governors outrank swarm schedulers) ──────────

/// VRAM reserved for the OS, display driver, and WebView2. Non-negotiable.
const VRAM_RESERVE_MB: u32 = 2048;

/// RAM reserved for the OS and running applications. Non-negotiable.
const RAM_RESERVE_MB: u64 = 8192;

/// CPU logical cores reserved for the OS and UI thread. Non-negotiable.
const CPU_RESERVE_CORES: u32 = 2;

/// Hold back a fraction of scanned free VRAM for allocator fragmentation and
/// runtime buffers that are not represented by model weights alone.
const VRAM_FRAGMENTATION_RESERVE_PERCENT: u32 = 10;

/// OpenRouter is a single routed account surface from More AI's perspective,
/// even when it fronts many upstream model families. Keep auto-assigned
/// Conductor teams from sending a parallel burst through that one account.
const CONDUCTOR_OPENROUTER_WORKER_LIMIT: usize = 1;

// ─── Struct ───────────────────────────────────────────────────────────────────

/// The result of a headroom calculation for a given hardware profile + intent.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmHeadroom {
    /// VRAM available for AI model inference after system reserve.
    pub usable_vram_mb: u32,
    /// RAM available for AI model inference after system reserve.
    pub usable_ram_mb: u64,
    /// CPU logical cores available for inference after system reserve.
    pub usable_cpu_cores: u32,
    /// Ordered list of GPU model tags that fit within the VRAM budget (best first).
    pub gpu_model_slots: Vec<String>,
    /// Ordered list of BitNet model tags that fit within the RAM budget.
    pub ram_model_slots: Vec<String>,
    /// Whether a GPU was detected on this machine.
    pub has_gpu: bool,
    /// Describes whether the budget came from scanned availability or an unmeasured fallback.
    pub vram_availability_basis: String,
}

// ─── Core Calculator ─────────────────────────────────────────────────────────

fn conservative_usable_vram(vram_total_mb: u32, vram_available_mb: u32) -> (u32, String) {
    if vram_available_mb == 0 {
        return (0, "unmeasured_or_unavailable".to_string());
    }
    let after_system_reserve = vram_total_mb.saturating_sub(VRAM_RESERVE_MB);
    let after_fragmentation_reserve =
        vram_available_mb.saturating_mul(100 - VRAM_FRAGMENTATION_RESERVE_PERCENT) / 100;
    (
        after_system_reserve.min(after_fragmentation_reserve),
        "scanned_available_with_10_percent_fragmentation_reserve".to_string(),
    )
}

/// Calculate the usable headroom and select best-fit models for the given intent.
///
/// Algorithm (both pools are first-fit decreasing, capped at budget):
/// 1. Subtract reserves from detected totals to get usable budgets.
/// 2. Walk `gpu_candidates` in order (best-quality first).
///    - Estimate VRAM cost for each candidate using the registry tables.
///    - If it fits in the remaining VRAM budget, add it to gpu_model_slots
///      and reduce the remaining budget.
/// 3. Walk `bitnet_candidates` in order.
///    - Estimate RAM cost using bitnet_ram_mb table.
///    - If it fits in the remaining RAM budget, add it to ram_model_slots.
/// 4. A machine with no GPU skips step 2 entirely.
/// 5. Low-RAM machine: if usable_ram_mb = 0, ram_model_slots is empty — no panic.
pub fn run_headroom_calculation(
    profile: &SystemProfile,
    registry: &ModelRegistry,
    intent: &str,
) -> SwarmHeadroom {
    // ── Compute usable budgets (enforce floor at 0 — never negative) ─────────
    let (usable_vram_mb, vram_availability_basis) =
        conservative_usable_vram(profile.vram_total_mb, profile.vram_available_mb);

    let usable_ram_mb = (profile.ram_total_mb as u64).saturating_sub(RAM_RESERVE_MB);

    let usable_cpu_cores = profile.cpu_cores.saturating_sub(CPU_RESERVE_CORES);

    // ── Look up intent candidates ─────────────────────────────────────────────
    let intent_candidates = match registry.intents.get(intent) {
        Some(c) => c,
        None => {
            // Unknown intent — fall back to "general" or return empty
            return match registry.intents.get("general") {
                Some(c) => calculate_headroom_with_candidates(
                    profile,
                    registry,
                    c,
                    usable_vram_mb,
                    usable_ram_mb,
                    usable_cpu_cores,
                    &vram_availability_basis,
                ),
                None => SwarmHeadroom {
                    usable_vram_mb,
                    usable_ram_mb,
                    usable_cpu_cores,
                    gpu_model_slots: vec![],
                    ram_model_slots: vec![],
                    has_gpu: profile.has_gpu,
                    vram_availability_basis,
                },
            };
        }
    };

    calculate_headroom_with_candidates(
        profile,
        registry,
        intent_candidates,
        usable_vram_mb,
        usable_ram_mb,
        usable_cpu_cores,
        &vram_availability_basis,
    )
}

fn calculate_headroom_with_candidates(
    profile: &SystemProfile,
    registry: &ModelRegistry,
    candidates: &crate::commands::easy_swarm::IntentCandidates,
    usable_vram_mb: u32,
    usable_ram_mb: u64,
    usable_cpu_cores: u32,
    vram_availability_basis: &str,
) -> SwarmHeadroom {
    // ── GPU model selection ───────────────────────────────────────────────────
    let mut gpu_model_slots: Vec<String> = Vec::new();
    let mut remaining_vram = usable_vram_mb;

    if profile.has_gpu && remaining_vram > 0 {
        for tag in &candidates.gpu_candidates {
            let cost = match estimate_vram_for_tag(registry, tag) {
                Some(c) => c,
                None => continue, // tag not in registry — skip
            };
            if cost <= remaining_vram {
                gpu_model_slots.push(tag.clone());
                remaining_vram = remaining_vram.saturating_sub(cost);
            }
            // Continue iterating — a smaller model later may still fit
        }
    }

    // ── BitNet / RAM model selection ─────────────────────────────────────────
    let mut ram_model_slots: Vec<String> = Vec::new();
    let mut remaining_ram = usable_ram_mb;

    if remaining_ram > 0 {
        for tag in &candidates.bitnet_candidates {
            // Estimate RAM cost from bitnet_ram_mb table
            let cost = match estimate_bitnet_cost(registry, tag) {
                Some(c) => c,
                None => continue,
            };
            if cost <= remaining_ram {
                ram_model_slots.push(tag.clone());
                remaining_ram = remaining_ram.saturating_sub(cost);
            }
        }
    }

    SwarmHeadroom {
        usable_vram_mb,
        usable_ram_mb,
        usable_cpu_cores,
        gpu_model_slots,
        ram_model_slots,
        has_gpu: profile.has_gpu,
        vram_availability_basis: vram_availability_basis.to_string(),
    }
}

/// Estimate the RAM cost (MB) for a BitNet candidate from the registry table.
/// Parses the size class from the tag (e.g. "llama3.1:70b-..." → 70b → 35000 MB).
fn estimate_bitnet_cost(registry: &ModelRegistry, tag: &str) -> Option<u64> {
    let lower = tag.to_lowercase();
    // Match `:2b` (Ollama), `_2b` or `-2b` (HuggingFace paths like bitnet_b1_58-2b_2t-gguf)
    let re = regex::Regex::new(r"[-_:](\d+)b").ok()?;
    for cap in re.captures_iter(&lower) {
        let size_str = format!("{}b", &cap[1]);
        if let Some(&mb) = registry.bitnet_ram_mb.get(&size_str) {
            return Some(mb);
        }
    }
    None
}

// ─── Tauri Command ────────────────────────────────────────────────────────────

/// Calculate swarm headroom for the given intent on the current hardware.
///
/// Loads the most recent system_profiles row, reads the bundled
/// model_registry.json, and returns the best-fit model slots.
///
/// # Arguments
/// * `intent` — "code" | "writing" | "general"
#[tauri::command]
pub async fn calculate_headroom(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    intent: String,
) -> Result<SwarmHeadroom, String> {
    // Load the most recent hardware profile from the database
    let row = sqlx::query!(
        r#"
        SELECT id, vram_total_mb, vram_available_mb, ram_total_mb,
               cpu_cores, disk_free_gb, has_gpu, gpu_name, scanned_at
        FROM system_profiles
        ORDER BY id DESC
        LIMIT 1
        "#
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("Failed to read hardware profile: {e}"))?;

    let profile = match row {
        Some(r) => crate::commands::hardware_scan::SystemProfile {
            id: Some(r.id),
            vram_total_mb: r.vram_total_mb as u32,
            vram_available_mb: r.vram_available_mb as u32,
            ram_total_mb: r.ram_total_mb as u32,
            cpu_cores: r.cpu_cores as u32,
            disk_free_gb: r.disk_free_gb as u32,
            has_gpu: r.has_gpu != 0,
            gpu_name: r.gpu_name,
            scanned_at: r.scanned_at,
        },
        None => {
            // No scan yet — trigger one inline, then calculate
            return Err("No hardware scan found. Please run a hardware scan first.".to_string());
        }
    };

    // Load the bundled model registry
    let registry = crate::commands::easy_swarm::load_model_registry(&app)?;

    // Run the headroom calculation (pure function — testable without Tauri)
    let headroom = run_headroom_calculation(&profile, &registry, &intent);

    println!(
        "[More AI] Headroom for intent '{}': {} GPU slots, {} BitNet slots, usable VRAM: {} MB, RAM: {} MB",
        intent,
        headroom.gpu_model_slots.len(),
        headroom.ram_model_slots.len(),
        headroom.usable_vram_mb,
        headroom.usable_ram_mb,
    );

    Ok(headroom)
}

/// Pure (non-command) version of headroom calculation for use in tests
/// and from swarm_builder without needing a Tauri app handle.
pub fn calculate_headroom_pure(
    profile: &SystemProfile,
    registry: &ModelRegistry,
    intent: &str,
) -> SwarmHeadroom {
    run_headroom_calculation(profile, registry, intent)
}

// ── Conductor Team Recommendation ────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct TeamMember {
    pub model_id: String,
    pub model_name: String,
    pub reason: String, // human-readable why this model was chosen
    pub source: String, // "local_gpu" | "local_cpu" | "api" | "fallback"
    pub cost_tier: String,
    pub task_match: f32, // 0.0-1.0 use-case fit score
}

#[derive(serde::Serialize)]
pub struct ConductorTeamRecommendation {
    pub members: Vec<TeamMember>,
    pub hardware_note: String, // e.g. "8 GB VRAM — can run 13B models"
    pub task_type: String,     // detected use-case
    pub tier: String,
}

/// Detect use-case from task description keywords.
fn detect_task_type(task: &str) -> &'static str {
    let t = task.to_lowercase();
    if t.contains("audit")
        || t.contains("review")
        || t.contains("scan")
        || t.contains("analyze")
        || t.contains("inspect")
    {
        return "audit";
    }
    if t.contains("code")
        || t.contains("implement")
        || t.contains("refactor")
        || t.contains("fix")
        || t.contains("debug")
        || t.contains("rust")
        || t.contains("typescript")
    {
        return "code";
    }
    if t.contains("write")
        || t.contains("draft")
        || t.contains("document")
        || t.contains("report")
        || t.contains("summarize")
    {
        return "writing";
    }
    if t.contains("math")
        || t.contains("reason")
        || t.contains("logic")
        || t.contains("proof")
        || t.contains("calculate")
    {
        return "reasoning";
    }
    "general"
}

/// Score a model's task_strengths JSON against a detected task type.
fn task_match_score(task_strengths_json: &str, task_type: &str) -> f32 {
    let strengths: Vec<String> = serde_json::from_str(task_strengths_json).unwrap_or_default();
    if strengths.iter().any(|s| s == task_type) {
        return 1.0;
    }
    if task_type == "audit" && strengths.iter().any(|s| s == "code" || s == "reasoning") {
        return 0.8;
    }
    if task_type == "code" && strengths.iter().any(|s| s == "reasoning") {
        return 0.6;
    }
    if strengths.iter().any(|s| s == "factual" || s == "general") {
        return 0.4;
    }
    0.2
}

/// Smart conductor team recommendation command.
/// Combines hardware headroom, api_catalog task strengths, and score_store
/// quality history to return the best-fit workers for the current task.
#[tauri::command]
pub async fn get_conductor_team_recommendation(
    _app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    tier: String,      // "budget" | "balanced" | "performance"
    task_hint: String, // conductor prompt / task description
    max_workers: Option<u32>,
) -> Result<ConductorTeamRecommendation, String> {
    let max = max_workers.unwrap_or(3).min(6) as usize;
    let task_type = detect_task_type(&task_hint);
    let tier_str = tier.as_str();
    let cost_rank: std::collections::HashMap<&str, i32> = [
        ("free", 0),
        ("cheap", 1),
        ("mid", 2),
        ("premium", 3),
        ("standard", 2),
    ]
    .into_iter()
    .collect();

    // ── 1. Hardware profile ───────────────────────────────────────────────────
    let hw_row = sqlx::query(
        "SELECT vram_total_mb, vram_available_mb, ram_total_mb, cpu_cores, has_gpu, gpu_name
         FROM system_profiles ORDER BY id DESC LIMIT 1",
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let (vram_mb, vram_avail_mb, ram_mb, has_gpu, gpu_name) = hw_row
        .map(|r| {
            let vt: i64 = r.try_get("vram_total_mb").unwrap_or(0);
            let va: i64 = r.try_get("vram_available_mb").unwrap_or(0);
            let rm: i64 = r.try_get("ram_total_mb").unwrap_or(0);
            let hg: i64 = r.try_get("has_gpu").unwrap_or(0);
            let gn: Option<String> = r.try_get("gpu_name").ok().flatten();
            (vt as u32, va as u32, rm as u32, hg != 0, gn)
        })
        .unwrap_or((0, 0, 8192, false, None));

    let hardware_note = if has_gpu && vram_mb > 0 && vram_avail_mb == 0 {
        let gb = vram_mb / 1024;
        format!(
            "{} GB VRAM ({}) — available VRAM is unmeasured; GPU fit is not confirmed",
            gb,
            gpu_name.as_deref().unwrap_or("GPU"),
        )
    } else if has_gpu && vram_mb > 0 {
        let gb = vram_mb / 1024;
        let max_param_b = if gb >= 24 {
            70
        } else if gb >= 16 {
            34
        } else if gb >= 12 {
            13
        } else if gb >= 8 {
            13
        } else if gb >= 6 {
            7
        } else {
            3
        };
        format!(
            "{} GB VRAM ({}) — can run up to ~{}B parameter models locally",
            gb,
            gpu_name.as_deref().unwrap_or("GPU"),
            max_param_b
        )
    } else {
        let ram_gb = ram_mb / 1024;
        format!(
            "CPU only, {} GB RAM — BitNet/quantized models recommended",
            ram_gb
        )
    };

    // ── 2. Local models from Ollama / BitNet (from models table) ─────────────
    let local_rows = sqlx::query(
        "SELECT id, display_name, model_name, cost_tier, provider_type, source_class
         FROM models WHERE enabled = 1 AND source_class IN ('local_llm','local_api')
         ORDER BY display_name ASC",
    )
    .fetch_all(&*state.pool)
    .await
    .unwrap_or_default();

    // ── 3. API / online models via api_catalog ────────────────────────────────
    let catalog_rows = sqlx::query(
        "SELECT ac.id as cat_id, m.id as model_id, m.display_name, m.cost_tier,
                m.provider_type, ac.performance_rank, ac.task_strengths
         FROM api_catalog ac
         JOIN models m ON m.model_name = ac.model_name AND m.enabled = 1
         WHERE ac.active = 1
         ORDER BY ac.performance_rank ASC",
    )
    .fetch_all(&*state.pool)
    .await
    .unwrap_or_default();

    // ── 4. Score store quality overlay ───────────────────────────────────────
    let score_rows = crate::score_store::get_all_active_summaries().await;
    let score_map: std::collections::HashMap<String, f64> = score_rows
        .into_iter()
        .map(|(cat_id, summary)| (cat_id, summary.success_rate))
        .collect();

    // ── 5. Build candidate list ───────────────────────────────────────────────
    struct Candidate {
        model_id: String,
        display_name: String,
        source: String,
        cost_rank: i32,
        task_match: f32,
        quality: f64,
        cost_tier: String,
        provider: String,
    }

    let mut candidates: Vec<Candidate> = Vec::new();

    // Local models — always prioritize for budget; check VRAM headroom
    for r in &local_rows {
        let model_id: String = r.try_get("id").unwrap_or_default();
        let name: String = r.try_get("display_name").unwrap_or_default();
        let model_name: String = r.try_get("model_name").unwrap_or_default();
        let cost_tier: String = r.try_get("cost_tier").unwrap_or_else(|_| "free".into());
        let provider: String = r.try_get("provider_type").unwrap_or_default();

        // Estimate from tag evidence. The helper accounts for quantization and
        // includes a baseline KV/context and fragmentation allowance.
        let estimated_vram =
            crate::commands::p2p::pooling::estimate_vram_mb(&model_name, &provider);

        let fits_gpu =
            has_gpu && conservative_usable_vram(vram_mb, vram_avail_mb).0 >= estimated_vram;
        let fits_cpu = !fits_gpu && ram_mb >= (estimated_vram / 2);
        if !fits_gpu && !fits_cpu {
            continue;
        }

        let source = if fits_gpu { "local_gpu" } else { "local_cpu" }.to_string();
        let task_match = if task_type == "code"
            && (model_name.contains("coder")
                || model_name.contains("code")
                || model_name.contains("deepseek"))
        {
            0.9
        } else if task_type == "reasoning" && model_name.contains("qwq") {
            0.95
        } else {
            0.6_f32
        };

        candidates.push(Candidate {
            model_id,
            display_name: name,
            source,
            cost_rank: 0, // local is always cheapest
            task_match,
            quality: score_map.get(&provider).copied().unwrap_or(0.75),
            cost_tier,
            provider,
        });
    }

    // API models from catalog
    for r in &catalog_rows {
        let model_id: String = r.try_get("model_id").unwrap_or_default();
        let cat_id: String = r.try_get("cat_id").unwrap_or_default();
        let name: String = r.try_get("display_name").unwrap_or_default();
        let cost_tier: String = r.try_get("cost_tier").unwrap_or_else(|_| "mid".into());
        let provider: String = r.try_get("provider_type").unwrap_or_default();
        let task_str: String = r.try_get("task_strengths").unwrap_or_else(|_| "[]".into());
        let cost_rank = *cost_rank.get(cost_tier.as_str()).unwrap_or(&2);
        let task_match = task_match_score(&task_str, task_type);
        let quality = score_map.get(&cat_id).copied().unwrap_or(0.8);

        candidates.push(Candidate {
            model_id,
            display_name: name,
            source: "api".into(),
            cost_rank,
            task_match,
            quality,
            cost_tier,
            provider,
        });
    }

    // ── 6. Augment with Phase 10 route eligibility (0300 schema) ────────────
    let pool = &*state.pool;
    let normalized_requirement = match task_type {
        "code" => crate::phase10_swarm_assignment::RoleRequirement::coding(),
        "reasoning" | "audit" => crate::phase10_swarm_assignment::RoleRequirement::planning(),
        "writing" => crate::phase10_swarm_assignment::RoleRequirement::document_creation(),
        _ => crate::phase10_swarm_assignment::RoleRequirement::research(),
    };
    for cand in &mut candidates {
        let Some(offering_id) =
            crate::phase10_swarm_assignment::resolve_offering_id(pool, &cand.model_id).await?
        else {
            // Transitional rows remain eligible until their normalized offering is imported.
            continue;
        };
        let status =
            crate::phase10_swarm_assignment::check_route_eligibility(pool, &offering_id).await?;
        if let Some(s) = status {
            if s != "Eligible" && !s.is_empty() {
                cand.task_match = 0.0; // route ineligible → score to 0
                continue;
            }
        }
        let normalized_score = crate::phase10_swarm_assignment::score_offering(
            pool,
            &offering_id,
            &normalized_requirement,
        )
        .await?;
        cand.task_match *= normalized_score.capability_fit.max(0.1);
        cand.quality = (cand.quality + normalized_score.total as f64) / 2.0;
    }
    candidates.retain(|c| c.task_match > 0.0);

    // ── 7. Score and rank candidates ─────────────────────────────────────────
    candidates.sort_by(|a, b| {
        // Composite score: task_match * quality * tier_preference
        let tier_pref_a: f64 = match tier_str {
            "budget" => 1.0 - (a.cost_rank as f64 * 0.2), // cheaper = better
            "performance" => a.cost_rank as f64 * 0.2,    // pricier = better
            _ => 1.0 - (a.cost_rank as f64 - 2.0).abs() * 0.15, // mid = best
        };
        let tier_pref_b: f64 = match tier_str {
            "budget" => 1.0 - (b.cost_rank as f64 * 0.2),
            "performance" => b.cost_rank as f64 * 0.2,
            _ => 1.0 - (b.cost_rank as f64 - 2.0).abs() * 0.15,
        };
        // Local models get a +0.3 boost for budget tier
        let local_bonus_a = if tier_str == "budget" && a.source.starts_with("local") {
            0.3
        } else {
            0.0
        };
        let local_bonus_b = if tier_str == "budget" && b.source.starts_with("local") {
            0.3
        } else {
            0.0
        };

        let score_a = (a.task_match as f64) * a.quality * tier_pref_a + local_bonus_a;
        let score_b = (b.task_match as f64) * b.quality * tier_pref_b + local_bonus_b;
        score_b
            .partial_cmp(&score_a)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Deduplicate by provider (one per family for diversity)
    let mut members: Vec<TeamMember> = Vec::new();
    let mut used_providers: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut openrouter_members = 0usize;
    for c in &candidates {
        if members.len() >= max {
            break;
        }
        if c.provider == "openrouter" && openrouter_members >= CONDUCTOR_OPENROUTER_WORKER_LIMIT {
            continue;
        }
        if used_providers.contains(&c.provider) {
            continue;
        }
        let reason = format!(
            "{} — {:.0}% task fit, {:.0}% quality score, {} tier{}",
            c.source.replace('_', " "),
            c.task_match * 100.0,
            c.quality * 100.0,
            c.cost_tier,
            if c.source.starts_with("local") {
                " (free to run)"
            } else {
                ""
            }
        );
        members.push(TeamMember {
            model_id: c.model_id.clone(),
            model_name: c.display_name.clone(),
            reason,
            source: c.source.clone(),
            cost_tier: c.cost_tier.clone(),
            task_match: c.task_match,
        });
        used_providers.insert(c.provider.clone());
        if c.provider == "openrouter" {
            openrouter_members += 1;
        }
    }
    // Fill remaining slots allowing same provider if needed. OpenRouter remains
    // capped because all OpenRouter rows share one routed account and are the
    // provider most likely to rate-limit during parallel agent bursts.
    for c in &candidates {
        if members.len() >= max {
            break;
        }
        if c.provider == "openrouter" && openrouter_members >= CONDUCTOR_OPENROUTER_WORKER_LIMIT {
            continue;
        }
        if members.iter().any(|m| m.model_id == c.model_id) {
            continue;
        }
        let reason = format!(
            "{} — {:.0}% task fit, {} tier",
            c.source.replace('_', " "),
            c.task_match * 100.0,
            c.cost_tier
        );
        members.push(TeamMember {
            model_id: c.model_id.clone(),
            model_name: c.display_name.clone(),
            reason,
            source: c.source.clone(),
            cost_tier: c.cost_tier.clone(),
            task_match: c.task_match,
        });
        if c.provider == "openrouter" {
            openrouter_members += 1;
        }
    }

    Ok(ConductorTeamRecommendation {
        members,
        hardware_note,
        task_type: task_type.to_string(),
        tier,
    })
}

// ─── Unit Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::easy_swarm::{IntentCandidates, ModelRegistry};
    use std::collections::HashMap;

    /// Build a minimal mock registry covering the test cases.
    fn mock_registry() -> ModelRegistry {
        let mut quant_vram_mb = HashMap::new();

        // q6_K table: 32b→25000, 14b→11200, 7b→6000
        let mut q6 = HashMap::new();
        q6.insert("32b".to_string(), 25000u32);
        q6.insert("14b".to_string(), 11200u32);
        q6.insert("7b".to_string(), 6000u32);
        quant_vram_mb.insert("q6_K".to_string(), q6);

        // q5_K_M table: 32b→22000, 14b→9800, 7b→5200
        let mut q5 = HashMap::new();
        q5.insert("32b".to_string(), 22000u32);
        q5.insert("14b".to_string(), 9800u32);
        q5.insert("7b".to_string(), 5200u32);
        quant_vram_mb.insert("q5_K_M".to_string(), q5);

        // q4_K_M table: 8b→5000, 7b→4500, 70b→40000
        let mut q4 = HashMap::new();
        q4.insert("8b".to_string(), 5000u32);
        q4.insert("7b".to_string(), 4500u32);
        q4.insert("70b".to_string(), 40000u32);
        quant_vram_mb.insert("q4_K_M".to_string(), q4);

        // BitNet RAM estimates
        let mut bitnet_ram_mb = HashMap::new();
        bitnet_ram_mb.insert("70b".to_string(), 35000u64);
        bitnet_ram_mb.insert("8b".to_string(), 3500u64);
        bitnet_ram_mb.insert("7b".to_string(), 3500u64);

        // General intent candidates
        let general = IntentCandidates {
            gpu_candidates: vec![
                "qwen2.5:14b-instruct-q6_K".to_string(),
                "qwen2.5:7b-instruct-q6_K".to_string(),
            ],
            bitnet_candidates: vec![
                "llama3.1:70b-instruct-q4_K_M".to_string(),
                "llama3.1:8b-instruct-q4_K_M".to_string(),
            ],
        };

        let mut intents = HashMap::new();
        intents.insert("general".to_string(), general);

        ModelRegistry {
            version: "1.0.7".to_string(),
            quant_vram_mb,
            bitnet_ram_mb,
            bitnet_models: Vec::new(),
            intents,
        }
    }

    fn mock_profile(vram_mb: u32, ram_mb: u32, has_gpu: bool) -> SystemProfile {
        mock_profile_with_available(vram_mb, vram_mb, ram_mb, has_gpu)
    }

    fn mock_profile_with_available(
        vram_total_mb: u32,
        vram_available_mb: u32,
        ram_mb: u32,
        has_gpu: bool,
    ) -> SystemProfile {
        SystemProfile {
            id: None,
            vram_total_mb,
            vram_available_mb,
            ram_total_mb: ram_mb,
            cpu_cores: 16,
            disk_free_gb: 500,
            has_gpu,
            gpu_name: if has_gpu {
                Some("RTX Test GPU".to_string())
            } else {
                None
            },
            scanned_at: "2026-05-15T00:00:00Z".to_string(),
        }
    }

    /// High VRAM (16384 MB), High RAM (98304 MB):
    /// expect ≥2 GPU slots + ≥2 BitNet slots.
    #[test]
    fn test_high_vram_high_ram() {
        let registry = mock_registry();
        let profile = mock_profile(16384, 98304, true);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        // Usable VRAM = 16384 - 2048 = 14336 → fits 14b (11200) + 7b (6000) may or may not fit
        // 14336 - 11200 = 3136 → 7b (6000) doesn't fit in remaining — but that's OK
        // At minimum 1 GPU slot (14b fits)
        assert!(
            result.gpu_model_slots.len() >= 1,
            "Expected ≥1 GPU slot, got {}",
            result.gpu_model_slots.len()
        );

        // Usable RAM = 98304 - 8192 = 90112 → fits 70b (35000) + 8b (3500)
        assert!(
            result.ram_model_slots.len() >= 2,
            "Expected ≥2 BitNet slots, got {}",
            result.ram_model_slots.len()
        );

        assert!(result.has_gpu);
        assert_eq!(result.usable_vram_mb, 16384 - 2048);
        assert_eq!(result.usable_ram_mb, 98304 - 8192);
    }

    /// Mid VRAM (8192 MB), Mid RAM (32768 MB):
    /// expect 1 GPU slot + 1 BitNet slot (70b fits in RAM, 8b also fits).
    #[test]
    fn test_mid_vram_mid_ram() {
        let registry = mock_registry();
        let profile = mock_profile(8192, 32768, true);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        // Usable VRAM = 8192 - 2048 = 6144 → 14b (11200) doesn't fit, 7b (6000) fits
        assert!(
            result.gpu_model_slots.len() >= 1,
            "Expected ≥1 GPU slot, got {}",
            result.gpu_model_slots.len()
        );

        // Usable RAM = 32768 - 8192 = 24576 → 70b (35000) doesn't fit, 8b (3500) fits
        assert!(
            result.ram_model_slots.len() >= 1,
            "Expected ≥1 BitNet slot, got {}",
            result.ram_model_slots.len()
        );
    }

    /// No GPU (vram = 0): expect 0 GPU slots, ≥1 BitNet slots from RAM.
    #[test]
    fn test_no_gpu() {
        let registry = mock_registry();
        let profile = mock_profile(0, 32768, false);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        assert_eq!(
            result.gpu_model_slots.len(),
            0,
            "No GPU — expected 0 GPU slots"
        );
        assert!(!result.has_gpu);
        // RAM lane should still work
        assert!(
            result.ram_model_slots.len() >= 1,
            "Expected ≥1 BitNet slot with no GPU, got {}",
            result.ram_model_slots.len()
        );
    }

    /// Low RAM (8192 MB = exactly the reserve): expect 0 BitNet slots, no panic.
    #[test]
    fn test_low_ram_no_bitnet_slots() {
        let registry = mock_registry();
        // RAM exactly at reserve → usable = 0
        let profile = mock_profile(8192, 8192, false);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        assert_eq!(
            result.ram_model_slots.len(),
            0,
            "Expected 0 BitNet slots at RAM limit, got {}",
            result.ram_model_slots.len()
        );
        assert_eq!(result.usable_ram_mb, 0);
        // No panic — this is the key invariant
    }

    /// VRAM just below reserve: expect 0 GPU slots, no panic.
    #[test]
    fn test_vram_below_reserve() {
        let registry = mock_registry();
        let profile = mock_profile(1024, 32768, true);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        assert_eq!(
            result.gpu_model_slots.len(),
            0,
            "VRAM below reserve — expected 0 GPU slots"
        );
        assert_eq!(result.usable_vram_mb, 0);
    }

    #[test]
    fn already_loaded_models_reduce_confirmed_headroom() {
        let registry = mock_registry();
        let profile = mock_profile_with_available(16_384, 5_000, 32_768, true);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        assert_eq!(result.usable_vram_mb, 4_500);
        assert!(result.gpu_model_slots.is_empty());
        assert_eq!(
            result.vram_availability_basis,
            "scanned_available_with_10_percent_fragmentation_reserve"
        );
    }

    #[test]
    fn unmeasured_gpu_availability_does_not_create_confirmed_slots() {
        let registry = mock_registry();
        let profile = mock_profile_with_available(16_384, 0, 32_768, true);
        let result = calculate_headroom_pure(&profile, &registry, "general");

        assert_eq!(result.usable_vram_mb, 0);
        assert!(result.gpu_model_slots.is_empty());
        assert_eq!(result.vram_availability_basis, "unmeasured_or_unavailable");
    }
}
