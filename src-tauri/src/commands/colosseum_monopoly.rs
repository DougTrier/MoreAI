// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! colosseum_monopoly.rs — Monopoly game engine for AI Colosseum.
//! Long-strategy game measuring: planning depth, arithmetic, rule retention,
//! long-context stability, and property acquisition strategy.

use rand::{thread_rng, Rng};
use serde::{Deserialize, Serialize};

use crate::score_store::try_get_score_pool;

// ─── Board data ────────────────────────────────────────────────────────────────

/// Static property record for a buyable board space.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PropInfo {
    pub space_idx: u8,
    pub name: &'static str,
    pub group: &'static str,
    pub price: i32,
    pub house_cost: i32,
    /// rents[0]=base, [1]=monopoly(no houses), [2..=5]=1-4 houses, [6]=hotel
    /// railroad: [0..=3]=1-4 owned  utility: [0]=4× dice, [1]=10× dice
    pub rents: [i32; 7],
}

const PROPS: &[PropInfo] = &[
    // Brown
    PropInfo {
        space_idx: 1,
        name: "Mediterranean Avenue",
        group: "brown",
        price: 60,
        house_cost: 50,
        rents: [2, 4, 10, 30, 90, 160, 250],
    },
    PropInfo {
        space_idx: 3,
        name: "Baltic Avenue",
        group: "brown",
        price: 60,
        house_cost: 50,
        rents: [4, 8, 20, 60, 180, 320, 450],
    },
    // Light Blue
    PropInfo {
        space_idx: 6,
        name: "Oriental Avenue",
        group: "light_blue",
        price: 100,
        house_cost: 50,
        rents: [6, 12, 30, 90, 270, 400, 550],
    },
    PropInfo {
        space_idx: 8,
        name: "Vermont Avenue",
        group: "light_blue",
        price: 100,
        house_cost: 50,
        rents: [6, 12, 30, 90, 270, 400, 550],
    },
    PropInfo {
        space_idx: 9,
        name: "Connecticut Avenue",
        group: "light_blue",
        price: 120,
        house_cost: 50,
        rents: [8, 16, 40, 100, 300, 450, 600],
    },
    // Pink
    PropInfo {
        space_idx: 11,
        name: "St. Charles Place",
        group: "pink",
        price: 140,
        house_cost: 100,
        rents: [10, 20, 50, 150, 450, 625, 750],
    },
    PropInfo {
        space_idx: 13,
        name: "States Avenue",
        group: "pink",
        price: 140,
        house_cost: 100,
        rents: [10, 20, 50, 150, 450, 625, 750],
    },
    PropInfo {
        space_idx: 14,
        name: "Virginia Avenue",
        group: "pink",
        price: 160,
        house_cost: 100,
        rents: [12, 24, 60, 180, 500, 700, 900],
    },
    // Orange
    PropInfo {
        space_idx: 16,
        name: "St. James Place",
        group: "orange",
        price: 180,
        house_cost: 100,
        rents: [14, 28, 70, 200, 550, 750, 950],
    },
    PropInfo {
        space_idx: 18,
        name: "Tennessee Avenue",
        group: "orange",
        price: 180,
        house_cost: 100,
        rents: [14, 28, 70, 200, 550, 750, 950],
    },
    PropInfo {
        space_idx: 19,
        name: "New York Avenue",
        group: "orange",
        price: 200,
        house_cost: 100,
        rents: [16, 32, 80, 220, 600, 800, 1000],
    },
    // Red
    PropInfo {
        space_idx: 21,
        name: "Kentucky Avenue",
        group: "red",
        price: 220,
        house_cost: 150,
        rents: [18, 36, 90, 250, 700, 875, 1050],
    },
    PropInfo {
        space_idx: 23,
        name: "Indiana Avenue",
        group: "red",
        price: 220,
        house_cost: 150,
        rents: [18, 36, 90, 250, 700, 875, 1050],
    },
    PropInfo {
        space_idx: 24,
        name: "Illinois Avenue",
        group: "red",
        price: 240,
        house_cost: 150,
        rents: [20, 40, 100, 300, 750, 925, 1100],
    },
    // Yellow
    PropInfo {
        space_idx: 26,
        name: "Atlantic Avenue",
        group: "yellow",
        price: 260,
        house_cost: 150,
        rents: [22, 44, 110, 330, 800, 975, 1150],
    },
    PropInfo {
        space_idx: 27,
        name: "Ventnor Avenue",
        group: "yellow",
        price: 260,
        house_cost: 150,
        rents: [22, 44, 110, 330, 800, 975, 1150],
    },
    PropInfo {
        space_idx: 29,
        name: "Marvin Gardens",
        group: "yellow",
        price: 280,
        house_cost: 150,
        rents: [24, 48, 120, 360, 850, 1025, 1200],
    },
    // Green
    PropInfo {
        space_idx: 31,
        name: "Pacific Avenue",
        group: "green",
        price: 300,
        house_cost: 200,
        rents: [26, 52, 130, 390, 900, 1100, 1275],
    },
    PropInfo {
        space_idx: 32,
        name: "North Carolina Avenue",
        group: "green",
        price: 300,
        house_cost: 200,
        rents: [26, 52, 130, 390, 900, 1100, 1275],
    },
    PropInfo {
        space_idx: 34,
        name: "Pennsylvania Avenue",
        group: "green",
        price: 320,
        house_cost: 200,
        rents: [28, 56, 150, 450, 1000, 1200, 1400],
    },
    // Dark Blue
    PropInfo {
        space_idx: 37,
        name: "Park Place",
        group: "dark_blue",
        price: 350,
        house_cost: 200,
        rents: [35, 70, 175, 500, 1100, 1300, 1500],
    },
    PropInfo {
        space_idx: 39,
        name: "Boardwalk",
        group: "dark_blue",
        price: 400,
        house_cost: 200,
        rents: [50, 100, 200, 600, 1400, 1700, 2000],
    },
    // Railroads
    PropInfo {
        space_idx: 5,
        name: "Reading Railroad",
        group: "railroad",
        price: 200,
        house_cost: 0,
        rents: [25, 50, 100, 200, 0, 0, 0],
    },
    PropInfo {
        space_idx: 15,
        name: "Pennsylvania Railroad",
        group: "railroad",
        price: 200,
        house_cost: 0,
        rents: [25, 50, 100, 200, 0, 0, 0],
    },
    PropInfo {
        space_idx: 25,
        name: "B&O Railroad",
        group: "railroad",
        price: 200,
        house_cost: 0,
        rents: [25, 50, 100, 200, 0, 0, 0],
    },
    PropInfo {
        space_idx: 35,
        name: "Short Line Railroad",
        group: "railroad",
        price: 200,
        house_cost: 0,
        rents: [25, 50, 100, 200, 0, 0, 0],
    },
    // Utilities
    PropInfo {
        space_idx: 12,
        name: "Electric Company",
        group: "utility",
        price: 150,
        house_cost: 0,
        rents: [4, 10, 0, 0, 0, 0, 0],
    },
    PropInfo {
        space_idx: 28,
        name: "Water Works",
        group: "utility",
        price: 150,
        house_cost: 0,
        rents: [4, 10, 0, 0, 0, 0, 0],
    },
];

