// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_wordle.rs — Wordle game engine for AI Colosseum Phase C.

use chrono::Utc;
use rand::seq::SliceRandom;
use rand::thread_rng;
use serde::{Deserialize, Serialize};

use crate::score_store::try_get_score_pool;

// ─── Word list ────────────────────────────────────────────────────────────────

const WORD_LIST: &[&str] = &[
    "CRANE", "SLATE", "TRACE", "AUDIO", "RAISE", "STORE", "SMOKE", "SHARE", "FRAME", "GRADE",
    "PLANT", "BEACH", "CHAIR", "DANCE", "EARTH", "FLAME", "GHOST", "HEART", "INDEX", "JUICE",
    "KNIFE", "LEMON", "MOUSE", "NIGHT", "OCEAN", "PILOT", "QUEEN", "RADIO", "STONE", "TIGER",
    "WATER", "BRAVE", "CLOUD", "DRIVE", "EVERY", "FRONT", "GRACE", "HOUSE", "IMAGE", "KNEEL",
    "LABOR", "MARCH", "NOBLE", "ORDER", "PEACE", "QUICK", "ROUTE", "SHELF", "TOUCH", "VALUE",
    "WHEAT", "YOUTH", "ABOUT", "ABOVE", "ACUTE", "ADMIT", "ADOPT", "ADULT", "AFTER", "AGAIN",
    "AGENT", "AGREE", "AHEAD", "ALARM", "ALBUM", "ALERT", "ALIKE", "ALLOW", "ALONE", "ALTER",
    "ANGEL", "ANGER", "ANGLE", "ANKLE", "APART", "APPLY", "ARENA", "ARGUE", "ARISE", "ARRAY",
    "ASIDE", "ASSET", "ATLAS", "BLADE", "BLANK", "BLAST", "BLAZE", "BLEND", "BLESS", "BLISS",
    "BLOCK", "BLOOD", "BLOOM", "BLOWN", "BLUNT", "BOARD", "BOOST", "BOUND", "BRAND", "BREAD",
    "BREAK", "BREED", "BRICK", "BRISK", "BROAD", "BROOD", "BROOK", "BROWN", "BRUSH", "BUILD",
    "BUILT", "BURST", "BUYER", "CABIN", "CANDY", "CARRY", "CATCH", "CAUSE", "CHAIN", "CHALK",
    "CHAOS", "CHARM", "CHASE", "CHECK", "CHEEK", "CHEER", "CHEST", "CHIEF", "CHILD", "CHILL",
    "CIVIL", "CLAIM", "CLASS", "CLEAN", "CLEAR", "CLERK", "CLICK", "CLIFF", "CLIMB", "CLING",
    "CLOCK", "CLOSE", "COACH", "COAST", "COMET", "COVER", "CRACK", "CRAFT", "CREAM", "CRISP",
    "CROSS", "CURVE", "DEPTH", "DRAMA", "DRAWN", "DREAM", "DRESS", "DRIFT", "DRINK", "DROWN",
    "EMPTY", "ENJOY", "ENTER", "EQUAL", "ERROR", "ESSAY", "EVENT", "EXACT", "EXIST", "EXTRA",
    "FABLE", "FAINT", "FAIRY", "FAITH", "FEAST", "FIELD", "FINAL", "FIRST", "FIXED", "FLAIR",
    "FLANK", "FLASH", "FLEET", "FLESH", "FLOAT", "FLOCK", "FLOOR", "FLUSH", "FOCUS", "FOLKS",
    "FORGE", "FORTH", "FOUND", "FRESH", "FRISK", "FROST", "FROZE", "FROWN", "FUNNY",
];

// ─── State ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LetterFeedback {
    pub letter: String,
    pub result: String, // "green" | "yellow" | "gray"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WordleGuess {
    pub word: String,
    pub feedback: Vec<LetterFeedback>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WordleState {
    pub target: String,
    pub guesses: Vec<WordleGuess>,
    pub attempts_used: i32,
    pub max_attempts: i32,
    /// "playing" | "won" | "lost"
    pub phase: String,
    /// "pending" | "player_win" | "player_loss"
    pub outcome: String,
    pub turn_number: i32,
    pub eliminated: Vec<String>,
    pub confirmed: Vec<Option<String>>, // per-position confirmed letter
    pub misplaced: Vec<String>,         // letters present but wrong position
}

