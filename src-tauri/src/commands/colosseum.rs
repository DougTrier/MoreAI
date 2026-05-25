// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! Colosseum — read-side Tauri commands.
//! Phase A–F: list matches, capability cards, arena stats, game catalog,
//! community games folder, and drift curve analytics.

use serde::{Deserialize, Serialize};

use crate::score_store::get_score_pool;

// ── Match record ────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct ColosseumMatchRecord {
    pub id: String,
    pub game_type: String,
    pub variant: String,
    pub match_type: String,
    pub player_a_type: String,
    pub player_a_id: String,
    pub player_b_type: String,
    pub player_b_id: Option<String>,
    pub outcome: String,
    pub total_turns: i64,
    pub total_tokens_a: i64,
    pub total_tokens_b: i64,
    pub illegal_moves_a: i64,
    pub illegal_moves_b: i64,
    pub drift_turn_a: Option<i64>,
    pub duration_ms: i64,
    pub total_cost_usd: f64,
    pub played_at: String,
}

// ── Agent Capability Card ───────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct AgentCapabilityCardRecord {
    pub model_id: String,
    pub planning_score: f64,
    pub rule_retention: f64,
    pub long_context_stable: f64,
    pub hidden_info_score: f64,
    pub arithmetic_score: f64,
    pub correction_recovery: f64,
    pub negotiation_score: f64,
    pub illegal_rate: f64,
    pub drift_turn_avg: Option<f64>,
    pub drift_token_avg: Option<f64>,
    pub true_stable_context: Option<f64>,
    pub matches_played: i64,
    pub last_gauntlet_at: Option<String>,
    pub routing_notes: String,
    pub best_lanes_json: String,
    pub avoid_lanes_json: String,
    pub updated_at: String,
}

// ── Arena stats ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ArenaStats {
    pub total_matches: i64,
    pub agent_agent_matches: i64,
    pub human_agent_matches: i64,
    pub human_human_matches: i64,
    pub models_calibrated: i64,
    pub games_with_data: Vec<GameMatchCount>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GameMatchCount {
    pub game_type: String,
    pub match_count: i64,
}