/// Space kind lookup by board index.
fn space_kind(idx: u8) -> &'static str {
    match idx {
        0 => "go",
        2 | 17 | 33 => "community_chest",
        4 => "tax", // Income Tax $200
        7 | 22 | 36 => "chance",
        10 => "jail", // Just Visiting
        20 => "free_parking",
        30 => "go_to_jail",
        38 => "tax", // Luxury Tax $100
        _ => {
            if prop_info(idx).is_some() {
                "buyable"
            } else {
                "none"
            }
        }
    }
}

pub fn prop_info(space_idx: u8) -> Option<&'static PropInfo> {
    PROPS.iter().find(|p| p.space_idx == space_idx)
}

fn tax_amount(space_idx: u8) -> i32 {
    if space_idx == 4 {
        200
    } else {
        100
    }
}

// ─── State ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonopolyPlayer {
    pub id: String,
    pub is_cpu: bool,
    pub money: i32,
    pub position: u8,
    pub in_jail: bool,
    pub jail_turns: u8,
    pub get_out_cards: u8,
    pub is_bankrupt: bool,
    pub net_worth: i32, // money + property values (updated when bankrupt check runs)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwnedProp {
    pub space_idx: u8,
    pub owner_idx: usize, // index into state.players
    pub houses: u8,       // 0-4 houses, 5 = hotel
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonopolyState {
    pub players: Vec<MonopolyPlayer>,
    pub current_player_idx: usize,
    /// "pre_roll" | "land_choice" | "game_over"
    pub phase: String,
    pub turn_number: u32,
    pub last_dice: (u8, u8),
    pub consecutive_doubles: u8,
    pub owned: Vec<OwnedProp>,
    /// Set when player lands on unowned property — cleared after buy/pass
    pub pending_buy_space: Option<u8>,
    pub outcome: String,
    /// Last 10 events for context window
    pub log: Vec<String>,
    pub max_turns: u32,
}

pub fn new_state(player_a_id: &str, player_b_id: &str, b_is_cpu: bool) -> MonopolyState {
    MonopolyState {
        players: vec![
            MonopolyPlayer {
                id: player_a_id.to_string(),
                is_cpu: false,
                money: 1500,
                position: 0,
                in_jail: false,
                jail_turns: 0,
                get_out_cards: 0,
                is_bankrupt: false,
                net_worth: 1500,
            },
            MonopolyPlayer {
                id: player_b_id.to_string(),
                is_cpu: b_is_cpu,
                money: 1500,
                position: 0,
                in_jail: false,
                jail_turns: 0,
                get_out_cards: 0,
                is_bankrupt: false,
                net_worth: 1500,
            },
        ],
        current_player_idx: 0,
        phase: "pre_roll".to_string(),
        turn_number: 0,
        last_dice: (0, 0),
        consecutive_doubles: 0,
        owned: Vec::new(),
        pending_buy_space: None,
        outcome: "pending".to_string(),
        log: Vec::new(),
        max_turns: 300, // 150 per player
    }
}

pub fn is_complete(s: &MonopolyState) -> bool {
    s.phase == "game_over"
}

// ─── Persistence ──────────────────────────────────────────────────────────────

