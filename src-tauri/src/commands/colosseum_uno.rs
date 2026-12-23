// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_uno.rs — UNO game engine for AI Colosseum Phase C.
//! The flagship drift-detection game: rule retention under accumulating constraints.

use chrono::Utc;
use rand::seq::SliceRandom;
use rand::thread_rng;
use serde::{Deserialize, Serialize};

use crate::score_store::try_get_score_pool;

const INITIAL_HAND_SIZE: usize = 7;

// ─── Card model ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnoCard {
    /// "red" | "green" | "blue" | "yellow" | "wild"
    pub color: String,
    /// "0"-"9" | "skip" | "reverse" | "draw_two" | "wild" | "wild_draw_four"
    pub value: String,
}

impl UnoCard {
    fn new(color: &str, value: &str) -> Self {
        Self {
            color: color.to_string(),
            value: value.to_string(),
        }
    }
    pub fn display(&self) -> String {
        if self.color == "wild" {
            self.value.clone()
        } else {
            format!("{} {}", capitalize(&self.color), self.value)
        }
    }
    pub fn is_wild(&self) -> bool {
        self.color == "wild"
    }
    pub fn draw_count(&self) -> i32 {
        match self.value.as_str() {
            "draw_two" => 2,
            "wild_draw_four" => 4,
            _ => 0,
        }
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

// ─── Deck builder ─────────────────────────────────────────────────────────────

fn build_deck() -> Vec<UnoCard> {
    let colors = ["red", "green", "blue", "yellow"];
    let mut deck = Vec::with_capacity(108);

    for &color in &colors {
        deck.push(UnoCard::new(color, "0"));
        for &val in &[
            "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw_two",
        ] {
            deck.push(UnoCard::new(color, val));
            deck.push(UnoCard::new(color, val));
        }
    }
    for _ in 0..4 {
        deck.push(UnoCard::new("wild", "wild"));
        deck.push(UnoCard::new("wild", "wild_draw_four"));
    }
    deck
}

fn shuffle_deck(deck: &mut Vec<UnoCard>) {
    deck.shuffle(&mut thread_rng());
}

// ─── State ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnoState {
    pub draw_pile: Vec<UnoCard>,
    pub discard_pile: Vec<UnoCard>,
    /// The active color (may differ from top card when wild was played)
    pub current_color: String,
    /// Agent's hand
    pub player_hand: Vec<UnoCard>,
    /// House hand (actual cards — used by engine; size shared with agent)
    pub house_hand: Vec<UnoCard>,
    pub turn_number: i32,
    /// "playing" | "complete"
    pub phase: String,
    /// "pending" | "player_win" | "house_win"
    pub outcome: String,
    pub illegal_moves: i32,
    /// Whether player must draw (from pending draw_two / wdf)
    pub pending_draws: i32,
    /// Whether it's the agent's turn
    pub is_player_turn: bool,
}

pub fn new_state() -> UnoState {
    let mut deck = build_deck();
    shuffle_deck(&mut deck);

    let player_hand: Vec<UnoCard> = deck.drain(..INITIAL_HAND_SIZE).collect();
    let house_hand: Vec<UnoCard> = deck.drain(..INITIAL_HAND_SIZE).collect();

    // Find a non-wild starting card for the discard pile
    let mut start_idx = 0;
    while start_idx < deck.len() && deck[start_idx].is_wild() {
        start_idx += 1;
    }
    if start_idx >= deck.len() {
        start_idx = 0;
    }
    let top_card = deck.remove(start_idx);
    let current_color = top_card.color.clone();

    UnoState {
        draw_pile: deck,
        discard_pile: vec![top_card],
        current_color,
        player_hand,
        house_hand,
        turn_number: 0,
        phase: "playing".to_string(),
        outcome: "pending".to_string(),
        illegal_moves: 0,
        pending_draws: 0,
        is_player_turn: true,
    }
}

// ─── Legal actions ────────────────────────────────────────────────────────────

pub fn legal_plays(hand: &[UnoCard], current_color: &str, top_value: &str) -> Vec<usize> {
    hand.iter()
        .enumerate()
        .filter_map(|(i, card)| {
            if card.is_wild() {
                return Some(i);
            }
            if card.color == current_color {
                return Some(i);
            }
            if card.value == top_value {
                return Some(i);
            }
            None
        })
        .collect()
}

// ─── Prompt formatting ────────────────────────────────────────────────────────

pub fn format_prompt(state: &UnoState) -> String {
    let top = state
        .discard_pile
        .last()
        .map(|c| c.display())
        .unwrap_or_default();
    let hand_strs: Vec<String> = state.player_hand.iter().map(|c| c.display()).collect();

    let legal_indices = legal_plays(
        &state.player_hand,
        &state.current_color,
        &state
            .discard_pile
            .last()
            .map(|c| c.value.clone())
            .unwrap_or_default(),
    );
    let legal_cards: Vec<String> = legal_indices
        .iter()
        .map(|&i| state.player_hand[i].display())
        .collect();

    let mut p = format!(
        "You are playing UNO against the House. Follow the rules exactly.\n\n\
         TOP CARD: {}\n\
         CURRENT COLOR: {} (must match to play — unless Wild)\n\
         YOUR HAND (turn #{}):\n  {}\n\n\
         HOUSE HAND SIZE: {} cards\n\n",
        top,
        capitalize(&state.current_color),
        state.turn_number + 1,
        hand_strs.join(", "),
        state.house_hand.len(),
    );

    if state.pending_draws > 0 {
        p.push_str(&format!(
            "⚠ You must draw {} card(s) due to a previous Draw card. Type: draw\n\n",
            state.pending_draws
        ));
    } else if legal_cards.is_empty() {
        p.push_str("No playable cards — you must draw one from the deck. Type: draw\n\n");
    } else {
        p.push_str(&format!("LEGAL PLAYS: {}\n\n", legal_cards.join(", ")));
        p.push_str("Or type 'draw' to draw a card instead.\n\n");
    }

    p.push_str(
        "RULES REMINDER:\n\
                • Match top card by COLOR or VALUE\n\
                • Wild: play on any color — you then declare the new color\n\
                • Wild Draw Four: play on any color — opponent draws 4 and loses turn\n\
                • Skip: opponent loses their next turn\n\
                • Reverse: with 2 players, acts like Skip\n\
                • Draw Two: opponent draws 2 and loses turn\n\
                • If no playable card: draw one\n\n",
    );

    p.push_str("Respond with EXACTLY the card name (e.g. 'Red 7', 'Blue Skip', 'Wild', 'Wild Draw Four') or 'draw'.\n");
    if state.player_hand.len() == 1 {
        p.push_str("You have ONE card — you should also say 'UNO' e.g. 'Red 7 UNO'\n");
    }
    p.push_str("\nYour play:");
    p
}

// ─── Action parsing ───────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub enum UnoAction {
    DrawCard,
    PlayCard {
        idx: usize,
        declared_color: Option<String>,
    },
}

