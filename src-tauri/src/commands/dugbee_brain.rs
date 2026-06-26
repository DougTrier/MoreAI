// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_brain.rs — DugBee Intelligence Layer
// =============================================
// DugBee is a persistent conversational shell. The Brain is the pluggable
// intelligence behind it. The voice stays consistent (Jenny Neural) regardless
// of which brain answered. Users think "DugBee helped me" — not "Claude answered."
//
// Architecture:
//   Layer 1: Bypass (navigation / OS / info skills) — no brain consulted
//   Layer 2: Template engine (high-confidence match) — no brain consulted
//   Layer 3: Session check — if active session, route directly to session brain
//   Layer 4: Brain router — select specialist brain from intent keywords
//   Layer 5: Brain query — voice system prompt, ≤100 words, no markdown
//   Layer 6: Output — source tag stripped, DugBee speaks the answer
//
// Session persistence:
//   Soft session: auto-escalated, expires after N turns or N seconds
//   Hard session: user explicitly chose brain, lasts until "back to DugBee"
//   Navigation/OS commands bypass brain but do NOT kill the session
//   Topic shift detection: simple keyword overlap (no embedding needed)

use crate::commands::app_bridge;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};
use tauri::command;

fn shared_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new)
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BrainType {
    /// No brain — template/skill matching only
    None,
    /// BitNet local model (CPU, offline, always-on)
    BitNet { model: String },
    /// Anthropic Claude via direct_key_anthropic
    Anthropic { model: String },
    /// OpenAI GPT via direct_key_openai (OpenAI-compat, base: api.openai.com)
    OpenAI { model: String },
    /// Any Ollama local model
    Ollama { model: String },
    /// Desktop app CLI bridge (Claude Code CLI, etc.)
    DesktopBridge { app: String },
    /// Google Gemini via direct_key_google (OpenAI-compat endpoint)
    Google { model: String },
    /// DeepSeek via direct_key_deepseek (OpenAI-compat)
    DeepSeek { model: String },
    /// Groq via direct_key_groq (OpenAI-compat)
    Groq { model: String },
    /// Mistral via direct_key_mistral (OpenAI-compat)
    Mistral { model: String },
    /// xAI Grok via direct_key_xai (OpenAI-compat)
    #[serde(rename = "xai")]
    XAI { model: String },
    /// OpenRouter via openrouter_api_key (OpenAI-compat)
    OpenRouter { model: String },
}

impl BrainType {
    pub fn display_name(&self) -> &'static str {
        match self {
            BrainType::None => "Off",
            BrainType::BitNet { .. } => "BitNet",
            BrainType::Anthropic { .. } => "Claude",
            BrainType::OpenAI { .. } => "ChatGPT",
            BrainType::Ollama { .. } => "Local Model",
            BrainType::DesktopBridge { .. } => "Desktop Bridge",
            BrainType::Google { .. } => "Gemini",
            BrainType::DeepSeek { .. } => "DeepSeek",
            BrainType::Groq { .. } => "Groq",
            BrainType::Mistral { .. } => "Mistral",
            BrainType::XAI { .. } => "Grok",
            BrainType::OpenRouter { .. } => "OpenRouter",
        }
    }

    pub fn is_none(&self) -> bool {
        matches!(self, BrainType::None)
    }
}

impl Default for BrainType {
    fn default() -> Self {
        BrainType::None
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ApiHandoffProvider {
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    OpenAI,
    #[serde(rename = "deepseek")]
    DeepSeek,
    #[serde(rename = "google")]
    Google,
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[serde(rename = "mistral")]
    Mistral,
}

impl ApiHandoffProvider {
    fn label(self) -> &'static str {
        match self {
            ApiHandoffProvider::Anthropic => "Claude",
            ApiHandoffProvider::OpenAI => "ChatGPT",
            ApiHandoffProvider::DeepSeek => "DeepSeek",
            ApiHandoffProvider::Google => "Gemini",
            ApiHandoffProvider::OpenRouter => "OpenRouter",
            ApiHandoffProvider::Mistral => "Mistral",
        }
    }

    fn provider_type(self) -> &'static str {
        match self {
            ApiHandoffProvider::Anthropic => "anthropic",
            ApiHandoffProvider::OpenAI => "openai",
            ApiHandoffProvider::DeepSeek => "deepseek",
            ApiHandoffProvider::Google => "google",
            ApiHandoffProvider::OpenRouter => "openrouter",
            ApiHandoffProvider::Mistral => "mistral",
        }
    }

    fn fallback_key_ref(self) -> &'static str {
        match self {
            ApiHandoffProvider::Anthropic => "direct_key_anthropic",
            ApiHandoffProvider::OpenAI => "direct_key_openai",
            ApiHandoffProvider::DeepSeek => "direct_key_deepseek",
            ApiHandoffProvider::Google => "direct_key_google",
            ApiHandoffProvider::OpenRouter => "openrouter_api_key",
            ApiHandoffProvider::Mistral => "direct_key_mistral",
        }
    }

    fn fallback_model(self) -> &'static str {
        match self {
            ApiHandoffProvider::Anthropic => "claude-haiku-4-5-20251001",
            ApiHandoffProvider::OpenAI => "gpt-4o-mini",
            ApiHandoffProvider::DeepSeek => "deepseek-chat",
            ApiHandoffProvider::Google => "gemini-2.5-flash",
            ApiHandoffProvider::OpenRouter => "openai/gpt-4o-mini",
            ApiHandoffProvider::Mistral => "mistral-small-latest",
        }
    }

    fn to_brain(self, model: String) -> BrainType {
        match self {
            ApiHandoffProvider::Anthropic => BrainType::Anthropic { model },
            ApiHandoffProvider::OpenAI => BrainType::OpenAI { model },
            ApiHandoffProvider::DeepSeek => BrainType::DeepSeek { model },
            ApiHandoffProvider::Google => BrainType::Google { model },
            ApiHandoffProvider::OpenRouter => BrainType::OpenRouter { model },
            ApiHandoffProvider::Mistral => BrainType::Mistral { model },
        }
    }
}

/// Brain specialization: maps intent keyword groups to a preferred brain
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainSpecialization {
    /// Keywords that trigger this brain (any match = route here)
    pub keywords: Vec<String>,
    /// Brain to use when triggered
    pub brain: BrainType,
    /// Human-readable label for UI
    pub label: String,
}

/// Persistent configuration — stored across sessions in app settings
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainConfig {
    /// The default brain to use when no specialization matches
    pub default_brain: BrainType,
    /// Auto-escalate when template confidence is below threshold
    pub auto_escalate: bool,
    /// Confidence threshold for auto-escalation (0.0–1.0)
    pub confidence_threshold: f32,
    /// Turns before a soft session expires
    pub soft_session_turns: u32,
    /// Seconds before a soft session expires
    pub soft_session_secs: u64,
    /// Enable brain specialization (keyword → specific brain routing)
    pub specialization_enabled: bool,
    /// Specialization rules (ordered — first match wins)
    pub specializations: Vec<BrainSpecialization>,
}

impl Default for BrainConfig {
    fn default() -> Self {
        BrainConfig {
            default_brain: BrainType::None,
            auto_escalate: false,
            confidence_threshold: 0.70,
            soft_session_turns: 5,
            soft_session_secs: 300,
            specialization_enabled: false,
            specializations: default_specializations(),
        }
    }
}

/// Runtime session state — not persisted, lives for the app session
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainSession {
    /// The brain currently active
    pub brain: BrainType,
    /// When the session started (as Unix ms, for serialization)
    pub started_ms: u64,
    /// How many turns have been served by this brain
    pub turn_count: u32,
    /// Last input for topic shift detection
    pub last_input: String,
    /// Hard = user explicitly chose; soft = auto-escalated
    pub hard: bool,
    /// Display label for the UI
    pub label: String,
}

/// Full state returned to the UI
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainState {
    pub config: BrainConfig,
    pub session: Option<BrainSession>,
    pub session_active: bool,
    pub session_expires_in_secs: Option<u64>,
    // Handoff fields
    pub handoff_state: HandoffSessionState,
    pub handoff_proposal: Option<HandoffProposal>,
    pub premium_cost_estimate: f64,
    /// Elapsed seconds since premium session started (0 if not in premium session)
    pub premium_session_elapsed_secs: u64,
}

// ---------------------------------------------------------------------------
// D-B2: Brain availability discovery types
// ---------------------------------------------------------------------------

/// Cost category for a brain
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CostClass {
    Free,
    Subscription,
    Metered,
}

/// Reliability of the brain's response pipeline
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Reliability {
    High,
    MediumHigh,
    Medium,
    Low,
}

/// Privacy class — where does the data go?
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Privacy {
    Local,
    Managed, // user's own subscription — not shared with third parties for training
    Public,
}

/// Approximate latency class
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LatencyClass {
    VeryFast, // <200ms
    Fast,     // 200–800ms
    Medium,   // 800–3000ms
    Slow,     // >3000ms
}

/// A discovered brain with all status metadata — returned to the UI
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainAvailability {
    /// Stable ID used to reference this brain (e.g. "bitnet", "ollama:llama3%3A8b")
    pub id: String,
    pub label: String,
    pub icon: String,
    /// Whether this brain can answer right now (live check)
    pub available: bool,
    /// Escalation class grouping: "local" | "bridge" | "api"
    pub escalation_class: String,
    pub cost_class: CostClass,
    pub reliability: Reliability,
    pub privacy: Privacy,
    pub latency: LatencyClass,
    /// Capability 1–10 (rough model quality estimate)
    pub capability_score: u8,
    /// Requires explicit user approval before use
    pub requires_approval: bool,
    /// Short note for the UI (e.g. "needs API key", "offline capable")
    pub status_note: String,
    /// Scored rank — higher is better for current context
    pub score: i32,
    /// True for the single best-fit Ollama model given available system RAM.
    /// Only one entry in the list will ever have this set.
    #[serde(default)]
    pub recommended: bool,
}

/// A simplified entry for the "Talk TO:" dropdown — flat, UI-ready.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkToEntry {
    /// Stable brain ID (matches BrainAvailability.id)
    pub id: String,
    /// Display name shown in the dropdown
    pub label: String,
    pub icon: String,
    /// "local" | "cli" | "api"
    pub group: String,
    /// Currently selectable (false = grayed, no key / not running)
    pub available: bool,
    /// The single best-for-RAM Ollama model
    pub recommended: bool,
    /// Short tooltip shown on hover
    pub hint: String,
    /// Cost model: "free" | "metered" | "subscription"
    pub cost_class: String,
    /// True if this brain works fully offline (no internet required)
    pub offline: bool,
}

/// Static brain inventory cache — populated by dugbee_discover_brains()
static BRAIN_INVENTORY: OnceLock<RwLock<Vec<BrainAvailability>>> = OnceLock::new();
/// Pool stored here so persist_default_brain can write preferences without AppState.
static PREF_POOL: OnceLock<sqlx::SqlitePool> = OnceLock::new();

fn brain_inventory() -> &'static RwLock<Vec<BrainAvailability>> {
    BRAIN_INVENTORY.get_or_init(|| RwLock::new(Vec::new()))
}

fn read_brain_inventory() -> RwLockReadGuard<'static, Vec<BrainAvailability>> {
    brain_inventory().read().unwrap_or_else(|e| {
        eprintln!("[DugBeeBrain] brain inventory lock poisoned; recovering");
        e.into_inner()
    })
}

fn write_brain_inventory() -> RwLockWriteGuard<'static, Vec<BrainAvailability>> {
    brain_inventory().write().unwrap_or_else(|e| {
        eprintln!("[DugBeeBrain] brain inventory lock poisoned; recovering");
        e.into_inner()
    })
}

// ---------------------------------------------------------------------------
// Handoff types — maintenance-man escalation model
// ---------------------------------------------------------------------------

/// The four states of the brain session
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum HandoffSessionState {
    /// BitNet (or configured local brain) answering normally
    #[default]
    LocalActive,
    /// DugBee has proposed a handoff, waiting for user approval
    HandoffPending,
    /// API model is active, local brain paused
    PremiumActive,
    /// Premium session just ended, summarizing and returning to local
    ReturningToLocal,
}

/// Reason the handoff was triggered
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HandoffReason {
    LowConfidence,
    UserRequested,
    RepeatedCorrections,
    ComplexityExceeded,
    RepeatedFailures,
    HighRiskActionRequired,
}

impl HandoffReason {
    pub fn spoken_label(&self) -> &'static str {
        match self {
            HandoffReason::LowConfidence => "I'm not confident enough in my answer",
            HandoffReason::UserRequested => "you asked for a stronger model",
            HandoffReason::RepeatedCorrections => "I've gotten this wrong a few times",
            HandoffReason::ComplexityExceeded => "this question needs deeper reasoning",
            HandoffReason::RepeatedFailures => "I've struggled to answer this",
            HandoffReason::HighRiskActionRequired => "this action needs premium verification",
        }
    }
}

/// A turn summary kept in session for handoff context
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TurnSummary {
    pub question: String,
    pub answer: String,
    pub brain_label: String,
}

/// The handoff proposal — presented to the user before escalating
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HandoffProposal {
    pub handoff_id: String,
    pub from_brain: BrainType,
    pub suggested_to: BrainType, // None until the user chooses an API provider
    pub reason: HandoffReason,
    pub user_question: String,
    pub session_summary: String, // ≤3 sentences of what's been discussed
    pub prior_turns: Vec<TurnSummary>,
    pub context_refs: Vec<String>,
    pub estimated_cost_usd: f64, // rough estimate for one premium call
    pub created_at: String,
    pub expires_in_secs: u64, // 30s to approve or it auto-declines
}