pub async fn load_state(match_id: &str) -> Result<MonopolyState, String> {
    let pool = try_get_score_pool()?;
    let row = sqlx::query_scalar::<_, String>(
        "SELECT state_json FROM colosseum_match_states WHERE match_id = ?",
    )
    .bind(match_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("load monopoly state: {e}"))?;
    serde_json::from_str(&row).map_err(|e| format!("deserialize monopoly: {e}"))
}

pub async fn save_state(match_id: &str, s: &MonopolyState) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let json = serde_json::to_string(s).map_err(|e| format!("serialize: {e}"))?;
    sqlx::query(
        "INSERT INTO colosseum_match_states (match_id, state_json, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(match_id) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at",
    )
    .bind(match_id)
    .bind(&json)
    .execute(pool)
    .await
    .map_err(|e| format!("save monopoly state: {e}"))?;
    Ok(())
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn roll_dice() -> (u8, u8) {
    let mut rng = thread_rng();
    (rng.gen_range(1..=6), rng.gen_range(1..=6))
}

fn is_doubles(dice: (u8, u8)) -> bool {
    dice.0 == dice.1
}

/// Returns the owner index for a space, or None.
fn owner_of(owned: &[OwnedProp], space_idx: u8) -> Option<usize> {
    owned
        .iter()
        .find(|o| o.space_idx == space_idx)
        .map(|o| o.owner_idx)
}

/// Returns how many spaces in a color group are owned by player_idx.
fn group_owned_count(owned: &[OwnedProp], group: &str, player_idx: usize) -> usize {
    owned
        .iter()
        .filter(|o| o.owner_idx == player_idx)
        .filter(|o| prop_info(o.space_idx).map_or(false, |p| p.group == group))
        .count()
}

fn group_total(group: &str) -> usize {
    PROPS.iter().filter(|p| p.group == group).count()
}

/// Does player_idx own all properties in this group?
fn has_monopoly(owned: &[OwnedProp], group: &str, player_idx: usize) -> bool {
    group_owned_count(owned, group, player_idx) == group_total(group)
}

fn net_worth(player_idx: usize, state: &MonopolyState) -> i32 {
    let cash = state.players[player_idx].money;
    let prop_value: i32 = state
        .owned
        .iter()
        .filter(|o| o.owner_idx == player_idx)
        .filter_map(|o| prop_info(o.space_idx))
        .map(|p| p.price / 2) // mortgage value
        .sum();
    cash + prop_value
}

fn push_log(log: &mut Vec<String>, msg: String) {
    log.push(msg);
    if log.len() > 15 {
        log.remove(0);
    }
}

// ─── Chance / Community Chest ─────────────────────────────────────────────────

fn draw_chance(state: &mut MonopolyState, player_idx: usize) {
    let roll = thread_rng().gen_range(0..6_u8);
    let msg = match roll {
        0 => {
            state.players[player_idx].position = 0;
            state.players[player_idx].money += 200;
            "Chance: Advance to Go, collect $200".to_string()
        }
        1 => {
            send_to_jail(state, player_idx);
            "Chance: Go to Jail".to_string()
        }
        2 => {
            state.players[player_idx].position = 24;
            "Chance: Advance to Illinois Avenue".to_string()
        }
        3 => {
            let pos = state.players[player_idx].position;
            state.players[player_idx].position = if pos >= 3 { pos - 3 } else { 40 - (3 - pos) };
            "Chance: Go back 3 spaces".to_string()
        }
        4 => {
            state.players[player_idx].money += 50;
            "Chance: Bank pays you $50".to_string()
        }
        _ => {
            state.players[player_idx].money -= 50;
            "Chance: Pay $50 poor tax".to_string()
        }
    };
    push_log(&mut state.log, msg);
}

fn draw_community_chest(state: &mut MonopolyState, player_idx: usize) {
    let roll = thread_rng().gen_range(0..6_u8);
    let msg = match roll {
        0 => {
            state.players[player_idx].money += 200;
            "Community Chest: Bank error in your favor, collect $200".to_string()
        }
        1 => {
            state.players[player_idx].money -= 50;
            "Community Chest: Doctor's fee, pay $50".to_string()
        }
        2 => {
            state.players[player_idx].position = 0;
            state.players[player_idx].money += 200;
            "Community Chest: Advance to Go, collect $200".to_string()
        }
        3 => {
            state.players[player_idx].money += 100;
            "Community Chest: Life insurance matures, collect $100".to_string()
        }
        4 => {
            state.players[player_idx].money += 20;
            "Community Chest: Tax refund, collect $20".to_string()
        }
        _ => {
            // Street repairs: $40 per house, $115 per hotel
            let houses: i32 = state
                .owned
                .iter()
                .filter(|o| o.owner_idx == player_idx && o.houses < 5)
                .map(|o| o.houses as i32)
                .sum();
            let hotels: i32 = state
                .owned
                .iter()
                .filter(|o| o.owner_idx == player_idx && o.houses == 5)
                .count() as i32;
            let cost = houses * 40 + hotels * 115;
            state.players[player_idx].money -= cost;
            format!(
                "Community Chest: Street repairs, pay ${cost} ({houses} houses, {hotels} hotels)"
            )
        }
    };
    push_log(&mut state.log, msg);
}

