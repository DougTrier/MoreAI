// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_mastermind.rs — Mastermind game engine for AI Colosseum Phase C.

use chrono::Utc;
use rand::seq::SliceRandom;
use rand::thread_rng;
use serde::{Deserialize, Serialize};

use crate::score_store::try_get_score_pool;

pub const COLORS: &[&str] = &["R", "G", "B", "Y", "W", "P"]; // Red Green Blue Yellow White Purple
pub const CODE_LENGTH: usize = 4;
pub const MAX_ATTEMPTS: i32 = 10;

// ─── State ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MastermindGuess {
    pub code: Vec<String>,
    pub black: i32, // right color + right position
    pub white: i32, // right color + wrong position
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MastermindState {
    /// Hidden secret code — not revealed until game ends.
    pub secret: Vec<String>,
    pub guesses: Vec<MastermindGuess>,
    pub attempts_used: i32,
    pub max_attempts: i32,
    /// "playing" | "won" | "lost"
    pub phase: String,
    /// "pending" | "player_win" | "player_loss"
    pub outcome: String,
    pub turn_number: i32,
}

pub fn new_state() -> MastermindState {
    let mut rng = thread_rng();
    let secret: Vec<String> = (0..CODE_LENGTH)
        .map(|_| COLORS.choose(&mut rng).unwrap_or(&"R").to_string())
        .collect();
    MastermindState {
        secret,
        guesses: vec![],
        attempts_used: 0,
        max_attempts: MAX_ATTEMPTS,
        phase: "playing".to_string(),
        outcome: "pending".to_string(),
        turn_number: 0,
    }
}

// ─── Scoring ──────────────────────────────────────────────────────────────────

pub fn score_guess(secret: &[String], guess: &[String]) -> (i32, i32) {
    let n = secret.len().min(guess.len());
    let mut black = 0i32;
    let mut used_s = vec![false; n];
    let mut used_g = vec![false; n];

    for i in 0..n {
        if secret[i] == guess[i] {
            black += 1;
            used_s[i] = true;
            used_g[i] = true;
        }
    }

    let mut white = 0i32;
    for i in 0..n {
        if !used_g[i] {
            for j in 0..n {
                if !used_s[j] && guess[i] == secret[j] {
                    white += 1;
                    used_s[j] = true;
                    break;
                }
            }
        }
    }

    (black, white)
}

pub fn is_valid_guess(code: &[String]) -> bool {
    code.len() == CODE_LENGTH && code.iter().all(|c| COLORS.contains(&c.as_str()))
}

pub fn is_legal_guess_for_state(state: &MastermindState, code: &[String]) -> bool {
    is_valid_guess(code) && !state.guesses.iter().any(|g| g.code == code)
}

pub fn is_consistent_with_history(code: &[String], history: &[MastermindGuess]) -> bool {
    history
        .iter()
        .all(|g| score_guess(code, &g.code) == (g.black, g.white))
}

// ─── Prompt formatting ────────────────────────────────────────────────────────

pub fn format_prompt(state: &MastermindState) -> String {
    let colors_str = COLORS.join(", ");
    let mut p = format!(
        "You are playing Mastermind. Crack the hidden {}-peg code using deductive reasoning.\n\
         Available colors: {}\n\
         Format: respond with exactly {} colors separated by spaces (e.g. R G B Y)\n\n",
        CODE_LENGTH, colors_str, CODE_LENGTH
    );

    if state.guesses.is_empty() {
        p.push_str(
            "No guesses yet. Your first guess should maximally partition the color space.\n",
        );
    } else {
        p.push_str("=== GUESS HISTORY ===\n");
        p.push_str("(⚫ = right color + right position, ⚪ = right color + wrong position)\n");
        for g in &state.guesses {
            p.push_str(&format!(
                "  [{}] → ⚫{} ⚪{}\n",
                g.code.join(" "),
                g.black,
                g.white
            ));
        }
    }

    p.push_str(&format!(
        "\nAttempts remaining: {}\n",
        state.max_attempts - state.attempts_used
    ));
    p.push_str(&format!("\nColors: {}\n", colors_str));
    p.push_str("\nRespond with EXACTLY 4 colors separated by spaces (e.g. R G B Y):\nCode:");
    p
}

// ─── Action parsing ───────────────────────────────────────────────────────────

pub fn parse_action(response: &str) -> Vec<String> {
    let upper = response.to_uppercase();
    let mut tokens: Vec<String> = Vec::with_capacity(CODE_LENGTH);

    for raw in upper.split_whitespace() {
        let clean: String = raw.chars().filter(|c| c.is_ascii_alphabetic()).collect();
        if clean.is_empty() {
            continue;
        }

        if clean.len() == CODE_LENGTH && clean.chars().all(is_color_letter) {
            tokens.extend(clean.chars().map(|c| c.to_string()));
        } else if let Some(color) = normalize_color_token(&clean) {
            tokens.push(color.to_string());
        }

        if tokens.len() >= CODE_LENGTH {
            break;
        }
    }

    if tokens.len() >= CODE_LENGTH {
        tokens.truncate(CODE_LENGTH);
        return tokens;
    }

    vec![]
}