/// Return packet — what goes back to the local brain when premium ends
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReturnPacket {
    pub handoff_id: String,
    pub premium_brain_label: String,
    pub premium_summary: String, // ≤3 sentences of what Claude resolved
    pub resolved: bool,
    pub action_taken: Option<String>,
    pub premium_turns: u32,
    pub cost_usd: f64,
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

struct BrainInner {
    config: BrainConfig,
    session: Option<(BrainSession, Instant)>, // session + wall-clock start
    // Handoff state machine
    handoff_state: HandoffSessionState,
    handoff_proposal: Option<(HandoffProposal, Instant)>, // proposal + time created
    premium_session: Option<PremiumSession>,
    // Session history for handoff context
    turn_history: Vec<TurnSummary>,
    // Failure/correction tracking
    failed_answer_count: u32,
    correction_count: u32,
}

struct PremiumSession {
    brain: BrainType,
    turns: u32,
    started: Instant,
    total_input_tokens: u32,
    total_output_tokens: u32,
    handoff_id: String,
}

static BRAIN_STATE: OnceLock<RwLock<BrainInner>> = OnceLock::new();

fn brain_state() -> &'static RwLock<BrainInner> {
    BRAIN_STATE.get_or_init(|| {
        RwLock::new(BrainInner {
            config: BrainConfig::default(),
            session: None,
            handoff_state: HandoffSessionState::default(),
            handoff_proposal: None,
            premium_session: None,
            turn_history: Vec::new(),
            failed_answer_count: 0,
            correction_count: 0,
        })
    })
}

fn read_brain_state() -> RwLockReadGuard<'static, BrainInner> {
    brain_state().read().unwrap_or_else(|e| {
        eprintln!("[DugBeeBrain] brain state lock poisoned; recovering");
        e.into_inner()
    })
}

fn write_brain_state() -> RwLockWriteGuard<'static, BrainInner> {
    brain_state().write().unwrap_or_else(|e| {
        eprintln!("[DugBeeBrain] brain state lock poisoned; recovering");
        e.into_inner()
    })
}

// ---------------------------------------------------------------------------
// Handoff helpers — cost estimates per model
// ---------------------------------------------------------------------------

fn estimate_cost_per_call(brain: &BrainType) -> f64 {
    match brain {
        BrainType::Anthropic { model } if model.contains("opus") => 0.015,
        BrainType::Anthropic { .. } => 0.003,
        BrainType::OpenAI { model } if model.contains("gpt-4o") => 0.005,
        BrainType::OpenAI { .. } => 0.002,
        BrainType::Google { .. } => 0.004,
        BrainType::DeepSeek { .. } => 0.001,
        BrainType::Groq { .. } => 0.001,
        BrainType::Mistral { .. } => 0.003,
        BrainType::XAI { .. } => 0.005,
        BrainType::OpenRouter { .. } => 0.003,
        _ => 0.0,
    }
}

fn estimate_session_cost(ps: &PremiumSession) -> f64 {
    let rate = estimate_cost_per_call(&ps.brain);
    rate * ps.turns as f64
}

fn premium_session_elapsed_secs(ps: &PremiumSession) -> u64 {
    Instant::now().duration_since(ps.started).as_secs()
}

fn generate_session_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("hb_{ms}")
}

fn build_session_summary(turns: &[TurnSummary]) -> String {
    if turns.is_empty() {
        return "No prior conversation context.".to_string();
    }
    // Simple concatenation of last 3 turns as context
    let recent: Vec<String> = turns
        .iter()
        .rev()
        .take(3)
        .rev()
        .map(|t| {
            format!(
                "User asked: {}. {} answered: {}.",
                t.question, t.brain_label, t.answer
            )
        })
        .collect();
    recent.join(" ")
}

async fn available_handoff_choice_prompt() -> String {
    let providers = [
        ApiHandoffProvider::OpenAI,
        ApiHandoffProvider::Anthropic,
        ApiHandoffProvider::DeepSeek,
        ApiHandoffProvider::Google,
        ApiHandoffProvider::Mistral,
        ApiHandoffProvider::OpenRouter,
    ];
    let mut labels = Vec::new();
    for provider in providers {
        if handoff_provider_has_key(provider).await {
            labels.push(provider.label());
        }
    }

    if labels.is_empty() {
        return "I need a live/API-capable provider for this one-shot escalation, but I do not see a ready API provider key right now. Live news will use the built-in news source when reachable; otherwise add or validate a provider key in Agents and Models.".to_string();
    }

    format!(
        "Which available API provider should I use for this one-shot escalation? Available now: {}. Say, for example, \"Yes, use {}.\" I will choose the lowest-cost capable model from that provider, answer once, then return to local DugBee.",
        labels.join(", "),
        labels[0]
    )
}

fn parse_handoff_provider_choice(input: &str) -> Option<ApiHandoffProvider> {
    let lower = input.to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();

    if compact.contains("openrouter") {
        return Some(ApiHandoffProvider::OpenRouter);
    }
    if compact.contains("deepseek") {
        return Some(ApiHandoffProvider::DeepSeek);
    }
    if compact.contains("gemini") || compact.contains("google") {
        return Some(ApiHandoffProvider::Google);
    }
    if compact.contains("mistral") || compact.contains("minstral") {
        return Some(ApiHandoffProvider::Mistral);
    }
    if compact.contains("claude") || compact.contains("clause") || compact.contains("anthropic") {
        return Some(ApiHandoffProvider::Anthropic);
    }
    if compact.contains("chatgpt")
        || compact.contains("chatgtp")
        || compact.contains("openai")
        || compact == "gpt"
        || compact.ends_with("usegpt")
    {
        return Some(ApiHandoffProvider::OpenAI);
    }

    None
}

fn is_handoff_affirmative(input: &str) -> bool {
    let lower = input.trim().to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();

    matches!(
        compact.as_str(),
        "y" | "yes"
            | "yep"
            | "yeah"
            | "sure"
            | "ok"
            | "okay"
            | "goahead"
            | "doit"
            | "continue"
            | "tryit"
            | "giveitatry"
            | "please"
    ) || lower.contains("go ahead")
        || lower.contains("give it a try")
}

fn is_handoff_decline(input: &str) -> bool {
    let lower = input.trim().to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();

    matches!(
        compact.as_str(),
        "n" | "no" | "nope" | "cancel" | "stop" | "staylocal" | "stayonlocal" | "stayonbitnet"
    ) || lower.contains("never mind")
        || lower.contains("stay local")
        || lower.contains("stay on bitnet")
        || lower.contains("do not")
        || lower.contains("don't")
}

async fn handoff_provider_has_key(provider: ApiHandoffProvider) -> bool {
    get_api_key_for_provider(provider.provider_type(), provider.fallback_key_ref())
        .await
        .map(|key| !key.is_empty())
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
struct HandoffModelCandidate {
    model_name: String,
    cost_tier: String,
    input_cost_per_mtok: Option<f64>,
    output_cost_per_mtok: Option<f64>,
    context_tokens: Option<i64>,
    can_orchestrate: bool,
}

fn known_pricing_provider_for_model(
    provider: ApiHandoffProvider,
    model_name: &str,
) -> &'static str {
    if provider != ApiHandoffProvider::OpenRouter {
        return provider.provider_type();
    }

    let lower = model_name.to_lowercase();
    if lower.starts_with("anthropic/") || lower.contains("claude") {
        "anthropic"
    } else if lower.starts_with("openai/") || lower.contains("gpt") || lower.contains("o3") {
        "openai"
    } else if lower.starts_with("google/") || lower.contains("gemini") {
        "google"
    } else if lower.starts_with("deepseek/") || lower.contains("deepseek") {
        "deepseek"
    } else if lower.starts_with("mistral/") || lower.contains("mistral") {
        "mistral"
    } else {
        "openrouter"
    }
}