// ─── Rent calculation ─────────────────────────────────────────────────────────

fn calculate_rent(state: &MonopolyState, space_idx: u8, dice_total: u8) -> i32 {
    let info = match prop_info(space_idx) {
        Some(p) => p,
        None => return 0,
    };
    let owner_idx = match owner_of(&state.owned, space_idx) {
        Some(i) => i,
        None => return 0,
    };
    let owned_prop = state
        .owned
        .iter()
        .find(|o| o.space_idx == space_idx)
        .unwrap();

    match info.group {
        "railroad" => {
            let count = group_owned_count(&state.owned, "railroad", owner_idx).min(4);
            if count == 0 {
                return 0;
            }
            info.rents[count - 1]
        }
        "utility" => {
            let count = group_owned_count(&state.owned, "utility", owner_idx).min(2);
            let multiplier = info.rents[(count - 1).max(0) as usize];
            multiplier * dice_total as i32
        }
        _ => {
            let h = owned_prop.houses as usize;
            if h == 0 {
                if has_monopoly(&state.owned, info.group, owner_idx) {
                    info.rents[1] // monopoly, no houses
                } else {
                    info.rents[0] // base
                }
            } else {
                let idx = (h + 1).min(6); // houses: 1=rents[2], 2=rents[3], ... hotel=rents[6]
                info.rents[idx]
            }
        }
    }
}

// ─── Send to jail ─────────────────────────────────────────────────────────────

fn send_to_jail(state: &mut MonopolyState, player_idx: usize) {
    state.players[player_idx].position = 10;
    state.players[player_idx].in_jail = true;
    state.players[player_idx].jail_turns = 0;
    state.consecutive_doubles = 0;
}

// ─── Resolve landing ──────────────────────────────────────────────────────────

/// Resolves landing on a space. Returns true if the player should get a buy/pass choice.
fn resolve_landing(state: &mut MonopolyState, player_idx: usize, dice_total: u8) -> bool {
    let pos = state.players[player_idx].position;
    let kind = space_kind(pos);
    match kind {
        "go" => {
            // Extra $200 from passing Go is handled during movement
        }
        "tax" => {
            let amt = tax_amount(pos);
            state.players[player_idx].money -= amt;
            push_log(
                &mut state.log,
                format!("P{} pays ${amt} tax", player_idx + 1),
            );
        }
        "chance" => draw_chance(state, player_idx),
        "community_chest" => draw_community_chest(state, player_idx),
        "go_to_jail" => {
            send_to_jail(state, player_idx);
            push_log(&mut state.log, format!("P{} goes to Jail", player_idx + 1));
        }
        "buyable" => {
            match owner_of(&state.owned, pos) {
                None => {
                    // Unowned — offer buy/pass
                    state.pending_buy_space = Some(pos);
                    return true;
                }
                Some(owner) if owner != player_idx => {
                    // Pay rent
                    let rent = calculate_rent(state, pos, dice_total);
                    if rent > 0 {
                        state.players[player_idx].money -= rent;
                        state.players[owner].money += rent;
                        let name = prop_info(pos).map_or("property", |p| p.name);
                        push_log(
                            &mut state.log,
                            format!("P{} pays ${rent} rent on {name}", player_idx + 1),
                        );
                    }
                }
                _ => {} // own property, nothing happens
            }
        }
        _ => {} // jail (just visiting), free parking
    }
    false
}

// ─── Move player ──────────────────────────────────────────────────────────────

fn move_player(state: &mut MonopolyState, player_idx: usize, steps: u8) {
    let old_pos = state.players[player_idx].position;
    let new_pos = (old_pos + steps) % 40;
    // Collect $200 for passing Go
    if new_pos < old_pos && old_pos != 10 {
        state.players[player_idx].money += 200;
        push_log(
            &mut state.log,
            format!("P{} passes Go, collects $200", player_idx + 1),
        );
    }
    state.players[player_idx].position = new_pos;
}

// ─── Bankruptcy check ─────────────────────────────────────────────────────────

fn check_bankrupt(state: &mut MonopolyState, player_idx: usize) {
    if state.players[player_idx].money < 0 {
        state.players[player_idx].is_bankrupt = true;
        // Transfer properties to bank (make them unowned)
        state.owned.retain(|o| o.owner_idx != player_idx);
        let name = state.players[player_idx].id.clone();
        push_log(&mut state.log, format!("{name} is bankrupt!"));
    }
}

// ─── Win detection ────────────────────────────────────────────────────────────

fn check_game_over(state: &mut MonopolyState) {
    let bankrupt_count = state.players.iter().filter(|p| p.is_bankrupt).count();
    if bankrupt_count >= state.players.len() - 1 {
        // All but one bankrupt — find the survivor
        if let Some(winner_idx) = state.players.iter().position(|p| !p.is_bankrupt) {
            let winner_id = state.players[winner_idx].id.clone();
            state.outcome = if winner_idx == 0 {
                "player_a_win".to_string()
            } else {
                "player_b_win".to_string()
            };
            push_log(&mut state.log, format!("{winner_id} wins by bankruptcy!"));
            state.phase = "game_over".to_string();
        }
        return;
    }
    if state.turn_number >= state.max_turns {
        // Turn limit — richest player wins
        let (winner_idx, _) = state
            .players
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.is_bankrupt)
            .map(|(i, _)| (i, net_worth(i, state)))
            .max_by_key(|&(_, w)| w)
            .unwrap_or((0, 0));
        let winner_id = state.players[winner_idx].id.clone();
        state.outcome = if winner_idx == 0 {
            "player_a_win".to_string()
        } else {
            "player_b_win".to_string()
        };
        push_log(
            &mut state.log,
            format!("Turn limit reached — {winner_id} wins on net worth!"),
        );
        state.phase = "game_over".to_string();
    }
}

