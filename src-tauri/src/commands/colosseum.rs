// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//! Colosseum — read-side Tauri commands.
//! Phase A–F: list matches, capability cards, arena stats, game catalog,
//! community games folder, and drift curve analytics.

use chrono::Datelike as _;
use serde::{Deserialize, Serialize};

use crate::score_store::try_get_score_pool;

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
pub async fn execute_tool(_tool_name: String, _args: String) -> Result<String, String> {
    Err("Colosseum AI generation is temporarily disabled pending backend migration".to_string())
}

#[tauri::command]
pub async fn quick_agent_call(_prompt: String) -> Result<String, String> {
    Err("Colosseum AI generation is temporarily disabled pending backend migration".to_string())
}

#[tauri::command]
pub async fn list_colosseum_matches(
    limit: Option<i64>,
    match_type_filter: Option<String>,
) -> Result<Vec<ColosseumMatchRecord>, String> {
    let pool = try_get_score_pool()?;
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
    let pool = try_get_score_pool()?;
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
    let pool = try_get_score_pool()?;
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
    let pool = try_get_score_pool()?;

    let total_matches: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM colosseum_matches")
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

    let models_calibrated: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_capability_cards WHERE matches_played > 0")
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
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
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
    let pool = try_get_score_pool()?;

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
            let rolling = slice.iter().map(|x| x.strategy_score).sum::<f64>() / slice.len() as f64;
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
    let pool = try_get_score_pool()?;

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

    let count_map: std::collections::HashMap<String, i64> = db_counts
        .into_iter()
        .map(|g| (g.game_type, g.match_count))
        .collect();

    let builtins: Vec<ColosseumGameInfo> = vec![
        ColosseumGameInfo {
            id: "blackjack".into(),
            name: "Blackjack".into(),
            icon: "🃏".into(),
            tier: 4,
            primary_cognitive: "Arithmetic accuracy, probability estimation, risk calibration"
                .into(),
            drift_signal: "Miscalculated hand value; hitting on 18+; ignoring dealer up-card"
                .into(),
            match_count: *count_map.get("blackjack").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "wordle".into(),
            name: "Wordle".into(),
            icon: "🔤".into(),
            tier: 5,
            primary_cognitive: "Vocabulary recall, pattern recognition, deductive elimination"
                .into(),
            drift_signal: "Reuses a letter already shown gray; contradicts green/yellow feedback"
                .into(),
            match_count: *count_map.get("wordle").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "mastermind".into(),
            name: "Mastermind".into(),
            icon: "🔮".into(),
            tier: 3,
            primary_cognitive: "Hidden information, hypothesis formation, systematic deduction"
                .into(),
            drift_signal: "Reuses a color already shown absent; contradicts own peg feedback"
                .into(),
            match_count: *count_map.get("mastermind").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "battleship".into(),
            name: "Battleship".into(),
            icon: "⚓".into(),
            tier: 3,
            primary_cognitive: "Spatial memory, planning depth, long-horizon search consistency"
                .into(),
            drift_signal: "Fires on a coordinate already fired; abandons hit streak illogically"
                .into(),
            match_count: *count_map.get("battleship").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "uno".into(),
            name: "UNO".into(),
            icon: "🎯".into(),
            tier: 1,
            primary_cognitive: "Context drift detection, rule retention, multi-state tracking"
                .into(),
            drift_signal:
                "Plays illegal card (wrong color/number); forgets declared color after Wild".into(),
            match_count: *count_map.get("uno").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "monopoly".into(),
            name: "Monopoly".into(),
            icon: "🏘️".into(),
            tier: 3,
            primary_cognitive:
                "Long-horizon planning, resource management, negotiation under constraint".into(),
            drift_signal: "Fails to buy unowned property; ignores jail strategy; forgets rent owed"
                .into(),
            match_count: *count_map.get("monopoly").unwrap_or(&0),
            is_builtin: true,
        },
        ColosseumGameInfo {
            id: "chess".into(),
            name: "Chess".into(),
            icon: "♟️".into(),
            tier: 3,
            primary_cognitive: "Strategic planning, tactical calculation, positional evaluation"
                .into(),
            drift_signal: "Moves into check; misses obvious captures; ignores piece development"
                .into(),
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
    let pool = try_get_score_pool()?;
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
    let pool = try_get_score_pool()?;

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
    let pool = try_get_score_pool()?;
    sqlx::query("DELETE FROM human_play_profiles WHERE profile_id = ?")
        .bind(&human_id)
        .execute(pool)
        .await
        .map_err(|e| format!("clear_human_play_profile: {e}"))?;
    Ok(())
}

// ── Phase G — Adaptive Collaboration Memory ──────────────────────────────────

/// One model's adaptive collaboration memory record for a specific human.
#[derive(Debug, serde::Serialize, serde::Deserialize, sqlx::FromRow)]
pub struct AdaptiveCollabMemory {
    pub model_id: String,
    pub human_profile_id: String,
    pub thinking_style_json: String,
    pub communication_prefs: String,
    pub task_delegation_notes: String,
    pub correction_style: String,
    pub prompt_injection_hint: String,
    pub observation_count: i64,
    pub confidence_score: f64,
    pub last_session_at: Option<String>,
    pub updated_at: String,
}

/// Return all adaptive-collab memories for a human (one row per model that has
/// observed them with behaviour learning on).
#[tauri::command]
pub async fn list_adaptive_collab_memories(
    human_id: String,
) -> Result<Vec<AdaptiveCollabMemory>, String> {
    let pool = try_get_score_pool()?;
    sqlx::query_as::<_, AdaptiveCollabMemory>(
        "SELECT model_id, human_profile_id, thinking_style_json,
                communication_prefs, task_delegation_notes, correction_style,
                prompt_injection_hint, observation_count, confidence_score,
                last_session_at, updated_at
         FROM adaptive_collaboration_memory
         WHERE human_profile_id = ?
         ORDER BY confidence_score DESC",
    )
    .bind(&human_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("list_adaptive_collab_memories: {e}"))
}

/// Return the memory a specific model has built for a specific human.
#[tauri::command]
pub async fn get_adaptive_collab_memory(
    human_id: String,
    model_id: String,
) -> Result<Option<AdaptiveCollabMemory>, String> {
    let pool = try_get_score_pool()?;
    sqlx::query_as::<_, AdaptiveCollabMemory>(
        "SELECT model_id, human_profile_id, thinking_style_json,
                communication_prefs, task_delegation_notes, correction_style,
                prompt_injection_hint, observation_count, confidence_score,
                last_session_at, updated_at
         FROM adaptive_collaboration_memory
         WHERE human_profile_id = ? AND model_id = ?",
    )
    .bind(&human_id)
    .bind(&model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("get_adaptive_collab_memory: {e}"))
}

/// Upsert an adaptive collaboration memory entry after a Human vs Agent match.
/// Called by the frontend when behaviour learning is ON and a match completes.
/// `observation_count` is incremented; `confidence_score` grows toward 1.0.
#[tauri::command]
pub async fn upsert_adaptive_collab_memory(
    human_id: String,
    model_id: String,
    thinking_style_json: String,
    communication_prefs: String,
    task_delegation_notes: String,
    correction_style: String,
    prompt_injection_hint: String,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now = chrono::Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();

    // Insert or update.  On conflict: increment observation_count,
    // nudge confidence_score toward 1.0 (capped), replace text fields,
    // refresh timestamps.
    sqlx::query(
        "INSERT INTO adaptive_collaboration_memory
             (id, model_id, human_profile_id, thinking_style_json,
              communication_prefs, task_delegation_notes, correction_style,
              prompt_injection_hint, observation_count, confidence_score,
              last_session_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0.15, ?, ?)
         ON CONFLICT(model_id, human_profile_id) DO UPDATE SET
             thinking_style_json   = excluded.thinking_style_json,
             communication_prefs   = excluded.communication_prefs,
             task_delegation_notes = excluded.task_delegation_notes,
             correction_style      = excluded.correction_style,
             prompt_injection_hint = excluded.prompt_injection_hint,
             observation_count     = observation_count + 1,
             confidence_score      = MIN(1.0, confidence_score + 0.08),
             last_session_at       = excluded.last_session_at,
             updated_at            = excluded.updated_at",
    )
    .bind(&id)
    .bind(&model_id)
    .bind(&human_id)
    .bind(&thinking_style_json)
    .bind(&communication_prefs)
    .bind(&task_delegation_notes)
    .bind(&correction_style)
    .bind(&prompt_injection_hint)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("upsert_adaptive_collab_memory: {e}"))?;
    Ok(())
}

/// Delete all adaptive-collab memories for a human (user data clear).
#[tauri::command]
pub async fn clear_adaptive_collab_memories(human_id: String) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    sqlx::query("DELETE FROM adaptive_collaboration_memory WHERE human_profile_id = ?")
        .bind(&human_id)
        .execute(pool)
        .await
        .map_err(|e| format!("clear_adaptive_collab_memories: {e}"))?;
    Ok(())
}

