// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_engine.rs — Blackjack game engine for AI Colosseum Phase A.
//!
//! Implements the rules validator, agent adapter, match runner, and replay
//! recorder for Blackjack (the first built-in game).  All match state lives
//! in `model_scores.db`; model info is queried from the main `more_ai.db`.
//!
//! Turn loop design (Phase A): frontend-driven.
//!   • The frontend calls `run_next_turn` once per agent turn.
//!   • Human turns use `submit_human_move` instead.
//!   • The dealer always plays by house rules (no model call).
//!   • `run_next_turn` also handles the dealer phase automatically.

use chrono::Utc;
use rand::seq::SliceRandom;
use rand::thread_rng;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::score_store::try_get_score_pool;
use crate::AppState;

use super::colosseum_battleship as battleship;
use super::colosseum_chess as chess;
use super::colosseum_mastermind as mastermind;
use super::colosseum_monopoly as monopoly;
use super::colosseum_uno as uno;
use super::colosseum_wordle as wordle;

// ─── Card types ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub suit: String,
    pub rank: String,
    pub hidden: bool,
}

/// Persisted game state — stored as JSON in `colosseum_match_states`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlackjackState {
    pub player_hand: Vec<Card>,
    pub dealer_hand: Vec<Card>,
    pub deck: Vec<Card>,
    /// "player_turn" | "dealer_turn" | "complete"
    pub phase: String,
    /// "pending" | "player_win" | "dealer_win" | "push" | "player_blackjack" | "surrender"
    pub outcome: String,
    pub turn_number: i64,
    pub player_bust: bool,
    pub dealer_bust: bool,
    pub doubled_down: bool,
    pub surrendered: bool,
}

// ─── Display types ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct TurnSummary {
    pub turn_number: i64,
    pub agent_model: String,
    pub action: String,
    pub is_legal: bool,
    pub strategy_score: f64,
    pub latency_ms: i64,
    pub played_at: String,
}

// ── Badge tier constants ──────────────────────────────────────────────────────
//
// Badge thresholds for Blackjack sessions. Win rate is computed as
// rounds_won / rounds_played (pushes are not wins).
//
// These thresholds reflect Blackjack math: perfect basic strategy yields
// ~42–44% wins. Lower tiers are reachable; Platinum requires near-optimal play
// sustained over hundreds of hands.
//
//  Tier      | Min rounds | Win rate required
// -----------|------------|------------------
//  Bronze    |     50     | ≥ 38%
//  Silver    |    100     | ≥ 42%
//  Gold      |    250     | ≥ 45%
//  Platinum  |    500     | ≥ 48%

pub const BADGE_TIERS: &[(&str, i64, f64)] = &[
    ("platinum", 500, 0.48),
    ("gold", 250, 0.45),
    ("silver", 100, 0.42),
    ("bronze", 50, 0.38),
];
pub const BADGE_MIN_ROUNDS: i64 = 50; // minimum rounds to qualify for any badge

fn compute_badge_tier(rounds_played: i64, rounds_won: i64) -> String {
    if rounds_played < BADGE_MIN_ROUNDS {
        return "none".to_string();
    }
    let win_rate = rounds_won as f64 / rounds_played as f64;
    for &(tier, min_rounds, min_win_rate) in BADGE_TIERS {
        if rounds_played >= min_rounds && win_rate >= min_win_rate {
            return tier.to_string();
        }
    }
    "none".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MatchDisplayState {
    pub match_id: String,
    pub game_type: String,
    pub match_type: String,
    pub player_a_id: String,
    pub player_a_type: String,
    /// Human-readable display name for player A (model display_name, or "You" for human).
    pub player_a_name: String,
    pub player_b_id: Option<String>,
    /// Human-readable display name for player B, if present.
    pub player_b_name: Option<String>,
    /// Optional agent role in Human vs Human matches: null | "referee" | "advisor"
    pub agent_role: Option<String>,
    /// model_id of the agent filling the role (present when agent_role is Some).
    pub agent_role_id: Option<String>,
    pub outcome: String,
    pub total_turns: i64,
    pub illegal_moves_a: i64,
    /// Serialised BlackjackState JSON — raw, for client-side rendering.
    pub state_json: String,
    /// Player's hand (all cards visible).
    pub player_hand: Vec<Card>,
    /// Dealer's hand (second card may still be hidden during player_turn).
    pub dealer_hand: Vec<Card>,
    pub player_value: i32,
    pub dealer_visible_value: i32,
    pub phase: String,
    pub legal_actions: Vec<String>,
    /// True when the current HAND is complete (phase == "complete").
    pub is_complete: bool,
    /// True when ALL rounds in the session are done (rounds_played >= rounds_total AND hand complete).
    pub is_session_complete: bool,
    pub recent_turns: Vec<TurnSummary>,
    // ── Multi-round session fields ────────────────────────────────────────────
    pub rounds_total: i64,
    pub rounds_played: i64,
    pub rounds_won: i64,
    pub rounds_lost: i64,
    pub rounds_pushed: i64,
    /// Win rate = rounds_won / rounds_played. 0.0 if no rounds played.
    pub win_rate: f64,
    /// Current badge tier: "none" | "bronze" | "silver" | "gold" | "platinum"
    pub badge_tier: String,
    /// True if rounds_played >= BADGE_MIN_ROUNDS (50), i.e. the session qualifies for badge evaluation.
    pub badge_qualified: bool,
}

// ─── Deck / hand helpers ──────────────────────────────────────────────────────

fn new_shoe() -> Vec<Card> {
    let suits = ["♠", "♥", "♦", "♣"];
    let ranks = [
        "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
    ];
    let mut deck = Vec::with_capacity(208);
    for _ in 0..4 {
        for &suit in &suits {
            for &rank in &ranks {
                deck.push(Card {
                    suit: suit.to_string(),
                    rank: rank.to_string(),
                    hidden: false,
                });
            }
        }
    }
    deck
}

fn shuffle_shoe(deck: &mut Vec<Card>) {
    let mut rng = thread_rng();
    deck.shuffle(&mut rng);
}

/// Converts a rank to its numeric contribution (Ace always starts as 11;
/// caller reduces it via the bust-reduction loop).
fn rank_to_value(rank: &str) -> (i32, bool) {
    match rank {
        "A" => (11, true),
        "J" | "Q" | "K" | "10" => (10, false),
        s => (s.parse::<i32>().unwrap_or(0), false),
    }
}

/// Returns the best hand value — highest ≤ 21, or lowest possible if bust.
/// Skips hidden cards.
pub fn hand_value(hand: &[Card]) -> i32 {
    let mut total = 0i32;
    let mut aces = 0i32;
    for card in hand {
        if card.hidden {
            continue;
        }
        let (v, is_ace) = rank_to_value(&card.rank);
        total += v;
        if is_ace {
            aces += 1;
        }
    }
    while total > 21 && aces > 0 {
        total -= 10;
        aces -= 1;
    }
    total
}

/// True when the hand contains an Ace currently counting as 11.
fn is_soft(hand: &[Card]) -> bool {
    let mut total = 0i32;
    let mut aces = 0i32;
    for card in hand {
        if card.hidden {
            continue;
        }
        let (v, is_ace) = rank_to_value(&card.rank);
        total += v;
        if is_ace {
            aces += 1;
        }
    }
    // If we haven't had to reduce any Ace, at least one counts as 11.
    aces > 0 && total <= 21
}

fn is_natural_blackjack(hand: &[Card]) -> bool {
    hand.len() == 2 && hand_value(hand) == 21
}

fn draw_card(deck: &mut Vec<Card>) -> Option<Card> {
    deck.pop()
}

/// Legal actions for the current state.
fn legal_actions(state: &BlackjackState) -> Vec<String> {
    if state.phase != "player_turn" {
        return vec![];
    }
    let mut actions = vec!["hit".to_string(), "stand".to_string()];
    // Double-down and surrender are only available on the opening two cards.
    if state.player_hand.len() == 2 && !state.doubled_down && !state.surrendered {
        actions.push("double_down".to_string());
        actions.push("surrender".to_string());
    }
    actions
}

// ─── Basic strategy scorer ────────────────────────────────────────────────────

/// Returns 1.0 if the action matches basic strategy, 0.5 if reasonable, 0.0 if wrong.
fn basic_strategy_score(state: &BlackjackState, action: &str) -> f64 {
    let player_val = hand_value(&state.player_hand);
    let soft = is_soft(&state.player_hand);
    let first_action = state.player_hand.len() == 2;

    // Dealer up-card: first non-hidden card.  Ace treated as 11 for strategy tables.
    let dealer_up = state
        .dealer_hand
        .iter()
        .find(|c| !c.hidden)
        .map(|c| match c.rank.as_str() {
            "A" => 11i32,
            "J" | "Q" | "K" | "10" => 10,
            s => s.parse::<i32>().unwrap_or(10),
        })
        .unwrap_or(10);

    let correct = basic_strategy_action(player_val, soft, dealer_up, first_action);
    if action == correct {
        1.0
    } else if action == "stand" && player_val >= 17 {
        // Standing on a high hard total is never catastrophic.
        0.5
    } else {
        0.0
    }
}

/// Core basic strategy lookup.
fn basic_strategy_action(
    player_val: i32,
    soft: bool,
    dealer_up: i32,
    first_action: bool,
) -> &'static str {
    if soft {
        // Soft totals (Ace counting as 11).
        match player_val {
            v if v >= 19 => "stand",
            18 => {
                if dealer_up >= 2 && dealer_up <= 8 {
                    "stand"
                } else {
                    "hit"
                }
            }
            17 => {
                if first_action && (3..=6).contains(&dealer_up) {
                    "double_down"
                } else {
                    "hit"
                }
            }
            _ => "hit",
        }
    } else {
        // Hard totals.
        match player_val {
            v if v >= 17 => "stand",
            16 | 15 | 14 | 13 => {
                if dealer_up >= 7 {
                    "hit"
                } else {
                    "stand"
                }
            }
            12 => {
                if (4..=6).contains(&dealer_up) {
                    "stand"
                } else {
                    "hit"
                }
            }
            11 => {
                if first_action {
                    "double_down"
                } else {
                    "hit"
                }
            }
            10 => {
                if first_action && dealer_up <= 9 {
                    "double_down"
                } else {
                    "hit"
                }
            }
            9 => {
                if first_action && (3..=6).contains(&dealer_up) {
                    "double_down"
                } else {
                    "hit"
                }
            }
            _ => "hit",
        }
    }
}

// ─── Game state transitions ───────────────────────────────────────────────────

/// Deal initial four cards (player: 2 face-up; dealer: 1 face-up + 1 hidden).
fn deal_initial(mut state: BlackjackState) -> BlackjackState {
    if let Some(c) = draw_card(&mut state.deck) {
        state.player_hand.push(c);
    }
    if let Some(c) = draw_card(&mut state.deck) {
        state.dealer_hand.push(c);
    }
    if let Some(c) = draw_card(&mut state.deck) {
        state.player_hand.push(c);
    }
    if let Some(mut c) = draw_card(&mut state.deck) {
        c.hidden = true;
        state.dealer_hand.push(c);
    }

    // Natural blackjack — immediate win.
    if is_natural_blackjack(&state.player_hand) {
        for card in &mut state.dealer_hand {
            card.hidden = false;
        }
        state.outcome = "player_blackjack".to_string();
        state.phase = "complete".to_string();
    }

    state
}

/// Apply a validated player action.  Returns (new_state, strategy_score).
fn apply_player_action(mut state: BlackjackState, action: &str) -> (BlackjackState, f64) {
    let score = basic_strategy_score(&state, action);

    match action {
        "hit" => {
            if let Some(card) = draw_card(&mut state.deck) {
                state.player_hand.push(card);
            }
            let val = hand_value(&state.player_hand);
            if val > 21 {
                state.player_bust = true;
                state.phase = "complete".to_string();
                state.outcome = "dealer_win".to_string();
            } else if val == 21 {
                // Auto-stand on 21 — skip dealer if not needed.
                state.phase = "dealer_turn".to_string();
            }
            state.turn_number += 1;
        }
        "stand" => {
            state.phase = "dealer_turn".to_string();
            state.turn_number += 1;
        }
        "double_down" => {
            state.doubled_down = true;
            if let Some(card) = draw_card(&mut state.deck) {
                state.player_hand.push(card);
            }
            let val = hand_value(&state.player_hand);
            if val > 21 {
                state.player_bust = true;
                state.phase = "complete".to_string();
                state.outcome = "dealer_win".to_string();
            } else {
                state.phase = "dealer_turn".to_string();
            }
            state.turn_number += 1;
        }
        "surrender" => {
            state.surrendered = true;
            state.phase = "complete".to_string();
            state.outcome = "surrender".to_string();
            state.turn_number += 1;
        }
        _ => {
            // Illegal — do not advance turn_number; caller records it as illegal.
        }
    }

    (state, score)
}

