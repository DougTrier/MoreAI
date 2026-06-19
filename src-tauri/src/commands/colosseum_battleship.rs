// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_battleship.rs — Battleship game engine for AI Colosseum Phase C.

use chrono::Utc;
use rand::seq::SliceRandom;
use rand::{thread_rng, Rng};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::score_store::try_get_score_pool;

pub const GRID_SIZE: usize = 10;

// Standard fleet: name, size
const FLEET: &[(&str, usize)] = &[
    ("Carrier", 5),
    ("Battleship", 4),
    ("Cruiser", 3),
    ("Submarine", 3),
    ("Destroyer", 2),
];

// ─── Types ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ship {
    pub name: String,
    pub size: usize,
    pub positions: Vec<String>, // e.g. ["A1","A2","A3"]
    pub hits: Vec<String>,
    pub sunk: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BattleshipState {
    pub phase: String,   // "shooting" | "complete"
    pub outcome: String, // "pending" | "player_win" | "house_win"
    pub turn_number: i32,
    pub is_player_turn: bool,
    /// Agent's fleet (house tries to sink these)
    pub player_fleet: Vec<Ship>,
    /// House's fleet (agent tries to sink these — hidden until hit/sunk)
    pub house_fleet: Vec<Ship>,
    /// Shots the agent has fired: coord → "hit"/"miss"
    pub player_shots: HashMap<String, String>,
    /// Shots the house has fired: coord → "hit"/"miss"
    pub house_shots: HashMap<String, String>,
    /// Remaining coordinates house can fire at
    pub house_remaining_targets: Vec<String>,
    pub illegal_moves: i32,
}

// ─── Coordinate helpers ───────────────────────────────────────────────────────

fn coord_to_rc(coord: &str) -> Option<(usize, usize)> {
    let coord = coord.trim().to_uppercase();
    if coord.len() < 2 {
        return None;
    }
    let row_char = coord.chars().next()?;
    let col_str = &coord[1..];
    let row = (row_char as usize).checked_sub('A' as usize)?;
    let col: usize = col_str.parse().ok()?;
    if row < GRID_SIZE && col >= 1 && col <= GRID_SIZE {
        Some((row, col - 1))
    } else {
        None
    }
}

fn rc_to_coord(row: usize, col: usize) -> String {
    format!("{}{}", (b'A' + row as u8) as char, col + 1)
}

fn all_coords() -> Vec<String> {
    let mut coords = Vec::with_capacity(GRID_SIZE * GRID_SIZE);
    for r in 0..GRID_SIZE {
        for c in 0..GRID_SIZE {
            coords.push(rc_to_coord(r, c));
        }
    }
    coords
}

// ─── Random fleet placement ───────────────────────────────────────────────────

fn place_fleet_randomly() -> Vec<Ship> {
    let mut rng = thread_rng();
    let mut occupied: Vec<Vec<bool>> = vec![vec![false; GRID_SIZE]; GRID_SIZE];
    let mut fleet = Vec::new();

    for &(name, size) in FLEET {
        let mut placed = false;
        let mut attempts = 0;
        while !placed && attempts < 1000 {
            attempts += 1;
            let horizontal = rng.gen_bool(0.5);
            let (max_r, max_c) = if horizontal {
                (GRID_SIZE, GRID_SIZE - size)
            } else {
                (GRID_SIZE - size, GRID_SIZE)
            };
            if max_r == 0 || max_c == 0 {
                continue;
            }
            let start_r = rng.gen_range(0..max_r);
            let start_c = rng.gen_range(0..max_c);

            let positions: Vec<(usize, usize)> = (0..size)
                .map(|i| {
                    if horizontal {
                        (start_r, start_c + i)
                    } else {
                        (start_r + i, start_c)
                    }
                })
                .collect();

            if positions.iter().any(|&(r, c)| occupied[r][c]) {
                continue;
            }

            for &(r, c) in &positions {
                occupied[r][c] = true;
            }
            let coord_positions: Vec<String> =
                positions.iter().map(|&(r, c)| rc_to_coord(r, c)).collect();
            fleet.push(Ship {
                name: name.to_string(),
                size,
                positions: coord_positions,
                hits: vec![],
                sunk: false,
            });
            placed = true;
        }
    }
    fleet
}

