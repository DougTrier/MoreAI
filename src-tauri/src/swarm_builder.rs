// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! swarm_builder.rs — Easy Button Swarm Configuration Builder
//! ============================================================
//! Assembles SwarmConfigurations based on headroom and local model availability.
//! Handles automatically starting Ollama pulls for missing models.

use crate::commands::hardware_scan::SystemProfile;
use crate::commands::models::ModelRecord;
use crate::commands::swarm_headroom::calculate_headroom_pure;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

// ─── AUDIT-MED-019: Declarative Swarm Topology Config ────────────────────────
//
// Role definitions are loaded from `~/.more_ai/swarm_topology.json` at first
// use and cached for the process lifetime.  When the file is absent or invalid,
// `default_topology()` provides the identical behaviour to the old hardcoded
// constants — so existing deployments are unaffected.
//
// To customise roles without recompiling, create/edit the JSON file and restart
// the app.  The schema mirrors `SwarmTopologyConfig` below.
// ─────────────────────────────────────────────────────────────────────────────

/// One strength → role mapping loaded from `swarm_topology.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrengthRole {
    /// Strength key from `api_catalog.task_strengths` (e.g. `"reasoning"`).
    pub strength: String,
    /// Display name shown in the swarm role chip.
    pub name: String,
    /// System-prompt directive injected for this role.
    pub directive: String,
}

/// One fallback role cycled when no strength mapping matches.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FallbackRole {
    pub name: String,
    pub directive: String,
}

/// Runtime-loaded swarm topology configuration (MED-019).
///
/// Persisted as `~/.more_ai/swarm_topology.json`.  Absent = use defaults.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmTopologyConfig {
    /// Ordered list of strength → role mappings.  First match wins.
    pub strength_roles: Vec<StrengthRole>,
    /// Cycled round-robin when no strength matches or for local models.
    pub fallback_roles: Vec<FallbackRole>,
}

static TOPOLOGY_CONFIG: OnceLock<SwarmTopologyConfig> = OnceLock::new();

fn default_topology() -> SwarmTopologyConfig {
    SwarmTopologyConfig {
        strength_roles: vec![
            StrengthRole {
                strength: "reasoning".into(),
                name: "Analytical Reasoner".into(),
                directive: "Focus on logical decomposition, step-by-step analysis, and critically \
                            evaluating all claims. Challenge unsupported assumptions."
                    .into(),
            },
            StrengthRole {
                strength: "code".into(),
                name: "Code Specialist".into(),
                directive: "Focus on implementation quality, architecture decisions, and \
                            production-ready solutions. Write and critique code with precision."
                    .into(),
            },
            StrengthRole {
                strength: "creative".into(),
                name: "Creative Lead".into(),
                directive: "Focus on novel approaches, lateral thinking, and expressive output. \
                            Challenge conventional solutions and offer alternatives."
                    .into(),
            },
            StrengthRole {
                strength: "factual".into(),
                name: "Research Analyst".into(),
                directive: "Focus on factual accuracy, comprehensive coverage of sources, and \
                            identifying gaps in knowledge or reasoning."
                    .into(),
            },
            StrengthRole {
                strength: "math".into(),
                name: "Mathematical Reasoner".into(),
                directive: "Focus on quantitative analysis, formal verification, and precise \
                            calculation. Challenge any unverified numbers."
                    .into(),
            },
            StrengthRole {
                strength: "multimodal".into(),
                name: "Context Synthesizer".into(),
                directive: "Focus on integrating multiple streams of information and identifying \
                            cross-domain patterns."
                    .into(),
            },
            StrengthRole {
                strength: "summarization".into(),
                name: "Synthesis Specialist".into(),
                directive:
                    "Focus on distilling consensus, identifying key insights, and producing \
                            actionable summaries from all perspectives."
                        .into(),
            },
            StrengthRole {
                strength: "classification".into(),
                name: "Decision Analyst".into(),
                directive: "Focus on structured categorization, comparative analysis, and clear \
                            decision frameworks."
                    .into(),
            },
        ],
        fallback_roles: vec![
            FallbackRole {
                name: "Analytical Reasoner".into(),
                directive: "Focus on logical decomposition, step-by-step analysis, and critically \
                            evaluating all claims. Challenge unsupported assumptions."
                    .into(),
            },
            FallbackRole {
                name: "Code Specialist".into(),
                directive: "Focus on implementation quality, architecture decisions, and \
                            production-ready solutions. Write and critique code with precision."
                    .into(),
            },
            FallbackRole {
                name: "Creative Lead".into(),
                directive: "Focus on novel approaches, lateral thinking, and expressive output. \
                            Challenge conventional solutions and offer alternatives."
                    .into(),
            },
            FallbackRole {
                name: "Research Analyst".into(),
                directive: "Focus on factual accuracy, comprehensive coverage of sources, and \
                            identifying gaps in knowledge or reasoning."
                    .into(),
            },
            FallbackRole {
                name: "Critical Reviewer".into(),
                directive: "Focus on finding flaws, edge cases, and failure modes in any proposed \
                            solution. Be the devil's advocate."
                    .into(),
            },
        ],
    }
}

/// Returns a reference to the process-wide swarm topology configuration.
///
/// On first call, attempts to read `~/.more_ai/swarm_topology.json`.
/// Falls back to built-in defaults if the file is absent or malformed.
pub fn get_swarm_topology() -> &'static SwarmTopologyConfig {
    TOPOLOGY_CONFIG.get_or_init(|| {
        (|| -> Option<SwarmTopologyConfig> {
            let path = dirs::home_dir()?.join(".more_ai").join("swarm_topology.json");
            let content = std::fs::read_to_string(&path).ok()?;
            match serde_json::from_str(&content) {
                Ok(cfg) => Some(cfg),
                Err(e) => {
                    eprintln!("[swarm_builder] swarm_topology.json parse error: {e} — using built-in defaults");
                    None
                }
            }
        })()
        .unwrap_or_else(default_topology)
    })
}