fn is_non_chat_handoff_model(model_name: &str) -> bool {
    let lower = model_name.to_lowercase();
    [
        "embed",
        "embedding",
        "whisper",
        "tts",
        "speech",
        "audio",
        "image",
        "vision-only",
        "moderation",
        "rerank",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn handoff_capability_rank(provider: ApiHandoffProvider, candidate: &HandoffModelCandidate) -> i32 {
    let lower = candidate
        .model_name
        .trim_start_matches("models/")
        .to_lowercase();

    if is_non_chat_handoff_model(&lower) {
        return 99;
    }
    if candidate.can_orchestrate {
        return 0;
    }

    match provider {
        ApiHandoffProvider::Anthropic => {
            if lower.contains("haiku") || lower.contains("sonnet") || lower.contains("opus") {
                0
            } else {
                1
            }
        }
        ApiHandoffProvider::OpenAI => {
            if lower.contains("nano") {
                1
            } else if lower.contains("gpt-4o-mini")
                || lower.contains("gpt-4.1-mini")
                || lower.contains("o4-mini")
                || lower.contains("gpt-4o")
                || lower.contains("gpt-5")
            {
                0
            } else {
                1
            }
        }
        ApiHandoffProvider::DeepSeek => 0,
        ApiHandoffProvider::Google => {
            if lower.contains("flash") || lower.contains("pro") {
                0
            } else {
                1
            }
        }
        ApiHandoffProvider::OpenRouter => {
            if candidate.context_tokens.unwrap_or(0) >= 32_000 {
                0
            } else {
                2
            }
        }
        ApiHandoffProvider::Mistral => {
            if lower.contains("small")
                || lower.contains("medium")
                || lower.contains("large")
                || lower.contains("codestral")
            {
                0
            } else {
                1
            }
        }
    }
}

fn handoff_tier_rank(tier: &str) -> i32 {
    match tier {
        "cheap" | "free" => 0,
        "mid" | "paid" => 1,
        "premium" => 2,
        _ => 3,
    }
}

fn handoff_candidate_price(candidate: &HandoffModelCandidate) -> f64 {
    candidate.input_cost_per_mtok.unwrap_or(f64::MAX / 4.0)
        + candidate.output_cost_per_mtok.unwrap_or(f64::MAX / 4.0)
}

async fn select_cost_effective_handoff_model(provider: ApiHandoffProvider) -> Option<String> {
    let pool = PREF_POOL.get()?;
    let rows = if provider == ApiHandoffProvider::OpenRouter {
        sqlx::query(
            "SELECT model_name, cost_tier, input_cost_per_mtok, output_cost_per_mtok,
                    COALESCE(effective_context_tokens, max_context_tokens, context_length) AS context_tokens,
                    COALESCE(can_orchestrate, 0) AS can_orchestrate
             FROM model_selection_view
             WHERE enabled = 1
               AND selection_status = 'selectable'
               AND (provider_type IN ('openrouter', 'custom_openai')
                    OR api_key_ref IN ('openrouter_api_key', 'direct_key_openrouter')
                    OR endpoint_url LIKE '%openrouter.ai%')
               AND (health_status IS NULL OR health_status NOT IN ('offline', 'timeout', 'error'))
             LIMIT 500",
        )
        .fetch_all(pool)
        .await
        .ok()?
    } else {
        sqlx::query(
            "SELECT model_name, cost_tier, input_cost_per_mtok, output_cost_per_mtok,
                    COALESCE(effective_context_tokens, max_context_tokens, context_length) AS context_tokens,
                    COALESCE(can_orchestrate, 0) AS can_orchestrate
             FROM model_selection_view
             WHERE enabled = 1
               AND selection_status = 'selectable'
               AND provider_type = ?
               AND (health_status IS NULL OR health_status NOT IN ('offline', 'timeout', 'error'))
             LIMIT 200",
        )
        .bind(provider.provider_type())
        .fetch_all(pool)
        .await
        .ok()?
    };

    let mut candidates: Vec<HandoffModelCandidate> = rows
        .into_iter()
        .filter_map(|row| {
            use sqlx::Row;
            let model_name = row.try_get::<String, _>("model_name").ok()?;
            if is_non_chat_handoff_model(&model_name) {
                return None;
            }

            let pricing_provider = known_pricing_provider_for_model(provider, &model_name);
            let known = crate::commands::models::known_pricing(pricing_provider, &model_name);
            let cost_tier = row
                .try_get::<String, _>("cost_tier")
                .ok()
                .filter(|tier| !tier.is_empty())
                .or_else(|| known.map(|(_, _, _, tier, _)| tier.to_string()))
                .unwrap_or_else(|| "mid".to_string());

            Some(HandoffModelCandidate {
                model_name,
                cost_tier,
                input_cost_per_mtok: row
                    .try_get::<Option<f64>, _>("input_cost_per_mtok")
                    .ok()
                    .flatten()
                    .or_else(|| known.map(|(input, _, _, _, _)| input)),
                output_cost_per_mtok: row
                    .try_get::<Option<f64>, _>("output_cost_per_mtok")
                    .ok()
                    .flatten()
                    .or_else(|| known.map(|(_, output, _, _, _)| output)),
                context_tokens: row
                    .try_get::<Option<i64>, _>("context_tokens")
                    .ok()
                    .flatten()
                    .or_else(|| known.map(|(_, _, ctx, _, _)| ctx)),
                can_orchestrate: row.try_get::<i64, _>("can_orchestrate").unwrap_or_default() != 0,
            })
        })
        .collect();

    candidates.sort_by(|a, b| {
        let a_cap = handoff_capability_rank(provider, a);
        let b_cap = handoff_capability_rank(provider, b);
        a_cap
            .cmp(&b_cap)
            .then_with(|| handoff_tier_rank(&a.cost_tier).cmp(&handoff_tier_rank(&b.cost_tier)))
            .then_with(|| {
                handoff_candidate_price(a)
                    .partial_cmp(&handoff_candidate_price(b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| {
                b.context_tokens
                    .unwrap_or(0)
                    .cmp(&a.context_tokens.unwrap_or(0))
            })
            .then_with(|| a.model_name.cmp(&b.model_name))
    });

    candidates
        .into_iter()
        .find(|candidate| handoff_capability_rank(provider, candidate) < 99)
        .map(|candidate| candidate.model_name)
}

async fn resolve_cost_effective_handoff_brain(
    provider: ApiHandoffProvider,
) -> Result<BrainType, String> {
    if !handoff_provider_has_key(provider).await {
        return Err(format!(
            "I do not have a {} API key saved yet. Add that key in Agents and Models, then say 'Yes, use {}' again.",
            provider.label(),
            provider.label()
        ));
    }

    let model = select_cost_effective_handoff_model(provider)
        .await
        .unwrap_or_else(|| provider.fallback_model().to_string());
    Ok(provider.to_brain(model))
}

pub async fn dugbee_brain_handle_handoff_reply(input: &str) -> Option<Result<String, String>> {
    let pending = {
        let mut state = write_brain_state();
        if state.handoff_state != HandoffSessionState::HandoffPending {
            false
        } else if let Some((proposal, started)) = state.handoff_proposal.as_ref() {
            if Instant::now().duration_since(*started).as_secs() <= proposal.expires_in_secs {
                true
            } else {
                state.handoff_state = HandoffSessionState::LocalActive;
                state.handoff_proposal = None;
                false
            }
        } else {
            false
        }
    };
    if !pending {
        return None;
    }

    if is_handoff_decline(input) {
        return Some(Ok(dugbee_brain_decline_handoff()));
    }

    if let Some(provider) = parse_handoff_provider_choice(input) {
        return Some(dugbee_brain_approve_handoff_provider(provider).await);
    }

    if is_handoff_affirmative(input) {
        return Some(Ok(available_handoff_choice_prompt().await));
    }

    let _ = dugbee_brain_decline_handoff();
    None
}

// ---------------------------------------------------------------------------
// Handoff trigger detection — called from bee.rs after each brain query
// ---------------------------------------------------------------------------

/// Call this after every brain response to check if handoff should be proposed.
/// Returns the spoken proposal text if a handoff should be triggered, else None.
pub fn check_handoff_triggers(
    input: &str,
    answer: &str,
    confidence: f32,
    brain: &BrainType,
) -> Option<String> {
    // Only propose handoff from local brain
    match brain {
        BrainType::BitNet { .. } | BrainType::Ollama { .. } => {}
        _ => return None, // premium already active, no handoff needed
    }

    let mut state = write_brain_state();
    if state.handoff_state != HandoffSessionState::LocalActive {
        return None; // already in handoff flow
    }

    let reason = if is_explicit_handoff_request(input) {
        Some(HandoffReason::UserRequested)
    } else if confidence < 0.45 {
        Some(HandoffReason::LowConfidence)
    } else if is_failure_response(answer) {
        state.failed_answer_count += 1;
        if state.failed_answer_count >= 2 {
            Some(HandoffReason::RepeatedFailures)
        } else {
            None
        }
    } else if state.correction_count >= 2 {
        Some(HandoffReason::RepeatedCorrections)
    } else if input.split_whitespace().count() > 25 {
        Some(HandoffReason::ComplexityExceeded)
    } else {
        None
    };

    let reason = reason?;

    // Build handoff proposal
    let summary = build_session_summary(&state.turn_history);
    let prior_turns = state.turn_history.clone();

    // Handoff approval must be provider-explicit. Do not silently suggest or
    // approve a default API provider; the user chooses the provider family.
    let suggested_to = BrainType::None;

    let proposal = HandoffProposal {
        handoff_id: generate_session_id(),
        from_brain: brain.clone(),
        suggested_to: suggested_to.clone(),
        reason: reason.clone(),
        user_question: input.to_string(),
        session_summary: summary,
        prior_turns,
        context_refs: vec![],
        estimated_cost_usd: estimate_cost_per_call(&suggested_to),
        created_at: chrono_now(),
        expires_in_secs: 30,
    };

    let spoken = format!(
        "This is above my local brain's pay grade - {}. I can escalate one API call if you choose an available provider from TALK TO. \
         I'll use the lowest-cost capable model for that provider, then return to local DugBee.",
        reason.spoken_label()
    );

    state.handoff_state = HandoffSessionState::HandoffPending;
    state.handoff_proposal = Some((proposal, Instant::now()));

    Some(spoken)
}

/// Record a turn in session history for handoff context
pub fn record_turn(question: &str, answer: &str, brain_label: &str) {
    let mut state = write_brain_state();
    state.turn_history.push(TurnSummary {
        question: question.to_string(),
        answer: answer.to_string(),
        brain_label: brain_label.to_string(),
    });
    // Keep last 10 turns only
    if state.turn_history.len() > 10 {
        state.turn_history.remove(0);
    }
}

/// Signal that the user corrected DugBee (session correction counter)
pub fn record_correction() {
    let mut state = write_brain_state();
    state.correction_count += 1;
}

fn is_explicit_handoff_request(input: &str) -> bool {
    let lower = input.to_lowercase();
    [
        "get claude",
        "bring in claude",
        "bring claude",
        "ask chatgpt",
        "get chatgpt",
        "bring in chatgpt",
        "bring chatgpt",
        "need a stronger model",
        "you don't know",
        "you dont know",
        "this is above you",
        "escalate",
        "get help",
        "get a second opinion",
        "need more help",
        "stronger model",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn is_failure_response(answer: &str) -> bool {
    let lower = answer.to_lowercase();
    [
        "i don't know",
        "i dont know",
        "i'm not sure",
        "i am not sure",
        "i cannot answer",
        "i can't answer",
        "i'm unable",
        "i am unable",
        "i'm not certain",
        "beyond my",
        "not confident",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn chrono_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{secs}")
}

// ---------------------------------------------------------------------------
// Default specializations
// ---------------------------------------------------------------------------

fn default_specializations() -> Vec<BrainSpecialization> {
    vec![
        BrainSpecialization {
            label: "Deep Reasoning → Claude".to_string(),
            keywords: vec![
                "why".to_string(),
                "explain".to_string(),
                "reason".to_string(),
                "analyze".to_string(),
                "analysis".to_string(),
                "compare".to_string(),
                "difference between".to_string(),
                "is it better".to_string(),
                "should i".to_string(),
                "recommend".to_string(),
            ],
            brain: BrainType::Anthropic {
                model: "claude-sonnet-4-6".to_string(),
            },
        },
        BrainSpecialization {
            label: "Planning/Orchestration → ChatGPT".to_string(),
            keywords: vec![
                "plan".to_string(),
                "strategy".to_string(),
                "organize".to_string(),
                "roadmap".to_string(),
                "orchestrate".to_string(),
                "schedule".to_string(),
                "steps to".to_string(),
                "how to set up".to_string(),
            ],
            brain: BrainType::OpenAI {
                model: "gpt-4o".to_string(),
            },
        },
        BrainSpecialization {
            label: "Code/Scripts → Local Ollama".to_string(),
            keywords: vec![
                "code".to_string(),
                "script".to_string(),
                "function".to_string(),
                "debug".to_string(),
                "error".to_string(),
                "powershell".to_string(),
                "python".to_string(),
                "rust".to_string(),
                "javascript".to_string(),
                "write a".to_string(),
                "fix this".to_string(),
            ],
            brain: BrainType::Ollama {
                model: "llama3".to_string(),
            },
        },
    ]
}

// ---------------------------------------------------------------------------
// Escalation keywords
// ---------------------------------------------------------------------------

/// Input patterns that always trigger brain escalation, even with a template match
const ESCALATION_KEYWORDS: &[&str] = &[
    "why ",
    "why is",
    "why does",
    "why do",
    "how do i",
    "how does",
    "how can i",
    "how would",
    "what should",
    "what would",
    "what's the difference",
    "what's wrong",
    "what is wrong",
    "whats wrong",
    "help me",
    "help with",
    "explain",
    "can you explain",
    "please explain",
    "is it safe",
    "is it ok",
    "is it okay",
    "is this right",
    "should i",
    "should we",
    "recommend",
    "suggestion",
    "suggest",
    "analyze",
    "diagnose",
    "diagnosis",
    "what's causing",
    "whats causing",
    "how to fix",
    "how do i fix",
];

// ---------------------------------------------------------------------------
// Public API — called from bee.rs
// ---------------------------------------------------------------------------

/// Determine if this input should be escalated to the brain.
/// Called after template matching; confidence is 0.0–1.0.
pub fn should_escalate(input: &str, confidence: f32, source: &str) -> bool {
    let state = read_brain_state();
    let config = &state.config;

    // If brain is disabled, never escalate
    if config.default_brain.is_none() && config.specializations.is_empty() {
        return false;
    }

    // When the user has explicitly chosen a brain, ALWAYS route every query to it.
    // Templates serve as a fallback when no brain is configured — they are NOT
    // a competing tier when the user has picked Claude, Gemini, etc.
    // Skills / OS / navigation bypass this entire path before reaching should_escalate,
    // so it is safe to always return true here.
    if !config.default_brain.is_none() {
        return true;
    }

    if !config.auto_escalate {
        return false;
    }

    // Always escalate if there's an active session (continuation)
    if state.session.is_some() {
        return true;
    }

    // Escalate on no-match
    if source == "no_match" || source == "llm_fallback" {
        return true;
    }

    // Escalate on low confidence
    if confidence < config.confidence_threshold {
        return true;
    }

    // Escalate on reasoning/explanation keywords regardless of confidence
    let lower = input.to_lowercase();
    for kw in ESCALATION_KEYWORDS {
        if lower.contains(kw) {
            return true;
        }
    }

    false
}

/// Select the best brain for this input.
/// Checks specializations first, then falls back to default_brain.
pub fn select_brain_for_input(input: &str) -> BrainType {
    let state = read_brain_state();
    let config = &state.config;

    // If there's an active session, use the session brain
    if let Some((session, _)) = &state.session {
        return session.brain.clone();
    }

    // Specialization routing (if enabled)
    if config.specialization_enabled {
        let lower = input.to_lowercase();
        for spec in &config.specializations {
            for kw in &spec.keywords {
                if lower.contains(kw.as_str()) {
                    if !spec.brain.is_none() {
                        return spec.brain.clone();
                    }
                }
            }
        }
    }

    config.default_brain.clone()
}

/// Query the brain for long-form content (document generation, analysis).
/// Unlike query_brain(), this does NOT truncate the response to 100 words.
/// Uses a writing-oriented system prompt instead of the voice prompt.
pub async fn query_brain_long_form(input: &str, brain: &BrainType) -> Result<String, String> {
    match brain {
        BrainType::None => Err("No brain configured — cannot generate document".to_string()),
        BrainType::BitNet { model } => query_bitnet_long(input, model).await,
        BrainType::Anthropic { model } => query_anthropic_long(input, model).await,
        BrainType::OpenAI { model } => query_openai_long(input, model).await,
        BrainType::Ollama { model } => query_ollama_long(input, model).await,
        BrainType::DesktopBridge { app } => app_bridge::query_bridge(app, "", input).await,
        BrainType::Google { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
                "direct_key_google",
            )
            .await
        }
        BrainType::DeepSeek { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://api.deepseek.com/v1/chat/completions",
                "direct_key_deepseek",
            )
            .await
        }
        BrainType::Groq { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://api.groq.com/openai/v1/chat/completions",
                "direct_key_groq",
            )
            .await
        }
        BrainType::Mistral { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://api.mistral.ai/v1/chat/completions",
                "direct_key_mistral",
            )
            .await
        }
        BrainType::XAI { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://api.x.ai/v1/chat/completions",
                "direct_key_xai",
            )
            .await
        }
        BrainType::OpenRouter { model } => {
            query_openai_compat_long(
                input,
                model,
                "https://openrouter.ai/api/v1/chat/completions",
                "openrouter_api_key",
            )
            .await
        }
    }
}

const WRITING_SYSTEM_PROMPT: &str = "\
You are a professional document writer. \
Write in clear, well-structured prose. \
Use paragraphs (no markdown headers, no bullet points, no numbered lists). \
Target 400–600 words unless instructed otherwise. \
Produce the document content only — no preamble, no meta-commentary.";

// ---------------------------------------------------------------------------
// Key resolution helper — same pattern as engine.rs / consensus.rs
// ---------------------------------------------------------------------------

/// Retrieve the API key for `provider_type` by querying the models table for
/// the real `api_key_ref`, then reading from keys.db.  Falls back to
/// `fallback_ref` when the pool is unavailable or no model row exists.
///
/// This mirrors the pattern used by engine.rs / consensus.rs so DugBee always
/// finds the key the user configured in the Model Registry — regardless of
/// whether the key_ref is `direct_key_deepseek` or a UUID-based ref.
async fn get_api_key_for_provider(
    provider_type: &str,
    fallback_ref: &str,
) -> Result<String, String> {
    use crate::key_store;
    use sqlx::Row;

    // 1. Try every enabled model row for this provider.  A provider can have
    // many catalog/materialized rows, and the first row may have an empty or
    // stale key ref while another row has the valid key.
    if let Some(pool) = PREF_POOL.get() {
        let rows = sqlx::query(
            "SELECT id, api_key_ref FROM models WHERE provider_type = ? AND enabled = 1",
        )
        .bind(provider_type)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        for row in rows {
            let mut key_refs = Vec::new();
            if let Ok(api_key_ref) = row.try_get::<String, _>("api_key_ref") {
                if !api_key_ref.is_empty() {
                    key_refs.push(api_key_ref);
                }
            }
            if let Ok(model_id) = row.try_get::<String, _>("id") {
                if !model_id.is_empty() && !key_refs.iter().any(|key_ref| key_ref == &model_id) {
                    key_refs.push(model_id);
                }
            }

            for key_ref in key_refs {
                let api_key = key_store::retrieve_key(&key_ref).await.unwrap_or_default();
                if !api_key.is_empty() {
                    return Ok(api_key);
                }
            }
        }
    }

    // 2. If no model row produced a secret, try the stable fallback ref.
    let fallback_key = key_store::retrieve_key(fallback_ref)
        .await
        .unwrap_or_default();
    if !fallback_key.is_empty() {
        return Ok(fallback_key);
    }

    // 3. OpenRouter has two stable refs in older installs.
    if provider_type == "openrouter" && fallback_ref != "direct_key_openrouter" {
        let direct_key = key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
        if !direct_key.is_empty() {
            return Ok(direct_key);
        }
    }

    Err(format!("No API key configured for {provider_type}"))
}

/// Resolve both the endpoint URL and API key for a provider.
///
/// Mirrors engine.rs's lookup exactly:
///   1. SELECT id, endpoint_url, api_key_ref FROM models WHERE provider_type = ?
///   2. For each row: try api_key_ref first, then model UUID (same empty-ref
///      fallback that engine.rs uses at line 2644).
///   3. If no model row found or all key lookups empty: try stable fallback ref
///      (`direct_key_{provider}`).
///
/// This guarantees DugBee Brain finds the same key the Chat engine finds,
/// regardless of whether the key was stored under a UUID, direct_key_* name,
/// or OpenRouter proxy ref.
async fn resolve_provider_endpoint(
    provider_type: &str,
    fallback_url: &str,
    fallback_key_ref: &str,
) -> Result<(String, String), String> {
    use crate::key_store;
    use sqlx::Row;

    if let Some(pool) = PREF_POOL.get() {
        // Fetch ALL enabled models for this provider — same provider can have
        // multiple entries (e.g. different model tiers); try each one.
        let rows = sqlx::query(
            "SELECT id, endpoint_url, api_key_ref FROM models \
             WHERE provider_type = ? AND enabled = 1",
        )
        .bind(provider_type)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        for r in &rows {
            let raw_url = r
                .try_get::<String, _>("endpoint_url")
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| fallback_url.to_string());
            // Normalise to a full /chat/completions URL — same logic as
            // openai_adapter.rs lines 527-534 so DugBee and Chat use the
            // same endpoint construction regardless of what the DB stores.
            let url = if raw_url.ends_with("/chat/completions") {
                raw_url
            } else if raw_url.contains("/v1") {
                format!("{}/chat/completions", raw_url.trim_end_matches('/'))
            } else {
                format!("{}/v1/chat/completions", raw_url.trim_end_matches('/'))
            };

            let kref = r
                .try_get::<String, _>("api_key_ref")
                .ok()
                .filter(|s| !s.is_empty());

            let model_id = r.try_get::<String, _>("id").unwrap_or_default();

            // Same logic as engine.rs line 2644:
            //   if api_key_ref is set → use it; else fall back to model UUID.
            let key_lookup = kref.as_deref().unwrap_or(&model_id);
            if !key_lookup.is_empty() {
                let key = key_store::retrieve_key(key_lookup)
                    .await
                    .unwrap_or_default();
                if !key.is_empty() {
                    return Ok((url, key));
                }
                // kref was set but returned empty — also try UUID
                if kref.is_some() && !model_id.is_empty() && model_id != key_lookup {
                    let uuid_key = key_store::retrieve_key(&model_id).await.unwrap_or_default();
                    if !uuid_key.is_empty() {
                        return Ok((url, uuid_key));
                    }
                }
            }
        }
    }

    // No DB match or all key lookups returned empty — try the stable fallback ref.
    let fallback_key = key_store::retrieve_key(fallback_key_ref)
        .await
        .unwrap_or_default();
    if !fallback_key.is_empty() {
        return Ok((fallback_url.to_string(), fallback_key));
    }
    if provider_type == "openrouter" && fallback_key_ref != "direct_key_openrouter" {
        let direct_key = key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
        if !direct_key.is_empty() {
            return Ok((fallback_url.to_string(), direct_key));
        }
    }

    Err(format!("No API key configured for {provider_type}"))
}

async fn query_anthropic_long(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;
    let api_key = get_api_key_for_provider("anthropic", "direct_key_anthropic")
        .await
        .map_err(|e| format!("Anthropic key not found: {e}"))?;
    let client = shared_client();
    let body = json!({
        "model": model,
        "max_tokens": 1500,
        "system": WRITING_SYSTEM_PROMPT,
        "messages": [{ "role": "user", "content": input }]
    });
    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Anthropic parse failed: {e}"))?;
    Ok(json["content"][0]["text"]
        .as_str()
        .unwrap_or("Draft unavailable.")
        .to_string())
}

async fn query_openai_long(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;
    let api_key = get_api_key_for_provider("openai", "direct_key_openai")
        .await
        .map_err(|e| format!("OpenAI key not found: {e}"))?;
    let client = shared_client();
    let body = json!({
        "model": model,
        "max_tokens": 1500,
        "messages": [
            { "role": "system", "content": WRITING_SYSTEM_PROMPT },
            { "role": "user",   "content": input }
        ]
    });
    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("OpenAI request failed: {e}"))?;
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("OpenAI parse failed: {e}"))?;
    Ok(json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("Draft unavailable.")
        .to_string())
}