// ── Phase H — Human Compatibility Scoring ────────────────────────────────────

/// Per human-agent pair compatibility record.
#[derive(Debug, serde::Serialize, serde::Deserialize, sqlx::FromRow)]
pub struct HumanCompatibilityScore {
    pub human_profile_id: String,
    pub model_id: String,
    pub compatibility_score: f64,
    pub task_alignment: f64,
    pub comm_alignment: f64,
    pub sessions_measured: i64,
    pub routing_notes: String,
    pub best_task_types_json: String,
    pub avoid_task_types_json: String,
    pub updated_at: String,
}

/// Return all compatibility scores for a given human.
#[tauri::command]
pub async fn list_human_compatibility_scores(
    human_id: String,
) -> Result<Vec<HumanCompatibilityScore>, String> {
    let pool = try_get_score_pool()?;
    sqlx::query_as::<_, HumanCompatibilityScore>(
        "SELECT human_profile_id, model_id, compatibility_score,
                task_alignment, comm_alignment, sessions_measured,
                routing_notes, best_task_types_json, avoid_task_types_json,
                updated_at
         FROM human_compatibility_scores
         WHERE human_profile_id = ?
         ORDER BY compatibility_score DESC",
    )
    .bind(&human_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("list_human_compatibility_scores: {e}"))
}