/// Write the current (default) topology to disk so operators can edit it.
/// Called once at startup when the file does not yet exist.
pub fn ensure_topology_file() {
    let Some(home) = dirs::home_dir() else { return };
    let path = home.join(".more_ai").join("swarm_topology.json");
    if path.exists() {
        return;
    }
    if let Ok(json) = serde_json::to_string_pretty(&default_topology()) {
        let _ = std::fs::write(&path, json);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LaneContextMetadata {
    pub model_id: String,
    pub context_mode: String, // "full" | "tight" | "compressed" | "utility"
    pub context_tokens_seen: i64,
    pub summary_used: bool,
    pub effective_context_tokens: i64,
    pub historical_claims_allowed: bool, // false when context_mode = "utility"
    pub context_confidence: String,      // "high" | "medium" | "low"
}

pub fn usable_context(model: &ModelRecord) -> i64 {
    let effective = model
        .effective_context_tokens
        .unwrap_or((model.max_context_tokens.unwrap_or(4096) as f64 * 0.85) as i64);
    let margin = model.context_safety_margin_pct.unwrap_or(0.85);
    (effective as f64 * margin) as i64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmRole {
    pub model_id: String,
    pub role_name: String,
    pub role_directive: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmConfiguration {
    pub mode: String,
    pub intent: String,
    pub gpu_lanes: Vec<String>,
    pub ram_lanes: Vec<String>,
    /// DB model IDs for installed llama.cpp models — used as CPU/RAM lane
    /// when Ollama downloads would otherwise be queued for the same slot.
    pub llama_cpp_lane_model_ids: Vec<String>,
    pub api_lane_model_ids: Vec<String>,
    pub role_assignments: Vec<SwarmRole>,
    pub pending_downloads: Vec<String>,
    pub vram_budget_mb: u64,
    pub ram_budget_mb: u64,
    pub disk_check_failed: bool,
    pub context_metadata: Vec<LaneContextMetadata>,
    /// Context window (tokens) to pass to llama-server, derived from total RAM at swarm
    /// build time.  Stored here so activate_easy_swarm uses the same value that was
    /// computed when the profile was fresh — no second app_config lookup needed.
    pub computed_llama_ctx_size: u32,
}

/// Returns a stable provider family string for diversity bucketing.
/// Checks provider_type first (direct API keys) then falls back to model_name slug prefix
/// (OpenRouter models use provider_type='openrouter' or legacy 'custom_openai'
/// with slug like "anthropic/claude-opus-4").
fn provider_family(model_name: &str, provider_type: &str) -> &'static str {
    match provider_type {
        "anthropic" => return "anthropic",
        "openai" | "azure_openai" => return "openai",
        "google" => return "google",
        "deepseek" => return "deepseek",
        "mistral" | "mistralai" => return "mistral",
        "xai" => return "xai",
        "groq" => return "groq",
        "together" => return "together",
        _ => {}
    }
    let lower = model_name.to_lowercase();
    if lower.starts_with("anthropic/") {
        return "anthropic";
    }
    if lower.starts_with("openai/") {
        return "openai";
    }
    if lower.starts_with("google/") {
        return "google";
    }
    if lower.starts_with("meta-llama/") || lower.starts_with("meta/") {
        return "meta";
    }
    if lower.starts_with("mistralai/") || lower.starts_with("mistral/") {
        return "mistral";
    }
    if lower.starts_with("deepseek/") {
        return "deepseek";
    }
    if lower.starts_with("nvidia/") {
        return "nvidia";
    }
    if lower.starts_with("qwen/") {
        return "qwen";
    }
    if lower.starts_with("cohere/") {
        return "cohere";
    }
    if lower.starts_with("x-ai/") {
        return "xai";
    }
    "other"
}

/// Compute an optimal llama.cpp context window size (tokens) from total system RAM.
/// llama.cpp's KV cache scales roughly with ctx_size; more RAM means we can safely
/// give the model a larger window without evictions.  The server binary clamps to
/// a hard ceiling of 65536 tokens, so values above that are clamped here as well.
///
/// Tier table (generous — assumes the KV cache + model weights stay in RAM):
///   >= 64 GB  →  65536 (64k — max the server supports)
///   >= 32 GB  →  65536 (64k — 32 GB is plenty for 32k weights + 64k KV)
///   >= 16 GB  →  32768 (32k)
///   >= 8  GB  →  16384 (16k)
///   <  8  GB  →   8192 (8k  — safe minimum)
fn ctx_size_for_ram(ram_total_mb: u32) -> u32 {
    let ram_gb = ram_total_mb / 1024;
    let raw: u32 = if ram_gb >= 64 {
        131_072 // will be clamped — communicates "as large as possible"
    } else if ram_gb >= 32 {
        65_536
    } else if ram_gb >= 16 {
        32_768
    } else if ram_gb >= 8 {
        16_384
    } else {
        8_192
    };
    raw.clamp(512, 65_536) // hard ceiling matches bitnet_server.rs
}

/// Returns true if this model is not safe for a text-chat swarm lane.  These
/// models use image, video, audio, embedding, or rerank request shapes and will
/// fail when called through the standard chat completions path.
fn is_non_chat_swarm_model(model_name: &str) -> bool {
    let bare = model_name.trim_start_matches("models/").to_lowercase();
    // Google image models: imagen-*, imagegeneration@*, gemini-*-image-preview
    bare.starts_with("imagen")
        || bare.contains("imagegeneration")
        || bare.contains("image-preview")
        || bare.ends_with("-image")
        || bare.contains("-image-")
        || bare.contains("-image-generation")
        // OpenAI image models: dall-e-*, gpt-image-*
        || bare.starts_with("dall-e")
        || bare.starts_with("gpt-image")
        // Stability AI / generic image, video, audio, embeddings, and rerank models
        || bare.starts_with("stable-diffusion")
        || bare.starts_with("sd-")
        || bare.contains("text-to-image")
        || bare.contains("text-to-video")
        || bare.starts_with("veo")
        || bare.contains("/veo")
        || bare.contains("lyria")
        || bare.contains("tts")
        || bare.contains("whisper")
        || bare.contains("embedding")
        || bare.contains("embed")
        || bare.contains("rerank")
}

#[derive(Debug, Clone)]
struct SwarmLaneCandidate {
    id: String,
    model_name: String,
    provider_type: String,
    api_key_ref: String,
    endpoint_url: String,
    cost_tier: String,
    performance_rank: i64,
    input_cost_per_mtok: Option<f64>,
    output_cost_per_mtok: Option<f64>,
    context_tokens: Option<i64>,
}

fn is_openrouter_route(provider_type: &str, api_key_ref: &str, endpoint_url: &str) -> bool {
    provider_type == "openrouter"
        || api_key_ref == "openrouter_api_key"
        || endpoint_url.to_lowercase().contains("openrouter.ai")
}

fn provider_route_family(candidate: &SwarmLaneCandidate) -> String {
    let route = if is_openrouter_route(
        &candidate.provider_type,
        &candidate.api_key_ref,
        &candidate.endpoint_url,
    ) {
        "openrouter"
    } else {
        "direct"
    };
    format!(
        "{route}:{}",
        provider_family(&candidate.model_name, &candidate.provider_type)
    )
}

fn inferred_performance_rank(model_name: &str, base_rank: i64) -> i64 {
    let lower = model_name
        .trim_start_matches("models/")
        .to_lowercase()
        .replace('_', "-");

    if lower.contains("claude-opus-4")
        || lower.contains("claude-opus-5")
        || lower.contains("gpt-5")
        || lower.contains("o5")
    {
        return 1;
    }
    if (lower.contains("claude-sonnet") && lower.contains("-4"))
        || lower.contains("gemini-2.5-pro")
        || lower.contains("gemini-3")
        || lower == "o3"
        || lower.ends_with("/o3")
    {
        return 2;
    }
    if lower.contains("deepseek")
        && (lower.contains("r1") || lower.contains("v4-pro") || lower.contains("v3"))
    {
        return 3;
    }
    if lower.contains("mistral-large") || lower.contains("grok-3") {
        return 4;
    }

    base_rank
}

fn tier_rank_for_preference(pref: &str, tier: &str) -> i32 {
    match pref {
        "budget" => match tier {
            "cheap" | "free" => 0,
            "mid" | "paid" => 2,
            "premium" => 3,
            _ => 4,
        },
        "performance" => match tier {
            "premium" => 0,
            "mid" | "paid" => 1,
            "cheap" => 2,
            "free" => 3,
            _ => 4,
        },
        _ => match tier {
            "mid" | "paid" => 0,
            "cheap" => 1,
            "premium" => 2,
            "free" => 3,
            _ => 4,
        },
    }
}

fn cmp_optional_f64_asc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    let av = a.unwrap_or(f64::MAX);
    let bv = b.unwrap_or(f64::MAX);
    av.partial_cmp(&bv).unwrap_or(std::cmp::Ordering::Equal)
}

fn cmp_optional_f64_desc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    let av = a.unwrap_or(f64::MIN);
    let bv = b.unwrap_or(f64::MIN);
    bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
}

fn compare_swarm_candidates(
    pref: &str,
    a: &SwarmLaneCandidate,
    b: &SwarmLaneCandidate,
) -> std::cmp::Ordering {
    let a_tier = a.cost_tier.to_lowercase();
    let b_tier = b.cost_tier.to_lowercase();
    let tier_cmp =
        || tier_rank_for_preference(pref, &a_tier).cmp(&tier_rank_for_preference(pref, &b_tier));
    let context_cmp = || {
        b.context_tokens
            .unwrap_or(0)
            .cmp(&a.context_tokens.unwrap_or(0))
    };

    match pref {
        "budget" => a
            .performance_rank
            .cmp(&b.performance_rank)
            .then_with(context_cmp)
            .then_with(|| cmp_optional_f64_asc(a.input_cost_per_mtok, b.input_cost_per_mtok))
            .then_with(tier_cmp)
            .then_with(|| a.model_name.cmp(&b.model_name)),
        "performance" => a
            .performance_rank
            .cmp(&b.performance_rank)
            .then_with(context_cmp)
            .then_with(tier_cmp)
            .then_with(|| cmp_optional_f64_desc(a.output_cost_per_mtok, b.output_cost_per_mtok))
            .then_with(|| a.model_name.cmp(&b.model_name)),
        _ => tier_cmp()
            .then_with(|| a.performance_rank.cmp(&b.performance_rank))
            .then_with(context_cmp)
            .then_with(|| cmp_optional_f64_asc(a.input_cost_per_mtok, b.input_cost_per_mtok))
            .then_with(|| a.model_name.cmp(&b.model_name)),
    }
}

/// Match a registry candidate tag against locally installed Ollama models using
/// family+size prefix matching. Registry tags include quant suffixes like
/// `qwen2.5:14b-instruct-q6_K`; Ollama stores them as `qwen2.5:14b`. If the
/// local tag is a prefix of the candidate (up to the first hyphen after the
/// size), return the local tag so the swarm uses what's installed.
fn local_ollama_family_match(
    local_tags: &std::collections::HashSet<String>,
    candidate: &str,
) -> Option<String> {
    if local_tags.contains(candidate) {
        return Some(candidate.to_string());
    }
    // Extract base: "qwen2.5:14b-instruct-q6_K" → "qwen2.5:14b"
    let base = candidate.split('-').next().unwrap_or(candidate);
    for local in local_tags {
        if local.as_str() == base || candidate.starts_with(local.as_str()) {
            return Some(local.clone());
        }
        // HuggingFace GGUF paths: "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF"
        // Check if the candidate family+size appear in the normalized HF repo name.
        // "llama3.2:3b" → fam_norm="llama32", sz_norm="3b" → matches "llama323bindruct..."
        if local.starts_with("hf.co/") {
            let local_norm: String = local
                .to_lowercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect();
            let candidate_lc = candidate.to_lowercase();
            let (fam, sz) = candidate_lc
                .split_once(':')
                .unwrap_or((candidate_lc.as_str(), ""));
            let fam_norm: String = fam.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            let sz_norm: String = sz.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            if !fam_norm.is_empty()
                && !sz_norm.is_empty()
                && local_norm.contains(&fam_norm)
                && local_norm.contains(&sz_norm)
            {
                return Some(local.clone());
            }
        }
    }
    None
}

#[tauri::command]
pub async fn build_swarm_config(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    profile: SystemProfile,
    intent: String,
    mode: String,
    cost_preference: Option<String>,
    api_agent_count: Option<u32>,
    // IDs to exclude — used by the frontend backfill loop when health-checked models
    // all failed and we need a fresh batch without repeating the same candidates.
    exclude_model_ids: Option<Vec<String>>,
    api_only_fallback: Option<bool>,
) -> Result<SwarmConfiguration, String> {
    let registry = crate::commands::easy_swarm::load_model_registry(&app)?;
    let headroom = calculate_headroom_pure(&profile, &registry, &intent);
    let api_only_fallback = api_only_fallback.unwrap_or(false);

    let mut pending_downloads: Vec<String> = Vec::new();
    let mut pending_seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut gpu_lanes = Vec::new();
    let mut gpu_lanes_seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut ram_lanes = Vec::new();
    let mut api_lane_model_ids = Vec::new();

    // Get local ollama library. API-first fallback mode skips local runtime
    // probing so slow/stopped local services cannot block API-backed swarms.
    let local_tags: std::collections::HashSet<String> = if api_only_fallback {
        std::collections::HashSet::new()
    } else {
        crate::commands::ollama::list_local_ollama_models()
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|m| m.name)
            .collect()
    };

    // Get installed llama.cpp models from DB — these cover the CPU/RAM lane.
    // Only ONE model is used: llama-server loads a single GGUF at a time.
    // Prefer instruction-tuned models; deprioritize embedding/specialized models
    // (trilm, embed) which are not suitable for open-ended chat.
    let llama_cpp_lane_model_ids: Vec<String> = if api_only_fallback {
        Vec::new()
    } else {
        sqlx::query_as::<_, (String, String)>(
            r#"SELECT id, model_name FROM model_selection_view
               WHERE provider_type = 'llama_cpp' AND selection_status = 'selectable'
               ORDER BY
                 CASE
                   WHEN LOWER(model_name) LIKE '%instruct%' THEN 0
                   WHEN LOWER(model_name) LIKE '%chat%'     THEN 1
                   WHEN LOWER(model_name) LIKE '%trilm%'    THEN 9
                   WHEN LOWER(model_name) LIKE '%embed%'    THEN 9
                   ELSE 5
                 END,
                 model_name
               LIMIT 1"#,
        )
        .fetch_all(&*state.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|(id, _)| id)
        .collect()
    };
    let has_llama_cpp = !llama_cpp_lane_model_ids.is_empty();

    let mut total_download_size_mb: u64 = 0;

    // Check GPU lanes.
    // Registry tags use specific quant suffixes (e.g. "qwen2.5:14b-instruct-q6_K").
    // Ollama may store them without the quant suffix ("qwen2.5:14b"). Use prefix
    // matching so locally installed variants are used instead of re-downloading.
    // When a local match is found, register it in the models DB immediately so
    // ChatWorkspace auto-select can find it by model_name.
    if !api_only_fallback {
        let now_ts = chrono::Utc::now().to_rfc3339();
        for tag in headroom.gpu_model_slots {
            if let Some(local_match) = local_ollama_family_match(&local_tags, &tag) {
                // Skip if this local model is already in a lane — two registry candidates
                // (different quants) can resolve to the same installed model tag; running
                // the same model twice adds no diversity and wastes VRAM.
                if !gpu_lanes_seen.insert(local_match.clone()) {
                    continue;
                }
                gpu_lanes.push(local_match.clone());
                // Ensure it's in the models DB — only insert if no row already exists
                // for this model_name+provider_type combination, so repeated swarm
                // activations never accumulate duplicate rows.
                let reg_id = uuid::Uuid::new_v4().to_string();
                let display = local_match
                    .split(':')
                    .next()
                    .unwrap_or(&local_match)
                    .replace(['-', '_'], " ");
                let _ = sqlx::query!(
                "INSERT INTO models
                   (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                    model_name, enabled, supports_streaming, cost_tier, shareable, created_at, updated_at)
                 SELECT ?, ?, 'ollama', 'http://127.0.0.1:11434/v1', 'local_llm', '', ?, 1, 1, 'free', 0, ?, ?
                 WHERE NOT EXISTS (
                     SELECT 1 FROM models WHERE model_name = ? AND provider_type = 'ollama'
                 )",
                reg_id, display, local_match, now_ts, now_ts, local_match
            )
            .execute(&*state.pool)
            .await;
            } else {
                // Not installed — only queue one pending download per unique tag
                if pending_seen.insert(tag.clone()) {
                    // Also skip if we already have a download queued that resolves to the
                    // same family (e.g., two quants of qwen2.5 — only download one)
                    let base = tag.split('-').next().unwrap_or(&tag).to_string();
                    let already_queued = pending_downloads
                        .iter()
                        .any(|t| t.split('-').next().unwrap_or(t) == base);
                    if !already_queued {
                        gpu_lanes.push(tag.clone());
                        pending_downloads.push(tag.clone());
                        if let Some(vram_mb) =
                            crate::commands::easy_swarm::estimate_vram_for_tag(&registry, &tag)
                        {
                            total_download_size_mb += vram_mb as u64;
                        }
                    }
                }
            }
        }
    }

    // Check RAM lanes.
    // If llama.cpp models are installed, they cover the CPU/RAM slot — skip
    // any Ollama download for that tier to avoid downloading a duplicate copy
    // of a model the user already has as a GGUF file.
    if !api_only_fallback && !has_llama_cpp {
        for tag in headroom.ram_model_slots {
            ram_lanes.push(tag.clone());
            if !local_tags.contains(&tag) && pending_seen.insert(tag.clone()) {
                pending_downloads.push(tag.clone());
                let lower = tag.to_lowercase();
                if let Some(re) = regex::Regex::new(r":(\d+)b").ok() {
                    if let Some(cap) = re.captures(&lower) {
                        let size_str = format!("{}b", &cap[1]);
                        if let Some(&ram_mb) = registry.bitnet_ram_mb.get(&size_str) {
                            total_download_size_mb += ram_mb;
                        }
                    }
                }
            }
        }
    }

    let disk_free_mb = (profile.disk_free_gb as u64).saturating_mul(1024);
    let disk_check_failed =
        !pending_downloads.is_empty() && (total_download_size_mb > disk_free_mb);

    // Reset health_status and auth_status for all direct-API catalog providers so a
    // prior failed health check (e.g. before the user added their key) doesn't
    // permanently exclude a model from future swarm runs. Also reset custom_openai
    // auth_status so OR models blocked by an old health check with no key become
    // selectable again once the key is configured.
    {
        let catalog_providers = crate::api_catalog::catalog_provider_types();
        for pt in &catalog_providers {
            // Clear all bad health_status flags: 'offline' from failed checks and
            // 'error'/'timeout' from probe runs that hit APIs without auth (false negatives).
            // The fillApiLanes health check immediately re-verifies so this is safe.
            let _ = sqlx::query(
                "UPDATE models SET health_status = NULL
                 WHERE provider_type = ? AND health_status IN ('offline', 'error', 'timeout')",
            )
            .bind(pt)
            .execute(&*state.pool)
            .await;
        }
        // Reset blocked auth_status for ALL catalog provider types. The daily probe may have
        // set 'invalid' due to unauthenticated 401 (probe bug with empty api_key_ref).
        // fillApiLanes health-checks re-verify all candidates immediately after this.
        for pt in &catalog_providers {
            let _ = sqlx::query(
                "UPDATE models SET auth_status = 'unknown'
                 WHERE provider_type = ? AND auth_status = 'invalid'",
            )
            .bind(pt)
            .execute(&*state.pool)
            .await;
        }
        let _ = sqlx::query(
            "UPDATE models SET health_status = NULL
             WHERE (provider_type IN ('custom_openai', 'openrouter')
                    OR api_key_ref = 'openrouter_api_key'
                    OR endpoint_url LIKE '%openrouter.ai%')
               AND health_status IN ('offline', 'error', 'timeout')",
        )
        .execute(&*state.pool)
        .await;
        let _ = sqlx::query(
            "UPDATE models SET auth_status = 'unknown'
             WHERE (provider_type IN ('custom_openai', 'openrouter')
                    OR api_key_ref = 'openrouter_api_key'
                    OR endpoint_url LIKE '%openrouter.ai%')
               AND auth_status = 'invalid'",
        )
        .execute(&*state.pool)
        .await;
    }

    // Check API lanes — only for "full" mode. "local" mode must never include
    // cloud API models regardless of what api_agent_count is passed.
    let pref = cost_preference.as_deref().unwrap_or("balanced");
    let agent_limit = if mode == "local" {
        0i64 // force zero API agents for local-only swarms
    } else {
        api_agent_count.unwrap_or(1).clamp(1, 10) as i64
    };
    eprintln!(
        "[SWARM DEBUG] build_swarm_config: mode={mode} pref={pref} agent_limit={agent_limit}"
    );
    if agent_limit > 0 {
        // ── Pre-step: clear stale 'offline' flags for providers with valid keys ─
        // The "Test All Online" button marks models offline on transient failures.
        // Before building swarm candidates, re-enable any catalog models whose
        // provider key is currently available — they should always be swarm-eligible.
        crate::api_catalog::clear_stale_offline_for_keyed_providers(&*state.pool).await;

        // ── Source 1: API Catalog (auto-discovers all providers with keys) ─────
        let catalog_candidates =
            crate::api_catalog::get_catalog_candidates(pref, &*state.pool).await;
        eprintln!(
            "[SWARM DEBUG] catalog_candidates count={}",
            catalog_candidates.len()
        );
        for c in &catalog_candidates {
            eprintln!(
                "[SWARM DEBUG]   catalog: {}/{} (tier={} rank={})",
                c.provider_type, c.model_name, c.cost_tier, c.performance_rank
            );
        }

        // ── Source 2: OpenRouter / custom_openai from models table ────────────
        // Include OR models if:
        //   (a) the user has the dedicated openrouter_api_key set (covers Catalog-synced models), OR
        //   (b) the user has custom_openai models added via Connect AI with their own key refs.
        // Case (b) catches users who configured OR through Connect AI (UUID-based key ref)
        // rather than via the Catalog sync flow that sets openrouter_api_key.
        let or_key = crate::key_store::retrieve_key("openrouter_api_key")
            .await
            .unwrap_or_default();
        let or_key_alias = crate::key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
        let or_key_set = !or_key.is_empty() || !or_key_alias.is_empty();
        eprintln!("[SWARM DEBUG] or_key_set={or_key_set}");

        // When OR key IS set: any enabled custom_openai model may be used.
        // When OR key is NOT set: only include models with their own key refs (not OR-synced ones).
        let has_openrouter: bool = if or_key_set {
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM models
                 WHERE enabled = 1
                   AND (provider_type IN ('custom_openai', 'openrouter')
                        OR api_key_ref = 'openrouter_api_key'
                        OR endpoint_url LIKE '%openrouter.ai%')",
            )
            .fetch_one(&*state.pool)
            .await
            .unwrap_or(0)
                > 0
        } else {
            // Look for custom_openai models added directly (not via OR catalog sync)
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM model_selection_view
                 WHERE (provider_type IN ('custom_openai', 'openrouter')
                        OR api_key_ref = 'openrouter_api_key'
                        OR endpoint_url LIKE '%openrouter.ai%')
                   AND selection_status = 'selectable'
                   AND api_key_ref NOT IN ('', 'openrouter_api_key')",
            )
            .fetch_one(&*state.pool)
            .await
            .unwrap_or(0)
                > 0
        };

        let mut openrouter_rows: Vec<SwarmLaneCandidate> = Vec::new();
        if has_openrouter {
            // When OR key is not set, restrict to models with their own key refs to avoid
            // including 400+ bulk-imported OR models that would all fail the health check.
            let key_filter = if !or_key_set {
                " AND api_key_ref NOT IN ('', 'openrouter_api_key')"
            } else {
                ""
            };
            let fetch_limit = 1000;
            let query = format!(
                r#"SELECT id,
                          model_name,
                          provider_type,
                          api_key_ref,
                          endpoint_url,
                          COALESCE(cost_tier, 'mid') AS cost_tier,
                          input_cost_per_mtok,
                          output_cost_per_mtok,
                          COALESCE(effective_context_tokens, max_context_tokens, context_length) AS context_tokens
                   FROM model_selection_view
                   WHERE (provider_type IN ('custom_openai', 'openrouter')
                          OR api_key_ref = 'openrouter_api_key'
                          OR endpoint_url LIKE '%openrouter.ai%')
                     AND selection_status = 'selectable'
                     AND (health_status IS NULL OR health_status != 'offline')
                     {key_filter}
                   ORDER BY model_name
                   LIMIT {fetch_limit}"#
            );
            let rows = sqlx::query_as::<
                _,
                (
                    String,
                    String,
                    String,
                    String,
                    String,
                    String,
                    Option<f64>,
                    Option<f64>,
                    Option<i64>,
                ),
            >(&query)
            .fetch_all(&*state.pool)
            .await
            .unwrap_or_default();
            openrouter_rows = rows
                .into_iter()
                .map(
                    |(
                        id,
                        model_name,
                        provider_type,
                        api_key_ref,
                        endpoint_url,
                        cost_tier,
                        input_cost_per_mtok,
                        output_cost_per_mtok,
                        context_tokens,
                    )| SwarmLaneCandidate {
                        performance_rank: inferred_performance_rank(&model_name, 99),
                        id,
                        model_name,
                        provider_type,
                        api_key_ref,
                        endpoint_url,
                        cost_tier,
                        input_cost_per_mtok,
                        output_cost_per_mtok,
                        context_tokens,
                    },
                )
                .collect();
        }

        // ── Merge: catalog candidates + OpenRouter rows ───────────────────────
        // Unified row type: (model_id, model_name, provider_type)
        // Catalog candidates are already sorted by cost_preference rank.
        // Interleave: catalog first (these are curated), then OpenRouter.
        let mut all_rows: Vec<SwarmLaneCandidate> = catalog_candidates
            .iter()
            .map(|c| SwarmLaneCandidate {
                id: c.model_id.clone(),
                model_name: c.model_name.clone(),
                provider_type: c.provider_type.clone(),
                api_key_ref: format!("direct_key_{}", c.provider_type),
                endpoint_url: String::new(),
                cost_tier: c.cost_tier.clone(),
                performance_rank: inferred_performance_rank(&c.model_name, c.performance_rank),
                input_cost_per_mtok: c.input_cost_per_mtok,
                output_cost_per_mtok: c.output_cost_per_mtok,
                context_tokens: c.max_context_tokens,
            })
            .collect();
        all_rows.extend(openrouter_rows);
        all_rows.sort_by(|a, b| compare_swarm_candidates(pref, a, b));

        // Apply exclusion list (backfill loop: skip IDs already health-checked) and
        // strip image-generation-only models — they don't support the chat completions
        // format and will 503/422 when called as chat lanes.
        let exclude_set: std::collections::HashSet<String> =
            exclude_model_ids.unwrap_or_default().into_iter().collect();
        let rows: Vec<SwarmLaneCandidate> = all_rows
            .into_iter()
            .filter(|candidate| {
                !exclude_set.contains(&candidate.id)
                    && !is_non_chat_swarm_model(&candidate.model_name)
                    && (pref != "budget"
                        || matches!(
                            candidate.cost_tier.to_lowercase().as_str(),
                            "cheap" | "free"
                        ))
            })
            .collect();
        let target = agent_limit as usize;
        eprintln!("[SWARM DEBUG] merged rows={} target={target}", rows.len());
        for candidate in &rows {
            eprintln!(
                "[SWARM DEBUG]   row: {}/{} tier={} route={} id={}",
                candidate.provider_type,
                candidate.model_name,
                candidate.cost_tier,
                provider_route_family(candidate),
                candidate.id
            );
        }
        if rows.len() <= target {
            // Not enough candidates to apply diversity filtering — take all
            for candidate in rows {
                api_lane_model_ids.push(candidate.id);
            }
        } else {
            // Group by provider family in sort-priority order, then round-robin so no
            // single provider dominates. Uses both provider_type and model_name slug.
            let mut family_order: Vec<String> = Vec::new();
            let mut by_family: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::new();
            for candidate in &rows {
                let fam = provider_route_family(candidate);
                let bucket = by_family.entry(fam.clone()).or_insert_with(Vec::new);
                if bucket.is_empty() {
                    family_order.push(fam);
                }
                bucket.push(candidate.id.clone());
            }
            // Diversity pass: for "performance" use 1 per provider family; for other
            // modes fill to target. Track selected IDs so the fill pass avoids dupes.
            let diversity_rounds = if pref == "performance" {
                1usize
            } else {
                target
            };
            let mut selected: std::collections::HashSet<String> = std::collections::HashSet::new();
            'outer: for round in 0..diversity_rounds {
                let mut any = false;
                for fam in &family_order {
                    if let Some(bucket) = by_family.get(fam) {
                        if round < bucket.len() {
                            let id = bucket[round].clone();
                            if selected.insert(id.clone()) {
                                api_lane_model_ids.push(id);
                                any = true;
                                if api_lane_model_ids.len() >= target {
                                    break 'outer;
                                }
                            }
                        }
                    }
                }
                if !any {
                    break;
                }
            }
            // Fill remaining slots from the best available models not yet selected.
            // Handles the case where fewer provider families exist than agent_count.
            if api_lane_model_ids.len() < target {
                for candidate in &rows {
                    if api_lane_model_ids.len() >= target {
                        break;
                    }
                    if selected.insert(candidate.id.clone()) {
                        api_lane_model_ids.push(candidate.id.clone());
                    }
                }
            }
        }
    }

    eprintln!(
        "[SWARM DEBUG] api_lane_model_ids BEFORE health check: count={}",
        api_lane_model_ids.len()
    );
    for id in &api_lane_model_ids {
        eprintln!("[SWARM DEBUG]   lane_id: {id}");
    }

    // ── Role assignment for API lane models ──────────────────────────────────
    // Each API model is assigned a distinct role based on its task_strengths
    // from the api_catalog. Models not in the catalog fall back to a cycle of
    // default roles. Multiple instances of the same model get different roles.
    //
    // AUDIT-MED-019: Role definitions are now loaded from the declarative
    // SwarmTopologyConfig (see get_swarm_topology()) rather than compiled-in
    // constants. Operators can customise roles via ~/.more_ai/swarm_topology.json
    // without recompiling.
    let role_assignments = {
        let topology = get_swarm_topology();

        // Map strength string → (name, directive) using the loaded config.
        let strength_to_role = |strength: &str| -> Option<(String, String)> {
            topology
                .strength_roles
                .iter()
                .find(|r| r.strength == strength)
                .map(|r| (r.name.clone(), r.directive.clone()))
        };

        // Build a lookup from model_id → (model_name, provider_type) using all_rows
        let model_info_map: std::collections::HashMap<String, (String, String)> = {
            // Reconstruct from the rows we already have (catalog + openrouter)
            let mut m = std::collections::HashMap::new();
            // Re-query models table for each api_lane_model_id to get model_name and provider_type
            for mid in &api_lane_model_ids {
                if let Ok(Some(row)) = sqlx::query!(
                    "SELECT model_name, provider_type FROM models WHERE id = ?",
                    mid
                )
                .fetch_optional(&*state.pool)
                .await
                {
                    m.insert(mid.clone(), (row.model_name, row.provider_type));
                }
            }
            m
        };

        let mut used_role_names: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        // Track how many times each (provider_type, model_name) pair appears so duplicate
        // instances of the same model get different roles.
        let mut instance_index_map: std::collections::HashMap<(String, String), usize> =
            std::collections::HashMap::new();
        let mut fallback_cursor: usize = 0;
        let mut assignments: Vec<SwarmRole> = Vec::new();

        for model_id in &api_lane_model_ids {
            let (model_name, provider_type) =
                model_info_map.get(model_id).cloned().unwrap_or_default();

            // Determine which instance index this is for this (provider_type, model_name) pair
            let key = (provider_type.clone(), model_name.clone());
            let inst_idx = instance_index_map.entry(key.clone()).or_insert(0);
            let current_inst = *inst_idx;
            *inst_idx += 1;

            // Look up task_strengths from api_catalog (runtime query — api_catalog is seeded at startup)
            let strengths: Vec<String> = if !model_name.is_empty() && !provider_type.is_empty() {
                sqlx::query_as::<_, (Option<String>,)>(
                    "SELECT task_strengths FROM api_catalog WHERE provider_type = ? AND model_name = ?"
                )
                .bind(&provider_type)
                .bind(&model_name)
                .fetch_optional(&*state.pool)
                .await
                .ok()
                .flatten()
                .and_then(|(ts,)| ts)
                .and_then(|ts| serde_json::from_str::<Vec<String>>(&ts).ok())
                .unwrap_or_default()
            } else {
                Vec::new()
            };

            // Skip `current_inst` roles that were already tried for prior instances of this model
            let strengths_to_try: Vec<&str> = strengths
                .iter()
                .map(|s| s.as_str())
                .skip(current_inst)
                .collect();

            // Find first strength that maps to an unused role
            let assigned = strengths_to_try
                .iter()
                .find_map(|s| {
                    strength_to_role(s).and_then(|(name, directive)| {
                        if !used_role_names.contains(&name) {
                            Some((name, directive))
                        } else {
                            None
                        }
                    })
                })
                .or_else(|| {
                    // Try all strengths (ignore current_inst skip) for any unused role
                    strengths.iter().find_map(|s| {
                        strength_to_role(s.as_str()).and_then(|(name, directive)| {
                            if !used_role_names.contains(&name) {
                                Some((name, directive))
                            } else {
                                None
                            }
                        })
                    })
                });

            let fallback_roles = &topology.fallback_roles;
            let (role_name, role_directive) = if let Some((name, directive)) = assigned {
                used_role_names.insert(name.clone());
                (name, directive)
            } else {
                // All preferred roles used — cycle through fallback list
                // If all fallback names are also used, reset cycle
                if used_role_names.len() >= fallback_roles.len() {
                    used_role_names.clear();
                }
                loop {
                    let role = &fallback_roles[fallback_cursor % fallback_roles.len()];
                    fallback_cursor += 1;
                    if !used_role_names.contains(&role.name) {
                        used_role_names.insert(role.name.clone());
                        break (role.name.clone(), role.directive.clone());
                    }
                }
            };

            assignments.push(SwarmRole {
                model_id: model_id.clone(),
                role_name,
                role_directive,
            });
        }

        assignments
    };

    let mut context_metadata = Vec::new();
    for role in &role_assignments {
        let eff_tokens = if let Ok(Some(row)) = sqlx::query!("SELECT effective_context_tokens, max_context_tokens, context_safety_margin_pct FROM models WHERE id = ?", role.model_id).fetch_optional(&*state.pool).await {
            let eff = row.effective_context_tokens.unwrap_or((row.max_context_tokens.unwrap_or(4096) as f64 * 0.85) as i64);
            let margin = row.context_safety_margin_pct.unwrap_or(0.85);
            (eff as f64 * margin) as i64
        } else {
            3481 // 4096 * 0.85
        };

        let mode = if eff_tokens > 8000 {
            "full"
        } else if eff_tokens > 4000 {
            "compressed"
        } else {
            "utility"
        };
        let confidence = if mode == "full" {
            "high"
        } else if mode == "compressed" {
            "medium"
        } else {
            "low"
        };

        context_metadata.push(LaneContextMetadata {
            model_id: role.model_id.clone(),
            context_mode: mode.to_string(),
            context_tokens_seen: 0,
            summary_used: mode == "compressed",
            effective_context_tokens: eff_tokens,
            historical_claims_allowed: mode != "utility",
            context_confidence: confidence.to_string(),
        });
    }

    // llama.cpp now participates in all swarm sizes.
    // Context is managed by two layers:
    //   1. ctx_size_for_ram() sets a hardware-appropriate window (up to 65536 tokens).
    //   2. execute_prompt's overflow guard rolls a summary when history exceeds the budget.
    // If context still overflows in a manually-built swarm, the frontend shows a
    // persistent "Remove Agent" warning (llama_cpp:context_warning / llama_cpp:context_exceeded).
    Ok(SwarmConfiguration {
        mode,
        intent,
        gpu_lanes,
        ram_lanes,
        llama_cpp_lane_model_ids,
        api_lane_model_ids,
        role_assignments,
        pending_downloads,
        vram_budget_mb: headroom.usable_vram_mb as u64,
        ram_budget_mb: headroom.usable_ram_mb as u64,
        disk_check_failed,
        context_metadata,
        computed_llama_ctx_size: ctx_size_for_ram(profile.ram_total_mb),
    })
}