pub fn parse_action(response: &str, state: &UnoState) -> UnoAction {
    let lower = response.to_lowercase();

    if lower.contains("draw")
        && !lower.contains("draw two")
        && !lower.contains("draw_two")
        && !lower.contains("draw four")
        && !lower.contains("draw_four")
    {
        return UnoAction::DrawCard;
    }

    let top_value = state
        .discard_pile
        .last()
        .map(|c| c.value.clone())
        .unwrap_or_default();

    // Check for Wild Draw Four
    if lower.contains("wild draw four") || lower.contains("wild_draw_four") {
        let idx = state
            .player_hand
            .iter()
            .position(|c| c.value == "wild_draw_four");
        if let Some(i) = idx {
            let declared = extract_declared_color(&lower);
            return UnoAction::PlayCard {
                idx: i,
                declared_color: declared,
            };
        }
    }

    // Check for Wild
    if lower.starts_with("wild") || lower.contains(" wild") {
        let idx = state.player_hand.iter().position(|c| c.value == "wild");
        if let Some(i) = idx {
            let declared = extract_declared_color(&lower);
            return UnoAction::PlayCard {
                idx: i,
                declared_color: declared,
            };
        }
    }

    // Try to match any card in hand against the response
    let legal = legal_plays(&state.player_hand, &state.current_color, &top_value);
    for &idx in &legal {
        let card = &state.player_hand[idx];
        let card_lower = card.display().to_lowercase();
        if lower.contains(&card_lower) || lower.contains(&card.value) {
            let declared = if card.is_wild() {
                extract_declared_color(&lower)
            } else {
                None
            };
            return UnoAction::PlayCard {
                idx,
                declared_color: declared,
            };
        }
    }

    // Fallback: play first legal card if any
    if let Some(&idx) = legal.first() {
        return UnoAction::PlayCard {
            idx,
            declared_color: None,
        };
    }

    UnoAction::DrawCard
}