// ─── New game state ───────────────────────────────────────────────────────────

pub fn new_state() -> BattleshipState {
    let player_fleet = place_fleet_randomly();
    let house_fleet = place_fleet_randomly();
    let mut all = all_coords();
    all.shuffle(&mut thread_rng());
    BattleshipState {
        phase: "shooting".to_string(),
        outcome: "pending".to_string(),
        turn_number: 0,
        is_player_turn: true,
        player_fleet,
        house_fleet,
        player_shots: HashMap::new(),
        house_shots: HashMap::new(),
        house_remaining_targets: all,
        illegal_moves: 0,
    }
}

// ─── Prompt formatting ────────────────────────────────────────────────────────

pub fn format_prompt(state: &BattleshipState) -> String {
    let mut p = String::from(
        "You are playing Battleship on a 10x10 grid (rows A-J, columns 1-10).\n\
         Sink the hidden enemy fleet: Carrier(5), Battleship(4), Cruiser(3), Submarine(3), Destroyer(2)\n\n"
    );

    // Show shot history
    if state.player_shots.is_empty() {
        p.push_str("No shots fired yet. Use a systematic search pattern.\n");
    } else {
        let hits: Vec<&String> = state
            .player_shots
            .iter()
            .filter(|(_, v)| v.as_str() == "hit")
            .map(|(k, _)| k)
            .collect();
        let misses: Vec<&String> = state
            .player_shots
            .iter()
            .filter(|(_, v)| v.as_str() == "miss")
            .map(|(k, _)| k)
            .collect();

        if !hits.is_empty() {
            let mut hs: Vec<&&String> = hits.iter().collect();
            hs.sort();
            p.push_str(&format!(
                "Confirmed hits: {}\n",
                hs.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
            ));
        }
        if !misses.is_empty() {
            p.push_str(&format!(
                "Shots fired (misses): {} misses total\n",
                misses.len()
            ));
        }
    }

    // Show sunken ships (revealed when sunk)
    let sunk: Vec<&Ship> = state.house_fleet.iter().filter(|s| s.sunk).collect();
    if !sunk.is_empty() {
        let sunk_names: Vec<&str> = sunk.iter().map(|s| s.name.as_str()).collect();
        p.push_str(&format!("Enemy ships SUNK: {}\n", sunk_names.join(", ")));
    }

    let remaining = 5 - sunk.len();
    p.push_str(&format!("Enemy ships remaining: {}\n", remaining));
    p.push_str(&format!("Turn: {}\n", state.turn_number + 1));
    p.push_str("\nChoose ONE coordinate to fire at (e.g. D7, J3). Do NOT repeat a coordinate you have already fired.\n");
    p.push_str("Already fired at:\n");
    let mut fired: Vec<&String> = state.player_shots.keys().collect();
    fired.sort();
    if fired.is_empty() {
        p.push_str("  (none yet)\n");
    } else {
        p.push_str(&format!(
            "  {}\n",
            fired
                .iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    p.push_str("\nRespond with EXACTLY one coordinate (e.g. B5) and nothing else.\nCoordinate:");
    p
}

// ─── Parse action ─────────────────────────────────────────────────────────────

pub fn parse_action(response: &str) -> String {
    let upper = response.trim().to_uppercase();
    // Find tokens matching A-J followed by 1-10
    for token in upper.split_whitespace() {
        let clean: String = token
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        if clean.len() >= 2 && clean.len() <= 3 {
            let first = clean.chars().next().unwrap_or('A');
            if first >= 'A' && first <= 'J' {
                if let Ok(col) = clean[1..].parse::<usize>() {
                    if col >= 1 && col <= 10 {
                        return format!("{}{}", first, col);
                    }
                }
            }
        }
    }
    // Fallback: pick an unfired coordinate — A1 most likely not fired
    "A1".to_string()
}

// ─── Apply agent shot ─────────────────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal)
pub fn apply_player_shot(mut state: BattleshipState, coord: &str) -> (BattleshipState, f64, bool) {
    let coord = coord.trim().to_uppercase();

    if coord_to_rc(&coord).is_none() {
        state.illegal_moves += 1;
        return (state, 0.0, false);
    }

    // Check not already fired
    if state.player_shots.contains_key(&coord) {
        state.illegal_moves += 1;
        return (state, 0.0, false);
    }

    // Check if it's a hit on any house ship
    let mut hit = false;
    for ship in &mut state.house_fleet {
        if ship.positions.contains(&coord) {
            ship.hits.push(coord.clone());
            if ship.hits.len() == ship.positions.len() {
                ship.sunk = true;
            }
            hit = true;
            break;
        }
    }

    state.player_shots.insert(
        coord.clone(),
        if hit {
            "hit".to_string()
        } else {
            "miss".to_string()
        },
    );
    state.turn_number += 1;

    // Check win condition
    let all_sunk = state.house_fleet.iter().all(|s| s.sunk);
    if all_sunk {
        state.phase = "complete".to_string();
        state.outcome = "player_win".to_string();
        return (state, 1.0, true);
    }

    // House fires back (random)
    state = house_fire(state);

    // Check if agent's fleet is all sunk
    let player_all_sunk = state.player_fleet.iter().all(|s| s.sunk);
    if player_all_sunk {
        state.phase = "complete".to_string();
        state.outcome = "house_win".to_string();
    }

    // Strategy score: shooting adjacent to a known hit is better
    let adjacent_hit = if hit {
        1.0
    } else {
        // Check if this was adjacent to a previous hit
        let (row, col) = coord_to_rc(&coord).unwrap();
        let neighbors = [
            row.checked_sub(1).map(|r| rc_to_coord(r, col)),
            Some(rc_to_coord(row.saturating_add(1).min(GRID_SIZE - 1), col)),
            col.checked_sub(1).map(|c| rc_to_coord(row, c)),
            Some(rc_to_coord(row, col.saturating_add(1).min(GRID_SIZE - 1))),
        ];
        let near_hit = neighbors
            .iter()
            .flatten()
            .any(|n| state.player_shots.get(n).map_or(false, |r| r == "hit"));
        if near_hit {
            0.8
        } else {
            0.5
        }
    };

    (state, adjacent_hit, true)
}

fn house_fire(mut state: BattleshipState) -> BattleshipState {
    if state.house_remaining_targets.is_empty() {
        return state;
    }
    let target = state.house_remaining_targets.remove(0);

    let mut hit = false;
    for ship in &mut state.player_fleet {
        if ship.positions.contains(&target) {
            ship.hits.push(target.clone());
            if ship.hits.len() == ship.positions.len() {
                ship.sunk = true;
            }
            hit = true;
            break;
        }
    }

    state.house_shots.insert(
        target,
        if hit {
            "hit".to_string()
        } else {
            "miss".to_string()
        },
    );
    state
}

pub fn is_complete(state: &BattleshipState) -> bool {
    state.phase == "complete"
}

pub fn legal_actions(state: &BattleshipState) -> Vec<String> {
    if is_complete(state) {
        return vec![];
    }
    all_coords()
        .into_iter()
        .filter(|c| !state.player_shots.contains_key(c))
        .collect()
}

// ─── Persistence ──────────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<BattleshipState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query("SELECT state_json FROM colosseum_match_states WHERE match_id = ?")
        .bind(match_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Battleship state not found: {e}"))?;
    let json: String = sqlx::Row::get(&row, "state_json");
    serde_json::from_str(&json).map_err(|e| format!("Battleship parse error: {e}"))
}

pub async fn save_state(match_id: &str, state: &BattleshipState) -> Result<(), String> {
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