#[tauri::command]
pub async fn activate_easy_swarm(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    config: SwarmConfiguration,
    workspace: String,
) -> Result<(), String> {
    use tauri::Emitter;

    let _ = workspace;

    let config_id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();

    let gpu_lanes_json = serde_json::to_string(&config.gpu_lanes).unwrap();
    let ram_lanes_json = serde_json::to_string(&config.ram_lanes).unwrap();
    let api_lanes_json = serde_json::to_string(&config.api_lane_model_ids).unwrap();
    let vram_budget = config.vram_budget_mb as i64;
    let ram_budget = config.ram_budget_mb as i64;

    sqlx::query!(
        r#"
        INSERT INTO swarm_configurations (
            id, mode, intent, gpu_lanes, ram_lanes, api_lanes, vram_budget_mb, ram_budget_mb, created_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
        config_id,
        config.mode,
        config.intent,
        gpu_lanes_json,
        ram_lanes_json,
        api_lanes_json,
        vram_budget,
        ram_budget,
        created_at,
        created_at
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if config.disk_check_failed {
        let _ = app.emit("ollama:pull:disk_insufficient", ());
        return Ok(());
    }

    // Do NOT auto-start downloads for pending_downloads. The swarm starts
    // immediately with locally available models. The frontend notifies the user
    // that better models are available and lets them choose to download or skip.
    // (Downloads only start if the user explicitly triggers pull_ollama_model_queue.)
    if config.pending_downloads.is_empty() {
        use tauri::Emitter;
        let _ = app.emit("swarm:downloads_complete", ());
    }

    // Auto-start the llama-server for the swarm's llama.cpp lane (if any).
    // Must happen before swarm:activated so the server is ready when the
    // frontend routes its first request.
    if !config.llama_cpp_lane_model_ids.is_empty() {
        let first_id = &config.llama_cpp_lane_model_ids[0];

        // Use the hardware-computed context size embedded in the SwarmConfiguration.
        // build_swarm_config calculates this from total system RAM so users with 96 GB
        // RAM automatically get the maximum 64k context — no manual setting needed.
        let computed_ctx = config.computed_llama_ctx_size;

        // Persist the auto-detected value to app_config so the BitNetModelBrowser UI
        // reflects the actual context size that was used.  Also emit an event so the
        // frontend can update its state without a full page reload.
        let ctx_str = computed_ctx.to_string();
        let _ = sqlx::query!(
            "INSERT INTO app_config (key, value) VALUES ('bitnet_ctx_size', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ctx_str
        )
        .execute(&*state.pool)
        .await;
        let _ = app.emit("bitnet:ctx_size_updated", computed_ctx);

        if let Ok(Some(row)) = sqlx::query!(
            "SELECT model_name FROM models WHERE id = ? AND provider_type = 'llama_cpp'",
            first_id
        )
        .fetch_optional(&*state.pool)
        .await
        {
            // Update max_context_tokens in the DB so the per-model context-overflow
            // guard in execute_prompt uses the correct budget, not the DB default.
            let ctx_i64 = computed_ctx as i64;
            let _ = sqlx::query!(
                "UPDATE models SET max_context_tokens = ? WHERE id = ? AND provider_type = 'llama_cpp'",
                ctx_i64, first_id
            )
            .execute(&*state.pool)
            .await;

            let _ = crate::commands::bitnet_server::start_bitnet_server(
                app.clone(),
                Some(row.model_name),
                Some(computed_ctx),
                None,
            )
            .await;
        }
    }

    // Auto-start Ollama if the swarm contains any GPU or RAM lane (Ollama) models.
    // This is a no-op when Ollama is already running (health check returns immediately).
    if !config.gpu_lanes.is_empty() || !config.ram_lanes.is_empty() {
        if let Err(e) = crate::commands::ollama_server::ensure_ollama_running(&app).await {
            // Non-fatal: log and continue — Ollama may have been manually started or
            // the user may be on a machine without it.
            let _ = app.emit(
                "ollama:log",
                serde_json::json!({
                    "line": format!("[More AI] Ollama auto-start warning: {e}")
                }),
            );
        }
    }

    let _ = app.emit("swarm:activated", config.clone());

    // Store role assignments for engine injection
    {
        use tauri::Manager;
        let app_state = app.state::<crate::AppState>();
        let mut roles = app_state.active_swarm_roles.lock().await;
        roles.clear();
        for role in &config.role_assignments {
            roles.insert(role.model_id.clone(), role.role_directive.clone());
        }
    }

    let (_, _, has_gpu, _) = crate::commands::hardware_scan::read_gpu_info();
    if let Some(guard) = crate::vram_guard::start_vram_guard(app.clone(), has_gpu) {
        use tauri::Manager;
        let guard_state = app.state::<crate::vram_guard::VramGuardState>();
        let mut handle_lock = guard_state.handle.lock().await;
        if let Some(old) = handle_lock.take() {
            old.stop().await;
        }
        *handle_lock = Some(guard);
    }

    Ok(())
}

#[tauri::command]
pub async fn stop_easy_swarm(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;
    use tauri::Manager;

    let guard_state = app.state::<crate::vram_guard::VramGuardState>();
    if let Some(guard) = guard_state.handle.lock().await.take() {
        guard.stop().await;
    }

    let _ = app.emit("swarm:stopped", ());

    // Clear role assignments
    {
        let app_state = app.state::<crate::AppState>();
        app_state.active_swarm_roles.lock().await.clear();
    }

    Ok(())
}

#[tauri::command]
pub async fn restore_vram_lane(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;

    // In the future this will trigger the coordinator to move a lane back to GPU.
    // For now, we emit a signal that the UI or swarm coordinator can act upon.
    let _ = app.emit("swarm:restore_lane", ());
    Ok(())
}

#[tauri::command]
pub async fn get_last_swarm_config(
    state: tauri::State<'_, AppState>,
) -> Result<Option<SwarmConfiguration>, String> {
    let row = sqlx::query!(
        r#"
        SELECT id, mode, intent, gpu_lanes, ram_lanes, api_lanes, vram_budget_mb, ram_budget_mb
        FROM swarm_configurations
        ORDER BY last_used_at DESC
        LIMIT 1
        "#
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        let now = chrono::Utc::now().to_rfc3339();
        let _ = sqlx::query!(
            "UPDATE swarm_configurations SET last_used_at = ? WHERE id = ?",
            now,
            r.id
        )
        .execute(&*state.pool)
        .await;

        let gpu_lanes: Vec<String> = serde_json::from_str(&r.gpu_lanes).unwrap_or_default();
        let ram_lanes: Vec<String> = serde_json::from_str(&r.ram_lanes).unwrap_or_default();
        // Local mode configs must never restore API model lanes — strip them.
        let api_lane_model_ids: Vec<String> = if r.mode == "local" {
            Vec::new()
        } else {
            serde_json::from_str(&r.api_lanes).unwrap_or_default()
        };

        // Re-derive llama_cpp lane from current DB state — not persisted in swarm_configurations
        // because installed GGUF files can change between sessions.
        let llama_cpp_rows = sqlx::query_as::<_, (String,)>(
            r#"SELECT id FROM model_selection_view
               WHERE provider_type = 'llama_cpp' AND selection_status = 'selectable'
               ORDER BY
                 CASE
                   WHEN LOWER(model_name) LIKE '%instruct%' THEN 0
                   WHEN LOWER(model_name) LIKE '%chat%'     THEN 1
                   WHEN LOWER(model_name) LIKE '%trilm%'    THEN 9
                   WHEN LOWER(model_name) LIKE '%embed%'    THEN 9
                   ELSE 5
                 END,
                 model_name
               LIMIT 1"#,
        )
        .fetch_all(&*state.pool)
        .await
        .unwrap_or_default();
        let llama_cpp_lane_model_ids: Vec<String> =
            llama_cpp_rows.into_iter().map(|(id,)| id).collect();

        // Recover the persisted ctx_size (written by activate_easy_swarm when the
        // swarm was originally started).  Falls back to 8192 if never set.
        let saved_ctx: u32 =
            sqlx::query!("SELECT value FROM app_config WHERE key = 'bitnet_ctx_size'")
                .fetch_optional(&*state.pool)
                .await
                .ok()
                .flatten()
                .and_then(|row| row.value.parse::<u32>().ok())
                .unwrap_or(8192);

        Ok(Some(SwarmConfiguration {
            mode: r.mode,
            intent: r.intent,
            gpu_lanes,
            ram_lanes,
            llama_cpp_lane_model_ids,
            api_lane_model_ids,
            role_assignments: Vec::new(),
            pending_downloads: Vec::new(),
            vram_budget_mb: r.vram_budget_mb as u64,
            ram_budget_mb: r.ram_budget_mb as u64,
            disk_check_failed: false,
            context_metadata: Vec::new(),
            computed_llama_ctx_size: saved_ctx,
        }))
    } else {
        Ok(None)
    }
}

pub struct SwarmRunState {
    pub run_id: String,
    pub lane_context_modes: std::collections::HashMap<String, String>, // model_id → context_mode
    pub lane_reliability_flags: std::collections::HashMap<String, bool>, // model_id → is_reliable
    pub correction_counts: std::collections::HashMap<String, u32>,     // "model_id:turn_id" → count
    pub active_correction_payloads: std::collections::HashMap<String, String>, // model_id → correction prompt
    pub rolling_summary_token_est: i64,
    pub excluded_lanes: Vec<String>, // model_ids excluded this run
}

pub struct SwarmRunStateStore(
    pub std::sync::Mutex<std::collections::HashMap<String, SwarmRunState>>,
);

impl SwarmRunStateStore {
    pub fn new() -> Self {
        Self(std::sync::Mutex::new(std::collections::HashMap::new()))
    }
}

#[tauri::command]
pub async fn evaluate_lane_correction(
    run_id: String,
    turn_id: String,
    model_id: String,
    role_category: String,
    failure_category: String,
    contract_name: Option<String>,
    context_mode: String,
    state: tauri::State<'_, SwarmRunStateStore>,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    let current_count = {
        let mut store = state
            .0
            .lock()
            .map_err(|e| format!("SwarmRunStateStore lock poisoned: {e}"))?;
        let entry = store
            .entry(run_id.clone())
            .or_insert_with(|| SwarmRunState {
                run_id: run_id.clone(),
                lane_context_modes: std::collections::HashMap::new(),
                lane_reliability_flags: std::collections::HashMap::new(),
                correction_counts: std::collections::HashMap::new(),
                active_correction_payloads: std::collections::HashMap::new(),
                rolling_summary_token_est: 0,
                excluded_lanes: Vec::new(),
            });

        let key = format!("{}:{}", model_id, turn_id);
        let count = entry.correction_counts.entry(key.clone()).or_insert(0);
        *count += 1;

        let c = *count;
        if c >= 3 {
            entry.lane_reliability_flags.insert(model_id.clone(), false);
            if !entry.excluded_lanes.contains(&model_id) {
                entry.excluded_lanes.push(model_id.clone());
            }
        }
        c
    };

    let _ = crate::score_store::log_lane_unreliable_event(
        &model_id,
        &run_id,
        &turn_id,
        &role_category,
        &failure_category,
        contract_name.as_deref(),
        current_count as i32,
        &context_mode,
    )
    .await;

    if current_count >= 3 {
        use tauri::Emitter;
        let _ = app.emit(
            "lane:excluded",
            serde_json::json!({
                "model_id": model_id,
                "turn_id": turn_id,
                "reason": "circuit_breaker"
            }),
        );
        return Ok(true);
    }

    Ok(false)
}