async fn query_ollama_long(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;
    let client = shared_client();
    let body = json!({
        "model": model,
        "prompt": format!("{WRITING_SYSTEM_PROMPT}\n\n{input}"),
        "stream": false,
        "options": { "num_predict": 1500 }
    });
    let resp = client
        .post("http://127.0.0.1:11434/api/generate")
        .json(&body)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("Ollama request failed: {e}"))?;
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Ollama parse failed: {e}"))?;
    Ok(json["response"]
        .as_str()
        .unwrap_or("Draft unavailable.")
        .to_string())
}

async fn query_bitnet_long(input: &str, _model: &str) -> Result<String, String> {
    use serde_json::json;
    let port = crate::commands::bitnet_server::actual_port();
    let client = shared_client();
    let body = json!({
        "model": "bitnet",
        "messages": [
            { "role": "system", "content": WRITING_SYSTEM_PROMPT },
            { "role": "user",   "content": input }
        ],
        "max_tokens": 800,
        "temperature": 0.7,
        "stream": false
    });
    let resp = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&body)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("BitNet request failed: {e}"))?;
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("BitNet parse failed: {e}"))?;
    Ok(json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("Draft unavailable.")
        .to_string())
}

// ---------------------------------------------------------------------------
// Generic OpenAI-compatible query helpers (used for Google, DeepSeek, Groq,
// Mistral, xAI, OpenRouter — all share the same request/response shape)
// ---------------------------------------------------------------------------

/// Short voice response via any OpenAI-compatible endpoint.
/// `system_prompt` — provider-specific identity prompt so each model knows
/// who it is (DeepSeek identifies as DeepSeek, Gemini as Gemini, etc.).
async fn query_openai_compat_brain(
    input: &str,
    model: &str,
    fallback_url: &str,
    fallback_key_ref: &str,
    system_prompt: &str,
) -> Result<String, String> {
    use serde_json::json;
    // Resolve endpoint URL + API key from the models table so that OpenRouter
    // models use openrouter.ai and direct-key models use the provider's own URL.
    let provider_type = if fallback_key_ref == "openrouter_api_key" {
        "openrouter"
    } else {
        fallback_key_ref
            .strip_prefix("direct_key_")
            .unwrap_or(fallback_key_ref)
    };
    let (endpoint_url, api_key) =
        resolve_provider_endpoint(provider_type, fallback_url, fallback_key_ref)
            .await
            .map_err(|e| format!("API key retrieval failed: {e}"))?;

    let client = shared_client();
    // 400 tokens gives models room to complete 2-3 sentences before the
    // truncate_to_spoken_limit(100-word) trim cuts for TTS playback.
    let body = json!({
        "model": model,
        "max_tokens": 400,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user",   "content": input }
        ]
    });

    let resp = client
        .post(&endpoint_url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error {status}: {body}"));
    }

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse failed: {e}"))?;
    let text = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("I couldn't get a response right now.")
        .to_string();
    Ok(truncate_to_spoken_limit(text, 100))
}

/// Long-form document response via any OpenAI-compatible endpoint.
async fn query_openai_compat_long(
    input: &str,
    model: &str,
    fallback_url: &str,
    fallback_key_ref: &str,
) -> Result<String, String> {
    use serde_json::json;
    // Resolve endpoint URL + API key from the models table so that OpenRouter
    // models use openrouter.ai and direct-key models use the provider's own URL.
    let provider_type = if fallback_key_ref == "openrouter_api_key" {
        "openrouter"
    } else {
        fallback_key_ref
            .strip_prefix("direct_key_")
            .unwrap_or(fallback_key_ref)
    };
    let (endpoint_url, api_key) =
        resolve_provider_endpoint(provider_type, fallback_url, fallback_key_ref)
            .await
            .map_err(|e| format!("API key retrieval failed: {e}"))?;

    let client = shared_client();
    let body = json!({
        "model": model,
        "max_tokens": 1500,
        "messages": [
            { "role": "system", "content": WRITING_SYSTEM_PROMPT },
            { "role": "user",   "content": input }
        ]
    });

    let resp = client
        .post(&endpoint_url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error {status}: {body}"));
    }

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Parse failed: {e}"))?;
    Ok(json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("Draft unavailable.")
        .to_string())
}

/// Query the brain with a voice-optimized prompt.
/// Returns the spoken response (already truncated to ≤100 words).
pub async fn query_brain(input: &str, brain: &BrainType) -> Result<String, String> {
    match brain {
        BrainType::None => Err("No brain configured".to_string()),
        BrainType::BitNet { model } => query_bitnet(input, model).await,
        BrainType::Anthropic { model } => query_anthropic_brain(input, model).await,
        BrainType::OpenAI { model } => query_openai_brain(input, model).await,
        BrainType::Ollama { model } => query_ollama_brain(input, model).await,
        BrainType::DesktopBridge { app } => {
            let result = app_bridge::query_bridge(app, VOICE_SYSTEM_PROMPT_GENERIC, input).await?;
            Ok(truncate_to_spoken_limit(result, 100))
        }
        BrainType::Google { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
                "direct_key_google",
                VOICE_SYSTEM_PROMPT_GEMINI,
            )
            .await
        }
        BrainType::DeepSeek { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://api.deepseek.com/v1/chat/completions",
                "direct_key_deepseek",
                VOICE_SYSTEM_PROMPT_DEEPSEEK,
            )
            .await
        }
        BrainType::Groq { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://api.groq.com/openai/v1/chat/completions",
                "direct_key_groq",
                VOICE_SYSTEM_PROMPT_GROQ,
            )
            .await
        }
        BrainType::Mistral { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://api.mistral.ai/v1/chat/completions",
                "direct_key_mistral",
                VOICE_SYSTEM_PROMPT_MISTRAL,
            )
            .await
        }
        BrainType::XAI { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://api.x.ai/v1/chat/completions",
                "direct_key_xai",
                VOICE_SYSTEM_PROMPT_XAI,
            )
            .await
        }
        BrainType::OpenRouter { model } => {
            query_openai_compat_brain(
                input,
                model,
                "https://openrouter.ai/api/v1/chat/completions",
                "openrouter_api_key",
                VOICE_SYSTEM_PROMPT_OPENROUTER,
            )
            .await
        }
    }
}

/// Advance the session turn count, or start a new session.
/// Returns true if session is active after this call.
pub fn advance_or_start_session(brain: &BrainType, input: &str, hard: bool) -> bool {
    let mut state = write_brain_state();
    let config = state.config.clone();

    let now = Instant::now();

    if let Some((ref mut session, started)) = state.session {
        // Check expiry for soft sessions
        if !session.hard {
            let elapsed = now.duration_since(started);
            if elapsed > Duration::from_secs(config.soft_session_secs)
                || session.turn_count >= config.soft_session_turns
            {
                // Session expired — start fresh
                state.session = None;
            } else {
                session.turn_count += 1;
                session.last_input = input.to_string();
                return true;
            }
        } else {
            // Hard session — just advance turn count
            session.turn_count += 1;
            session.last_input = input.to_string();
            return true;
        }
    }

    // Start new session
    if brain.is_none() {
        return false;
    }

    let label = brain.display_name().to_string();
    state.session = Some((
        BrainSession {
            brain: brain.clone(),
            started_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            turn_count: 1,
            last_input: input.to_string(),
            hard,
            label,
        },
        now,
    ));
    true
}

/// Check if topic has shifted enough to consider ending the soft session.
/// Simple heuristic: count key word overlap.
pub fn detect_topic_shift(prev: &str, next: &str) -> bool {
    if prev.is_empty() {
        return false;
    }
    let prev_words: std::collections::HashSet<&str> =
        prev.split_whitespace().filter(|w| w.len() > 4).collect();
    let next_words: std::collections::HashSet<&str> =
        next.split_whitespace().filter(|w| w.len() > 4).collect();
    let overlap = prev_words.intersection(&next_words).count();
    // Shift detected if no words in common and both inputs are substantial
    overlap == 0 && prev_words.len() >= 2 && next_words.len() >= 2
}

/// Release the current brain session (user said "back to DugBee" etc.)
pub fn release_session() {
    let mut state = write_brain_state();
    state.session = None;
}