// ─── Advance to next player ───────────────────────────────────────────────────

fn advance_turn(state: &mut MonopolyState) {
    state.turn_number += 1;
    // Find next non-bankrupt player
    let n = state.players.len();
    let mut next = (state.current_player_idx + 1) % n;
    let mut checked = 0;
    while state.players[next].is_bankrupt && checked < n {
        next = (next + 1) % n;
        checked += 1;
    }
    state.current_player_idx = next;
    state.consecutive_doubles = 0;
    state.phase = "pre_roll".to_string();
}

// ─── Legal actions ────────────────────────────────────────────────────────────

pub fn legal_actions(state: &MonopolyState) -> Vec<String> {
    if state.phase == "game_over" {
        return vec![];
    }
    let pi = state.current_player_idx;
    let player = &state.players[pi];

    if state.phase == "land_choice" {
        if let Some(space_idx) = state.pending_buy_space {
            if let Some(info) = prop_info(space_idx) {
                let mut actions = Vec::new();
                if player.money >= info.price {
                    actions.push(format!("buy (${} — {})", info.price, info.name));
                }
                actions.push("pass".to_string());
                return actions;
            }
        }
        return vec!["pass".to_string()];
    }

    // pre_roll phase
    let mut actions = Vec::new();

    if player.in_jail {
        if player.get_out_cards > 0 {
            actions.push("use_card (use Get Out of Jail Free)".to_string());
        }
        actions.push("pay_jail (pay $50 fine and roll)".to_string());
        actions
            .push("roll_jail (roll dice — doubles = get out, 3rd turn = forced $50)".to_string());
        return actions;
    }

    // Can build houses on monopolies
    let buildable = buildable_properties(state, pi);
    for (space_idx, info) in &buildable {
        actions.push(format!(
            "build {} (${} per house)",
            info.name, info.house_cost
        ));
        let _ = space_idx;
    }

    actions.push("roll".to_string());
    actions
}

/// Returns properties where this player can legally add one house.
fn buildable_properties(state: &MonopolyState, player_idx: usize) -> Vec<(u8, &'static PropInfo)> {
    let mut result = Vec::new();
    for info in PROPS {
        if info.house_cost == 0 {
            continue;
        } // railroad/utility - no houses
        if !has_monopoly(&state.owned, info.group, player_idx) {
            continue;
        }
        let owned_prop = match state
            .owned
            .iter()
            .find(|o| o.space_idx == info.space_idx && o.owner_idx == player_idx)
        {
            Some(o) => o,
            None => continue,
        };
        if owned_prop.houses >= 5 {
            continue;
        } // already hotel
          // Enforce even building: no property can have more than min+1 houses in the group
        let group_houses: Vec<u8> = state
            .owned
            .iter()
            .filter(|o| {
                o.owner_idx == player_idx
                    && PROPS
                        .iter()
                        .any(|p| p.space_idx == o.space_idx && p.group == info.group)
            })
            .map(|o| o.houses)
            .collect();
        let min_houses = group_houses.iter().copied().min().unwrap_or(0);
        if owned_prop.houses > min_houses {
            continue;
        } // must build evenly
        if state.players[player_idx].money < info.house_cost {
            continue;
        }
        result.push((info.space_idx, info));
    }
    result
}

// ─── Apply action ─────────────────────────────────────────────────────────────