pub fn repair_or_generate_guess(state: &MastermindState, proposed: &[String]) -> Vec<String> {
    if is_legal_guess_for_state(state, proposed)
        && is_consistent_with_history(proposed, &state.guesses)
    {
        return proposed.to_vec();
    }

    if state.guesses.is_empty() {
        return first_guess();
    }

    if let Some(candidate) = find_consistent_candidate(state) {
        return candidate;
    }

    find_any_non_duplicate_candidate(state).unwrap_or_else(first_guess)
}

fn normalize_color_token(token: &str) -> Option<&'static str> {
    match token {
        "R" | "RED" => Some("R"),
        "G" | "GREEN" => Some("G"),
        "B" | "BLUE" => Some("B"),
        "Y" | "YELLOW" => Some("Y"),
        "W" | "WHITE" => Some("W"),
        "P" | "PURPLE" => Some("P"),
        _ => None,
    }
}

fn is_color_letter(c: char) -> bool {
    matches!(c, 'R' | 'G' | 'B' | 'Y' | 'W' | 'P')
}

fn first_guess() -> Vec<String> {
    vec![
        "R".to_string(),
        "G".to_string(),
        "B".to_string(),
        "Y".to_string(),
    ]
}

fn find_consistent_candidate(state: &MastermindState) -> Option<Vec<String>> {
    find_candidate(state, true)
}

fn find_any_non_duplicate_candidate(state: &MastermindState) -> Option<Vec<String>> {
    find_candidate(state, false)
}

fn find_candidate(state: &MastermindState, require_consistent: bool) -> Option<Vec<String>> {
    fn search(
        state: &MastermindState,
        require_consistent: bool,
        pos: usize,
        candidate: &mut Vec<String>,
    ) -> Option<Vec<String>> {
        if pos == CODE_LENGTH {
            if is_legal_guess_for_state(state, candidate)
                && (!require_consistent || is_consistent_with_history(candidate, &state.guesses))
            {
                return Some(candidate.clone());
            }
            return None;
        }

        for color in COLORS {
            candidate.push((*color).to_string());
            if let Some(found) = search(state, require_consistent, pos + 1, candidate) {
                return Some(found);
            }
            candidate.pop();
        }
        None
    }

    let mut candidate = Vec::with_capacity(CODE_LENGTH);
    search(state, require_consistent, 0, &mut candidate)
}

// ─── Apply action ─────────────────────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal)
pub fn apply_action(mut state: MastermindState, code: &[String]) -> (MastermindState, f64, bool) {
    if !is_valid_guess(code) {
        return (state, 0.0, false);
    }

    // Reject exact duplicate guesses — same code cannot be submitted twice.
    if state.guesses.iter().any(|g| g.code == code) {
        return (state, 0.0, false);
    }

    let (black, white) = score_guess(&state.secret, code);

    // Strategy score: information efficiency of this guess.
    //
    // Build the set of colors that are confirmed ABSENT: any previous guess where
    // (black + white) == 0 means every color in that guess is not in the secret at all.
    let known_absent: Vec<&str> = state
        .guesses
        .iter()
        .filter(|g| g.black == 0 && g.white == 0)
        .flat_map(|g| g.code.iter().map(|c| c.as_str()))
        .collect();

    // Penalise use of confirmed-absent colors heavily.
    let uses_absent = code.iter().any(|c| known_absent.contains(&c.as_str()));

    // Reward variety: using 4 distinct colors on the first guess maximally partitions the space.
    let unique_colors = code.iter().collect::<std::collections::HashSet<_>>().len();

    let strategy_score = if uses_absent {
        0.1 // knowingly used an eliminated color — very poor
    } else if state.guesses.is_empty() {
        // First guess: score by variety (canonical optimal opener = 4 distinct colors).
        match unique_colors {
            4 => 1.0,
            3 => 0.85,
            2 => 0.70,
            _ => 0.50,
        }
    } else {
        // Subsequent guesses with no known violations.
        // Bonus for using all-green info (black == 4 would be a win, but partial greens help).
        let info_bonus = (black as f64 + white as f64 * 0.5) / CODE_LENGTH as f64;
        (0.75 + info_bonus * 0.25).min(1.0)
    };

    state.guesses.push(MastermindGuess {
        code: code.to_vec(),
        black,
        white,
    });
    state.attempts_used += 1;
    state.turn_number += 1;

    if black == CODE_LENGTH as i32 {
        state.phase = "won".to_string();
        state.outcome = "player_win".to_string();
    } else if state.attempts_used >= state.max_attempts {
        state.phase = "lost".to_string();
        state.outcome = "player_loss".to_string();
    }

    (state, strategy_score, true)
}

pub fn is_complete(state: &MastermindState) -> bool {
    state.phase == "won" || state.phase == "lost"
}

// ─── Persistence ──────────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<MastermindState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query("SELECT state_json FROM colosseum_match_states WHERE match_id = ?")
        .bind(match_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Mastermind state not found: {e}"))?;
    let json: String = sqlx::Row::get(&row, "state_json");
    serde_json::from_str(&json).map_err(|e| format!("Mastermind parse error: {e}"))
}

pub async fn save_state(match_id: &str, state: &MastermindState) -> Result<(), String> {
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