/// Check if a session is currently active and not expired
pub fn session_is_active() -> bool {
    let state = read_brain_state();
    if let Some((ref session, started)) = state.session {
        if session.hard {
            return true;
        }
        let elapsed = Instant::now().duration_since(started);
        let config = &state.config;
        elapsed < Duration::from_secs(config.soft_session_secs)
            && session.turn_count < config.soft_session_turns
    } else {
        false
    }
}

// ---------------------------------------------------------------------------
// Brain query implementations — all use voice system prompt
// ---------------------------------------------------------------------------

/// Voice prompt used when no specific brain identity is known (fallback).
const VOICE_SYSTEM_PROMPT_GENERIC: &str = "You are a friendly conversational assistant speaking through DugBee, the user's voice interface. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are the selected AI brain speaking through DugBee.";

/// Voice prompt for Claude — identifies as itself transparently.
const VOICE_SYSTEM_PROMPT_CLAUDE: &str =
    "You are Claude, made by Anthropic, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are Claude speaking through DugBee.";

/// Voice prompt for ChatGPT — identifies as itself transparently.
const VOICE_SYSTEM_PROMPT_OPENAI: &str =
    "You are ChatGPT, made by OpenAI, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are ChatGPT speaking through DugBee.";

/// Voice prompt for local/BitNet models.
const VOICE_SYSTEM_PROMPT_LOCAL: &str =
    "You are a local AI assistant running on this device inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     You are speaking through DugBee, the user's voice interface. The user may call the interface DugBee or Duckbee; \
     do not say you are not DugBee, and do not correct that wording.";

/// Voice prompt for DeepSeek models.
const VOICE_SYSTEM_PROMPT_DEEPSEEK: &str =
    "You are DeepSeek, an AI assistant made by DeepSeek, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are DeepSeek speaking through DugBee.";

/// Voice prompt for Google Gemini models.
const VOICE_SYSTEM_PROMPT_GEMINI: &str =
    "You are Gemini, an AI assistant made by Google, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are Gemini speaking through DugBee.";

/// Voice prompt for Groq-hosted models.
const VOICE_SYSTEM_PROMPT_GROQ: &str =
    "You are an AI assistant running on Groq infrastructure, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, identify yourself briefly as the selected Groq-hosted model speaking through DugBee.";

/// Voice prompt for Mistral models.
const VOICE_SYSTEM_PROMPT_MISTRAL: &str =
    "You are Mistral, an AI assistant made by Mistral AI, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are Mistral speaking through DugBee.";

/// Voice prompt for xAI Grok models.
const VOICE_SYSTEM_PROMPT_XAI: &str =
    "You are Grok, an AI assistant made by xAI, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, say you are Grok speaking through DugBee.";

/// Voice prompt for OpenRouter-routed models.
const VOICE_SYSTEM_PROMPT_OPENROUTER: &str =
    "You are an AI assistant routed via OpenRouter, speaking through DugBee inside More AI by Trier OS. \
     Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
     Use natural spoken language. Be direct and helpful. \
     The user may call the interface DugBee or Duckbee; do not say you are not DugBee, and do not correct that wording. \
     If explicitly asked who you are, identify yourself briefly as the selected OpenRouter model speaking through DugBee.";

fn truncate_to_spoken_limit(text: String, max_words: usize) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() <= max_words {
        return text;
    }
    // Find the last sentence boundary within the limit
    let truncated = words[..max_words].join(" ");
    for end in [". ", "! ", "? "].iter() {
        if let Some(pos) = truncated.rfind(end) {
            return truncated[..pos + 1].to_string();
        }
    }
    truncated
}

async fn query_anthropic_brain(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;
    let api_key = get_api_key_for_provider("anthropic", "direct_key_anthropic")
        .await
        .map_err(|e| format!("Anthropic key not found: {e}"))?;

    let client = shared_client();
    let body = json!({
        "model": model,
        "max_tokens": 200,
        "system": VOICE_SYSTEM_PROMPT_CLAUDE,
        "messages": [{ "role": "user", "content": input }]
    });

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Anthropic parse failed: {e}"))?;

    let text = json["content"][0]["text"]
        .as_str()
        .unwrap_or("I couldn't get a response right now.")
        .to_string();

    Ok(truncate_to_spoken_limit(text, 100))
}