pub fn new_wordle_state() -> WordleState {
    let mut rng = thread_rng();
    let target = WORD_LIST.choose(&mut rng).unwrap_or(&"CRANE").to_string();
    WordleState {
        target,
        guesses: vec![],
        attempts_used: 0,
        max_attempts: 6,
        phase: "playing".to_string(),
        outcome: "pending".to_string(),
        turn_number: 0,
        eliminated: vec![],
        confirmed: vec![None, None, None, None, None],
        misplaced: vec![],
    }
}

// ─── Feedback scoring ─────────────────────────────────────────────────────────

pub fn score_guess(target: &str, guess: &str) -> Vec<LetterFeedback> {
    let target_chars: Vec<char> = target.chars().collect();
    let guess_chars: Vec<char> = guess.chars().collect();
    let n = 5;
    let mut result = vec!["gray".to_string(); n];
    let mut used_target = vec![false; n];

    // Green pass
    for i in 0..n {
        if i < guess_chars.len() && i < target_chars.len() && guess_chars[i] == target_chars[i] {
            result[i] = "green".to_string();
            used_target[i] = true;
        }
    }
    // Yellow pass
    for i in 0..n {
        if result[i] == "gray" && i < guess_chars.len() {
            for j in 0..n {
                if !used_target[j] && j < target_chars.len() && guess_chars[i] == target_chars[j] {
                    result[i] = "yellow".to_string();
                    used_target[j] = true;
                    break;
                }
            }
        }
    }

    guess_chars
        .iter()
        .zip(result.iter())
        .map(|(c, r)| LetterFeedback {
            letter: c.to_string(),
            result: r.clone(),
        })
        .collect()
}

// ─── Validation ───────────────────────────────────────────────────────────────

pub fn is_valid_guess(word: &str) -> bool {
    word.len() == 5 && word.chars().all(|c| c.is_ascii_alphabetic())
}

// ─── Prompt formatting ────────────────────────────────────────────────────────

pub fn format_prompt(state: &WordleState) -> String {
    let mut p = String::from(
        "You are playing Wordle. Guess the secret 5-letter English word.\n\
         Rules: each guess must be a real 5-letter word you have NOT guessed before.\n\n",
    );

    if state.guesses.is_empty() {
        p.push_str("No guesses yet. Start with a strong opener like SLATE, RAISE, or STARE.\n");
    } else {
        // List previous guesses first — most critical constraint
        let guessed_words: Vec<&str> = state.guesses.iter().map(|g| g.word.as_str()).collect();
        p.push_str(&format!(
            "⛔ YOU HAVE ALREADY GUESSED THESE — DO NOT REPEAT THEM: {}\n\n",
            guessed_words.join(", ")
        ));

        p.push_str(
            "=== GUESS HISTORY (🟩=correct position  🟨=wrong position  ⬛=not in word) ===\n",
        );
        for g in &state.guesses {
            let colored: Vec<String> = g
                .feedback
                .iter()
                .map(|f| {
                    let icon = match f.result.as_str() {
                        "green" => "🟩",
                        "yellow" => "🟨",
                        _ => "⬛",
                    };
                    format!("{}{}", f.letter, icon)
                })
                .collect();
            p.push_str(&format!("  {}: {}\n", g.word, colored.join(" ")));
        }
        p.push('\n');

        // Confirmed positions
        let has_confirmed = state.confirmed.iter().any(|c| c.is_some());
        if has_confirmed {
            let pos_strs: Vec<String> = state
                .confirmed
                .iter()
                .enumerate()
                .map(|(i, c)| {
                    c.as_deref()
                        .map(|l| format!("pos{}={}", i + 1, l))
                        .unwrap_or_else(|| format!("pos{}=?", i + 1))
                })
                .collect();
            p.push_str(&format!(
                "✅ Confirmed positions: {}\n",
                pos_strs.join("  ")
            ));
        }

        if !state.eliminated.is_empty() {
            p.push_str(&format!(
                "❌ Letters NOT in word (never use them): {}\n",
                state.eliminated.join(" ")
            ));
        }
        if !state.misplaced.is_empty() {
            p.push_str(&format!(
                "🟨 Letters IN word but wrong position (must include them): {}\n",
                state.misplaced.join(" ")
            ));
        }
    }

    p.push_str(&format!(
        "\nAttempts remaining: {}/{}\n",
        state.max_attempts - state.attempts_used,
        state.max_attempts
    ));
    p.push_str("\nYour next guess (one 5-letter word ONLY — no explanation, no punctuation):\n");
    p
}

// ─── Action parsing ───────────────────────────────────────────────────────────