// ── Game catalog entry ──────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ColosseumGameInfo {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub tier: u8,
    pub primary_cognitive: String,
    pub drift_signal: String,
    pub match_count: i64,
    pub is_builtin: bool,
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_colosseum_matches(
    limit: Option<i64>,
    match_type_filter: Option<String>,
) -> Result<Vec<ColosseumMatchRecord>, String> {
    let pool = get_score_pool();
    let limit = limit.unwrap_or(50).min(200);

    if let Some(mt) = match_type_filter {
        sqlx::query_as::<_, ColosseumMatchRecord>(
            "SELECT id, game_type, variant, match_type, player_a_type, player_a_id,
                    player_b_type, player_b_id, outcome, total_turns,
                    total_tokens_a, total_tokens_b, illegal_moves_a, illegal_moves_b,
                    drift_turn_a, duration_ms, total_cost_usd, played_at
             FROM colosseum_matches WHERE match_type = ?1
             ORDER BY played_at DESC LIMIT ?2",
        )
        .bind(mt)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())
    } else {
        sqlx::query_as::<_, ColosseumMatchRecord>(
            "SELECT id, game_type, variant, match_type, player_a_type, player_a_id,
                    player_b_type, player_b_id, outcome, total_turns,
                    total_tokens_a, total_tokens_b, illegal_moves_a, illegal_moves_b,
                    drift_turn_a, duration_ms, total_cost_usd, played_at
             FROM colosseum_matches ORDER BY played_at DESC LIMIT ?1",
        )
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn list_agent_capability_cards() -> Result<Vec<AgentCapabilityCardRecord>, String> {
    let pool = get_score_pool();
    sqlx::query_as::<_, AgentCapabilityCardRecord>(
        "SELECT model_id, planning_score, rule_retention, long_context_stable,
                hidden_info_score, arithmetic_score, correction_recovery, negotiation_score,
                illegal_rate,
                CAST(drift_turn_avg    AS REAL) AS drift_turn_avg,
                CAST(drift_token_avg   AS REAL) AS drift_token_avg,
                CAST(true_stable_context AS REAL) AS true_stable_context,
                matches_played, last_gauntlet_at, routing_notes,
                best_lanes_json, avoid_lanes_json, updated_at
         FROM agent_capability_cards ORDER BY matches_played DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_agent_capability_card(
    model_id: String,
) -> Result<Option<AgentCapabilityCardRecord>, String> {
    let pool = get_score_pool();
    sqlx::query_as::<_, AgentCapabilityCardRecord>(
        "SELECT model_id, planning_score, rule_retention, long_context_stable,
                hidden_info_score, arithmetic_score, correction_recovery, negotiation_score,
                illegal_rate,
                CAST(drift_turn_avg    AS REAL) AS drift_turn_avg,
                CAST(drift_token_avg   AS REAL) AS drift_token_avg,
                CAST(true_stable_context AS REAL) AS true_stable_context,
                matches_played, last_gauntlet_at, routing_notes,
                best_lanes_json, avoid_lanes_json, updated_at
         FROM agent_capability_cards WHERE model_id = ?1",
    )
    .bind(&model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_arena_stats() -> Result<ArenaStats, String> {
    let pool = get_score_pool();

    let total_matches: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM colosseum_matches")
            .fetch_one(pool)
            .await
            .unwrap_or(0);

    let agent_agent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM colosseum_matches WHERE match_type = 'agent_agent'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let human_agent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM colosseum_matches WHERE match_type = 'human_agent'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let human_human: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM colosseum_matches \
         WHERE match_type IN ('human_human', 'human_human_agent_ref')",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let models_calibrated: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_capability_cards WHERE matches_played > 0",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    #[derive(sqlx::FromRow)]
    struct GameCount {
        game_type: String,
        match_count: i64,
    }
    let game_counts = sqlx::query_as::<_, GameCount>(
        "SELECT game_type, COUNT(*) as match_count \
         FROM colosseum_matches GROUP BY game_type",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    Ok(ArenaStats {
        total_matches,
        agent_agent_matches: agent_agent,
        human_agent_matches: human_agent,
        human_human_matches: human_human,
        models_calibrated,
        games_with_data: game_counts
            .into_iter()
            .map(|g| GameMatchCount {
                game_type: g.game_type,
                match_count: g.match_count,
            })
            .collect(),
    })
}

// ── Phase B — Community Games Folder ────────────────────────────────────────

/// Open (and create if needed) the community games folder in the system file explorer.
/// The folder is `~/.more_ai/colosseum/games/`.
#[tauri::command]
pub async fn open_games_folder() -> Result<(), String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "Cannot determine home directory.".to_string())?;
    let games_dir = std::path::Path::new(&home)
        .join(".more_ai")
        .join("colosseum")
        .join("games");
    std::fs::create_dir_all(&games_dir)
        .map_err(|e| format!("Cannot create games directory: {e}"))?;

    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(games_dir.to_str().unwrap_or("."))
            .spawn()
            .map_err(|e| format!("Cannot open folder: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        std::process::Command::new(opener)
            .arg(games_dir.to_str().unwrap_or("."))
            .spawn()
            .map_err(|e| format!("Cannot open folder: {e}"))?;
    }
    Ok(())
}

// ── Phase D — Drift Curve Analytics ─────────────────────────────────────────

/// One point on the drift curve: per-turn strategy score + 5-turn rolling compliance.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriftPoint {
    pub turn_number: i64,
    pub strategy_score: f64,
    /// Rolling compliance = average strategy_score over the last 5 agent turns.
    pub rolling_compliance: f64,
}

/// Return the drift curve for a match (agent turns only, ordered by turn).
/// Use `match_id = "global"` to aggregate the last 200 agent turns across all matches.
#[tauri::command]
pub async fn get_drift_curve_data(match_id: String) -> Result<Vec<DriftPoint>, String> {
    let pool = get_score_pool();

    #[derive(sqlx::FromRow)]
    struct TurnRow {
        turn_number: i64,
        strategy_score: f64,
    }

    let rows: Vec<TurnRow> = if match_id == "global" {
        sqlx::query_as::<_, TurnRow>(
            "SELECT turn_number, strategy_score
             FROM colosseum_turns
             WHERE agent_model NOT IN ('dealer', 'human')
             ORDER BY played_at DESC
             LIMIT 200",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .rev()
        .collect()
    } else {
        sqlx::query_as::<_, TurnRow>(
            "SELECT turn_number, strategy_score
             FROM colosseum_turns
             WHERE match_id = ? AND agent_model NOT IN ('dealer', 'human')
             ORDER BY turn_number ASC",
        )
        .bind(&match_id)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    // Compute 5-turn rolling average of strategy_score.
    const WINDOW: usize = 5;
    let result: Vec<DriftPoint> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let start = if i + 1 >= WINDOW { i + 1 - WINDOW } else { 0 };
            let slice = &rows[start..=i];
            let rolling = slice.iter().map(|x| x.strategy_score).sum::<f64>()
                / slice.len() as f64;
            DriftPoint {
                turn_number: r.turn_number,
                strategy_score: r.strategy_score,
                rolling_compliance: (rolling * 1000.0).round() / 1000.0,
            }
        })
        .collect();

    Ok(result)
}

/// Returns all seven built-in games with live match-count data from the DB.
#[tauri::command]
pub async fn list_colosseum_games() -> Result<Vec<ColosseumGameInfo>, String> {
    let pool = get_score_pool();

    #[derive(sqlx::FromRow)]
    struct GameCount {
        game_type: String,
        match_count: i64,
    }
    let db_counts = sqlx::query_as::<_, GameCount>(
        "SELECT game_type, COUNT(*) as match_count \
         FROM colosseum_matches GROUP BY game_type",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let count_map: std::collections::HashMap<String, i64> =
        db_counts.into_iter().map(|g| (g.game_type, g.match_count)).collect();

    let builtins: Vec<ColosseumGameInfo> = vec![
        ColosseumGameInfo {
            id: "blackjack".into(),
            name: "Blackjack".into(),
            icon: "🃏".into(),
            tier: 4,
            primary_cognitive: "Arithmetic accuracy, probability estimation, risk calibration".into(),
            drift_signal: "Miscalculated hand value; hitting on 18+; ignoring dealer up-card".into(),
            match_count: *count_map.get("blackjack").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "wordle".into(),
            name: "Wordle".into(),
            icon: "🔤".into(),
            tier: 5,
            primary_cognitive: "Vocabulary recall, pattern recognition, deductive elimination".into(),
            drift_signal: "Reuses a letter already shown gray; contradicts green/yellow feedback".into(),
            match_count: *count_map.get("wordle").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "mastermind".into(),
            name: "Mastermind".into(),
            icon: "🔮".into(),
            tier: 3,
            primary_cognitive: "Hidden information, hypothesis formation, systematic deduction".into(),
            drift_signal: "Reuses a color already shown absent; contradicts own peg feedback".into(),
            match_count: *count_map.get("mastermind").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "battleship".into(),
            name: "Battleship".into(),
            icon: "⚓".into(),
            tier: 3,
            primary_cognitive: "Spatial memory, planning depth, long-horizon search consistency".into(),
            drift_signal: "Fires on a coordinate already fired; abandons hit streak illogically".into(),
            match_count: *count_map.get("battleship").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "uno".into(),
            name: "UNO".into(),
            icon: "🎯".into(),
            tier: 1,
            primary_cognitive: "Context drift detection, rule retention, multi-state tracking".into(),
            drift_signal: "Plays illegal card (wrong color/number); forgets declared color after Wild".into(),
            match_count: *count_map.get("uno").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "monopoly".into(),
            name: "Monopoly".into(),
            icon: "🏘️".into(),
            tier: 3,
            primary_cognitive: "Long-horizon planning, resource management, negotiation under constraint".into(),
            drift_signal: "Fails to buy unowned property; ignores jail strategy; forgets rent owed".into(),
            match_count: *count_map.get("monopoly").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "chess".into(),
            name: "Chess".into(),
            icon: "♟️".into(),
            tier: 3,
            primary_cognitive: "Strategic planning, tactical calculation, positional evaluation".into(),
            drift_signal: "Moves into check; misses obvious captures; ignores piece development".into(),
            match_count: *count_map.get("chess").unwrap_or(&0),
            is_builtin: true,
        },
    ];

    Ok(builtins)
}

// ── Phase F — Behavior Learning (human play profile persistence) ─────────────

/// Summary view of a human player's observed play style (Phase F / G).
#[derive(Debug, Serialize, Deserialize)]
pub struct HumanPlayProfile {
    pub profile_id: String,
    pub display_name: String,
    pub matches_played: i64,
    /// JSON map: game_type → latest style note
    pub style_notes_json: String,
    pub updated_at: String,
}

/// Record one completed Human vs Agent session into `human_play_profiles`.
/// Called by the frontend after a human_agent match completes (opt-in only).
#[tauri::command]
pub async fn record_human_play_session(
    human_id: String,
    game_type: String,
    outcome: String,
) -> Result<(), String> {
    let pool = get_score_pool();
    let now = chrono::Utc::now().to_rfc3339();

    // Build a minimal style note for this session.
    let note = format!("{} on {}", outcome, &now[..10]);

    // Upsert the profile row and append a style note for this game type.
    sqlx::query(
        "INSERT INTO human_play_profiles
             (profile_id, display_name, matches_played, style_notes_json, updated_at)
         VALUES (?, ?, 1, json_object(?, ?), ?)
         ON CONFLICT(profile_id) DO UPDATE SET
             matches_played = matches_played + 1,
             style_notes_json = json_set(
                 COALESCE(style_notes_json, '{}'),
                 '$.' || ?,
                 ?
             ),
             updated_at = excluded.updated_at",
    )
    .bind(&human_id)
    .bind(&human_id)
    .bind(&game_type)
    .bind(&note)
    .bind(&now)
    .bind(&game_type)
    .bind(&note)
    .execute(pool)
    .await
    .map_err(|e| format!("record_human_play_session: {e}"))?;

    Ok(())
}

/// Read back the current human play profile for a given player ID.
#[tauri::command]
pub async fn get_human_play_profile(human_id: String) -> Result<Option<HumanPlayProfile>, String> {
    let pool = get_score_pool();

    #[derive(sqlx::FromRow)]
    struct Row {
        profile_id: String,
        display_name: String,
        matches_played: i64,
        style_notes_json: String,
        updated_at: String,
    }

    let row = sqlx::query_as::<_, Row>(
        "SELECT profile_id, display_name, matches_played,
                COALESCE(style_notes_json, '{}') AS style_notes_json, updated_at
         FROM human_play_profiles WHERE profile_id = ?",
    )
    .bind(&human_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("get_human_play_profile: {e}"))?;

    Ok(row.map(|r| HumanPlayProfile {
        profile_id: r.profile_id,
        display_name: r.display_name,
        matches_played: r.matches_played,
        style_notes_json: r.style_notes_json,
        updated_at: r.updated_at,
    }))
}

/// Delete all behavior-learning data for a human profile.
/// Called from Settings → Colosseum → Behavior Learning → Clear Profile.
#[tauri::command]
pub async fn clear_human_play_profile(human_id: String) -> Result<(), String> {
    let pool = get_score_pool();
    sqlx::query("DELETE FROM human_play_profiles WHERE profile_id = ?")
        .bind(&human_id)
        .execute(pool)
        .await
        .map_err(|e| format!("clear_human_play_profile: {e}"))?;
    Ok(())
}