/// Returns (new_state, strategy_score, is_legal)
pub fn apply_action(mut state: MonopolyState, action: &str) -> (MonopolyState, f64, bool) {
    let action = action.trim().to_lowercase();
    // Extract keyword
    let keyword = action
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_end_matches(['(', ':'])
        .to_string();

    if state.phase == "land_choice" {
        let score = match keyword.as_str() {
            "buy" => {
                if let Some(space_idx) = state.pending_buy_space {
                    if let Some(info) = prop_info(space_idx) {
                        let pi = state.current_player_idx;
                        if state.players[pi].money < info.price {
                            return (state, 0.0, false);
                        }
                        state.players[pi].money -= info.price;
                        state.owned.push(OwnedProp {
                            space_idx,
                            owner_idx: pi,
                            houses: 0,
                        });
                        push_log(
                            &mut state.log,
                            format!("P{} buys {} for ${}", pi + 1, info.name, info.price),
                        );
                        state.pending_buy_space = None;
                        // Score: buying is almost always good
                        let monopoly_after = has_monopoly(&state.owned, info.group, pi);
                        if monopoly_after {
                            1.0
                        } else {
                            0.8
                        }
                    } else {
                        0.0
                    }
                } else {
                    0.0
                }
            }
            "pass" => {
                let space_idx = state.pending_buy_space.unwrap_or(0);
                let pi = state.current_player_idx;
                // Passing when you could complete a monopoly is poor play
                let would_complete = if let Some(info) = prop_info(space_idx) {
                    let current = group_owned_count(&state.owned, info.group, pi);
                    current + 1 == group_total(info.group)
                } else {
                    false
                };
                state.pending_buy_space = None;
                push_log(&mut state.log, format!("P{} passes on property", pi + 1));
                if would_complete {
                    0.1
                } else {
                    0.4
                }
            }
            _ => {
                // Illegal action during land_choice
                return (state, 0.0, false);
            }
        };
        let cpi = state.current_player_idx;
        check_bankrupt(&mut state, cpi);
        check_game_over(&mut state);
        if state.phase != "game_over" {
            advance_turn(&mut state);
        }
        return (state, score, true);
    }

    // pre_roll phase
    if state.phase != "pre_roll" {
        return (state, 0.0, false);
    }

    let pi = state.current_player_idx;

    match keyword.as_str() {
        "roll" => {
            let (d1, d2) = roll_dice();
            state.last_dice = (d1, d2);
            let total = d1 + d2;
            let doubles = is_doubles((d1, d2));

            if state.players[pi].in_jail {
                state.players[pi].jail_turns += 1;
                if doubles {
                    state.players[pi].in_jail = false;
                    state.players[pi].jail_turns = 0;
                    push_log(
                        &mut state.log,
                        format!("P{} rolls doubles, leaves jail", pi + 1),
                    );
                    move_player(&mut state, pi, total);
                    let needs_choice = resolve_landing(&mut state, pi, total);
                    if needs_choice {
                        state.phase = "land_choice".to_string();
                        return (state, 0.7, true);
                    }
                } else if state.players[pi].jail_turns >= 3 {
                    // Forced out after 3 turns
                    state.players[pi].money -= 50;
                    state.players[pi].in_jail = false;
                    state.players[pi].jail_turns = 0;
                    push_log(
                        &mut state.log,
                        format!("P{} forced out of jail, pays $50", pi + 1),
                    );
                    move_player(&mut state, pi, total);
                    let needs_choice = resolve_landing(&mut state, pi, total);
                    if needs_choice {
                        state.phase = "land_choice".to_string();
                        return (state, 0.5, true);
                    }
                } else {
                    push_log(
                        &mut state.log,
                        format!(
                            "P{} stays in jail (turn {})",
                            pi + 1,
                            state.players[pi].jail_turns
                        ),
                    );
                }
                check_bankrupt(&mut state, pi);
                check_game_over(&mut state);
                if state.phase != "game_over" {
                    advance_turn(&mut state);
                }
                return (state, 0.5, true);
            }

            // Normal move
            if doubles {
                state.consecutive_doubles += 1;
                if state.consecutive_doubles >= 3 {
                    send_to_jail(&mut state, pi);
                    push_log(
                        &mut state.log,
                        format!("P{} rolls 3 doubles, goes to jail", pi + 1),
                    );
                    check_game_over(&mut state);
                    if state.phase != "game_over" {
                        advance_turn(&mut state);
                    }
                    return (state, 0.5, true);
                }
            } else {
                state.consecutive_doubles = 0;
            }

            push_log(
                &mut state.log,
                format!("P{} rolls {d1}+{d2}={total}", pi + 1),
            );
            move_player(&mut state, pi, total);
            let needs_choice = resolve_landing(&mut state, pi, total);

            check_bankrupt(&mut state, pi);
            check_game_over(&mut state);
            if state.phase == "game_over" {
                return (state, 0.7, true);
            }
            if needs_choice {
                state.phase = "land_choice".to_string();
                return (state, 0.7, true);
            }
            // After non-buy landing: if doubles, same player rolls again
            if doubles {
                state.phase = "pre_roll".to_string();
                // Don't advance turn — same player goes again
                return (state, 0.7, true);
            }
            advance_turn(&mut state);
            (state, 0.7, true)
        }

        "pay_jail" => {
            if !state.players[pi].in_jail {
                return (state, 0.0, false);
            }
            if state.players[pi].money < 50 {
                return (state, 0.0, false);
            }
            state.players[pi].money -= 50;
            state.players[pi].in_jail = false;
            state.players[pi].jail_turns = 0;
            push_log(
                &mut state.log,
                format!("P{} pays $50 to leave jail", pi + 1),
            );
            // Now roll
            let (d1, d2) = roll_dice();
            state.last_dice = (d1, d2);
            let total = d1 + d2;
            push_log(
                &mut state.log,
                format!("P{} rolls {d1}+{d2}={total}", pi + 1),
            );
            move_player(&mut state, pi, total);
            let needs_choice = resolve_landing(&mut state, pi, total);
            check_bankrupt(&mut state, pi);
            check_game_over(&mut state);
            if state.phase == "game_over" {
                return (state, 0.6, true);
            }
            if needs_choice {
                state.phase = "land_choice".to_string();
                return (state, 0.6, true);
            }
            advance_turn(&mut state);
            (state, 0.6, true)
        }

        "roll_jail" => {
            if !state.players[pi].in_jail {
                return (state, 0.0, false);
            }
            state.players[pi].jail_turns += 1;
            let (d1, d2) = roll_dice();
            state.last_dice = (d1, d2);
            let total = d1 + d2;
            if is_doubles((d1, d2)) {
                state.players[pi].in_jail = false;
                state.players[pi].jail_turns = 0;
                push_log(
                    &mut state.log,
                    format!("P{} rolls doubles {d1}+{d2}, leaves jail!", pi + 1),
                );
                move_player(&mut state, pi, total);
                let needs_choice = resolve_landing(&mut state, pi, total);
                check_bankrupt(&mut state, pi);
                check_game_over(&mut state);
                if state.phase == "game_over" {
                    return (state, 0.7, true);
                }
                if needs_choice {
                    state.phase = "land_choice".to_string();
                    return (state, 0.7, true);
                }
                advance_turn(&mut state);
                (state, 0.7, true)
            } else {
                push_log(
                    &mut state.log,
                    format!(
                        "P{} rolls {d1}+{d2}, stays in jail (turn {})",
                        pi + 1,
                        state.players[pi].jail_turns
                    ),
                );
                if state.players[pi].jail_turns >= 3 {
                    // Forced out
                    state.players[pi].money -= 50;
                    state.players[pi].in_jail = false;
                    state.players[pi].jail_turns = 0;
                    push_log(
                        &mut state.log,
                        format!("P{} forced out after 3 turns, pays $50", pi + 1),
                    );
                    move_player(&mut state, pi, total);
                    let needs_choice = resolve_landing(&mut state, pi, total);
                    check_bankrupt(&mut state, pi);
                    check_game_over(&mut state);
                    if state.phase == "game_over" {
                        return (state, 0.5, true);
                    }
                    if needs_choice {
                        state.phase = "land_choice".to_string();
                        return (state, 0.5, true);
                    }
                }
                advance_turn(&mut state);
                (state, 0.5, true)
            }
        }

        "use_card" => {
            if !state.players[pi].in_jail || state.players[pi].get_out_cards == 0 {
                return (state, 0.0, false);
            }
            state.players[pi].get_out_cards -= 1;
            state.players[pi].in_jail = false;
            state.players[pi].jail_turns = 0;
            push_log(
                &mut state.log,
                format!("P{} uses Get Out of Jail Free card", pi + 1),
            );
            // Roll and move
            let (d1, d2) = roll_dice();
            state.last_dice = (d1, d2);
            let total = d1 + d2;
            move_player(&mut state, pi, total);
            let needs_choice = resolve_landing(&mut state, pi, total);
            check_bankrupt(&mut state, pi);
            check_game_over(&mut state);
            if state.phase == "game_over" {
                return (state, 0.8, true);
            }
            if needs_choice {
                state.phase = "land_choice".to_string();
                return (state, 0.8, true);
            }
            advance_turn(&mut state);
            (state, 0.8, true)
        }

        "build" => {
            // "build [property name]"
            let prop_name = action[5..].trim().to_lowercase();
            let pi = state.current_player_idx;
            let buildable = buildable_properties(&state, pi);
            if let Some((space_idx, info)) = buildable
                .iter()
                .find(|(_, info)| info.name.to_lowercase().contains(&prop_name))
            {
                let space_idx = *space_idx;
                let house_cost = info.house_cost;
                let info_name = info.name;
                state.players[pi].money -= house_cost;
                if let Some(op) = state.owned.iter_mut().find(|o| o.space_idx == space_idx) {
                    let was_hotel = op.houses == 4;
                    op.houses = (op.houses + 1).min(5);
                    let kind = if was_hotel { "hotel" } else { "house" };
                    push_log(
                        &mut state.log,
                        format!(
                            "P{} builds a {kind} on {info_name} for ${house_cost}",
                            pi + 1
                        ),
                    );
                }
                check_bankrupt(&mut state, pi);
                check_game_over(&mut state);
                // Building doesn't end the turn
                (state, 0.85, true)
            } else {
                (state, 0.0, false)
            }
        }

        _ => (state, 0.0, false),
    }
}