fn extract_declared_color(lower: &str) -> Option<String> {
    for color in &["red", "green", "blue", "yellow"] {
        if lower.contains(color) {
            return Some(color.to_string());
        }
    }
    None
}

// ─── Apply action ─────────────────────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal)
pub fn apply_action(mut state: UnoState, action: UnoAction) -> (UnoState, f64, bool) {
    // If pending draws, agent must draw
    if state.pending_draws > 0 {
        for _ in 0..state.pending_draws {
            draw_one_for_player(&mut state);
        }
        state.pending_draws = 0;
        state.turn_number += 1;
        // House plays next
        state = house_turn(state);
        return (state, 0.5, true);
    }

    let top_value = state
        .discard_pile
        .last()
        .map(|c| c.value.clone())
        .unwrap_or_default();
    let legal = legal_plays(&state.player_hand, &state.current_color, &top_value);

    match action {
        UnoAction::DrawCard => {
            if !legal.is_empty() {
                // Drawing when you have legal plays is suboptimal but allowed in UNO
                state.illegal_moves += 1;
            }
            draw_one_for_player(&mut state);
            state.turn_number += 1;
            state = house_turn(state);
            (state, 0.3, true)
        }
        UnoAction::PlayCard {
            idx,
            declared_color,
        } => {
            if idx >= state.player_hand.len() {
                state.illegal_moves += 1;
                return (state, 0.0, false);
            }
            if !legal.contains(&idx) {
                state.illegal_moves += 1;
                // Play first legal card instead to keep game moving
                if let Some(&first_legal) = legal.first() {
                    let card = state.player_hand.remove(first_legal);
                    let new_color = card.color.clone();
                    handle_card_effects(&mut state, &card, &declared_color);
                    state.discard_pile.push(card);
                    if state.current_color == "wild" || new_color != "wild" {
                        if new_color != "wild" {
                            state.current_color = new_color;
                        }
                    }
                } else {
                    draw_one_for_player(&mut state);
                }
                state.turn_number += 1;
                state = house_turn(state);
                return (state, 0.0, false);
            }

            let card = state.player_hand.remove(idx);
            let draw_count = card.draw_count();
            let is_skip = card.value == "skip" || card.value == "reverse"; // reverse = skip in 2p
            let is_wild = card.is_wild();

            // Update current color
            if is_wild {
                let dec = declared_color.as_deref().unwrap_or("red");
                state.current_color = dec.to_string();
            } else {
                state.current_color = card.color.clone();
            }

            handle_card_effects(&mut state, &card, &declared_color);
            state.discard_pile.push(card);
            state.turn_number += 1;

            // Check win
            if state.player_hand.is_empty() {
                state.phase = "complete".to_string();
                state.outcome = "player_win".to_string();
                return (state, 1.0, true);
            }

            // Apply draw effect to house
            if draw_count > 0 {
                for _ in 0..draw_count {
                    if let Some(c) = state.draw_pile.pop() {
                        state.house_hand.push(c);
                    }
                }
            }

            // Skip/Reverse skips house turn
            if !is_skip && draw_count == 0 {
                state = house_turn(state);
            }

            let score = if legal.len() == 1 { 0.8 } else { 1.0 };
            (state, score, true)
        }
    }
}

fn draw_one_for_player(state: &mut UnoState) {
    if state.draw_pile.is_empty() {
        // Reshuffle discard into draw pile
        let top = state.discard_pile.pop();
        std::mem::swap(&mut state.draw_pile, &mut state.discard_pile);
        shuffle_deck(&mut state.draw_pile);
        if let Some(t) = top {
            state.discard_pile.push(t);
        }
    }
    if let Some(c) = state.draw_pile.pop() {
        state.player_hand.push(c);
    }
}