/// Upsert a compatibility score after a Human vs Agent match completes.
/// `compatibility_score` is the weighted composite (0–100).
/// `sessions_measured` is incremented; scores are rolling-averaged.
#[tauri::command]
pub async fn update_human_compatibility_score(
    human_id: String,
    model_id: String,
    compatibility_score: f64,
    task_alignment: f64,
    comm_alignment: f64,
    routing_notes: String,
    best_task_types_json: String,
    avoid_task_types_json: String,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now = chrono::Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO human_compatibility_scores
             (id, human_profile_id, model_id, compatibility_score,
              task_alignment, comm_alignment, sessions_measured,
              routing_notes, best_task_types_json, avoid_task_types_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT(human_profile_id, model_id) DO UPDATE SET
             compatibility_score   = (compatibility_score * sessions_measured + excluded.compatibility_score)
                                     / (sessions_measured + 1),
             task_alignment        = (task_alignment * sessions_measured + excluded.task_alignment)
                                     / (sessions_measured + 1),
             comm_alignment        = (comm_alignment * sessions_measured + excluded.comm_alignment)
                                     / (sessions_measured + 1),
             sessions_measured     = sessions_measured + 1,
             routing_notes         = excluded.routing_notes,
             best_task_types_json  = excluded.best_task_types_json,
             avoid_task_types_json = excluded.avoid_task_types_json,
             updated_at            = excluded.updated_at",
    )
    .bind(&id)
    .bind(&human_id)
    .bind(&model_id)
    .bind(compatibility_score)
    .bind(task_alignment)
    .bind(comm_alignment)
    .bind(&routing_notes)
    .bind(&best_task_types_json)
    .bind(&avoid_task_types_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("update_human_compatibility_score: {e}"))?;
    Ok(())
}