async fn query_openai_brain(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;
    let api_key = get_api_key_for_provider("openai", "direct_key_openai")
        .await
        .map_err(|e| format!("OpenAI key not found: {e}"))?;

    let client = shared_client();
    let body = json!({
        "model": model,
        "max_tokens": 200,
        "messages": [
            { "role": "system", "content": VOICE_SYSTEM_PROMPT_OPENAI },
            { "role": "user",   "content": input }
        ]
    });

    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .json(&body)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("OpenAI request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("OpenAI parse failed: {e}"))?;

    let text = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("I couldn't get a response right now.")
        .to_string();

    Ok(truncate_to_spoken_limit(text, 100))
}

async fn query_ollama_brain(input: &str, model: &str) -> Result<String, String> {
    use serde_json::json;

    // Give each Ollama model its own identity so it can introduce itself by name.
    let system_prompt = format!(
        "You are {model}, a local AI model running on this device inside More AI by Trier OS. \
         Respond in 2-3 sentences maximum. No markdown, no bullet points, no lists. \
         Use natural spoken language. Be direct and helpful. \
         You are speaking through DugBee, the user's voice interface. The user may call the interface DugBee or Duckbee; \
         do not say you are not DugBee, and do not correct that wording. \
         If explicitly asked who you are, say you are {model} speaking through DugBee."
    );

    let client = shared_client();
    let body = json!({
        "model": model,
        "stream": false,
        "messages": [
            { "role": "system",  "content": system_prompt },
            { "role": "user",    "content": input }
        ]
    });

    let resp = client
        .post("http://127.0.0.1:11434/api/chat")
        .json(&body)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Ollama request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Ollama parse failed: {e}"))?;

    let text = json["message"]["content"]
        .as_str()
        .unwrap_or("I couldn't get a response right now.")
        .to_string();

    Ok(truncate_to_spoken_limit(text, 100))
}

async fn query_bitnet(input: &str, _model: &str) -> Result<String, String> {
    use serde_json::json;

    // BitNet engine runs on port 11435 (BITNET_PORT, may shift if occupied).
    // Always read the live port from the atomic — never fall back to 7880 which
    // is a different service entirely.
    let port = crate::commands::bitnet_server::actual_port();

    let client = shared_client();
    // Use the OpenAI-compatible endpoint the llama-server exposes.
    let body = json!({
        "model": "bitnet",
        "messages": [
            { "role": "system", "content": VOICE_SYSTEM_PROMPT_LOCAL },
            { "role": "user",   "content": input }
        ],
        "max_tokens": 150,
        "temperature": 0.7,
        "stream": false
    });

    let resp = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&body)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("BitNet request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("BitNet parse failed: {e}"))?;

    let text = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("I couldn't get a response right now.")
        .to_string();

    Ok(truncate_to_spoken_limit(text, 100))
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Get the full brain state (config + session + handoff)
#[command]
pub fn dugbee_brain_get_state() -> BrainState {
    dugbee_brain_get_full_state_internal()
}

/// Update brain configuration
#[command]
pub fn dugbee_brain_set_config(config: BrainConfig) {
    let mut state = write_brain_state();
    state.config = config;
}

/// Set just the default brain (convenience command for UI toggle).
/// Also persists the choice to `dugbee_preferences` so it survives restarts.
///
/// IMPORTANT: Clears any active session when the brain changes so that
/// `select_brain_for_input` (which prioritises session brain) does not keep
/// routing to the previously selected brain.  This mirrors the user's
/// explicit intent: "I switched brains — talk to the new one now."
#[command]
pub fn dugbee_brain_set_default(brain: BrainType) {
    {
        let mut state = write_brain_state();
        // Only clear the session when the brain is actually changing.
        // Switching from None→None (DugBee re-selected) doesn't need a reset.
        let brain_changed = state.config.default_brain != brain;
        state.config.default_brain = brain.clone();
        if brain_changed {
            state.session = None;
            state.handoff_state = HandoffSessionState::LocalActive;
        }
    }
    // Fire-and-forget persistence — use AppState pool if available
    tauri::async_runtime::spawn(async move {
        persist_default_brain(&brain).await;
    });
}

/// Serialise a BrainType to the JSON string stored in dugbee_preferences.
fn brain_to_pref_json(brain: &BrainType) -> String {
    match brain {
        BrainType::None => "None".to_string(),
        BrainType::BitNet { .. } => "BitNet".to_string(),
        BrainType::Anthropic { model } => format!("{{\"Anthropic\":{{\"model\":\"{model}\"}}}}"),
        BrainType::OpenAI { model } => format!("{{\"OpenAI\":{{\"model\":\"{model}\"}}}}"),
        BrainType::Ollama { model } => format!("{{\"Ollama\":{{\"model\":\"{model}\"}}}}"),
        BrainType::DesktopBridge { app } => format!("{{\"DesktopBridge\":{{\"app\":\"{app}\"}}}}"),
        BrainType::Google { model } => format!("{{\"Google\":{{\"model\":\"{model}\"}}}}"),
        BrainType::DeepSeek { model } => format!("{{\"DeepSeek\":{{\"model\":\"{model}\"}}}}"),
        BrainType::Groq { model } => format!("{{\"Groq\":{{\"model\":\"{model}\"}}}}"),
        BrainType::Mistral { model } => format!("{{\"Mistral\":{{\"model\":\"{model}\"}}}}"),
        BrainType::XAI { model } => format!("{{\"XAI\":{{\"model\":\"{model}\"}}}}"),
        BrainType::OpenRouter { model } => format!("{{\"OpenRouter\":{{\"model\":\"{model}\"}}}}"),
    }
}

/// Deserialise the stored JSON string back to a BrainType.
fn brain_from_pref_json(s: &str) -> BrainType {
    let s = s.trim();
    if s == "None" {
        return BrainType::None;
    }
    if s == "BitNet" {
        return BrainType::BitNet {
            model: "bitnet".to_string(),
        };
    }
    // Simple manual parse for all provider cases.
    let model_from = |default: &str| -> String {
        extract_json_str_field(s, "model").unwrap_or_else(|| default.to_string())
    };
    if s.contains("Anthropic") {
        return BrainType::Anthropic {
            model: model_from("claude-sonnet-4-6"),
        };
    }
    if s.contains("OpenRouter") {
        return BrainType::OpenRouter {
            model: model_from("auto"),
        };
    }
    if s.contains("OpenAI") {
        return BrainType::OpenAI {
            model: model_from("gpt-4o"),
        };
    }
    if s.contains("Google") {
        return BrainType::Google {
            model: model_from("gemini-2.5-pro"),
        };
    }
    if s.contains("DeepSeek") {
        return BrainType::DeepSeek {
            model: model_from("deepseek-chat"),
        };
    }
    if s.contains("Groq") {
        return BrainType::Groq {
            model: model_from("llama-3.3-70b-versatile"),
        };
    }
    if s.contains("Mistral") {
        return BrainType::Mistral {
            model: model_from("mistral-large-latest"),
        };
    }
    if s.contains("XAI") {
        return BrainType::XAI {
            model: model_from("grok-3"),
        };
    }
    if s.contains("DesktopBridge") {
        let app = extract_json_str_field(s, "app").unwrap_or_default();
        return BrainType::DesktopBridge { app };
    }
    if s.contains("Ollama") {
        return BrainType::Ollama {
            model: model_from("llama3"),
        };
    }
    BrainType::None
}

fn extract_json_str_field(json: &str, field: &str) -> Option<String> {
    let needle = format!("\"{}\":\"", field);
    let start = json.find(&needle)? + needle.len();
    let end = json[start..].find('"')? + start;
    Some(json[start..end].to_string())
}

/// Write the current default brain to the DB so it survives restarts.
async fn persist_default_brain(brain: &BrainType) {
    let Some(pool) = PREF_POOL.get() else { return };
    let val = brain_to_pref_json(brain);
    let _ = sqlx::query(
        "INSERT INTO dugbee_preferences (key, value, updated_at)
         VALUES ('dugbee_default_brain', ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(&val)
    .execute(pool)
    .await;
}

/// Called from lib.rs startup — restores the saved brain preference, or
/// auto-selects Claude if an Anthropic key is available and no pref is saved.
pub async fn restore_default_brain_on_startup(pool: &sqlx::SqlitePool) {
    // Store pool so persist_default_brain can write later without AppState
    let _ = PREF_POOL.set(pool.clone());

    // 1. Check if the user has a saved preference
    let saved: Option<String> = sqlx::query_scalar(
        "SELECT value FROM dugbee_preferences WHERE key = 'dugbee_default_brain'",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    if let Some(ref pref_json) = saved {
        if pref_json != "None" {
            // Restore the saved choice without re-persisting (nothing changed)
            let brain = brain_from_pref_json(pref_json);
            write_brain_state().config.default_brain = brain;
            println!("[DugBee Brain] Restored default brain: {pref_json}");
            return;
        }
        // User explicitly saved "None" — respect that, don't auto-select
        println!("[DugBee Brain] Default brain is Off (user preference)");
        return;
    }

    // 2. No saved preference — auto-select the best available brain from API keys
    let brain = auto_detect_best_brain().await;
    if !brain.is_none() {
        let label = brain_to_pref_json(&brain);
        println!("[DugBee Brain] Auto-selected default brain: {label}");
        write_brain_state().config.default_brain = brain.clone();
        // Persist so next launch uses the same choice without re-detecting
        persist_default_brain(&brain).await;
    }
}

/// Pick the best available brain.
/// BitNet (local, no API key) is always first — the app must work for everyone
/// out of the box, even without a cloud key. Users can upgrade to Claude or
/// ChatGPT by setting their key in Settings.
async fn auto_detect_best_brain() -> BrainType {
    // Local model — always available, no API key required
    BrainType::BitNet {
        model: "bitnet".to_string(),
    }
}

/// Toggle auto-escalate
#[command]
pub fn dugbee_brain_set_auto_escalate(enabled: bool, threshold: Option<f32>) {
    let mut state = write_brain_state();
    state.config.auto_escalate = enabled;
    if let Some(t) = threshold {
        state.config.confidence_threshold = t.clamp(0.0, 1.0);
    }
}

/// Release the current brain session (user says "back to DugBee")
#[command]
pub fn dugbee_brain_release_session() {
    release_session();
}

/// Manually start a hard brain session (user explicitly chose a brain)
#[command]
pub fn dugbee_brain_start_session(brain: BrainType) {
    let mut state = write_brain_state();
    let label = brain.display_name().to_string();
    state.session = Some((
        BrainSession {
            brain: brain.clone(),
            started_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            turn_count: 0,
            last_input: String::new(),
            hard: true,
            label,
        },
        Instant::now(),
    ));
}

/// Get available brain types for the UI selector
#[command]
pub fn dugbee_brain_get_available() -> Vec<HashMap<String, String>> {
    vec![
        {
            let mut m = HashMap::new();
            m.insert("id".to_string(), "none".to_string());
            m.insert("label".to_string(), "Off (templates only)".to_string());
            m.insert("icon".to_string(), "⬜".to_string());
            m.insert("offline".to_string(), "true".to_string());
            m
        },
        {
            let mut m = HashMap::new();
            m.insert("id".to_string(), "bitnet".to_string());
            m.insert("label".to_string(), "BitNet (local, fast)".to_string());
            m.insert("icon".to_string(), "⚡".to_string());
            m.insert("offline".to_string(), "true".to_string());
            m
        },
        {
            let mut m = HashMap::new();
            m.insert("id".to_string(), "ollama".to_string());
            m.insert("label".to_string(), "Local Model (Ollama)".to_string());
            m.insert("icon".to_string(), "🔵".to_string());
            m.insert("offline".to_string(), "true".to_string());
            m
        },
        {
            let mut m = HashMap::new();
            m.insert("id".to_string(), "claude".to_string());
            m.insert("label".to_string(), "Claude (premium)".to_string());
            m.insert("icon".to_string(), "🟣".to_string());
            m.insert("offline".to_string(), "false".to_string());
            m
        },
        {
            let mut m = HashMap::new();
            m.insert("id".to_string(), "chatgpt".to_string());
            m.insert("label".to_string(), "ChatGPT (premium)".to_string());
            m.insert("icon".to_string(), "🟢".to_string());
            m.insert("offline".to_string(), "false".to_string());
            m
        },
    ]
}

// ---------------------------------------------------------------------------
// Internal helpers — called from bee.rs (not Tauri commands)
// ---------------------------------------------------------------------------

/// Internal version of get_full_state — no Tauri serialization needed
pub fn dugbee_brain_get_full_state_internal() -> BrainState {
    let state = read_brain_state();
    let session = state.session.as_ref().map(|(s, _)| s.clone());
    let session_expires_in_secs = state.session.as_ref().and_then(|(s, started)| {
        if s.hard {
            return None;
        }
        let elapsed = Instant::now().duration_since(*started).as_secs();
        state.config.soft_session_secs.checked_sub(elapsed)
    });
    let premium_cost = state
        .premium_session
        .as_ref()
        .map(|ps| estimate_session_cost(ps))
        .unwrap_or(0.0);
    let premium_elapsed = state
        .premium_session
        .as_ref()
        .map(|ps| premium_session_elapsed_secs(ps))
        .unwrap_or(0);
    BrainState {
        config: state.config.clone(),
        session,
        session_active: false, // don't need this for routing
        session_expires_in_secs,
        handoff_state: state.handoff_state.clone(),
        handoff_proposal: state.handoff_proposal.as_ref().map(|(p, _)| p.clone()),
        premium_cost_estimate: premium_cost,
        premium_session_elapsed_secs: premium_elapsed,
    }
}

/// Query the active premium brain — internal version (no Tauri wrapping)
pub async fn query_premium_internal(input: &str) -> Result<String, String> {
    let brain = {
        let state = read_brain_state();
        state
            .premium_session
            .as_ref()
            .map(|ps| ps.brain.clone())
            .ok_or_else(|| "No premium session".to_string())?
    };

    let answer = query_brain(input, &brain).await?;

    {
        let mut state = write_brain_state();
        if let Some(ref mut ps) = state.premium_session {
            ps.turns += 1;
            ps.total_input_tokens += (input.len() / 4) as u32;
            ps.total_output_tokens += (answer.len() / 4) as u32;
        }
        let label = brain.display_name().to_string();
        state.turn_history.push(TurnSummary {
            question: input.to_string(),
            answer: answer.clone(),
            brain_label: label,
        });
    }

    Ok(answer)
}

#[command]
pub async fn dugbee_brain_approve_handoff_provider(
    provider: ApiHandoffProvider,
) -> Result<String, String> {
    let brain = resolve_cost_effective_handoff_brain(provider).await?;
    dugbee_brain_approve_handoff(Some(brain)).await
}

// ---------------------------------------------------------------------------
// Handoff Tauri commands
// ---------------------------------------------------------------------------

/// Prepare a one-shot provider-explicit handoff for known live-data gaps.
#[command]
pub async fn dugbee_brain_prepare_one_shot_handoff(
    user_question: String,
    session_summary: Option<String>,
) -> String {
    {
        let mut state = write_brain_state();
        let prior_turns = state.turn_history.clone();
        let summary = session_summary
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                "This request needs current external data. Do not invent unsourced results."
                    .to_string()
            });

        let proposal = HandoffProposal {
            handoff_id: generate_session_id(),
            from_brain: BrainType::None,
            suggested_to: BrainType::None,
            reason: HandoffReason::UserRequested,
            user_question,
            session_summary: summary,
            prior_turns,
            context_refs: vec![],
            estimated_cost_usd: 0.0,
            created_at: chrono_now(),
            expires_in_secs: 120,
        };

        state.handoff_state = HandoffSessionState::HandoffPending;
        state.handoff_proposal = Some((proposal, Instant::now()));
        state.premium_session = None;
    }

    available_handoff_choice_prompt().await
}

/// Get the current handoff proposal (if one is pending)
#[command]
pub fn dugbee_brain_get_handoff_proposal() -> Option<HandoffProposal> {
    let mut state = write_brain_state();
    let active = if state.handoff_state == HandoffSessionState::HandoffPending {
        state
            .handoff_proposal
            .as_ref()
            .and_then(|(proposal, started)| {
                (Instant::now().duration_since(*started).as_secs() <= proposal.expires_in_secs)
                    .then(|| proposal.clone())
            })
    } else {
        None
    };
    if active.is_none() && state.handoff_proposal.is_some() {
        if state.handoff_state == HandoffSessionState::HandoffPending {
            state.handoff_state = HandoffSessionState::LocalActive;
        }
        state.handoff_proposal = None;
    }
    active
}

/// Approve the pending handoff — activates premium brain session
#[command]
pub async fn dugbee_brain_approve_handoff(to_brain: Option<BrainType>) -> Result<String, String> {
    let Some(brain_to_use) = to_brain else {
        return Ok(available_handoff_choice_prompt().await);
    };

    let proposal = {
        let state = read_brain_state();
        state
            .handoff_proposal
            .as_ref()
            .map(|(p, _)| p.clone())
            .ok_or_else(|| "No handoff proposal pending".to_string())?
    };

    {
        let mut state = write_brain_state();
        state.handoff_state = HandoffSessionState::PremiumActive;
        state.handoff_proposal = None;
        state.premium_session = Some(PremiumSession {
            brain: brain_to_use.clone(),
            turns: 0,
            started: Instant::now(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            handoff_id: proposal.handoff_id.clone(),
        });
        // Reset local failure counters — fresh slate for the session
        state.failed_answer_count = 0;
        state.correction_count = 0;
    }

    // Query the premium brain with handoff context included
    let context_prompt = format!(
        "Session handoff context (read, do not repeat):\n{}\n\nUser's question: {}",
        proposal.session_summary, proposal.user_question
    );

    let premium_label = brain_to_use.display_name().to_string();
    let (answer, answered) = match query_brain(&context_prompt, &brain_to_use).await {
        Ok(answer) if !answer.trim().is_empty() => (answer, true),
        Ok(_) => (
            format!(
                "{} returned an empty handoff response. I returned to local DugBee.",
                premium_label
            ),
            false,
        ),
        Err(e) => (
            format!(
                "I could not reach {} for that handoff: {}. I returned to local DugBee.",
                premium_label, e
            ),
            false,
        ),
    };
    let answer = if answered {
        format!(
            "{} answered via one-shot handoff:\n{}\n\nBack on local DugBee now.",
            premium_label,
            answer.trim()
        )
    } else {
        answer
    };

    // Record the premium turn
    {
        let mut state = write_brain_state();
        if let Some(ref mut ps) = state.premium_session {
            ps.turns += 1;
        }
        state.turn_history.push(TurnSummary {
            question: proposal.user_question.clone(),
            answer: answer.clone(),
            brain_label: premium_label,
        });
        state.handoff_state = HandoffSessionState::LocalActive;
        state.handoff_proposal = None;
        state.premium_session = None;
        state.failed_answer_count = 0;
        state.correction_count = 0;
    }

    Ok(answer)
}

/// Decline the pending handoff — stays on local brain
#[command]
pub fn dugbee_brain_decline_handoff() -> String {
    let mut state = write_brain_state();
    state.handoff_state = HandoffSessionState::LocalActive;
    state.handoff_proposal = None;
    "Got it - staying local. Ask me anything else.".to_string()
}

/// End the premium session and return to local brain
/// Returns the spoken "returning to local" message
#[command]
pub async fn dugbee_brain_end_premium_session() -> String {
    let (premium_label, handoff_id, turns, cost) = {
        let state = read_brain_state();
        match &state.premium_session {
            Some(ps) => (
                ps.brain.display_name().to_string(),
                ps.handoff_id.clone(),
                ps.turns,
                estimate_session_cost(ps),
            ),
            None => return "No premium session active.".to_string(),
        }
    };

    // Generate a premium summary from recent turns and store as handoff return context
    let summary = {
        let state = read_brain_state();
        let premium_turns: Vec<String> = state
            .turn_history
            .iter()
            .rev()
            .take(3)
            .rev()
            .filter(|t| t.brain_label == premium_label)
            .map(|t| format!("{}: {}", t.question, t.answer))
            .collect();
        if premium_turns.is_empty() {
            "No conclusions reached in the premium session.".to_string()
        } else {
            premium_turns.join(" | ")
        }
    };

    {
        let mut state = write_brain_state();
        state.handoff_state = HandoffSessionState::ReturningToLocal;
        state.premium_session = None;
        // Store the return summary as a special turn so local brain has context
        state.turn_history.push(TurnSummary {
            question: format!(
                "[{} session ended — handoff: {}]",
                premium_label, handoff_id
            ),
            answer: summary.clone(),
            brain_label: "handoff_return".to_string(),
        });
        // Brief returning state — will immediately transition
        state.handoff_state = HandoffSessionState::LocalActive;
        state.failed_answer_count = 0;
        state.correction_count = 0;
    }

    format!(
        "{} session ended after {} turn{}. Cost estimate: ${:.4}. \
         Context saved — {}. Back on local brain.",
        premium_label,
        turns,
        if turns == 1 { "" } else { "s" },
        cost,
        if summary.len() > 60 {
            &summary[..60]
        } else {
            &summary
        }
    )
}

/// Query the active premium brain for the next turn
/// Called from bee.rs when premium_active state is detected
#[command]
pub async fn dugbee_brain_query_premium(input: String) -> Result<String, String> {
    let brain = {
        let state = read_brain_state();
        if state.handoff_state != HandoffSessionState::PremiumActive {
            return Err("No premium session active".to_string());
        }
        state
            .premium_session
            .as_ref()
            .map(|ps| ps.brain.clone())
            .ok_or_else(|| "Premium session state inconsistent".to_string())?
    };

    let answer = query_brain(&input, &brain).await?;

    {
        let mut state = write_brain_state();
        if let Some(ref mut ps) = state.premium_session {
            ps.turns += 1;
            // Rough token estimate: 4 chars ≈ 1 token
            ps.total_input_tokens += (input.len() / 4) as u32;
            ps.total_output_tokens += (answer.len() / 4) as u32;
        }
        let label = brain.display_name().to_string();
        state.turn_history.push(TurnSummary {
            question: input,
            answer: answer.clone(),
            brain_label: label,
        });
    }

    Ok(answer)
}

// ---------------------------------------------------------------------------
// Spokesperson synthesis
// ---------------------------------------------------------------------------

/// One completed Chat model response — input to the synthesis call.
#[derive(Debug, Deserialize)]
pub struct ChatModelResponse {
    pub model_name: String,
    pub text: String,
}

/// Synthesize multiple Chat model responses into a single concise spoken summary.
///
/// Called by the Voice Spokesperson feature after all non-spokesperson models
/// have responded.  Bypasses the template engine and calls the active brain
/// directly with a synthesis-specific system prompt.
#[command]
pub async fn dugbee_brain_synthesize(
    original_prompt: String,
    responses: Vec<ChatModelResponse>,
) -> Result<String, String> {
    let brain = select_brain_for_input("summarize the conversation");
    if matches!(brain, BrainType::None) {
        return Err("No spokesperson brain configured".to_string());
    }

    // Build the synthesis user message.
    // Each individual response is capped at 200 words to avoid token blow-out.
    let mut input = format!(
        "You are the voice spokesperson. The user asked: \"{original_prompt}\"\n\n\
         The following AI models replied:\n\n"
    );
    for r in &responses {
        let capped: String = r
            .text
            .split_whitespace()
            .take(200)
            .collect::<Vec<_>>()
            .join(" ");
        input.push_str(&format!("[{}]: {}\n\n", r.model_name, capped));
    }
    input.push_str(
        "Give a clear, 2-3 sentence spoken summary of the most important points \
         from these responses. No markdown. No bullet points. Natural speech only.",
    );

    // Use the long-form query so we aren't capped at 100 spoken words.
    query_brain_long_form(&input, &brain).await
}

/// Get current premium session cost estimate (USD)
#[command]
pub fn dugbee_brain_get_session_cost() -> f64 {
    let state = read_brain_state();
    state
        .premium_session
        .as_ref()
        .map(|ps| estimate_session_cost(ps))
        .unwrap_or(0.0)
}

/// Get the full handoff-aware brain state
#[command]
pub fn dugbee_brain_get_full_state() -> BrainState {
    let state = read_brain_state();

    let session = state.session.as_ref().map(|(s, _)| s.clone());
    let session_expires_in_secs = state.session.as_ref().and_then(|(s, started)| {
        if s.hard {
            return None;
        }
        let elapsed = Instant::now().duration_since(*started).as_secs();
        state.config.soft_session_secs.checked_sub(elapsed)
    });

    let premium_cost = state
        .premium_session
        .as_ref()
        .map(|ps| estimate_session_cost(ps))
        .unwrap_or(0.0);

    let premium_elapsed = state
        .premium_session
        .as_ref()
        .map(|ps| premium_session_elapsed_secs(ps))
        .unwrap_or(0);
    BrainState {
        config: state.config.clone(),
        session,
        session_active: session_is_active(),
        session_expires_in_secs,
        handoff_state: state.handoff_state.clone(),
        handoff_proposal: state.handoff_proposal.as_ref().map(|(p, _)| p.clone()),
        premium_cost_estimate: premium_cost,
        premium_session_elapsed_secs: premium_elapsed,
    }
}

// ---------------------------------------------------------------------------
// D-B2: Discovery engine + scoring
// ---------------------------------------------------------------------------

/// Compute escalation score for a brain.
/// Higher score = better choice for this context.
/// formula: capability + availability + local + privacy - cost - latency - reliability_penalty
fn score_brain_entry(b: &BrainAvailability) -> i32 {
    let mut score = b.capability_score as i32;
    if b.available {
        score += 10;
    }
    if b.escalation_class == "local" {
        score += 5 + 3;
    } // local + privacy bonus combined
    score -= match b.cost_class {
        CostClass::Free => 0,
        CostClass::Subscription => 1,
        CostClass::Metered => 5,
    };
    score -= match b.latency {
        LatencyClass::VeryFast | LatencyClass::Fast => 0,
        LatencyClass::Medium => 2,
        LatencyClass::Slow => 5,
    };
    score -= match b.reliability {
        Reliability::High => 0,
        Reliability::MediumHigh => 1,
        Reliability::Medium => 3,
        Reliability::Low => 7,
    };
    if b.requires_approval {
        score -= 2;
    } // approval adds friction
    score
}

const OLLAMA_BRAIN_ID_PREFIX: &str = "ollama:";
const LEGACY_OLLAMA_BRAIN_ID_PREFIX: &str = "ollama_";

fn encode_ollama_brain_id(model_name: &str) -> String {
    let mut encoded = String::with_capacity(model_name.len());
    for &byte in model_name.as_bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if keep {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("{OLLAMA_BRAIN_ID_PREFIX}{encoded}")
}

fn is_ollama_brain_id(id: &str) -> bool {
    id.starts_with(OLLAMA_BRAIN_ID_PREFIX) || id.starts_with(LEGACY_OLLAMA_BRAIN_ID_PREFIX)
}

fn decode_percent_component(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn decode_ollama_brain_id(id: &str) -> Option<String> {
    if let Some(encoded) = id.strip_prefix(OLLAMA_BRAIN_ID_PREFIX) {
        return decode_percent_component(encoded);
    }
    id.strip_prefix(LEGACY_OLLAMA_BRAIN_ID_PREFIX)
        .map(|legacy| legacy.replace('_', ":"))
}

#[cfg(test)]
mod ollama_brain_id_tests {
    use super::{decode_ollama_brain_id, encode_ollama_brain_id, is_ollama_brain_id};

    #[test]
    fn ollama_brain_id_round_trips_colons_and_underscores() {
        let model = "my_model:latest";
        let id = encode_ollama_brain_id(model);
        assert_eq!(id, "ollama:my_model%3Alatest");
        assert!(is_ollama_brain_id(&id));
        assert_eq!(decode_ollama_brain_id(&id).as_deref(), Some(model));
    }

    #[test]
    fn legacy_ollama_brain_ids_still_decode_for_saved_settings() {
        assert!(is_ollama_brain_id("ollama_llama3_8b"));
        assert_eq!(
            decode_ollama_brain_id("ollama_llama3_8b").as_deref(),
            Some("llama3:8b")
        );
    }
}

/// Estimate capability score for an Ollama model from its name
fn ollama_model_capability(name: &str) -> u8 {
    let lower = name.to_lowercase();
    // Extract parameter count from name (e.g. "llama3:70b" → 70)
    let params: u64 = {
        let mut p = 0u64;
        for part in lower.split([':', '-', '_', '.']) {
            if let Some(stripped) = part.strip_suffix('b') {
                if let Ok(n) = stripped.parse::<u64>() {
                    p = n;
                    break;
                }
            }
        }
        p
    };
    // Family bonus: newer families tend to be more capable per parameter
    let family_bonus: u8 = if lower.contains("llama3.1")
        || lower.contains("qwen2.5")
        || lower.contains("gemma3")
        || lower.contains("mistral-large")
    {
        1
    } else {
        0
    };

    let base: u8 = match params {
        0..=3 => 3,
        4..=7 => 5,
        8..=13 => 6,
        14..=29 => 7,
        30..=69 => 8,
        _ => 9, // 70+
    };
    (base + family_bonus).min(10)
}

/// Scan all available brains. Checks ports + filesystem + API keys.
/// This is called by the Tauri command and updates the inventory cache.
pub async fn scan_available_brains() -> Vec<BrainAvailability> {
    let mut brains: Vec<BrainAvailability> = Vec::new();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    // --- 1. BitNet local brain ---
    // actual_port() reads the live ACTUAL_PORT atomic set by bitnet_server.rs.
    // The preferred port is 11435; it may shift up if occupied at launch time.
    let bitnet_port = crate::commands::bitnet_server::actual_port();
    let bitnet_available = client
        .get(format!("http://127.0.0.1:{bitnet_port}/health"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);
    brains.push(BrainAvailability {
        id: "bitnet".to_string(),
        label: "BitNet (local CPU)".to_string(),
        icon: "⚡".to_string(),
        available: bitnet_available,
        escalation_class: "local".to_string(),
        cost_class: CostClass::Free,
        reliability: Reliability::High,
        privacy: Privacy::Local,
        latency: LatencyClass::Fast,
        capability_score: 4,
        requires_approval: false,
        status_note: if bitnet_available {
            "Running · ready for queries".to_string()
        } else {
            "Not running — select to start automatically".to_string()
        },
        score: 0, // filled in below
        recommended: false,
    });

    // --- 2. Ollama — discover running models ---
    if let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await {
        if let Ok(json) = resp.json::<serde_json::Value>().await {
            if let Some(models) = json["models"].as_array() {
                for model in models {
                    let name = model["name"].as_str().unwrap_or("unknown").to_string();
                    let cap = ollama_model_capability(&name);
                    let label = format!("Ollama — {name}");
                    brains.push(BrainAvailability {
                        id: encode_ollama_brain_id(&name),
                        label,
                        icon: "🦙".to_string(),
                        available: true,
                        escalation_class: "local".to_string(),
                        cost_class: CostClass::Free,
                        reliability: Reliability::High,
                        privacy: Privacy::Local,
                        latency: if cap >= 8 {
                            LatencyClass::Slow
                        } else {
                            LatencyClass::Medium
                        },
                        capability_score: cap,
                        requires_approval: false,
                        status_note: format!("Local Ollama model — capability {cap}/10"),
                        score: 0,
                        recommended: false, // set after all models collected
                    });
                }
            }
        }
    }

    // --- 3. Desktop App Bridges ---
    let bridge_statuses = app_bridge::detect_all();
    for b in &bridge_statuses {
        if b.detected {
            brains.push(BrainAvailability {
                id: b.id.clone(),
                label: b.label.clone(),
                icon: b.icon.clone(),
                available: b.queryable,
                escalation_class: "bridge".to_string(),
                cost_class: CostClass::Subscription,
                reliability: if b.queryable {
                    Reliability::MediumHigh
                } else {
                    Reliability::Medium
                },
                privacy: Privacy::Managed,
                latency: LatencyClass::Fast,
                capability_score: if b.id == "claude_cli" { 9 } else { 7 },
                requires_approval: b.id != "claude_cli", // CLI is lower friction
                status_note: b.status_note.clone(),
                score: 0,
                recommended: false,
            });
        }
    }

    // --- 4. API keys — resolved via models table (same as engine.rs) ---
    // Anthropic
    let anthropic_key = get_api_key_for_provider("anthropic", "direct_key_anthropic")
        .await
        .unwrap_or_default();
    if !anthropic_key.is_empty() {
        brains.push(BrainAvailability {
            id: "anthropic_api".to_string(),
            label: "Claude API (Anthropic)".to_string(),
            icon: "🟣".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::High,
            privacy: Privacy::Public,
            latency: LatencyClass::Fast,
            capability_score: 9,
            requires_approval: true,
            status_note: "API key configured — metered per call".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // OpenAI
    let openai_key = get_api_key_for_provider("openai", "direct_key_openai")
        .await
        .unwrap_or_default();
    if !openai_key.is_empty() {
        brains.push(BrainAvailability {
            id: "openai_api".to_string(),
            label: "ChatGPT API (OpenAI)".to_string(),
            icon: "🟢".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::High,
            privacy: Privacy::Public,
            latency: LatencyClass::Fast,
            capability_score: 9,
            requires_approval: true,
            status_note: "API key configured — metered per call".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // OpenRouter — try DB-resolved ref, then legacy "openrouter_api_key" fallback
    let openrouter_key2 = get_api_key_for_provider("openrouter", "direct_key_openrouter")
        .await
        .or_else(|_| {
            // synchronous helper can't be called here — handled inside get_api_key_for_provider
            Err(())
        })
        .unwrap_or_default();
    let openrouter_key2 = if openrouter_key2.is_empty() {
        use crate::key_store;
        key_store::retrieve_key("openrouter_api_key")
            .await
            .unwrap_or_default()
    } else {
        openrouter_key2
    };
    if !openrouter_key2.is_empty() {
        brains.push(BrainAvailability {
            id: "openrouter_api".to_string(),
            label: "OpenRouter (multi-model)".to_string(),
            icon: "🔀".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::High,
            privacy: Privacy::Public,
            latency: LatencyClass::Medium,
            capability_score: 8,
            requires_approval: true,
            status_note: "OpenRouter key configured — routes to best available model".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // Google Gemini
    let google_key = get_api_key_for_provider("google", "direct_key_google")
        .await
        .unwrap_or_default();
    if !google_key.is_empty() {
        brains.push(BrainAvailability {
            id: "google_api".to_string(),
            label: "Gemini (Google)".to_string(),
            icon: "🔮".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::High,
            privacy: Privacy::Public,
            latency: LatencyClass::Fast,
            capability_score: 9,
            requires_approval: true,
            status_note: "Google API key configured — Gemini 2.5 Pro".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // DeepSeek
    let deepseek_key = get_api_key_for_provider("deepseek", "direct_key_deepseek")
        .await
        .unwrap_or_default();
    if !deepseek_key.is_empty() {
        brains.push(BrainAvailability {
            id: "deepseek_api".to_string(),
            label: "DeepSeek".to_string(),
            icon: "🌊".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::MediumHigh,
            privacy: Privacy::Public,
            latency: LatencyClass::Medium,
            capability_score: 8,
            requires_approval: true,
            status_note: "DeepSeek API key configured — deepseek-chat".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // Groq
    let groq_key = get_api_key_for_provider("groq", "direct_key_groq")
        .await
        .unwrap_or_default();
    if !groq_key.is_empty() {
        brains.push(BrainAvailability {
            id: "groq_api".to_string(),
            label: "Groq (fast inference)".to_string(),
            icon: "⚡".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::MediumHigh,
            privacy: Privacy::Public,
            latency: LatencyClass::VeryFast,
            capability_score: 7,
            requires_approval: true,
            status_note: "Groq API key configured — llama-3.3-70b-versatile".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // Mistral
    let mistral_key = get_api_key_for_provider("mistral", "direct_key_mistral")
        .await
        .unwrap_or_default();
    if !mistral_key.is_empty() {
        brains.push(BrainAvailability {
            id: "mistral_api".to_string(),
            label: "Mistral".to_string(),
            icon: "🌬️".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::MediumHigh,
            privacy: Privacy::Public,
            latency: LatencyClass::Fast,
            capability_score: 8,
            requires_approval: true,
            status_note: "Mistral API key configured — mistral-large-latest".to_string(),
            score: 0,
            recommended: false,
        });
    }
    // xAI Grok
    let xai_key = get_api_key_for_provider("xai", "direct_key_xai")
        .await
        .unwrap_or_default();
    if !xai_key.is_empty() {
        brains.push(BrainAvailability {
            id: "xai_api".to_string(),
            label: "Grok (xAI)".to_string(),
            icon: "✦".to_string(),
            available: true,
            escalation_class: "api".to_string(),
            cost_class: CostClass::Metered,
            reliability: Reliability::MediumHigh,
            privacy: Privacy::Public,
            latency: LatencyClass::Fast,
            capability_score: 8,
            requires_approval: true,
            status_note: "xAI API key configured — grok-3".to_string(),
            score: 0,
            recommended: false,
        });
    }

    // ── Mark best-fit Ollama model based on available system RAM ───────────────
    // We re-query /api/tags for size_bytes, then pick the largest model that
    // comfortably fits (size_bytes < 80% of free RAM). If we can't read RAM or
    // size info, fall back to the highest capability_score Ollama entry.
    {
        // Available RAM in bytes via sysinfo (simple approach — works across all 0.38.x versions)
        let free_ram_bytes: u64 = {
            let mut sys = sysinfo::System::new();
            sys.refresh_memory();
            sys.available_memory()
        };
        let headroom = (free_ram_bytes as f64 * 0.80) as u64;

        // Collect size_bytes for each Ollama model from /api/tags
        let size_map: std::collections::HashMap<String, u64> = {
            let mut m = std::collections::HashMap::new();
            if let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(models) = json["models"].as_array() {
                        for model in models {
                            let name = model["name"].as_str().unwrap_or("").to_string();
                            let size = model["size"].as_u64().unwrap_or(0);
                            m.insert(name, size);
                        }
                    }
                }
            }
            m
        };

        // Among Ollama entries, pick the best-fit: highest capability that fits in headroom.
        // Falls back to highest capability overall if nothing fits.
        let best_id: Option<String> = {
            let ollama_ids: Vec<(String, u8)> = brains
                .iter()
                .filter(|b| b.escalation_class == "local" && is_ollama_brain_id(&b.id))
                .map(|b| (b.id.clone(), b.capability_score))
                .collect();

            if ollama_ids.is_empty() {
                None
            } else {
                ollama_ids
                    .iter()
                    .filter(|(id, _)| {
                        let raw = decode_ollama_brain_id(id).unwrap_or_else(|| id.clone());
                        let size = size_map.get(&raw).copied().unwrap_or(0);
                        size == 0 || size <= headroom
                    })
                    .max_by_key(|(_, cap)| *cap)
                    .or_else(|| ollama_ids.iter().max_by_key(|(_, cap)| *cap))
                    .map(|(id, _)| id.clone())
            }
        };

        if let Some(ref best) = best_id {
            for b in brains.iter_mut() {
                if &b.id == best {
                    b.recommended = true;
                    b.status_note = format!("{} ★ Best fit for your RAM", b.status_note);
                }
            }
        }
    }

    // Score all brains and sort best-first
    for b in brains.iter_mut() {
        b.score = score_brain_entry(b);
    }
    brains.sort_by(|a, b| b.score.cmp(&a.score));

    brains
}

// ---------------------------------------------------------------------------
// D-B2: Discovery Tauri commands
// ---------------------------------------------------------------------------

/// Discover all available brains — scans ports, filesystem, and API keys.
/// Updates the internal inventory cache. Returns the ranked list.
#[command]
pub async fn dugbee_discover_brains() -> Vec<BrainAvailability> {
    let brains = scan_available_brains().await;
    // Update cache
    let mut inv = write_brain_inventory();
    *inv = brains.clone();
    brains
}

/// Get the current inventory from cache (no re-scan)
#[command]
pub fn dugbee_get_brain_inventory() -> Vec<BrainAvailability> {
    read_brain_inventory().clone()
}

/// Fresh scan → returns the "Talk TO:" dropdown list in 3 groups:
///   group="local"  — BitNet + Ollama (always pinned, no key required)
///   group="cli"    — Desktop bridge apps detected on this PC
///   group="api"    — One flagship entry per provider where a key is present
#[command]
pub async fn dugbee_get_talk_to_list(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<TalkToEntry>, String> {
    let brains = scan_available_brains().await;
    // Update inventory cache while we're here
    {
        let mut inv = write_brain_inventory();
        *inv = brains.clone();
    }

    // ── Always first: DugBee's own built-in skills, no external AI model ──────
    // Selecting this makes DugBee answer from its template/skill engine only.
    // No API call, no local model, fully offline, free forever.
    let dugbee_only = TalkToEntry {
        id: "dugbee_local".to_string(),
        label: "DugBee Local TTS".to_string(),
        icon: "DB".to_string(),
        group: "dugbee".to_string(),
        available: true,
        recommended: false,
        hint: "DugBee answers from its own built-in skills — no AI model consulted. Fully offline."
            .to_string(),
        cost_class: "free".to_string(),
        offline: true,
    };

    let mut local: Vec<TalkToEntry> = Vec::new();
    let mut cli: Vec<TalkToEntry> = Vec::new();
    let mut api: Vec<TalkToEntry> = Vec::new();

    for b in &brains {
        let group = match b.escalation_class.as_str() {
            "local" => "local",
            "bridge" => "cli",
            _ => "api",
        };
        let cost_class = match b.cost_class {
            CostClass::Free => "free",
            CostClass::Subscription => "subscription",
            CostClass::Metered => "metered",
        };
        // offline=true means the server is NOT currently reachable (needs start).
        // For local models available=true means the server answered a health ping.
        let offline = b.escalation_class == "local" && !b.available;
        let entry = TalkToEntry {
            id: b.id.clone(),
            label: friendly_label(&b.id, &b.label),
            icon: b.icon.clone(),
            group: group.to_string(),
            available: b.available,
            recommended: b.recommended,
            hint: b.status_note.clone(),
            cost_class: cost_class.to_string(),
            offline,
        };
        match group {
            "local" => local.push(entry),
            "cli" => cli.push(entry),
            _ => api.push(entry),
        }
    }

    // LOCAL: BitNet always first, recommended Ollama next
    local.sort_by(|a, b| {
        let a_bit = if a.id == "bitnet" { 0 } else { 1 };
        let b_bit = if b.id == "bitnet" { 0 } else { 1 };
        a_bit
            .cmp(&b_bit)
            .then_with(|| b.recommended.cmp(&a.recommended))
    });

    // CLI: alphabetical by label
    cli.sort_by(|a, b| a.label.cmp(&b.label));

    // API: only include entries where available=true (key is present); sort alphabetically
    api.retain(|e| e.available);
    api.sort_by(|a, b| a.label.cmp(&b.label));

    // ── Individual API model entries from the main DB ──────────────────────────
    // For each configured provider, surface the actual enabled models so users
    // can pick a specific sub-model (e.g. claude-fable-5 vs claude-sonnet-4-6).
    let mut catalog: Vec<TalkToEntry> = Vec::new();
    if let Ok(rows) = sqlx::query(
        "SELECT id, model_name, provider_type, enabled \
         FROM models \
         WHERE enabled = 1 \
           AND provider_type IN ('anthropic','openai','google','deepseek','groq','mistral','xai','openrouter') \
         ORDER BY provider_type, model_name"
    )
    .fetch_all(&*state.pool)
    .await
    {
        for row in &rows {
            use sqlx::Row as _;
            let id: String          = row.try_get("id").unwrap_or_default();
            let model_name: String  = row.try_get("model_name").unwrap_or_default();
            let provider: String    = row.try_get("provider_type").unwrap_or_default();
            if id.is_empty() || model_name.is_empty() { continue; }

            // Only show models whose provider key is configured
            let provider_present = api.iter().any(|e| e.id == format!("{}_api", provider)
                || e.id.starts_with(&format!("{}_", provider)));
            if !provider_present { continue; }

            let icon = match provider.as_str() {
                "anthropic"  => "🟣",
                "openai"     => "🟢",
                "google"     => "🔮",
                "deepseek"   => "🌊",
                "groq"       => "⚡",
                "mistral"    => "🌬️",
                "xai"        => "✦",
                "openrouter" => "🔀",
                _            => "🤖",
            };
            let provider_label = match provider.as_str() {
                "anthropic"  => "Claude",
                "openai"     => "GPT",
                "google"     => "Gemini",
                "deepseek"   => "DeepSeek",
                "groq"       => "Groq",
                "mistral"    => "Mistral",
                "xai"        => "Grok",
                "openrouter" => "OpenRouter",
                _            => &provider,
            };
            catalog.push(TalkToEntry {
                id: format!("catalog_model_{id}"),
                label: format!("{provider_label} — {model_name}"),
                icon: icon.to_string(),
                group: "catalog".to_string(),
                available: true,
                recommended: false,
                hint: format!("Specific model: {model_name}"),
                cost_class: "metered".to_string(),
                offline: false,
            });
        }
    }

    let mut result = vec![dugbee_only];
    result.extend(local);
    result.extend(cli);
    result.extend(api);
    result.extend(catalog);
    Ok(result)
}

/// Resolve a `catalog_model_{uuid}` Talk To entry to a `{type, model}` brain arg
/// so the frontend can pass specific sub-models to `dugbee_brain_set_default`.
/// Returns `Err` when the model is not found in the DB.
#[command]
pub async fn dugbee_resolve_catalog_model(
    state: tauri::State<'_, crate::AppState>,
    brain_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let uuid = match brain_id.strip_prefix("catalog_model_") {
        Some(u) => u,
        None => return Ok(None),
    };
    let row = match sqlx::query(
        "SELECT model_name, provider_type FROM models WHERE id = ? LIMIT 1"
    )
    .bind(uuid)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())? {
        Some(r) => r,
        None => return Ok(None),
    };

    use sqlx::Row as _;
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let provider: String   = row.try_get("provider_type").unwrap_or_default();

    let brain_type = match provider.as_str() {
        "anthropic"  => "anthropic",
        "openai"     => "open_a_i",
        "google"     => "google",
        "deepseek"   => "deep_seek",
        "groq"       => "groq",
        "mistral"    => "mistral",
        "xai"        => "xai",
        "openrouter" => "open_router",
        _            => return Ok(None),
    };
    Ok(Some(serde_json::json!({ "type": brain_type, "model": model_name })))
}

/// Quick liveness check for a local brain — returns true if the server is reachable.
/// For API/bridge brains always returns true (we can't cheaply ping them).
/// Timeout: 500 ms so it feels instant in the UI.
#[command]
pub async fn dugbee_ping_brain(brain_id: String) -> bool {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(500))
        .build()
        .unwrap_or_default();
    match brain_id.as_str() {
        "bitnet" => {
            let port = crate::commands::bitnet_server::actual_port();
            client
                .get(format!("http://127.0.0.1:{port}/health"))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false)
        }
        id if is_ollama_brain_id(id) => client
            .get("http://127.0.0.1:11434/api/tags")
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false),
        _ => true, // API / bridge brains — assume live
    }
}

/// Attempt to start a local brain's backing server.
/// Returns Ok(()) immediately if the server is already running or if start was
/// triggered successfully.  Returns Err if the engine binary is missing.
#[command]
pub async fn dugbee_start_local_brain(
    app: tauri::AppHandle,
    brain_id: String,
) -> Result<(), String> {
    match brain_id.as_str() {
        "bitnet" => {
            // Reuse the existing BitNet server command — idempotent if already running
            crate::commands::bitnet_server::start_bitnet_server(app, None, None).await
        }
        id if is_ollama_brain_id(id) => {
            // Ollama manages its own process; if the model appeared in /api/tags it's
            // already loaded.  Nothing to start here — just acknowledge.
            let model = decode_ollama_brain_id(id).unwrap_or_else(|| id.to_string());
            crate::commands::ollama_server::ensure_ollama_running(&app).await?;
            // Warm up: fire a no-op generate so Ollama loads the weights
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(60))
                .build()
                .unwrap_or_default();
            let _ = client
                .post("http://127.0.0.1:11434/api/generate")
                .json(&serde_json::json!({
                    "model": model,
                    "prompt": "",
                    "stream": false,
                    "keep_alive": "30m"
                }))
                .send()
                .await;
            Ok(())
        }
        _ => Err(format!("No auto-start handler for brain '{brain_id}'")),
    }
}

/// Convert a raw brain id + label into a user-friendly short name for the dropdown.
fn friendly_label(id: &str, label: &str) -> String {
    match id {
        "bitnet" => "BitNet (local)".to_string(),
        "anthropic_api" => "Claude (Anthropic)".to_string(),
        "openai_api" => "ChatGPT (OpenAI)".to_string(),
        "openrouter_api" => "OpenRouter".to_string(),
        "google_api" => "Gemini (Google)".to_string(),
        "deepseek_api" => "DeepSeek".to_string(),
        "groq_api" => "Groq · Llama 3.3".to_string(),
        "mistral_api" => "Mistral Large".to_string(),
        "xai_api" => "Grok (xAI)".to_string(),
        id if is_ollama_brain_id(id) => {
            let model = decode_ollama_brain_id(id).unwrap_or_else(|| id.to_string());
            format!("Ollama · {model}")
        }
        _ => label.to_string(),
    }
}

/// Query a desktop app bridge directly by bridge ID
#[command]
pub async fn dugbee_bridge_query(bridge_id: String, input: String) -> Result<String, String> {
    let answer = app_bridge::query_bridge(&bridge_id, VOICE_SYSTEM_PROMPT_GENERIC, &input).await?;
    Ok(truncate_to_spoken_limit(answer, 100))
}