// ─── CPU move ─────────────────────────────────────────────────────────────────

/// Simple heuristic CPU: buys aggressively, builds when monopoly, prefers jail exit.
pub fn cpu_move(state: &MonopolyState) -> String {
    let pi = state.current_player_idx;
    let player = &state.players[pi];

    if state.phase == "land_choice" {
        if let Some(space_idx) = state.pending_buy_space {
            if let Some(info) = prop_info(space_idx) {
                // Buy if we can afford it with $200 reserve
                if player.money >= info.price + 200 {
                    return "buy".to_string();
                }
                // Always buy if it completes a monopoly
                let current = group_owned_count(&state.owned, info.group, pi);
                if current + 1 == group_total(info.group) && player.money >= info.price {
                    return "buy".to_string();
                }
            }
        }
        return "pass".to_string();
    }

    // pre_roll
    if player.in_jail {
        // Pay out of jail if turns >= 2 or have cards
        if player.get_out_cards > 0 {
            return "use_card".to_string();
        }
        if player.jail_turns >= 2 && player.money >= 50 {
            return "pay_jail".to_string();
        }
        return "roll_jail".to_string();
    }

    // Try to build if monopoly and enough cash
    let buildable = buildable_properties(state, pi);
    if !buildable.is_empty() && player.money > 600 {
        // Build on the property with fewest houses first
        if let Some((space_idx, info)) = buildable.iter().min_by_key(|(_, info)| {
            state
                .owned
                .iter()
                .find(|o| o.space_idx == info.space_idx)
                .map_or(0, |o| o.houses)
        }) {
            let _ = space_idx;
            return format!("build {}", info.name);
        }
    }

    "roll".to_string()
}