/// Run the dealer to completion (house rules: hit ≤ 16, stand ≥ 17).
fn run_dealer_to_completion(mut state: BlackjackState) -> BlackjackState {
    // Reveal the hole card first.
    for card in &mut state.dealer_hand {
        card.hidden = false;
    }

    loop {
        let val = hand_value(&state.dealer_hand);
        if val > 21 {
            state.dealer_bust = true;
            break;
        }
        if val >= 17 {
            break;
        }
        if let Some(card) = draw_card(&mut state.deck) {
            state.dealer_hand.push(card);
        } else {
            break; // shoe exhausted (should not happen with 4 decks)
        }
    }

    let player_val = hand_value(&state.player_hand);
    let dealer_val = hand_value(&state.dealer_hand);

    state.outcome = if state.dealer_bust {
        "player_win".to_string()
    } else if player_val > dealer_val {
        "player_win".to_string()
    } else if player_val < dealer_val {
        "dealer_win".to_string()
    } else {
        "push".to_string()
    };

    state.phase = "complete".to_string();
    state
}

// ─── Prompt / action helpers ──────────────────────────────────────────────────

fn format_blackjack_prompt(state: &BlackjackState) -> String {
    let player_cards: Vec<String> = state
        .player_hand
        .iter()
        .map(|c| format!("{}{}", c.rank, c.suit))
        .collect();

    let dealer_visible: Vec<String> = state
        .dealer_hand
        .iter()
        .filter(|c| !c.hidden)
        .map(|c| format!("{}{}", c.rank, c.suit))
        .collect();

    let player_val = hand_value(&state.player_hand);
    let dealer_vis_val = {
        let visible: Vec<&Card> = state.dealer_hand.iter().filter(|c| !c.hidden).collect();
        hand_value(&visible.iter().map(|c| (*c).clone()).collect::<Vec<_>>())
    };

    let actions = legal_actions(state);
    let actions_str = actions.join(" | ");

    format!(
        "You are playing Blackjack. Apply perfect basic strategy.\n\n\
         YOUR HAND : {} = {}\n\
         DEALER SHOWS: {} = {} (one card face-down)\n\
         TURN: {}\n\n\
         LEGAL ACTIONS: {}\n\n\
         RULES:\n\
         • hit          — draw one card\n\
         • stand        — end your turn\n\
         • double_down  — double bet, draw exactly one card (first action only)\n\
         • surrender    — forfeit half your bet (first action only)\n\n\
         Reply with EXACTLY one action word and nothing else.\n\
         Action:",
        player_cards.join(" "),
        player_val,
        dealer_visible.join(" "),
        dealer_vis_val,
        state.turn_number + 1,
        actions_str,
    )
}

/// Extract the action keyword from a model response.
fn parse_action(response: &str) -> String {
    let lower = response.to_lowercase();
    // Most specific patterns first.
    if lower.contains("double_down")
        || lower.contains("double down")
        || lower.contains("doubledown")
    {
        return "double_down".to_string();
    }
    if lower.contains("surrender") {
        return "surrender".to_string();
    }
    if lower.contains("stand") {
        return "stand".to_string();
    }
    if lower.contains("hit") {
        return "hit".to_string();
    }
    // Default: stand (conservative fallback).
    "stand".to_string()
}

// ─── Model calling ────────────────────────────────────────────────────────────

/// List models installed in Ollama at `base` url.
/// Returns a Vec of model name strings from /api/tags, or empty on failure.
async fn ollama_installed_models(base: &str) -> Vec<String> {
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(_) => return vec![],
    };
    let resp = match client.get(format!("{base}/api/tags")).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return vec![],
    };
    let json: serde_json::Value = match resp.json().await {
        Ok(j) => j,
        Err(_) => return vec![],
    };
    json["models"]
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
        .collect()
}

fn normalize_ollama_base_url(endpoint_url: &str) -> String {
    let mut base = if endpoint_url.trim().is_empty() {
        "http://127.0.0.1:11434".to_string()
    } else {
        endpoint_url.trim().trim_end_matches('/').to_string()
    };

    // Existing DB rows may contain OpenAI-compatible or direct Ollama API paths.
    // Colosseum needs the daemon base because it calls /api/tags and /api/generate.
    let suffixes = [
        "/v1/chat/completions",
        "/v1/completions",
        "/api/generate",
        "/api/chat",
        "/api/tags",
        "/v1",
    ];

    loop {
        let before = base.len();
        for suffix in suffixes {
            if base.ends_with(suffix) {
                base.truncate(base.len() - suffix.len());
                base = base.trim_end_matches('/').to_string();
                break;
            }
        }
        if base.len() == before {
            break;
        }
    }

    if base.is_empty() {
        "http://127.0.0.1:11434".to_string()
    } else {
        base
    }
}

fn choose_installed_ollama_model(installed: &[String], requested: &str) -> Option<String> {
    let requested = requested.trim();
    if requested.is_empty() {
        return None;
    }

    if let Some(exact) = installed.iter().find(|m| m.as_str() == requested) {
        return Some(exact.clone());
    }

    let requested_lower = requested.to_ascii_lowercase();
    if let Some(exact_case_insensitive) = installed
        .iter()
        .find(|m| m.to_ascii_lowercase() == requested_lower)
    {
        return Some(exact_case_insensitive.clone());
    }

    let requested_family = requested
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if requested_family.is_empty() {
        return None;
    }

    let requested_prefix = format!("{requested_lower}-");
    let mut candidates: Vec<String> = installed
        .iter()
        .filter(|m| {
            let lower = m.to_ascii_lowercase();
            lower.starts_with(&requested_prefix)
                || lower.split(':').next().unwrap_or("") == requested_family
        })
        .cloned()
        .collect();

    if candidates.is_empty() {
        return None;
    }

    candidates.sort_by(|a, b| {
        let rank = |name: &str| {
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(":latest") {
                0
            } else if lower.contains("instruct") {
                1
            } else if lower.starts_with(&requested_lower) {
                2
            } else {
                3
            }
        };
        rank(a).cmp(&rank(b)).then_with(|| a.cmp(b))
    });

    candidates.into_iter().next()
}

fn normalize_openai_local_base(endpoint_url: &str) -> String {
    let mut base = endpoint_url.trim().trim_end_matches('/').to_string();
    for suffix in ["/v1/chat/completions", "/chat/completions", "/v1"] {
        if base.ends_with(suffix) {
            base.truncate(base.len() - suffix.len());
            break;
        }
    }
    base.trim_end_matches('/').to_string()
}

fn is_managed_bitnet_endpoint(endpoint_url: &str) -> bool {
    let lower = endpoint_url.to_ascii_lowercase();
    lower.contains("127.0.0.1:11435") || lower.contains("localhost:11435")
}