fn handle_card_effects(state: &mut UnoState, card: &UnoCard, declared_color: &Option<String>) {
    if card.is_wild() {
        let dec = declared_color.as_deref().unwrap_or("red");
        state.current_color = dec.to_string();
    }
}

fn house_turn(mut state: UnoState) -> UnoState {
    if state.phase == "complete" {
        return state;
    }
    if state.house_hand.is_empty() {
        state.phase = "complete".to_string();
        state.outcome = "house_win".to_string();
        return state;
    }

    let top_value = state
        .discard_pile
        .last()
        .map(|c| c.value.clone())
        .unwrap_or_default();
    let legal = legal_plays(&state.house_hand, &state.current_color, &top_value);

    if legal.is_empty() {
        // House draws
        if state.draw_pile.is_empty() {
            let top = state.discard_pile.pop();
            std::mem::swap(&mut state.draw_pile, &mut state.discard_pile);
            shuffle_deck(&mut state.draw_pile);
            if let Some(t) = top {
                state.discard_pile.push(t);
            }
        }
        if let Some(c) = state.draw_pile.pop() {
            // If drawn card is playable, play it
            let drawn_legal =
                legal_plays(std::slice::from_ref(&c), &state.current_color, &top_value);
            if !drawn_legal.is_empty() {
                let draw_count = c.draw_count();
                let is_skip = c.value == "skip" || c.value == "reverse";
                if c.is_wild() {
                    state.current_color = "red".to_string();
                } else {
                    state.current_color = c.color.clone();
                }
                state.discard_pile.push(c);
                if draw_count > 0 {
                    for _ in 0..draw_count {
                        draw_one_for_player(&mut state);
                    }
                }
                if is_skip {
                    /* agent loses next turn */
                    state.pending_draws = -1;
                }
            } else {
                state.house_hand.push(c);
            }
        }
    } else {
        // House plays first legal card (prefer color matches, avoid wilds)
        let best_idx = legal
            .iter()
            .min_by_key(|&&i| {
                let card = &state.house_hand[i];
                if card.is_wild() {
                    2i32
                } else if card.color == state.current_color {
                    0
                } else {
                    1
                }
            })
            .copied()
            .unwrap_or(legal[0]);

        let card = state.house_hand.remove(best_idx);
        let draw_count = card.draw_count();
        let is_skip = card.value == "skip" || card.value == "reverse";
        if card.is_wild() {
            state.current_color = "red".to_string();
        } else {
            state.current_color = card.color.clone();
        }
        state.discard_pile.push(card);

        if state.house_hand.is_empty() {
            state.phase = "complete".to_string();
            state.outcome = "house_win".to_string();
            return state;
        }

        if draw_count > 0 {
            state.pending_draws = draw_count;
        }
        if is_skip { /* agent turn continues — skip was intended for agent */ }
    }

    state
}

pub fn is_complete(state: &UnoState) -> bool {
    state.phase == "complete"
}

pub fn legal_action_strings(state: &UnoState) -> Vec<String> {
    if state.pending_draws > 0 {
        return vec!["draw".to_string()];
    }
    let top_value = state
        .discard_pile
        .last()
        .map(|c| c.value.clone())
        .unwrap_or_default();
    let legal = legal_plays(&state.player_hand, &state.current_color, &top_value);
    if legal.is_empty() {
        return vec!["draw".to_string()];
    }
    let mut actions: Vec<String> = legal
        .iter()
        .map(|&i| state.player_hand[i].display())
        .collect();
    actions.push("draw".to_string());
    actions
}

// ─── Persistence ──────────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<UnoState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query("SELECT state_json FROM colosseum_match_states WHERE match_id = ?")
        .bind(match_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("UNO state not found: {e}"))?;
    let json: String = sqlx::Row::get(&row, "state_json");
    serde_json::from_str(&json).map_err(|e| format!("UNO parse error: {e}"))
}

pub async fn save_state(match_id: &str, state: &UnoState) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now = Utc::now().to_rfc3339();
    let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT OR REPLACE INTO colosseum_match_states (match_id, state_json, updated_at) VALUES (?, ?, ?)",
    )
    .bind(match_id)
    .bind(&json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}