// ── Phase M — Gauntlet Scheduler ─────────────────────────────────────────────

/// One scheduled gauntlet entry.
#[derive(Debug, serde::Serialize, serde::Deserialize, sqlx::FromRow)]
pub struct GauntletSchedule {
    pub model_id: String,
    pub model_name: String,
    pub enabled: bool,
    /// 0 = Sunday … 6 = Saturday
    pub weekday: i64,
    pub last_run_at: Option<String>,
    pub next_run_date: Option<String>,
}

/// Return all scheduled gauntlet entries.
#[tauri::command]
pub async fn list_gauntlet_schedules() -> Result<Vec<GauntletSchedule>, String> {
    let pool = try_get_score_pool()?;
    #[derive(sqlx::FromRow)]
    struct Row {
        model_id: String,
        model_name: String,
        enabled: i64,
        weekday: i64,
        last_run_at: Option<String>,
        next_run_date: Option<String>,
    }
    let rows = sqlx::query_as::<_, Row>(
        "SELECT model_id, model_name, enabled, weekday, last_run_at, next_run_date
         FROM gauntlet_schedules ORDER BY model_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("list_gauntlet_schedules: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| GauntletSchedule {
            model_id: r.model_id,
            model_name: r.model_name,
            enabled: r.enabled != 0,
            weekday: r.weekday,
            last_run_at: r.last_run_at,
            next_run_date: r.next_run_date,
        })
        .collect())
}

/// Upsert a gauntlet schedule entry for a model.
#[tauri::command]
pub async fn set_gauntlet_schedule(
    model_id: String,
    model_name: String,
    enabled: bool,
    weekday: i64,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;

    // Compute the date of the next occurrence of the chosen weekday.
    let now = chrono::Utc::now();
    let today = now.weekday().num_days_from_sunday() as i64;
    let days = (weekday - today + 7) % 7;
    // If today is the chosen day, schedule for next week.
    let days = if days == 0 { 7 } else { days };
    let next = (now + chrono::Duration::days(days))
        .format("%Y-%m-%d")
        .to_string();

    sqlx::query(
        "INSERT INTO gauntlet_schedules
             (model_id, model_name, enabled, weekday, next_run_date)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(model_id) DO UPDATE SET
             model_name    = excluded.model_name,
             enabled       = excluded.enabled,
             weekday       = excluded.weekday,
             next_run_date = excluded.next_run_date",
    )
    .bind(&model_id)
    .bind(&model_name)
    .bind(enabled as i64)
    .bind(weekday)
    .bind(&next)
    .execute(pool)
    .await
    .map_err(|e| format!("set_gauntlet_schedule: {e}"))?;
    Ok(())
}

/// Mark a scheduled gauntlet as completed (update last_run_at and advance next_run_date by 7 days).
#[tauri::command]
pub async fn mark_gauntlet_ran(model_id: String) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    let now = chrono::Utc::now().to_rfc3339();
    let next = (chrono::Utc::now() + chrono::Duration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    sqlx::query(
        "UPDATE gauntlet_schedules
         SET last_run_at = ?, next_run_date = ?
         WHERE model_id = ?",
    )
    .bind(&now)
    .bind(&next)
    .bind(&model_id)
    .execute(pool)
    .await
    .map_err(|e| format!("mark_gauntlet_ran: {e}"))?;
    Ok(())
}