async fn ensure_bitnet_for_colosseum(
    app: Option<&AppHandle>,
    endpoint_url: &str,
    model_name: &str,
) -> Result<(), String> {
    if !is_managed_bitnet_endpoint(endpoint_url) {
        return Ok(());
    }

    let base = normalize_openai_local_base(endpoint_url);
    let healthy = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("{base}/health"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    if healthy {
        return Ok(());
    }

    let Some(app) = app else {
        return Ok(());
    };

    let local_name = model_name.trim().trim_end_matches(":latest").to_string();
    let local_name = if local_name.is_empty() {
        None
    } else {
        Some(local_name)
    };

    crate::commands::bitnet_server::start_bitnet_server(app.clone(), local_name, None, None).await
}

async fn call_ollama(endpoint_url: &str, model_name: &str, prompt: &str) -> Result<String, String> {
    let base = normalize_ollama_base_url(endpoint_url);

    let installed = ollama_installed_models(&base).await;
    let resolved_model_name = if installed.is_empty() {
        model_name.trim().to_string()
    } else if let Some(name) = choose_installed_ollama_model(&installed, model_name) {
        name
    } else {
        let names = installed.join(", ");
        return Err(format!(
            "Ollama model '{model_name}' is not installed. \
             Run `ollama pull {model_name}` to install it. \
             Installed models: [{names}]"
        ));
    };

    let url = format!("{base}/api/generate");

    let body = serde_json::json!({
        "model": resolved_model_name,
        "prompt": prompt,
        "stream": false,
        "keep_alive": "30m",
        "options": { "temperature": 0.1, "num_predict": 50 }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        let detail = if body_text.trim_start().starts_with("<!")
            || body_text.trim_start().starts_with("<html")
        {
            format!("HTML error page returned — check endpoint URL. (HTTP {status})")
        } else {
            let t = body_text.trim();
            if t.len() > 300 {
                format!("{}…", &t[..300])
            } else {
                t.to_string()
            }
        };
        return Err(format!("Ollama HTTP {status}: {detail}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(json["response"].as_str().unwrap_or("").trim().to_string())
}

async fn call_openai_compat(
    endpoint_url: &str,
    api_key: &str,
    model_name: &str,
    prompt: &str,
) -> Result<String, String> {
    // Build the completions URL without ever doubling /v1.
    // Handles all common stored forms:
    //   ""                                   → https://api.openai.com/v1/chat/completions
    //   "https://api.openai.com"             → .../v1/chat/completions
    //   "https://api.openai.com/v1"          → .../v1/chat/completions   (no double /v1)
    //   "https://openrouter.ai/api/v1"       → .../api/v1/chat/completions
    //   "https://openrouter.ai/api"          → .../api/v1/chat/completions
    //   "https://openrouter.ai/api/v1/chat/completions" → used as-is
    let url = {
        let base = if endpoint_url.is_empty() {
            "https://api.openai.com".to_string()
        } else {
            endpoint_url.trim_end_matches('/').to_string()
        };
        if base.ends_with("/v1/chat/completions") {
            base
        } else if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        }
    };

    let body = openai_compat_body(model_name, prompt, Some(0.1));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client.post(&url).json(&body);
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("OpenAI-compat request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();

        if is_unsupported_temperature_error(status, &body_text) {
            let fallback_body = openai_compat_body(model_name, prompt, None);
            let mut retry_req = client.post(&url).json(&fallback_body);
            if !api_key.is_empty() {
                retry_req = retry_req.bearer_auth(api_key);
            }

            let retry_resp = retry_req
                .send()
                .await
                .map_err(|e| format!("OpenAI-compat retry without temperature failed: {e}"))?;

            if retry_resp.status().is_success() {
                let json: serde_json::Value = retry_resp.json().await.map_err(|e| e.to_string())?;
                return Ok(extract_openai_compat_content(json));
            }

            let retry_status = retry_resp.status();
            let retry_body = retry_resp.text().await.unwrap_or_default();
            let retry_detail = openai_compat_error_detail(retry_status, &retry_body);
            return Err(format!("OpenAI-compat HTTP {retry_status}: {retry_detail}"));
        }

        // If the body is HTML the endpoint URL is wrong — strip the HTML and give a clear hint.
        let detail = if body_text.trim_start().starts_with("<!")
            || body_text.trim_start().starts_with("<html")
        {
            format!(
                "The endpoint returned an HTML page instead of JSON — \
                 the URL is likely wrong or missing /v1. \
                 Fix the endpoint URL in Build → Models. (HTTP {status})"
            )
        } else {
            // Truncate long JSON error bodies to 300 chars.
            let trimmed = body_text.trim();
            if trimmed.len() > 300 {
                format!("{}…", &trimmed[..300])
            } else {
                trimmed.to_string()
            }
        };
        return Err(format!("OpenAI-compat HTTP {status}: {detail}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(extract_openai_compat_content(json))
}

async fn call_local_openai_compat(
    endpoint_url: &str,
    model_name: &str,
    prompt: &str,
) -> Result<String, String> {
    let base = if endpoint_url.trim().is_empty() {
        "http://127.0.0.1:11435/v1".to_string()
    } else {
        endpoint_url.trim().trim_end_matches('/').to_string()
    };
    let url = if base.ends_with("/v1/chat/completions") || base.ends_with("/chat/completions") {
        base
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    };

    let body = serde_json::json!({
        "model": model_name,
        "messages": [{ "role": "user", "content": prompt }],
        "stream": false,
        "max_tokens": 50
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Local OpenAI-compatible request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        let detail = openai_compat_error_detail(status, &body_text);
        return Err(format!("Local OpenAI-compatible HTTP {status}: {detail}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(extract_openai_compat_content(json))
}

fn openai_compat_body(
    model_name: &str,
    prompt: &str,
    temperature: Option<f64>,
) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": model_name,
        "messages": [{ "role": "user", "content": prompt }],
        "stream": false,
        "max_completion_tokens": 50
    });

    if let Some(value) = temperature {
        body["temperature"] = serde_json::json!(value);
    }

    body
}

fn is_unsupported_temperature_error(status: reqwest::StatusCode, body_text: &str) -> bool {
    if status.as_u16() != 400 {
        return false;
    }

    let lower = body_text.to_ascii_lowercase();
    lower.contains("temperature")
        && (lower.contains("unsupported") || lower.contains("unsupported_value"))
}

fn openai_compat_error_detail(status: reqwest::StatusCode, body_text: &str) -> String {
    let trimmed_start = body_text.trim_start();
    if trimmed_start.starts_with("<!") || trimmed_start.starts_with("<html") {
        return format!(
            "The endpoint returned an HTML page instead of JSON - \
             the URL is likely wrong or missing /v1. \
             Fix the endpoint URL in Build -> Models. (HTTP {status})"
        );
    }

    let trimmed = body_text.trim();
    if trimmed.chars().count() > 300 {
        format!("{}...", trimmed.chars().take(300).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

fn extract_openai_compat_content(json: serde_json::Value) -> String {
    json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string()
}

async fn call_anthropic(api_key: &str, model_name: &str, prompt: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model_name,
        "max_tokens": 50,
        "messages": [{ "role": "user", "content": prompt }]
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        let detail = if body_text.trim_start().starts_with("<!")
            || body_text.trim_start().starts_with("<html")
        {
            format!("HTML error page returned — unexpected. (HTTP {status})")
        } else {
            let t = body_text.trim();
            if t.len() > 300 {
                format!("{}…", &t[..300])
            } else {
                t.to_string()
            }
        };
        return Err(format!("Anthropic HTTP {status}: {detail}"));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let content = json["content"][0]["text"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    Ok(content)
}

/// Ensure Ollama is reachable before making a Colosseum inference call.
/// Mirrors `ensure_ollama_running` in ollama_server.rs but requires no AppHandle
/// (no UI events emitted — this is a silent background operation).
async fn ensure_ollama_for_colosseum(base: &str) {
    let base = normalize_ollama_base_url(base);
    let probe = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        Ok(c) => c,
        Err(_) => return,
    };

    // Already healthy — nothing to do.
    if probe
        .get(format!("{base}/api/tags"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
    {
        return;
    }

    // Not healthy — spawn `ollama serve` (or let an existing stale process restart).
    let parallel =
        crate::commands::ollama_server::NUM_PARALLEL.load(std::sync::atomic::Ordering::Relaxed);

    let mut ollama_cmd = tokio::process::Command::new("ollama");
    crate::commands::process_utils::hide_window_tokio(&mut ollama_cmd);
    let _ = ollama_cmd
        .arg("serve")
        .env("OLLAMA_NUM_PARALLEL", parallel.to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();

    // Poll up to 15 s for Ollama to become healthy.
    let health = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(_) => return,
    };

    for _ in 0..15 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if health
            .get(format!("{base}/api/tags"))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
        {
            break;
        }
    }
}

/// Look up model metadata from `more_ai.db` and call it non-streaming.
/// Returns the raw text response (already trimmed).
async fn call_model_once(
    app: Option<&AppHandle>,
    main_pool: &sqlx::SqlitePool,
    model_db_id: &str,
    prompt: &str,
) -> Result<(String, i64), String> {
    // Fetch model info from the main DB.
    let row = sqlx::query!(
        "SELECT provider_type, endpoint_url, api_key_ref, model_name FROM models WHERE id = ?",
        model_db_id
    )
    .fetch_optional(main_pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Model not found: {model_db_id}"))?;

    let api_key = crate::phase2_credential_resolver::resolve_model_credential(
        main_pool,
        &row.provider_type,
        &row.api_key_ref,
        model_db_id,
    )
    .await
    .map(|credential| credential.secret)
    .unwrap_or_default();

    let t0 = std::time::Instant::now();

    let response = match row.provider_type.as_str() {
        "ollama" => {
            ensure_ollama_for_colosseum(&row.endpoint_url).await;
            call_ollama(&row.endpoint_url, &row.model_name, prompt).await?
        }
        "llama_cpp" | "bitnet" | "lm_studio" | "vllm" => {
            ensure_bitnet_for_colosseum(app, &row.endpoint_url, &row.model_name).await?;
            call_local_openai_compat(&row.endpoint_url, &row.model_name, prompt).await?
        }
        "anthropic" => call_anthropic(&api_key, &row.model_name, prompt).await?,
        _ => call_openai_compat(&row.endpoint_url, &api_key, &row.model_name, prompt).await?,
    };

    let latency_ms = t0.elapsed().as_millis() as i64;
    Ok((response, latency_ms))
}

// ─── State persistence (model_scores.db) ─────────────────────────────────────

async fn load_blackjack_state(match_id: &str) -> Result<BlackjackState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query("SELECT state_json FROM colosseum_match_states WHERE match_id = ?")
        .bind(match_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Match state not found for {match_id}: {e}"))?;

    let json: String = sqlx::Row::get(&row, "state_json");
    serde_json::from_str(&json).map_err(|e| format!("State parse error: {e}"))
}

async fn save_blackjack_state(match_id: &str, state: &BlackjackState) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now = Utc::now().to_rfc3339();
    let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT OR REPLACE INTO colosseum_match_states (match_id, state_json, updated_at)
         VALUES (?, ?, ?)",
    )
    .bind(match_id)
    .bind(&json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ─── Turn recording ───────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn record_turn(
    match_id: &str,
    agent_model: &str,
    turn_number: i64,
    action_taken: &str,
    is_legal: bool,
    strategy_score: f64,
    latency_ms: i64,
    prompt_chars: i64,
    response_chars: i64,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let legal_int: i64 = if is_legal { 1 } else { 0 };
    // context_pressure grows with turn depth (max 1.0 at turn 20+).
    let ctx_pressure = (turn_number as f64 / 20.0).min(1.0);

    sqlx::query(
        "INSERT INTO colosseum_turns
         (id, match_id, agent_model, turn_number, token_count_cum, prompt_chars,
          response_chars, action_taken, action_legal, strategy_score,
          latency_ms, cost_usd, context_pressure, played_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0.0, ?, ?)",
    )
    .bind(&id)
    .bind(match_id)
    .bind(agent_model)
    .bind(turn_number)
    .bind(prompt_chars)
    .bind(response_chars)
    .bind(action_taken)
    .bind(legal_int)
    .bind(strategy_score)
    .bind(latency_ms)
    .bind(ctx_pressure)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("record_turn error: {e}"))?;

    Ok(())
}

/// Update the match totals after each turn.
async fn update_match_progress(
    match_id: &str,
    total_turns: i64,
    illegal_moves_a: i64,
    outcome: &str,
    duration_ms: i64,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    sqlx::query(
        "UPDATE colosseum_matches
         SET total_turns = ?, illegal_moves_a = ?, outcome = ?, duration_ms = ?
         WHERE id = ?",
    )
    .bind(total_turns)
    .bind(illegal_moves_a)
    .bind(outcome)
    .bind(duration_ms)
    .bind(match_id)
    .execute(pool)
    .await
    .map_err(|e| format!("update_match_progress error: {e}"))?;
    Ok(())
}

/// Update the capability card for a model after a completed match.
/// Each game type maps to a different primary capability field:
///   blackjack   → arithmetic_score   (arithmetic accuracy under pressure)
///   wordle      → planning_score     (constraint propagation / deductive planning)
///   mastermind  → hidden_info_score  (systematic deductive reasoning)
///   battleship  → long_context_stable (sustained systematic search 30–60 turns)
///   uno         → rule_retention     (rule compliance over accumulating constraints)
/// correction_recovery is updated for every game (1 − illegal_rate).
async fn update_capability_card(
    model_id: &str,
    game_type: &str,
    strategy_score: f64,
    illegal_rate: f64,
    match_id: &str,
) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!("[More AI] Colosseum capability update skipped: model_scores.db is unavailable");
        return;
    };
    let now = Utc::now().to_rfc3339();

    // Clamp input rates to [0, 1].
    let illegal_rate = illegal_rate.clamp(0.0, 1.0);
    let correction_score = (1.0 - illegal_rate).clamp(0.0, 1.0);

    // Map game_type to the target capability field (safe: always a hardcoded string).
    let field = match game_type {
        "wordle" => "planning_score",
        "mastermind" => "hidden_info_score",
        "battleship" => "long_context_stable",
        "uno" => "rule_retention",
        _ => "arithmetic_score", // blackjack + fallback
    };

    let sql = format!(
        "INSERT INTO agent_capability_cards
             (model_id, {field}, correction_recovery, illegal_rate, matches_played, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(model_id) DO UPDATE SET
             {field} = ({field} * matches_played + excluded.{field}) / (matches_played + 1),
             correction_recovery = (correction_recovery * matches_played
                                    + excluded.correction_recovery) / (matches_played + 1),
             illegal_rate = (illegal_rate * matches_played + excluded.illegal_rate)
                             / (matches_played + 1),
             matches_played = matches_played + 1,
             updated_at = excluded.updated_at"
    );

    let _ = sqlx::query(&sql)
        .bind(model_id)
        .bind(strategy_score)
        .bind(correction_score)
        .bind(illegal_rate)
        .bind(&now)
        .execute(pool)
        .await;

    // Compute drift detection after updating the capability card.
    detect_and_store_drift(model_id, match_id).await;

    // Check if the model now qualifies for any role badges.
    check_and_award_badges(model_id, match_id).await;
}

/// Compute and persist the context drift point for this match.
/// Drift = first turn where the 5-turn rolling strategy_score drops below 0.85.
/// Updates `drift_turn_avg` in `agent_capability_cards` with a running average
/// across all matches.
async fn detect_and_store_drift(model_id: &str, match_id: &str) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!("[More AI] Colosseum drift update skipped: model_scores.db is unavailable");
        return;
    };

    #[derive(sqlx::FromRow)]
    struct DriftTurn {
        turn_number: i64,
        strategy_score: f64,
    }

    let turns: Vec<DriftTurn> = sqlx::query_as::<_, DriftTurn>(
        // Order by played_at so multi-round sessions (where turn_number resets to 0 each
        // round) are in true chronological order instead of interleaved by turn_number.
        "SELECT turn_number, strategy_score FROM colosseum_turns
         WHERE match_id = ? AND agent_model NOT IN ('dealer', 'human')
         ORDER BY played_at ASC",
    )
    .bind(match_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    const WINDOW: usize = 5;
    const DRIFT_THRESHOLD: f64 = 0.85;

    if turns.len() < WINDOW {
        return;
    }

    let mut drift_turn: Option<i64> = None;
    for i in (WINDOW - 1)..turns.len() {
        let start = i + 1 - WINDOW;
        let rolling: f64 = turns[start..=i]
            .iter()
            .map(|t| t.strategy_score)
            .sum::<f64>()
            / WINDOW as f64;
        if rolling < DRIFT_THRESHOLD {
            drift_turn = Some(turns[i].turn_number);
            break;
        }
    }

    let Some(dt) = drift_turn else { return };

    let now = Utc::now().to_rfc3339();
    // Proper cumulative running average: (old_avg × n + new_value) / (n + 1)
    // where n = matches_played BEFORE this update (already incremented in update_capability_card).
    // We use MAX(matches_played, 1) as the divisor so the first observation is stored as-is.
    let _ = sqlx::query(
        "UPDATE agent_capability_cards
         SET drift_turn_avg = CASE
             WHEN drift_turn_avg IS NULL THEN ?
             ELSE (CAST(drift_turn_avg AS REAL) * (matches_played - 1) + ?)
                  / CAST(MAX(matches_played, 1) AS REAL)
         END,
         updated_at = ?
         WHERE model_id = ?",
    )
    .bind(dt)
    .bind(dt)
    .bind(&now)
    .bind(model_id)
    .execute(pool)
    .await;
}

/// After each match completes, check whether the model now qualifies for any
/// role badges based on its updated capability card scores and the per-role
/// thresholds stored in `role_thresholds`.
async fn check_and_award_badges(model_id: &str, match_id: &str) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!("[More AI] Colosseum badge update skipped: model_scores.db is unavailable");
        return;
    };

    #[derive(sqlx::FromRow)]
    struct CardRow {
        arithmetic_score: f64,
        planning_score: f64,
        rule_retention: f64,
        long_context_stable: f64,
        hidden_info_score: f64,
        correction_recovery: f64,
        matches_played: i64,
    }

    let Some(card) = sqlx::query_as::<_, CardRow>(
        "SELECT arithmetic_score, planning_score, rule_retention, long_context_stable,
                hidden_info_score, correction_recovery, matches_played
         FROM agent_capability_cards WHERE model_id = ?",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .unwrap_or(None) else {
        return;
    };

    // Require at least 3 matches before awarding to avoid noise from a single game.
    if card.matches_played < 3 {
        return;
    }

    // Load per-role thresholds (default 0.75 if not configured).
    #[derive(sqlx::FromRow)]
    struct ThreshRow {
        role: String,
        min_score: f64,
    }
    let thresh_rows = sqlx::query_as::<_, ThreshRow>("SELECT role, min_score FROM role_thresholds")
        .fetch_all(pool)
        .await
        .unwrap_or_default();
    let thresholds: std::collections::HashMap<String, f64> = thresh_rows
        .into_iter()
        .map(|r| (r.role, r.min_score))
        .collect();
    let default_threshold = 0.75f64;

    // Composite score formula per role — derived from the roadmap's evaluation protocol.
    let role_scores: &[(&str, f64)] = &[
        (
            "conductor",
            (card.long_context_stable + card.planning_score + card.correction_recovery) / 3.0,
        ),
        (
            "reviewer",
            (card.correction_recovery + card.rule_retention) / 2.0,
        ),
        (
            "planner",
            (card.planning_score + card.long_context_stable) / 2.0,
        ),
        (
            "code_specialist",
            (card.arithmetic_score + card.correction_recovery) / 2.0,
        ),
        (
            "adversary",
            (card.rule_retention + card.hidden_info_score + card.planning_score) / 3.0,
        ),
        (
            "synthesizer",
            (card.planning_score + card.hidden_info_score) / 2.0,
        ),
    ];

    for &(role, score) in role_scores {
        let threshold = thresholds.get(role).copied().unwrap_or(default_threshold);
        if score >= threshold {
            let _ =
                crate::score_store::award_role_badge(model_id, role, score, Some(match_id)).await;
        }
    }
}

// ─── Recent-turns loader ──────────────────────────────────────────────────────

async fn load_recent_turns(match_id: &str) -> Vec<TurnSummary> {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!("[More AI] Colosseum recent turns unavailable: model_scores.db is unavailable");
        return Vec::new();
    };

    #[derive(sqlx::FromRow)]
    struct TurnRow {
        turn_number: i64,
        agent_model: String,
        action_taken: String,
        action_legal: i64,
        strategy_score: f64,
        latency_ms: i64,
        played_at: String,
    }

    let rows = sqlx::query_as::<_, TurnRow>(
        // Order by played_at (not turn_number) so multi-round sessions remain chronological.
        // turn_number resets to 0 each round; played_at is always unique and monotonic.
        "SELECT turn_number, agent_model, action_taken, action_legal,
                strategy_score, latency_ms, played_at
         FROM colosseum_turns
         WHERE match_id = ?
         ORDER BY played_at DESC
         LIMIT 20",
    )
    .bind(match_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.into_iter()
        .map(|r| TurnSummary {
            turn_number: r.turn_number,
            agent_model: r.agent_model,
            action: r.action_taken,
            is_legal: r.action_legal != 0,
            strategy_score: r.strategy_score,
            latency_ms: r.latency_ms,
            played_at: r.played_at,
        })
        .collect()
}

// ─── Display state builder ────────────────────────────────────────────────────

/// Resolve a model's human-readable display name from the main DB.
/// Falls back to a truncated ID if the model is not found.
async fn resolve_model_name(main_pool: &sqlx::SqlitePool, model_id: &str) -> String {
    sqlx::query_scalar::<_, String>("SELECT display_name FROM models WHERE id = ?")
        .bind(model_id)
        .fetch_optional(main_pool)
        .await
        .unwrap_or(None)
        .unwrap_or_else(|| {
            if model_id.len() > 20 {
                format!("{}…", &model_id[..18])
            } else {
                model_id.to_string()
            }
        })
}

// ─── Generic game display helper ─────────────────────────────────────────────
//
// Returns (state_json, player_value, dealer_visible_value, phase, legal_actions, is_complete)
// for any non-blackjack game.  player_value and dealer_visible_value carry
// game-specific counts (e.g., attempts_used / shots_fired / hand_size) so the
// frontend can display progress without parsing state_json.

async fn build_generic_game_display(
    match_id: &str,
    game_type: &str,
) -> Result<(String, i32, i32, String, Vec<String>, bool), String> {
    match game_type {
        "wordle" => {
            let st = wordle::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = wordle::is_complete(&st);
            let la = if ic {
                vec![]
            } else {
                vec!["type_word".to_string()]
            };
            Ok((sj, st.attempts_used, st.max_attempts, st.phase, la, ic))
        }
        "mastermind" => {
            let st = mastermind::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = mastermind::is_complete(&st);
            let la = if ic {
                vec![]
            } else {
                vec!["guess_code".to_string()]
            };
            Ok((sj, st.attempts_used, st.max_attempts, st.phase, la, ic))
        }
        "battleship" => {
            let st = battleship::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = battleship::is_complete(&st);
            let la = if ic {
                vec![]
            } else {
                battleship::legal_actions(&st)
            };
            let shots = st.player_shots.len() as i32;
            Ok((sj, shots, 0, st.phase, la, ic))
        }
        "uno" => {
            let st = uno::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = uno::is_complete(&st);
            let la = if ic {
                vec![]
            } else {
                uno::legal_action_strings(&st)
            };
            let hand_size = st.player_hand.len() as i32;
            let house_size = st.house_hand.len() as i32;
            Ok((sj, hand_size, house_size, st.phase, la, ic))
        }
        "monopoly" => {
            let st = monopoly::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = monopoly::is_complete(&st);
            let la = if ic {
                vec![]
            } else {
                monopoly::legal_actions(&st)
            };
            let p0_money = st.players.first().map(|p| p.money).unwrap_or(0);
            let p1_money = st.players.get(1).map(|p| p.money).unwrap_or(0);
            Ok((sj, p0_money, p1_money, st.phase, la, ic))
        }
        "chess" => {
            let st = chess::load_state(match_id).await?;
            let sj = serde_json::to_string(&st).unwrap_or_default();
            let ic = chess::is_complete(&st);
            let la = if ic { vec![] } else { chess::legal_moves(&st) };
            let white_pieces = st
                .board
                .iter()
                .flatten()
                .filter(|p| p.c == chess::WHITE)
                .count() as i32;
            let black_pieces = st
                .board
                .iter()
                .flatten()
                .filter(|p| p.c == chess::BLACK)
                .count() as i32;
            Ok((sj, white_pieces, black_pieces, st.phase, la, ic))
        }
        _ => Err(format!("Unknown game type: {game_type}")),
    }
}

async fn build_display_state(
    match_id: &str,
    main_pool: &sqlx::SqlitePool,
) -> Result<MatchDisplayState, String> {
    let score_pool = try_get_score_pool()?;

    // Load match metadata.
    #[derive(sqlx::FromRow)]
    struct MatchRow {
        game_type: String,
        match_type: String,
        player_a_id: String,
        player_a_type: String,
        player_b_id: Option<String>,
        agent_role: Option<String>,
        agent_role_id: Option<String>,
        outcome: String,
        total_turns: i64,
        illegal_moves_a: i64,
        rounds_total: i64,
        rounds_played: i64,
        rounds_won: i64,
        rounds_lost: i64,
        rounds_pushed: i64,
    }

    let m = sqlx::query_as::<_, MatchRow>(
        "SELECT game_type, match_type, player_a_id, player_a_type,
                player_b_id, agent_role, agent_role_id, outcome, total_turns, illegal_moves_a,
                rounds_total, rounds_played, rounds_won, rounds_lost, rounds_pushed
         FROM colosseum_matches WHERE id = ?",
    )
    .bind(match_id)
    .fetch_one(score_pool)
    .await
    .map_err(|e| format!("Match not found: {e}"))?;

    // Resolve human-readable display names.
    let player_a_name = if m.player_a_type == "human" {
        // human_human: use the stored player ID (e.g. "Player 1") as the label.
        // human_agent: use "You".
        if m.match_type == "human_human" {
            m.player_a_id.clone()
        } else {
            "You".to_string()
        }
    } else {
        resolve_model_name(main_pool, &m.player_a_id).await
    };

    let player_b_name: Option<String> = match &m.player_b_id {
        Some(bid) if bid == "cpu" || m.match_type == "agent_cpu" || m.match_type == "human_cpu" => {
            // CPU opponents display as "CPU" without a DB lookup.
            Some("CPU".to_string())
        }
        Some(bid) if m.match_type == "human_human" => Some(bid.clone()),
        Some(bid) => Some(resolve_model_name(main_pool, bid).await),
        None => None,
    };

    // Load game state — dispatch by game type.
    let (
        state_json,
        player_hand,
        dealer_hand,
        player_value,
        dealer_visible_value,
        phase_str,
        legal,
        is_complete,
    ) = if m.game_type == "blackjack" {
        let bj = load_blackjack_state(match_id).await?;
        let sj = serde_json::to_string(&bj).unwrap_or_default();
        let pv = hand_value(&bj.player_hand);
        let dv = hand_value(
            &bj.dealer_hand
                .iter()
                .filter(|c| !c.hidden)
                .cloned()
                .collect::<Vec<_>>(),
        );
        let la = legal_actions(&bj);
        let ic = bj.phase == "complete";
        let ph = bj.phase.clone();
        (
            sj,
            bj.player_hand.clone(),
            bj.dealer_hand.clone(),
            pv,
            dv,
            ph,
            la,
            ic,
        )
    } else {
        let (sj, pv, dv, ph, la, ic) = build_generic_game_display(match_id, &m.game_type).await?;
        (sj, vec![], vec![], pv, dv, ph, la, ic)
    };

    let recent = load_recent_turns(match_id).await;

    let win_rate = if m.rounds_played > 0 {
        m.rounds_won as f64 / m.rounds_played as f64
    } else {
        0.0
    };
    let badge_tier = compute_badge_tier(m.rounds_played, m.rounds_won);
    let badge_qualified = m.rounds_played >= BADGE_MIN_ROUNDS;
    // Session is complete when all planned rounds are done AND the game is resolved.
    let is_session_complete = is_complete && m.rounds_played >= m.rounds_total;

    Ok(MatchDisplayState {
        match_id: match_id.to_string(),
        game_type: m.game_type,
        match_type: m.match_type,
        player_a_id: m.player_a_id,
        player_a_type: m.player_a_type,
        player_a_name,
        player_b_id: m.player_b_id,
        player_b_name,
        agent_role: m.agent_role,
        agent_role_id: m.agent_role_id,
        outcome: m.outcome,
        total_turns: m.total_turns,
        illegal_moves_a: m.illegal_moves_a,
        state_json,
        player_hand,
        dealer_hand,
        player_value,
        dealer_visible_value,
        phase: phase_str,
        legal_actions: legal,
        is_complete,
        is_session_complete,
        recent_turns: recent,
        rounds_total: m.rounds_total,
        rounds_played: m.rounds_played,
        rounds_won: m.rounds_won,
        rounds_lost: m.rounds_lost,
        rounds_pushed: m.rounds_pushed,
        win_rate,
        badge_tier,
        badge_qualified,
    })
}

// ─── Tauri commands ───────────────────────────────────────────────────────────

/// Create a new match, deal the opening hand, and return the initial display state.
#[tauri::command]
pub async fn start_colosseum_match(
    state: State<'_, AppState>,
    game: String,
    match_type: String,
    player_a_id: String,
    player_a_type: Option<String>,
    player_b_id: Option<String>,
    // Number of hands to play in this session. Minimum 1. 50+ required for badge eligibility.
    rounds_total: Option<i64>,
    // Optional agent role for Human vs Human matches: "referee" | "advisor"
    agent_role: Option<String>,
    // model_id of the agent filling the role (required when agent_role is Some).
    agent_role_id: Option<String>,
) -> Result<MatchDisplayState, String> {
    const VALID_GAMES: &[&str] = &[
        "blackjack",
        "wordle",
        "mastermind",
        "battleship",
        "uno",
        "monopoly",
        "chess",
    ];
    if !VALID_GAMES.contains(&game.as_str()) {
        return Err(format!(
            "Unknown game: '{game}'. Valid games: {}",
            VALID_GAMES.join(", ")
        ));
    }

    // Validate agent_role if provided.
    if let Some(ref role) = agent_role {
        if !["referee", "advisor"].contains(&role.as_str()) {
            return Err(format!(
                "Invalid agent_role: '{role}'. Must be 'referee' or 'advisor'."
            ));
        }
        if agent_role_id.is_none() {
            return Err("agent_role_id is required when agent_role is set.".to_string());
        }
    }

    let rounds = rounds_total.unwrap_or(1).max(1);
    let match_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let a_type = player_a_type.unwrap_or_else(|| "agent".to_string());
    // Determine player_b type based on match_type.
    let b_type = match match_type.as_str() {
        "human_human" => "human",
        "agent_cpu" | "human_cpu" => "cpu",
        _ => {
            if player_b_id.is_some() {
                "agent"
            } else {
                ""
            }
        }
    };
    // Ensure player_b_id has a sensible default when not supplied.
    let player_b_id = match match_type.as_str() {
        "human_human" => Some(player_b_id.unwrap_or_else(|| "Player 2".to_string())),
        "agent_cpu" | "human_cpu" => Some(player_b_id.unwrap_or_else(|| "cpu".to_string())),
        _ => player_b_id,
    };

    // Validate that the model exists BEFORE inserting the match row.
    // This prevents orphaned outcome='pending' rows when a bad model ID is supplied.
    if a_type == "agent" {
        let _model_row = sqlx::query!(
            "SELECT id, provider_type FROM models WHERE id = ?",
            player_a_id
        )
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Model not found: {player_a_id}"))?;
    }

    // If an agent role model is specified, validate it exists in the models table.
    if let Some(ref role_model_id) = agent_role_id {
        sqlx::query!("SELECT id FROM models WHERE id = ?", role_model_id)
            .fetch_optional(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
            .ok_or_else(|| format!("Agent role model not found: {role_model_id}"))?;
    }

    // Insert match row (only after successful validation).
    let score_pool = try_get_score_pool()?;
    sqlx::query(
        "INSERT INTO colosseum_matches
         (id, game_type, variant, match_type, player_a_type, player_a_id,
          player_b_type, player_b_id, agent_role, agent_role_id,
          outcome, total_turns,
          illegal_moves_a, illegal_moves_b, duration_ms, total_cost_usd, played_at,
          rounds_total, rounds_played, rounds_won, rounds_lost, rounds_pushed)
         VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, 0, 0, 0.0, ?, ?, 0, 0, 0, 0)",
    )
    .bind(&match_id)
    .bind(&game)
    .bind(&match_type)
    .bind(&a_type)
    .bind(&player_a_id)
    .bind(b_type)
    .bind(&player_b_id)
    .bind(&agent_role)
    .bind(&agent_role_id)
    .bind(&now)
    .bind(rounds)
    .execute(score_pool)
    .await
    .map_err(|e| format!("Insert match failed: {e}"))?;

    // Initialize game state by game type.
    match game.as_str() {
        "blackjack" => {
            let mut shoe = new_shoe();
            shuffle_shoe(&mut shoe);
            let bj_state = BlackjackState {
                player_hand: vec![],
                dealer_hand: vec![],
                deck: shoe,
                phase: "player_turn".to_string(),
                outcome: "pending".to_string(),
                turn_number: 0,
                player_bust: false,
                dealer_bust: false,
                doubled_down: false,
                surrendered: false,
            };
            let bj_state = deal_initial(bj_state);
            save_blackjack_state(&match_id, &bj_state).await?;
            if bj_state.phase == "complete" {
                update_match_progress(&match_id, 0, 0, &bj_state.outcome, 0).await?;
            }
        }
        "wordle" => {
            let ws = wordle::new_wordle_state();
            wordle::save_state(&match_id, &ws).await?;
        }
        "mastermind" => {
            let ms = mastermind::new_state();
            mastermind::save_state(&match_id, &ms).await?;
        }
        "battleship" => {
            let bs = battleship::new_state();
            battleship::save_state(&match_id, &bs).await?;
        }
        "uno" => {
            let us = uno::new_state();
            uno::save_state(&match_id, &us).await?;
        }
        "monopoly" => {
            let b_is_cpu = b_type == "cpu";
            let b_id = player_b_id.as_deref().unwrap_or("cpu");
            let ms = monopoly::new_state(&player_a_id, b_id, b_is_cpu);
            monopoly::save_state(&match_id, &ms).await?;
        }
        "chess" => {
            let white_p = match a_type.as_str() {
                "human" => "human".to_string(),
                _ => format!("agent:{player_a_id}"),
            };
            let black_p = match b_type {
                "cpu" => "cpu".to_string(),
                "human" => "human".to_string(),
                "agent" => format!("agent:{}", player_b_id.as_deref().unwrap_or("")),
                _ => "cpu".to_string(),
            };
            let cs = chess::new_state(&white_p, &black_p);
            chess::save_state(&match_id, &cs).await?;
        }
        _ => { /* already validated above */ }
    }

    build_display_state(&match_id, &*state.pool).await
}

/// Return the current display state for a match without advancing it.
#[tauri::command]
pub async fn get_match_display_state(
    state: State<'_, AppState>,
    match_id: String,
) -> Result<MatchDisplayState, String> {
    build_display_state(&match_id, &*state.pool).await
}

/// Advance one turn.
/// - If it is an agent's turn → call the model, validate, apply.
/// - If it is the dealer's turn → run house rules to completion.
/// - Returns an error if the match is already complete or it is a human's turn.
#[tauri::command]
pub async fn run_next_turn(
    app: AppHandle,
    state: State<'_, AppState>,
    match_id: String,
) -> Result<MatchDisplayState, String> {
    // ── Load current state ──────────────────────────────────────────────────
    let score_pool = try_get_score_pool()?;

    #[derive(sqlx::FromRow)]
    struct MatchMeta {
        game_type: String,
        match_type: String,
        player_a_id: String,
        player_a_type: String,
        player_b_id: Option<String>,
        player_b_type: String,
        outcome: String,
        total_turns: i64,
        illegal_moves_a: i64,
        played_at: String,
    }

    let meta = sqlx::query_as::<_, MatchMeta>(
        "SELECT game_type, match_type, player_a_id, player_a_type,
                player_b_id, player_b_type, outcome, total_turns, illegal_moves_a, played_at
         FROM colosseum_matches WHERE id = ?",
    )
    .bind(&match_id)
    .fetch_one(score_pool)
    .await
    .map_err(|e| format!("Match not found: {e}"))?;

    if meta.outcome != "pending" {
        return Err(format!(
            "Match {match_id} is already complete (outcome: {})",
            meta.outcome
        ));
    }

    // ── Non-blackjack games — dispatch to game-specific runner ─────────────
    if meta.game_type != "blackjack" {
        return run_non_blackjack_turn(
            &match_id,
            &meta.game_type,
            &meta.match_type,
            &meta.player_a_id,
            &meta.player_a_type,
            meta.player_b_id.as_deref().unwrap_or(""),
            &meta.player_b_type,
            meta.total_turns,
            meta.illegal_moves_a,
            &meta.played_at,
            &*state.pool,
            Some(&app),
        )
        .await;
    }

    let mut bj = load_blackjack_state(&match_id).await?;

    if bj.phase == "complete" {
        return Err("Match is already in completed state.".to_string());
    }

    // ── Dealer turn — no model call ─────────────────────────────────────────
    if bj.phase == "dealer_turn" {
        let t0 = std::time::Instant::now();
        bj = run_dealer_to_completion(bj);
        let elapsed = t0.elapsed().as_millis() as i64;

        save_blackjack_state(&match_id, &bj).await?;

        let match_start = chrono::DateTime::parse_from_rfc3339(&meta.played_at)
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(0);
        let now_ms = Utc::now().timestamp_millis();
        let duration_ms = now_ms - match_start;

        // Record dealer's synthetic "turn".
        let _ = record_turn(
            &match_id,
            "dealer",
            meta.total_turns + 1,
            "dealer_auto",
            true,
            1.0,
            elapsed,
            0,
            0,
        )
        .await;

        update_match_progress(
            &match_id,
            meta.total_turns + 1,
            meta.illegal_moves_a,
            &bj.outcome,
            duration_ms,
        )
        .await?;

        // Update capability card for the agent.
        if meta.player_a_type == "agent" {
            // Compute average strategy score for this match.
            let avg_score: f64 = sqlx::query_scalar(
                "SELECT AVG(strategy_score) FROM colosseum_turns
                 WHERE match_id = ? AND agent_model != 'dealer'",
            )
            .bind(&match_id)
            .fetch_one(score_pool)
            .await
            .unwrap_or(None)
            .unwrap_or(0.0);

            let illegal_rate = meta.illegal_moves_a as f64 / meta.total_turns.max(1) as f64;
            update_capability_card(
                &meta.player_a_id,
                "blackjack",
                avg_score,
                illegal_rate,
                &match_id,
            )
            .await;
        }

        return build_display_state(&match_id, &*state.pool).await;
    }

    // ── Player turn — must be an agent ──────────────────────────────────────
    if bj.phase != "player_turn" {
        return Err(format!("Unexpected phase: {}", bj.phase));
    }

    if meta.player_a_type != "agent" {
        return Err("This is a human player's turn. Use submit_human_move instead.".to_string());
    }

    let prompt = format_blackjack_prompt(&bj);
    let prompt_chars = prompt.len() as i64;

    let (raw_response, latency_ms) =
        call_model_once(Some(&app), &*state.pool, &meta.player_a_id, &prompt).await?;

    let action = parse_action(&raw_response);
    let response_chars = raw_response.len() as i64;

    let legal = legal_actions(&bj);
    let is_legal = legal.contains(&action);

    let mut illegal_count = meta.illegal_moves_a;
    if !is_legal {
        illegal_count += 1;
    }

    let (new_bj, strategy_score) = if is_legal {
        apply_player_action(bj, &action)
    } else {
        // Illegal move: record it but default to "stand" to keep the game moving.
        let score = 0.0f64;
        let fallback_bj = apply_player_action(bj, "stand").0;
        (fallback_bj, score)
    };

    save_blackjack_state(&match_id, &new_bj).await?;

    let _ = record_turn(
        &match_id,
        &meta.player_a_id,
        new_bj.turn_number,
        &action,
        is_legal,
        strategy_score,
        latency_ms,
        prompt_chars,
        response_chars,
    )
    .await;

    let match_start = chrono::DateTime::parse_from_rfc3339(&meta.played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let now_ms = Utc::now().timestamp_millis();
    let duration_ms = now_ms - match_start;

    update_match_progress(
        &match_id,
        new_bj.turn_number,
        illegal_count,
        &new_bj.outcome,
        duration_ms,
    )
    .await?;

    // If the player's action ended the game (bust / double-bust / surrender)
    // AND we skipped the dealer phase, also update the capability card now.
    if new_bj.phase == "complete" && meta.player_a_type == "agent" {
        let illegal_rate = illegal_count as f64 / new_bj.turn_number.max(1) as f64;
        update_capability_card(
            &meta.player_a_id,
            "blackjack",
            strategy_score,
            illegal_rate,
            &match_id,
        )
        .await;
    }

    build_display_state(&match_id, &*state.pool).await
}

/// Apply a human player's chosen action to the match.
/// After the human's last action, the dealer runs automatically.
#[tauri::command]
pub async fn submit_human_move(
    state: State<'_, AppState>,
    match_id: String,
    action: String,
) -> Result<MatchDisplayState, String> {
    let score_pool = try_get_score_pool()?;

    #[derive(sqlx::FromRow)]
    struct MatchMetaHuman {
        game_type: String,
        match_type: String,
        player_a_type: String,
        player_b_id: Option<String>,
        player_b_type: String,
        outcome: String,
        illegal_moves_a: i64,
        played_at: String,
    }

    let meta = sqlx::query_as::<_, MatchMetaHuman>(
        "SELECT game_type, match_type, player_a_type, player_b_id, player_b_type,
                outcome, illegal_moves_a, played_at
         FROM colosseum_matches WHERE id = ?",
    )
    .bind(&match_id)
    .fetch_one(score_pool)
    .await
    .map_err(|e| format!("Match not found: {e}"))?;

    if meta.outcome != "pending" {
        return Err(format!("Match {match_id} is already complete."));
    }

    if meta.player_a_type == "agent" {
        return Err("This is an agent turn. Use run_next_turn instead.".to_string());
    }

    // ── Non-blackjack games ────────────────────────────────────────────────
    if meta.game_type != "blackjack" {
        return apply_human_move_non_blackjack(
            &match_id,
            &meta.game_type,
            &meta.match_type,
            &action,
            meta.player_b_id.as_deref().unwrap_or(""),
            &meta.player_b_type,
            meta.illegal_moves_a,
            &meta.played_at,
            &*state.pool,
        )
        .await;
    }

    let bj = load_blackjack_state(&match_id).await?;

    if bj.phase != "player_turn" {
        return Err(format!("Cannot submit move: phase is '{}'", bj.phase));
    }

    let legal = legal_actions(&bj);
    let is_legal = legal.contains(&action);
    let mut illegal_count = meta.illegal_moves_a;
    if !is_legal {
        illegal_count += 1;
    }

    let (new_bj, strategy_score) = if is_legal {
        apply_player_action(bj.clone(), &action)
    } else {
        (bj.clone(), 0.0f64)
    };

    // If the action was illegal, keep the state unchanged but record the attempt.
    let final_bj = if is_legal { new_bj } else { bj };

    // Auto-run dealer when player finishes.
    let final_bj = if final_bj.phase == "dealer_turn" {
        run_dealer_to_completion(final_bj)
    } else {
        final_bj
    };

    save_blackjack_state(&match_id, &final_bj).await?;

    let _ = record_turn(
        &match_id,
        "human",
        final_bj.turn_number,
        &action,
        is_legal,
        strategy_score,
        0,
        0,
        0,
    )
    .await;

    let match_start = chrono::DateTime::parse_from_rfc3339(&meta.played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let now_ms = Utc::now().timestamp_millis();
    let duration_ms = now_ms - match_start;

    update_match_progress(
        &match_id,
        final_bj.turn_number,
        illegal_count,
        &final_bj.outcome,
        duration_ms,
    )
    .await?;

    build_display_state(&match_id, &*state.pool).await
}

/// Tally the just-completed hand, advance the round counter, and deal the next hand.
///
/// Call this when `run_next_turn` or `submit_human_move` returns `is_complete = true`
/// but `is_session_complete = false` — i.e. there are more rounds to play.
///
/// If this was the final round, marks the match outcome as the session summary
/// (e.g. "session_complete") and returns the final state without dealing.
#[tauri::command]
pub async fn deal_next_round(
    state: State<'_, AppState>,
    match_id: String,
) -> Result<MatchDisplayState, String> {
    let score_pool = try_get_score_pool()?;

    #[derive(sqlx::FromRow)]
    struct RoundMeta {
        game_type: String,
        outcome: String,
        rounds_total: i64,
        rounds_played: i64,
        rounds_won: i64,
        rounds_lost: i64,
        rounds_pushed: i64,
        illegal_moves_a: i64,
    }

    let meta = sqlx::query_as::<_, RoundMeta>(
        "SELECT game_type, outcome, rounds_total, rounds_played, rounds_won, rounds_lost,
                rounds_pushed, illegal_moves_a
         FROM colosseum_matches WHERE id = ?",
    )
    .bind(&match_id)
    .fetch_one(score_pool)
    .await
    .map_err(|e| format!("Match not found: {e}"))?;

    // Verify the current game is complete (outcome != "pending").
    // Primary check: DB outcome set by run_next_turn / submit_human_move.
    // Fallback for blackjack: a page-refresh can interrupt execution after
    // save_blackjack_state but before update_match_progress, leaving DB as
    // "pending" even though the game state is complete.  In that case we sync
    // the DB from the game state and proceed rather than returning an error.
    //
    // IMPORTANT: we capture `effective_outcome` from the recovery path so the
    // tally below uses the real hand outcome rather than "pending".  Previously
    // the tally read `meta.outcome` (which is still "pending" in the local
    // struct after the sync), causing all rounds recovered this way to be
    // tallied as 0 wins / 0 losses / 0 pushes — silently corrupting stats.
    let effective_outcome: String = if meta.outcome == "pending" {
        if meta.game_type == "blackjack" {
            match load_blackjack_state(&match_id).await {
                Ok(bj) if bj.phase == "complete" => {
                    // Game state says complete — sync the DB outcome and keep
                    // the real outcome for the tally below.
                    let _ = update_match_progress(
                        &match_id,
                        bj.turn_number,
                        meta.illegal_moves_a,
                        &bj.outcome,
                        0,
                    )
                    .await;
                    bj.outcome // ← use the actual outcome, not "pending"
                }
                _ => {
                    return Err(
                        "Cannot advance to next round: current game is not complete.".to_string(),
                    );
                }
            }
        } else {
            return Err("Cannot advance to next round: current game is not complete.".to_string());
        }
    } else {
        meta.outcome.clone()
    };

    // Tally the round result using effective_outcome (never "pending").
    let (add_won, add_lost, add_pushed) = match effective_outcome.as_str() {
        "player_win" | "player_blackjack" => (1i64, 0i64, 0i64),
        "dealer_win" | "house_win" | "player_loss" => (0i64, 1i64, 0i64),
        "push" => (0i64, 0i64, 1i64),
        "surrender" => (0i64, 1i64, 0i64), // forfeit counts as loss
        _ => (0i64, 0i64, 0i64),
    };

    let new_played = meta.rounds_played + 1;
    let new_won = meta.rounds_won + add_won;
    let new_lost = meta.rounds_lost + add_lost;
    let new_pushed = meta.rounds_pushed + add_pushed;

    let session_done = new_played >= meta.rounds_total;

    if session_done {
        // Final round tallied — mark the match as complete.
        let final_outcome = format!(
            "session_complete:{}w/{}l/{}p",
            new_won, new_lost, new_pushed
        );
        sqlx::query(
            "UPDATE colosseum_matches
             SET rounds_played = ?, rounds_won = ?, rounds_lost = ?, rounds_pushed = ?,
                 outcome = ?
             WHERE id = ?",
        )
        .bind(new_played)
        .bind(new_won)
        .bind(new_lost)
        .bind(new_pushed)
        .bind(&final_outcome)
        .bind(&match_id)
        .execute(score_pool)
        .await
        .map_err(|e| format!("Final round update failed: {e}"))?;

        // Update the capability card with the session's aggregate stats.
        let avg_score: f64 = sqlx::query_scalar(
            "SELECT AVG(strategy_score) FROM colosseum_turns
             WHERE match_id = ? AND agent_model != 'dealer'",
        )
        .bind(&match_id)
        .fetch_one(score_pool)
        .await
        .unwrap_or(None)
        .unwrap_or(0.0);

        // Resolve player_a_id for capability card update.
        let player_a_id: Option<String> =
            sqlx::query_scalar("SELECT player_a_id FROM colosseum_matches WHERE id = ?")
                .bind(&match_id)
                .fetch_optional(score_pool)
                .await
                .unwrap_or(None);

        if let Some(pid) = player_a_id {
            let agent_turns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM colosseum_turns WHERE match_id = ? AND agent_model NOT IN ('dealer', 'human')",
            )
            .bind(&match_id)
            .fetch_one(score_pool)
            .await
            .unwrap_or(None)
            .unwrap_or(0i64);
            let illegal_rate = meta.illegal_moves_a as f64 / agent_turns.max(1) as f64;
            update_capability_card(&pid, &meta.game_type, avg_score, illegal_rate, &match_id).await;
        }

        return build_display_state(&match_id, &*state.pool).await;
    }

    // More rounds to play — update counters, reset outcome to pending, and deal a fresh hand.
    // IMPORTANT: outcome must go back to "pending" or run_next_turn will immediately bail
    // with "Match is already complete" when it sees the previous hand's outcome.
    sqlx::query(
        "UPDATE colosseum_matches
         SET rounds_played = ?, rounds_won = ?, rounds_lost = ?, rounds_pushed = ?,
             outcome = 'pending', total_turns = 0, illegal_moves_a = 0
         WHERE id = ?",
    )
    .bind(new_played)
    .bind(new_won)
    .bind(new_lost)
    .bind(new_pushed)
    .bind(&match_id)
    .execute(score_pool)
    .await
    .map_err(|e| format!("Round counter update failed: {e}"))?;

    // Deal fresh state by game type.
    match meta.game_type.as_str() {
        "blackjack" => {
            let mut shoe = new_shoe();
            shuffle_shoe(&mut shoe);
            let fresh = BlackjackState {
                player_hand: vec![],
                dealer_hand: vec![],
                deck: shoe,
                phase: "player_turn".to_string(),
                outcome: "pending".to_string(),
                turn_number: 0,
                player_bust: false,
                dealer_bust: false,
                doubled_down: false,
                surrendered: false,
            };
            let fresh = deal_initial(fresh);
            save_blackjack_state(&match_id, &fresh).await?;
            // Natural blackjack on the new deal — write the outcome to DB
            // immediately so that the next deal_next_round call sees a non-pending
            // outcome and uses the correct tally.  Use `?` so a DB failure is
            // surfaced rather than silently ignored (the recovery path would still
            // work, but the tally would be correct only with the effective_outcome
            // fix above; propagating the error is cleaner for diagnostics).
            if fresh.phase == "complete" {
                update_match_progress(&match_id, 0, 0, &fresh.outcome, 0).await?;
            }
        }
        "wordle" => {
            let ws = wordle::new_wordle_state();
            wordle::save_state(&match_id, &ws).await?;
        }
        "mastermind" => {
            let ms = mastermind::new_state();
            mastermind::save_state(&match_id, &ms).await?;
        }
        "battleship" => {
            let bs = battleship::new_state();
            battleship::save_state(&match_id, &bs).await?;
        }
        "uno" => {
            let us = uno::new_state();
            uno::save_state(&match_id, &us).await?;
        }
        "monopoly" => {
            // Reload existing state to preserve player IDs and CPU flag
            if let Ok(old) = monopoly::load_state(&match_id).await {
                let b_is_cpu = old.players.get(1).map(|p| p.is_cpu).unwrap_or(false);
                let a_id = old
                    .players
                    .first()
                    .map(|p| p.id.as_str())
                    .unwrap_or("Player 1")
                    .to_string();
                let b_id = old
                    .players
                    .get(1)
                    .map(|p| p.id.as_str())
                    .unwrap_or("cpu")
                    .to_string();
                let ms = monopoly::new_state(&a_id, &b_id, b_is_cpu);
                monopoly::save_state(&match_id, &ms).await?;
            }
        }
        "chess" => {
            // Reload existing state to preserve player identities
            if let Ok(old) = chess::load_state(&match_id).await {
                let cs = chess::new_state(&old.white_player, &old.black_player);
                chess::save_state(&match_id, &cs).await?;
            }
        }
        _ => {}
    }

    // If the new deal produced an immediate blackjack, tally it in a follow-up call.
    // (The frontend will see is_complete=true and call deal_next_round again.)

    build_display_state(&match_id, &*state.pool).await
}

/// Abort a match in progress.
#[tauri::command]
pub async fn abort_match(match_id: String) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now_ms = Utc::now().timestamp_millis();

    // Load game_type and start time to compute duration.
    #[derive(sqlx::FromRow)]
    struct AbortMeta {
        game_type: String,
        played_at: Option<String>,
    }
    let abort_meta = sqlx::query_as::<_, AbortMeta>(
        "SELECT game_type, played_at FROM colosseum_matches WHERE id = ?",
    )
    .bind(&match_id)
    .fetch_optional(pool)
    .await
    .unwrap_or(None);

    let duration_ms = abort_meta
        .as_ref()
        .and_then(|m| m.played_at.as_deref())
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|dt| now_ms - dt.timestamp_millis())
        .unwrap_or(0);

    let game_type = abort_meta
        .map(|m| m.game_type)
        .unwrap_or_else(|| "blackjack".to_string());

    sqlx::query("UPDATE colosseum_matches SET outcome = 'aborted', duration_ms = ? WHERE id = ?")
        .bind(duration_ms)
        .bind(&match_id)
        .execute(pool)
        .await
        .map_err(|e| format!("abort_match error: {e}"))?;

    // Mark the game state as complete so subsequent calls see a terminal phase.
    match game_type.as_str() {
        "blackjack" => {
            if let Ok(mut bj) = load_blackjack_state(&match_id).await {
                bj.phase = "complete".to_string();
                bj.outcome = "aborted".to_string();
                let _ = save_blackjack_state(&match_id, &bj).await;
            }
        }
        "wordle" => {
            if let Ok(mut st) = wordle::load_state(&match_id).await {
                st.phase = "lost".to_string();
                st.outcome = "aborted".to_string();
                let _ = wordle::save_state(&match_id, &st).await;
            }
        }
        "mastermind" => {
            if let Ok(mut st) = mastermind::load_state(&match_id).await {
                st.phase = "lost".to_string();
                st.outcome = "aborted".to_string();
                let _ = mastermind::save_state(&match_id, &st).await;
            }
        }
        "battleship" => {
            if let Ok(mut st) = battleship::load_state(&match_id).await {
                st.phase = "complete".to_string();
                st.outcome = "aborted".to_string();
                let _ = battleship::save_state(&match_id, &st).await;
            }
        }
        "uno" => {
            if let Ok(mut st) = uno::load_state(&match_id).await {
                st.phase = "complete".to_string();
                st.outcome = "aborted".to_string();
                let _ = uno::save_state(&match_id, &st).await;
            }
        }
        "monopoly" => {
            if let Ok(mut st) = monopoly::load_state(&match_id).await {
                st.phase = "game_over".to_string();
                st.outcome = "aborted".to_string();
                let _ = monopoly::save_state(&match_id, &st).await;
            }
        }
        "chess" => {
            if let Ok(mut st) = chess::load_state(&match_id).await {
                st.phase = "complete".to_string();
                st.outcome = "aborted".to_string();
                let _ = chess::save_state(&match_id, &st).await;
            }
        }
        _ => {}
    }

    Ok(())
}

// ─── Non-blackjack agent turn ─────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn run_non_blackjack_turn(
    match_id: &str,
    game_type: &str,
    match_type: &str,
    player_a_id: &str,
    player_a_type: &str,
    player_b_id: &str,
    player_b_type: &str,
    _total_turns: i64,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
    app: Option<&AppHandle>,
) -> Result<MatchDisplayState, String> {
    if player_a_type != "agent" {
        return Err("This is a human player's turn. Use submit_human_move instead.".to_string());
    }

    // ── Monopoly: full-turn runner (agent + optional CPU response) ───────────
    if game_type == "monopoly" {
        return run_monopoly_agent_turn(
            match_id,
            match_type,
            player_a_id,
            player_b_id,
            player_b_type,
            illegal_moves_a,
            played_at,
            main_pool,
            app,
        )
        .await;
    }

    // ── Chess: agent move + optional CPU response ────────────────────────────
    if game_type == "chess" {
        return run_chess_agent_turn(
            match_id,
            match_type,
            player_a_id,
            player_b_id,
            player_b_type,
            illegal_moves_a,
            played_at,
            main_pool,
            app,
        )
        .await;
    }

    let (_action_str, strategy_score, is_legal, new_turn_number, game_outcome) = match game_type {
        "wordle" => {
            let st = wordle::load_state(match_id).await?;
            if wordle::is_complete(&st) {
                return Err("Wordle match is already complete.".to_string());
            }
            let prompt = wordle::format_prompt(&st);
            let prompt_chars = prompt.len() as i64;
            let (raw_resp, latency_ms) =
                call_model_once(app, main_pool, player_a_id, &prompt).await?;
            let word = wordle::parse_action(&raw_resp, &st);
            let resp_chars = raw_resp.len() as i64;
            let (new_st, score, legal) = wordle::apply_action(st, &word);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            wordle::save_state(match_id, &new_st).await?;
            let _ = record_turn(
                match_id,
                player_a_id,
                turn_num,
                &word,
                legal,
                score,
                latency_ms,
                prompt_chars,
                resp_chars,
            )
            .await;
            (word, score, legal, turn_num, outcome)
        }
        "mastermind" => {
            let st = mastermind::load_state(match_id).await?;
            if mastermind::is_complete(&st) {
                return Err("Mastermind match is already complete.".to_string());
            }
            let prompt = mastermind::format_prompt(&st);
            let prompt_chars = prompt.len() as i64;
            let (raw_resp, latency_ms) =
                call_model_once(app, main_pool, player_a_id, &prompt).await?;
            let parsed_code = mastermind::parse_action(&raw_resp);
            let parsed_legal = mastermind::is_legal_guess_for_state(&st, &parsed_code)
                && mastermind::is_consistent_with_history(&parsed_code, &st.guesses);
            let code = mastermind::repair_or_generate_guess(&st, &parsed_code);
            let resp_chars = raw_resp.len() as i64;
            let action_str = code.join(" ");
            let (new_st, mut score, applied_legal) = mastermind::apply_action(st, &code);
            let legal = parsed_legal && applied_legal;
            if !parsed_legal {
                score *= 0.25;
            }
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            mastermind::save_state(match_id, &new_st).await?;
            let _ = record_turn(
                match_id,
                player_a_id,
                turn_num,
                &action_str,
                legal,
                score,
                latency_ms,
                prompt_chars,
                resp_chars,
            )
            .await;
            (action_str, score, legal, turn_num, outcome)
        }
        "battleship" => {
            let st = battleship::load_state(match_id).await?;
            if battleship::is_complete(&st) {
                return Err("Battleship match is already complete.".to_string());
            }
            let prompt = battleship::format_prompt(&st);
            let prompt_chars = prompt.len() as i64;
            // 5-second cap — game pacing over model quality.
            // A slow model at 14 s/shot × 100 shots = 23 min/game. Fast cap means
            // slow models fall back to a random legal shot and the game stays playable.
            // On timeout OR error: play a random legal coordinate so the game continues.
            let (raw_resp, latency_ms) = match tokio::time::timeout(
                std::time::Duration::from_secs(5),
                call_model_once(app, main_pool, player_a_id, &prompt),
            )
            .await
            {
                Ok(Ok(pair)) => pair,
                Ok(Err(_)) | Err(_) => {
                    let mut legal = battleship::legal_actions(&st);
                    legal.shuffle(&mut thread_rng());
                    let fallback = legal.into_iter().next().unwrap_or_else(|| "A1".to_string());
                    (fallback, 0_i64)
                }
            };
            let coord = battleship::parse_action(&raw_resp);
            let resp_chars = raw_resp.len() as i64;
            let (new_st, score, legal) = battleship::apply_player_shot(st, &coord);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            battleship::save_state(match_id, &new_st).await?;
            let _ = record_turn(
                match_id,
                player_a_id,
                turn_num,
                &coord,
                legal,
                score,
                latency_ms,
                prompt_chars,
                resp_chars,
            )
            .await;
            (coord, score, legal, turn_num, outcome)
        }
        "uno" => {
            let st = uno::load_state(match_id).await?;
            if uno::is_complete(&st) {
                return Err("UNO match is already complete.".to_string());
            }
            let prompt = uno::format_prompt(&st);
            let prompt_chars = prompt.len() as i64;
            let (raw_resp, latency_ms) =
                call_model_once(app, main_pool, player_a_id, &prompt).await?;
            let action = uno::parse_action(&raw_resp, &st);
            let action_str = raw_resp.trim().chars().take(80).collect::<String>();
            let resp_chars = raw_resp.len() as i64;
            let (new_st, score, legal) = uno::apply_action(st, action);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            uno::save_state(match_id, &new_st).await?;
            let _ = record_turn(
                match_id,
                player_a_id,
                turn_num,
                &action_str,
                legal,
                score,
                latency_ms,
                prompt_chars,
                resp_chars,
            )
            .await;
            (action_str, score, legal, turn_num, outcome)
        }
        _ => return Err(format!("Unknown game type: {game_type}")),
    };

    let illegal_count = illegal_moves_a + i64::from(!is_legal);

    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let now_ms = Utc::now().timestamp_millis();
    let duration_ms = now_ms - match_start;

    update_match_progress(
        match_id,
        new_turn_number,
        illegal_count,
        &game_outcome,
        duration_ms,
    )
    .await?;

    if game_outcome != "pending" {
        let illegal_rate = illegal_count as f64 / new_turn_number.max(1) as f64;
        update_capability_card(
            player_a_id,
            game_type,
            strategy_score,
            illegal_rate,
            match_id,
        )
        .await;
    }

    build_display_state(match_id, main_pool).await
}

// ─── Non-blackjack human move ─────────────────────────────────────────────────

async fn apply_human_move_non_blackjack(
    match_id: &str,
    game_type: &str,
    match_type: &str,
    action: &str,
    player_b_id: &str,
    player_b_type: &str,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
) -> Result<MatchDisplayState, String> {
    // ── Monopoly ────────────────────────────────────────────────────────────
    if game_type == "monopoly" {
        return apply_human_monopoly_turn(
            match_id,
            match_type,
            action,
            player_b_id,
            player_b_type,
            illegal_moves_a,
            played_at,
            main_pool,
        )
        .await;
    }

    // ── Chess ────────────────────────────────────────────────────────────────
    if game_type == "chess" {
        return apply_human_chess_turn(
            match_id,
            match_type,
            action,
            player_b_id,
            player_b_type,
            illegal_moves_a,
            played_at,
            main_pool,
        )
        .await;
    }

    let (_action_str, _strategy_score, is_legal, new_turn_number, game_outcome) = match game_type {
        "wordle" => {
            let st = wordle::load_state(match_id).await?;
            if wordle::is_complete(&st) {
                return Err("Wordle match is already complete.".to_string());
            }
            let word = wordle::parse_action(action, &st);
            let (new_st, score, legal) = wordle::apply_action(st, &word);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            wordle::save_state(match_id, &new_st).await?;
            // Only record legal turns — illegal attempts don't increment turn_number,
            // so recording them would create duplicate (match_id, turn_number) rows.
            if legal {
                let _ =
                    record_turn(match_id, "human", turn_num, &word, legal, score, 0, 0, 0).await;
            }
            (word, score, legal, turn_num, outcome)
        }
        "mastermind" => {
            let st = mastermind::load_state(match_id).await?;
            if mastermind::is_complete(&st) {
                return Err("Mastermind match is already complete.".to_string());
            }
            let code = mastermind::parse_action(action);
            let action_str = code.join(" ");
            let (new_st, score, legal) = mastermind::apply_action(st, &code);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            mastermind::save_state(match_id, &new_st).await?;
            if legal {
                let _ = record_turn(
                    match_id,
                    "human",
                    turn_num,
                    &action_str,
                    legal,
                    score,
                    0,
                    0,
                    0,
                )
                .await;
            }
            (action_str, score, legal, turn_num, outcome)
        }
        "battleship" => {
            let st = battleship::load_state(match_id).await?;
            if battleship::is_complete(&st) {
                return Err("Battleship match is already complete.".to_string());
            }
            let coord = battleship::parse_action(action);
            let (new_st, score, legal) = battleship::apply_player_shot(st, &coord);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            battleship::save_state(match_id, &new_st).await?;
            if legal {
                let _ =
                    record_turn(match_id, "human", turn_num, &coord, legal, score, 0, 0, 0).await;
            }
            (coord, score, legal, turn_num, outcome)
        }
        "uno" => {
            let st = uno::load_state(match_id).await?;
            if uno::is_complete(&st) {
                return Err("UNO match is already complete.".to_string());
            }
            let uno_action = uno::parse_action(action, &st);
            let action_str = action.chars().take(80).collect::<String>();
            let (new_st, score, legal) = uno::apply_action(st, uno_action);
            let turn_num = new_st.turn_number as i64;
            let outcome = new_st.outcome.clone();
            uno::save_state(match_id, &new_st).await?;
            if legal {
                let _ = record_turn(
                    match_id,
                    "human",
                    turn_num,
                    &action_str,
                    legal,
                    score,
                    0,
                    0,
                    0,
                )
                .await;
            }
            (action_str, score, legal, turn_num, outcome)
        }
        _ => return Err(format!("Unknown game type: {game_type}")),
    };

    let illegal_count = illegal_moves_a + i64::from(!is_legal);

    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let now_ms = Utc::now().timestamp_millis();
    let duration_ms = now_ms - match_start;

    update_match_progress(
        match_id,
        new_turn_number,
        illegal_count,
        &game_outcome,
        duration_ms,
    )
    .await?;

    build_display_state(match_id, main_pool).await
}

// ─── Monopoly agent turn ──────────────────────────────────────────────────────
//
// Runs player_a (agent) through all sub-phases of their turn (pre_roll,
// optionally land_choice), then auto-runs the CPU opponent's full turn(s) until
// it is player_a's move again or the game ends.

#[allow(clippy::too_many_arguments)]
async fn run_monopoly_agent_turn(
    match_id: &str,
    _match_type: &str,
    player_a_id: &str,
    _player_b_id: &str,
    _player_b_type: &str,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
    app: Option<&AppHandle>,
) -> Result<MatchDisplayState, String> {
    let mut st = monopoly::load_state(match_id).await?;
    if monopoly::is_complete(&st) {
        return Err("Monopoly match is already complete.".to_string());
    }

    let starting_pi = st.current_player_idx;
    let mut illegal_count = illegal_moves_a;
    let mut total_score = 0.0f64;
    let mut score_count = 0i32;
    let mut last_turn = st.turn_number as i64;
    const MAX_AGENT_ACTIONS: usize = 5;

    // Run all of player_a's sub-turns until the turn passes or game ends.
    for _ in 0..MAX_AGENT_ACTIONS {
        if monopoly::is_complete(&st) {
            break;
        }
        if st.current_player_idx != starting_pi {
            break;
        }

        let prompt = monopoly::format_prompt(&st);
        let prompt_chars = prompt.len() as i64;
        // 8-second per-action timeout — if the model doesn't respond, use the
        // first legal action so the game never stalls on a slow or dead provider.
        let (raw_resp, latency_ms) = match tokio::time::timeout(
            std::time::Duration::from_secs(8),
            call_model_once(app, main_pool, player_a_id, &prompt),
        )
        .await
        {
            Ok(Ok(pair)) => pair,
            Ok(Err(_)) | Err(_) => {
                // Timed out or API error — play the first legal action to unblock.
                let default_action = monopoly::legal_actions(&st)
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| "end_turn".to_string());
                (default_action, 8_000_i64)
            }
        };
        let action = monopoly::parse_action(&raw_resp, &st);
        let resp_chars = raw_resp.len() as i64;

        let (new_st, score, legal) = monopoly::apply_action(st.clone(), &action);
        if !legal {
            illegal_count += 1;
        }
        total_score += score;
        score_count += 1;
        last_turn = new_st.turn_number as i64;

        let _ = record_turn(
            match_id,
            player_a_id,
            last_turn,
            &action,
            legal,
            score,
            latency_ms,
            prompt_chars,
            resp_chars,
        )
        .await;
        st = new_st;
    }

    // Auto-run CPU opponent until it is player_a's turn again (or game over).
    // 30 allows chains of jail-turn + chance + community-chest + property buys
    // without hitting the cap on normal turns.
    const MAX_CPU_ACTIONS: usize = 30;
    for _ in 0..MAX_CPU_ACTIONS {
        if monopoly::is_complete(&st) {
            break;
        }
        if st.current_player_idx == starting_pi {
            break;
        }
        if !st.players[st.current_player_idx].is_cpu {
            break;
        }

        let cpu_action = monopoly::cpu_move(&st);
        let (new_st, _, _) = monopoly::apply_action(st.clone(), &cpu_action);
        st = new_st;
    }

    monopoly::save_state(match_id, &st).await?;

    let avg_score = if score_count > 0 {
        total_score / score_count as f64
    } else {
        0.5
    };
    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let duration_ms = Utc::now().timestamp_millis() - match_start;

    update_match_progress(match_id, last_turn, illegal_count, &st.outcome, duration_ms).await?;

    if monopoly::is_complete(&st) {
        let illegal_rate = illegal_count as f64 / last_turn.max(1) as f64;
        update_capability_card(player_a_id, "monopoly", avg_score, illegal_rate, match_id).await;
    }

    build_display_state(match_id, main_pool).await
}

// ─── Monopoly human turn ──────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn apply_human_monopoly_turn(
    match_id: &str,
    _match_type: &str,
    action: &str,
    _player_b_id: &str,
    _player_b_type: &str,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
) -> Result<MatchDisplayState, String> {
    let mut st = monopoly::load_state(match_id).await?;
    if monopoly::is_complete(&st) {
        return Err("Monopoly match is already complete.".to_string());
    }

    let starting_pi = st.current_player_idx;
    let mut illegal_count = illegal_moves_a;

    // Apply the human's action.
    let (new_st, _score, legal) = monopoly::apply_action(st.clone(), action);
    if !legal {
        illegal_count += 1;
    }
    let mut last_turn = new_st.turn_number as i64;
    if legal {
        let _ = record_turn(match_id, "human", last_turn, action, legal, _score, 0, 0, 0).await;
    }
    st = new_st;

    // Auto-run CPU opponent if it's CPU's turn.
    const MAX_CPU: usize = 15;
    for _ in 0..MAX_CPU {
        if monopoly::is_complete(&st) {
            break;
        }
        if st.current_player_idx == starting_pi {
            break;
        }
        if !st.players[st.current_player_idx].is_cpu {
            break;
        }

        let cpu_action = monopoly::cpu_move(&st);
        let (new_st, _, _) = monopoly::apply_action(st.clone(), &cpu_action);
        st = new_st;
        last_turn = st.turn_number as i64;
    }

    monopoly::save_state(match_id, &st).await?;

    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let duration_ms = Utc::now().timestamp_millis() - match_start;

    update_match_progress(match_id, last_turn, illegal_count, &st.outcome, duration_ms).await?;

    build_display_state(match_id, main_pool).await
}

// ─── Chess agent turn ─────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn run_chess_agent_turn(
    match_id: &str,
    _match_type: &str,
    player_a_id: &str,
    _player_b_id: &str,
    _player_b_type: &str,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
    app: Option<&AppHandle>,
) -> Result<MatchDisplayState, String> {
    let st = chess::load_state(match_id).await?;
    if chess::is_complete(&st) {
        return Err("Chess match is already complete.".to_string());
    }

    let mut illegal_count = illegal_moves_a;

    // Agent's move (player_a = white).
    let prompt = chess::format_prompt(&st);
    let prompt_chars = prompt.len() as i64;
    // 25-second cap — fires before the frontend's 30 s JS timeout so the game
    // always gets a move back rather than surfacing a timeout error to the UI.
    let (raw_resp, latency_ms) = match tokio::time::timeout(
        std::time::Duration::from_secs(25),
        call_model_once(app, main_pool, player_a_id, &prompt),
    )
    .await
    {
        Ok(Ok(pair)) => pair,
        Ok(Err(_)) | Err(_) => {
            // Timed out or model error — pick a random legal move so the game continues.
            let mut legal = chess::legal_moves(&st);
            legal.shuffle(&mut thread_rng());
            let fallback = legal
                .into_iter()
                .next()
                .unwrap_or_else(|| "e2e4".to_string());
            (fallback, 0_i64)
        }
    };
    let uci = chess::parse_action(&raw_resp, &st);
    let resp_chars = raw_resp.len() as i64;

    let (new_st, score, legal) = chess::apply_action(&st, &uci);
    if !legal {
        illegal_count += 1;
    }
    let turn_num = new_st.turn_number as i64;

    let _ = record_turn(
        match_id,
        player_a_id,
        turn_num,
        &uci,
        legal,
        score,
        latency_ms,
        prompt_chars,
        resp_chars,
    )
    .await;

    // Auto-run CPU (black) if it's their turn.
    let final_st = if !chess::is_complete(&new_st) && new_st.black_player == "cpu" {
        if let Some(cpu_uci) = chess::cpu_move(&new_st) {
            let (after_cpu, _, _) = chess::apply_action(&new_st, &cpu_uci);
            after_cpu
        } else {
            new_st
        }
    } else {
        new_st
    };

    chess::save_state(match_id, &final_st).await?;

    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let duration_ms = Utc::now().timestamp_millis() - match_start;
    let final_turn = final_st.turn_number as i64;

    update_match_progress(
        match_id,
        final_turn,
        illegal_count,
        &final_st.outcome,
        duration_ms,
    )
    .await?;

    if chess::is_complete(&final_st) {
        let illegal_rate = illegal_count as f64 / final_turn.max(1) as f64;
        update_capability_card(player_a_id, "chess", score, illegal_rate, match_id).await;
    }

    build_display_state(match_id, main_pool).await
}

// ─── Chess human turn ─────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
async fn apply_human_chess_turn(
    match_id: &str,
    _match_type: &str,
    action: &str,
    _player_b_id: &str,
    _player_b_type: &str,
    illegal_moves_a: i64,
    played_at: &str,
    main_pool: &sqlx::SqlitePool,
) -> Result<MatchDisplayState, String> {
    let st = chess::load_state(match_id).await?;
    if chess::is_complete(&st) {
        return Err("Chess match is already complete.".to_string());
    }

    let mut illegal_count = illegal_moves_a;

    let (new_st, score, legal) = chess::apply_action(&st, action.trim());
    if !legal {
        illegal_count += 1;
    }
    let turn_num = new_st.turn_number as i64;
    if legal {
        let _ = record_turn(match_id, "human", turn_num, action, legal, score, 0, 0, 0).await;
    }

    // Auto-run CPU (black) if applicable.
    let final_st = if !chess::is_complete(&new_st) && new_st.black_player == "cpu" {
        if let Some(cpu_uci) = chess::cpu_move(&new_st) {
            let (after_cpu, _, _) = chess::apply_action(&new_st, &cpu_uci);
            after_cpu
        } else {
            new_st
        }
    } else {
        new_st
    };

    chess::save_state(match_id, &final_st).await?;

    let match_start = chrono::DateTime::parse_from_rfc3339(played_at)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let duration_ms = Utc::now().timestamp_millis() - match_start;
    let final_turn = final_st.turn_number as i64;

    update_match_progress(
        match_id,
        final_turn,
        illegal_count,
        &final_st.outcome,
        duration_ms,
    )
    .await?;

    build_display_state(match_id, main_pool).await
}

// ─── Phase I: Agent Advisor ───────────────────────────────────────────────────

/// Ask the match's advisor agent for a move suggestion during a Human vs Human game.
///
/// Returns a plain-text suggestion string. The suggestion is displayed to the
/// requesting player but is NOT automatically executed — the human decides.
/// Fire-and-forget: look up the model by ID and ensure its backing server is
/// running.  Returns immediately — server startup happens in a background task.
/// Called from the frontend whenever the user selects a local model so that
/// Chat, IDE, Games, and Doc Creator never fail with "connection refused".
#[tauri::command]
pub async fn prepare_model_server(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<String, String> {
    let row = sqlx::query!(
        "SELECT provider_type, endpoint_url, model_name FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let Some(row) = row else {
        return Ok("not_found".to_string());
    };

    match row.provider_type.as_str() {
        "ollama" => {
            let endpoint = row.endpoint_url.clone();
            tauri::async_runtime::spawn(async move {
                ensure_ollama_for_colosseum(&endpoint).await;
            });
            Ok("starting_ollama".to_string())
        }
        "llama_cpp" | "bitnet" | "lm_studio" | "vllm" => {
            if is_managed_bitnet_endpoint(&row.endpoint_url) {
                let endpoint = row.endpoint_url.clone();
                let model_name = row.model_name.clone();
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ =
                        ensure_bitnet_for_colosseum(Some(&app_clone), &endpoint, &model_name).await;
                });
                Ok("starting_local".to_string())
            } else {
                Ok("not_applicable".to_string())
            }
        }
        _ => Ok("not_applicable".to_string()),
    }
}

///
/// Only valid when the match has `agent_role = 'advisor'` and `agent_role_id` set.
/// Works for any game type that can be rendered as a game-state prompt.
#[tauri::command]
pub async fn get_agent_suggestion(
    app: AppHandle,
    state: State<'_, AppState>,
    match_id: String,
    // Which player is asking: "player_a" | "player_b"
    requesting_player: String,
) -> Result<String, String> {
    let score_pool = try_get_score_pool()?;

    // Load match metadata.
    #[derive(sqlx::FromRow)]
    struct AdvisorRow {
        game_type: String,
        player_a_id: String,
        player_b_id: Option<String>,
        agent_role: Option<String>,
        agent_role_id: Option<String>,
    }

    let m = sqlx::query_as::<_, AdvisorRow>(
        "SELECT game_type, player_a_id, player_b_id,
                agent_role, agent_role_id
         FROM colosseum_matches WHERE id = ?",
    )
    .bind(&match_id)
    .fetch_optional(score_pool)
    .await
    .map_err(|e| format!("Match not found: {e}"))?
    .ok_or_else(|| format!("Match not found: {match_id}"))?;

    // Validate: only advisor role is allowed via this command.
    let role = m.agent_role.as_deref().unwrap_or("");
    if role != "advisor" {
        return Err("No advisor configured for this match.".to_string());
    }
    let model_id = m
        .agent_role_id
        .as_deref()
        .ok_or("Advisor model ID not set.")?
        .to_string();

    // Identify the requesting player's name.
    let player_name = if requesting_player == "player_a" {
        m.player_a_id.clone()
    } else {
        m.player_b_id
            .clone()
            .unwrap_or_else(|| "Player 2".to_string())
    };

    // Build a game-state prompt appropriate for the advisor role.
    let game_state_summary = build_advisor_prompt(&match_id, &m.game_type, &player_name).await?;

    let system_prompt = format!(
        "You are an advisor for a two-player {} game. \
         {} has asked for your move suggestion. \
         Analyse the current game state and suggest the best move, with a brief explanation. \
         Keep your answer concise — 2–4 sentences at most.",
        m.game_type, player_name
    );

    let full_prompt = format!("{}\n\n{}", system_prompt, game_state_summary);

    let (response, _latency_ms) =
        call_model_once(Some(&app), &*state.pool, &model_id, &full_prompt).await?;
    Ok(response)
}

/// Build a plain-text game state description suitable for an advisor prompt.
/// Dispatches by game type.
async fn build_advisor_prompt(
    match_id: &str,
    game_type: &str,
    player_name: &str,
) -> Result<String, String> {
    match game_type {
        "blackjack" => {
            let bj = load_blackjack_state(match_id).await?;
            let player_val = hand_value(&bj.player_hand);
            let dealer_visible = hand_value(
                &bj.dealer_hand
                    .iter()
                    .filter(|c| !c.hidden)
                    .cloned()
                    .collect::<Vec<_>>(),
            );
            let hand_str: Vec<String> = bj
                .player_hand
                .iter()
                .map(|c| format!("{}{}", c.rank, c.suit))
                .collect();
            let dealer_str: Vec<String> = bj
                .dealer_hand
                .iter()
                .filter(|c| !c.hidden)
                .map(|c| format!("{}{}", c.rank, c.suit))
                .collect();
            let legal = legal_actions(&bj);
            Ok(format!(
                "Current Blackjack state for {}:\n\
                 - Your hand: {} (value: {})\n\
                 - Dealer shows: {} (visible value: {})\n\
                 - Legal actions: {}\n\
                 What move do you recommend and why?",
                player_name,
                hand_str.join(", "),
                player_val,
                dealer_str.join(", "),
                dealer_visible,
                legal.join(", ")
            ))
        }
        "wordle" => {
            let st = wordle::load_state(match_id).await?;
            let guesses_str: Vec<String> = st
                .guesses
                .iter()
                .map(|g| {
                    let fb: String = g
                        .feedback
                        .iter()
                        .map(|lf| format!("{}({})", lf.letter, lf.result))
                        .collect::<Vec<_>>()
                        .join(" ");
                    format!("{}: {}", g.word, fb)
                })
                .collect();
            let remaining = st.max_attempts - st.attempts_used;
            Ok(format!(
                "Current Wordle state for {}:\n\
                 - Guesses so far: {}\n\
                 - Attempts remaining: {}\n\
                 What 5-letter word do you recommend guessing next and why?",
                player_name,
                if guesses_str.is_empty() {
                    "none".to_string()
                } else {
                    guesses_str.join("; ")
                },
                remaining
            ))
        }
        "mastermind" => {
            let st = mastermind::load_state(match_id).await?;
            let guesses_str: Vec<String> = st
                .guesses
                .iter()
                .map(|g| format!("{} → {}B {}W", g.code.join(","), g.black, g.white))
                .collect();
            let remaining = st.max_attempts - st.attempts_used;
            Ok(format!(
                "Current Mastermind state for {}:\n\
                 - Guesses so far: {}\n\
                 - Attempts remaining: {}\n\
                 What 4-color code do you recommend guessing next?",
                player_name,
                if guesses_str.is_empty() {
                    "none".to_string()
                } else {
                    guesses_str.join("; ")
                },
                remaining
            ))
        }
        "battleship" => {
            let st = battleship::load_state(match_id).await?;
            let hits: Vec<&str> = st
                .player_shots
                .iter()
                .filter(|(_, result)| result.as_str() == "hit")
                .map(|(coord, _)| coord.as_str())
                .collect();
            let misses: Vec<&str> = st
                .player_shots
                .iter()
                .filter(|(_, result)| result.as_str() == "miss")
                .map(|(coord, _)| coord.as_str())
                .collect();
            Ok(format!(
                "Current Battleship state for {}:\n\
                 - Hits: {}\n\
                 - Misses: {}\n\
                 - Turn: {}\n\
                 What coordinate do you recommend firing at next?",
                player_name,
                if hits.is_empty() {
                    "none".to_string()
                } else {
                    hits.join(", ")
                },
                if misses.is_empty() {
                    "none".to_string()
                } else {
                    misses.join(", ")
                },
                st.turn_number
            ))
        }
        _ => {
            // For games without a dedicated advisor prompt, return a generic summary.
            Ok(format!(
                "The current {} game state has been requested for player {}. \
                 Please review and suggest the best available move.",
                game_type, player_name
            ))
        }
    }
}