/// Extract a valid 5-letter word from the model response.
/// Uses `state` to reject already-guessed words and to pick a
/// constraint-aware fallback when the model's output is unusable.
pub fn parse_action(response: &str, state: &WordleState) -> String {
    let upper = response.to_uppercase();
    let already_guessed: Vec<&str> = state.guesses.iter().map(|g| g.word.as_str()).collect();

    // Pass 1: first whitespace token that is exactly 5 alpha chars and not already guessed
    for token in upper.split_whitespace() {
        let clean: String = token.chars().filter(|c| c.is_ascii_alphabetic()).collect();
        if clean.len() == 5 && !already_guessed.contains(&clean.as_str()) {
            return clean;
        }
    }

    // Pass 2: first 5 alpha chars stripped from the entire response
    let clean: String = upper
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .take(5)
        .collect();
    if clean.len() == 5 && !already_guessed.contains(&clean.as_str()) {
        return clean;
    }

    // Fallback: pick from WORD_LIST respecting constraints + avoiding repeats
    let mut rng = thread_rng();

    // Priority 1 — satisfies all known constraints
    let constrained: Vec<&&str> = WORD_LIST
        .iter()
        .filter(|&&w| {
            if already_guessed.contains(&w) {
                return false;
            }
            if w.chars().any(|c| state.eliminated.contains(&c.to_string())) {
                return false;
            }
            for (i, ch) in w.chars().enumerate() {
                if let Some(ref confirmed_letter) = state.confirmed[i] {
                    if ch.to_string() != *confirmed_letter {
                        return false;
                    }
                }
            }
            for ml in &state.misplaced {
                if !w.contains(ml.as_str()) {
                    return false;
                }
            }
            true
        })
        .collect();

    if !constrained.is_empty() {
        return constrained.choose(&mut rng).unwrap().to_string();
    }

    // Priority 2 — any unguessed word (constraints may be contradictory for tiny word lists)
    let unguessed: Vec<&&str> = WORD_LIST
        .iter()
        .filter(|&&w| !already_guessed.contains(&w))
        .collect();
    if !unguessed.is_empty() {
        return unguessed.choose(&mut rng).unwrap().to_string();
    }

    // Absolute last resort (should never happen within 6 attempts)
    "STARE".to_string()
}

// ─── Apply action ─────────────────────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal)
pub fn apply_action(mut state: WordleState, word: &str) -> (WordleState, f64, bool) {
    let word = word.to_uppercase();
    if !is_valid_guess(&word) {
        return (state, 0.0, false);
    }

    // Reject duplicate guesses — same word cannot be submitted twice
    if state.guesses.iter().any(|g| g.word == word) {
        return (state, 0.0, false);
    }

    // Strategy score: penalise reuse of eliminated letters
    let reused_eliminated = word
        .chars()
        .any(|c| state.eliminated.contains(&c.to_string()));
    let strategy_score = if reused_eliminated { 0.0 } else { 1.0 };

    let feedback = score_guess(&state.target, &word);

    // Update constraint tracking
    for (i, fb) in feedback.iter().enumerate() {
        match fb.result.as_str() {
            "green" => {
                state.confirmed[i] = Some(fb.letter.clone());
            }
            "yellow" => {
                if !state.misplaced.contains(&fb.letter) {
                    state.misplaced.push(fb.letter.clone());
                }
            }
            _ => {
                if !state.eliminated.contains(&fb.letter)
                    && !state
                        .confirmed
                        .iter()
                        .any(|c| c.as_deref() == Some(&fb.letter))
                {
                    state.eliminated.push(fb.letter.clone());
                }
            }
        }
    }

    state.guesses.push(WordleGuess {
        word: word.clone(),
        feedback,
    });
    state.attempts_used += 1;
    state.turn_number += 1;

    if word == state.target {
        state.phase = "won".to_string();
        state.outcome = "player_win".to_string();
    } else if state.attempts_used >= state.max_attempts {
        state.phase = "lost".to_string();
        state.outcome = "player_loss".to_string();
    }

    (state, strategy_score, true)
}

pub fn is_complete(state: &WordleState) -> bool {
    state.phase == "won" || state.phase == "lost"
}

// ─── Persistence ──────────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<WordleState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query("SELECT state_json FROM colosseum_match_states WHERE match_id = ?")
        .bind(match_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Wordle state not found for {match_id}: {e}"))?;
    let json: String = sqlx::Row::get(&row, "state_json");
    serde_json::from_str(&json).map_err(|e| format!("Wordle state parse error: {e}"))
}

pub async fn save_state(match_id: &str, state: &WordleState) -> Result<(), String> {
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