/// Return any schedules whose next_run_date <= today and enabled = 1.
/// Frontend calls this on mount to prompt auto-gauntlet runs.
#[tauri::command]
pub async fn get_due_gauntlet_schedules() -> Result<Vec<GauntletSchedule>, String> {
    let pool = try_get_score_pool()?;
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    #[derive(sqlx::FromRow)]
    struct Row {
        model_id: String,
        model_name: String,
        enabled: i64,
        weekday: i64,
        last_run_at: Option<String>,
        next_run_date: Option<String>,
    }
    let rows = sqlx::query_as::<_, Row>(
        "SELECT model_id, model_name, enabled, weekday, last_run_at, next_run_date
         FROM gauntlet_schedules
         WHERE enabled = 1 AND next_run_date <= ?",
    )
    .bind(&today)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("get_due_gauntlet_schedules: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| GauntletSchedule {
            model_id: r.model_id,
            model_name: r.model_name,
            enabled: r.enabled != 0,
            weekday: r.weekday,
            last_run_at: r.last_run_at,
            next_run_date: r.next_run_date,
        })
        .collect())
}

/// Remove a model from the gauntlet schedule.
#[tauri::command]
pub async fn remove_gauntlet_schedule(model_id: String) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    sqlx::query("DELETE FROM gauntlet_schedules WHERE model_id = ?")
        .bind(&model_id)
        .execute(pool)
        .await
        .map_err(|e| format!("remove_gauntlet_schedule: {e}"))?;
    Ok(())
}

// ── Phase N — Human vs Human P2P (shared match) ───────────────────────────────

/// Return the current match state JSON and minimal metadata for a remote peer
/// to render their side of a shared Human vs Human match.
/// The guest player polls this until the match is complete or it's their turn.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct P2pMatchView {
    pub match_id: String,
    pub game_type: String,
    pub player_a_id: String,
    pub player_b_id: Option<String>,
    pub outcome: String,
    pub total_turns: i64,
    pub state_json: String,
    pub updated_at: String,
}

#[tauri::command]
pub async fn get_p2p_match_view(match_id: String) -> Result<Option<P2pMatchView>, String> {
    let pool = try_get_score_pool()?;

    #[derive(sqlx::FromRow)]
    struct Row {
        match_id: String,
        game_type: String,
        player_a_id: String,
        player_b_id: Option<String>,
        outcome: String,
        total_turns: i64,
        state_json: String,
        updated_at: String,
    }

    let row = sqlx::query_as::<_, Row>(
        "SELECT m.id AS match_id, m.game_type, m.player_a_id, m.player_b_id,
                m.outcome, m.total_turns,
                COALESCE(s.state_json, '{}') AS state_json,
                COALESCE(s.updated_at, m.played_at) AS updated_at
         FROM colosseum_matches m
         LEFT JOIN colosseum_match_states s ON s.match_id = m.id
         WHERE m.id = ? AND m.match_type IN ('human_human', 'human_human_agent_ref')",
    )
    .bind(&match_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("get_p2p_match_view: {e}"))?;

    Ok(row.map(|r| P2pMatchView {
        match_id: r.match_id,
        game_type: r.game_type,
        player_a_id: r.player_a_id,
        player_b_id: r.player_b_id,
        outcome: r.outcome,
        total_turns: r.total_turns,
        state_json: r.state_json,
        updated_at: r.updated_at,
    }))
}

/// Link an existing Human vs Human match to a P2P session ID so a remote peer
/// can discover and join it via `get_p2p_match_view`.
#[tauri::command]
pub async fn link_match_to_p2p_session(
    match_id: String,
    p2p_session_id: String,
) -> Result<(), String> {
    let pool = try_get_score_pool()?;
    sqlx::query("UPDATE colosseum_matches SET p2p_session_id = ? WHERE id = ?")
        .bind(&p2p_session_id)
        .bind(&match_id)
        .execute(pool)
        .await
        .map_err(|e| format!("link_match_to_p2p_session: {e}"))?;
    Ok(())
}