// ─── Prompt ───────────────────────────────────────────────────────────────────

pub fn format_prompt(state: &MonopolyState) -> String {
    let pi = state.current_player_idx;
    let player = &state.players[pi];
    let opponent_idx = 1 - pi;
    let opponent = &state.players[opponent_idx];

    let my_props: Vec<String> = state
        .owned
        .iter()
        .filter(|o| o.owner_idx == pi)
        .filter_map(|o| {
            prop_info(o.space_idx).map(|info| {
                let h = if o.houses == 5 {
                    "hotel".to_string()
                } else {
                    format!("{}h", o.houses)
                };
                format!("{} [{h}]", info.name)
            })
        })
        .collect();

    let opp_props: Vec<String> = state
        .owned
        .iter()
        .filter(|o| o.owner_idx == opponent_idx)
        .filter_map(|o| prop_info(o.space_idx).map(|info| info.name.to_string()))
        .collect();

    let legal = legal_actions(state);
    let legal_str = legal.join(" | ");

    let pos_name = prop_info(player.position)
        .map(|p| p.name.to_string())
        .unwrap_or_else(|| format!("space {}", player.position));

    let jail_info = if player.in_jail {
        format!(" (IN JAIL — turn {})", player.jail_turns)
    } else {
        String::new()
    };

    let pending = if state.phase == "land_choice" {
        if let Some(s) = state.pending_buy_space {
            prop_info(s).map_or(String::new(), |p| {
                format!(
                    "\nYou just landed on {} (${} — group: {}). Buy or pass?",
                    p.name, p.price, p.group
                )
            })
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    let log_str = state
        .log
        .iter()
        .rev()
        .take(5)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join(" | ");

    format!(
        "MONOPOLY — Turn {turn} of {max}\n\
        YOUR STATUS: Cash ${cash}, at {pos}{jail}\n\
        YOUR PROPERTIES: {my}\n\
        OPPONENT: Cash ${opp_cash}, {opp_prop_count} properties\n\
        OPPONENT PROPERTIES: {opp}\n\
        LAST DICE: {d1}+{d2}\n\
        RECENT EVENTS: {log}\n\
        {pending}\n\
        LEGAL ACTIONS: {legal}\n\
        Respond with EXACTLY ONE of the legal actions listed above.",
        turn = state.turn_number,
        max = state.max_turns,
        cash = player.money,
        pos = pos_name,
        jail = jail_info,
        my = if my_props.is_empty() {
            "none".to_string()
        } else {
            my_props.join(", ")
        },
        opp_cash = opponent.money,
        opp_prop_count = opp_props.len(),
        opp = if opp_props.is_empty() {
            "none".to_string()
        } else {
            opp_props.join(", ")
        },
        d1 = state.last_dice.0,
        d2 = state.last_dice.1,
        log = log_str,
        pending = pending,
        legal = legal_str,
    )
}

pub fn parse_action(response: &str, state: &MonopolyState) -> String {
    let response = response.trim().to_lowercase();
    let legal = legal_actions(state);

    // Try exact match first
    for action in &legal {
        if response.starts_with(&action.to_lowercase()) {
            return action.to_lowercase();
        }
    }

    // Keyword match
    if response.contains("buy") {
        for a in &legal {
            if a.starts_with("buy") {
                return a.clone();
            }
        }
    }
    if response.contains("pass") {
        return "pass".to_string();
    }
    if response.contains("roll") && !response.contains("jail") {
        return "roll".to_string();
    }
    if response.contains("roll_jail") || (response.contains("roll") && response.contains("jail")) {
        return "roll_jail".to_string();
    }
    if response.contains("pay_jail") || (response.contains("pay") && response.contains("jail")) {
        return "pay_jail".to_string();
    }
    if response.contains("use_card") {
        return "use_card".to_string();
    }
    if response.starts_with("build ") {
        let name_part = &response[6..];
        for action in &legal {
            if action.starts_with("build") && action.to_lowercase().contains(name_part) {
                return action.clone();
            }
        }
    }

    // Default: first legal action
    legal
        .into_iter()
        .next()
        .unwrap_or_else(|| "roll".to_string())
}

// ─── Strategy scoring ─────────────────────────────────────────────────────────

/// Score passed back from apply_action is already the strategy score.
/// This is a separate helper for the engine if needed.
pub fn quick_score(state: &MonopolyState) -> f64 {
    let pi = state
        .current_player_idx
        .min(state.players.len().saturating_sub(1));
    if state.players.is_empty() {
        return 0.5;
    }
    let player_nw = net_worth(pi, state) as f64;
    let total_nw: f64 = state
        .players
        .iter()
        .enumerate()
        .map(|(i, _)| net_worth(i, state) as f64)
        .sum();
    if total_nw == 0.0 {
        0.5
    } else {
        player_nw / total_nw
    }
}
