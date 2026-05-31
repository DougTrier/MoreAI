// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/learning_pathway.rs — Phase 22C AI Learning Pathways
//! ==============================================================
//! Auto-evaluates user progression through the More AI capability stack
//! by reading existing DB tables. Never gamifies — just tells users where
//! they are and what the next concrete step is.

use crate::AppState;
use serde::Serialize;

#[derive(Serialize)]
pub struct UserProgression {
    pub level: u32,
    pub chat_done: bool,
    pub multimodel_done: bool,
    pub ide_done: bool,
    pub skill_done: bool,
    pub system_done: bool,
    pub growth_done: bool,
    pub feedback_done: bool,
    pub next_step_title: String,
    pub next_step_desc: String,
    pub next_step_tab: String, // frontend tab id to navigate to
}

#[tauri::command]
pub async fn get_user_progression(
    state: tauri::State<'_, AppState>,
) -> Result<UserProgression, String> {
    let pool = &*state.pool;

    // Evaluate each milestone by reading actual DB state
    let chat_done = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sessions")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
        > 0;

    let multimodel_done =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(DISTINCT model_id) FROM session_responses")
            .fetch_one(pool)
            .await
            .unwrap_or(0)
            > 1;

    let ide_done = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM project_contexts")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
        > 0;

    let skill_done = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM skill_runs")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
        > 0;

    let system_done = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM workflow_runs")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
        > 0;

    let growth_done = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM growth_runs")
        .fetch_one(pool)
        .await
        .unwrap_or(0)
        > 0;

    // Level 7: meaningful execution history (50+ successful completions)
    let feedback_done = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM execution_metrics WHERE status = 'success'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0)
        >= 50;

    let level = match (
        chat_done,
        multimodel_done,
        ide_done,
        skill_done,
        system_done,
        growth_done,
        feedback_done,
    ) {
        (_, _, _, _, _, _, true) => 7,
        (_, _, _, _, _, true, _) => 6,
        (_, _, _, _, true, _, _) => 5,
        (_, _, _, true, _, _, _) => 4,
        (_, _, true, _, _, _, _) => 3,
        (_, true, _, _, _, _, _) => 2,
        (true, _, _, _, _, _, _) => 1,
        _ => 0,
    };

    let (next_step_title, next_step_desc, next_step_tab) = match level {
        0 => (
            "Start your first conversation".into(),
            "Open Chat and send a message to any configured model.".into(),
            "chat".into(),
        ),
        1 => (
            "Try multi-model comparison".into(),
            "In Chat, send the same prompt to two different models and compare responses.".into(),
            "chat".into(),
        ),
        2 => (
            "Open a project in the IDE".into(),
            "Switch to Write Code, open a folder, and ask the AI to explain or modify a file.".into(),
            "ide".into(),
        ),
        3 => (
            "Build your first Skill".into(),
            "Go to Build a Skill, describe what you want to automate, and compile it.".into(),
            "skills".into(),
        ),
        4 => (
            "Run a Pipeline template".into(),
            "Open Pipelines, pick a preset template, and run it end-to-end.".into(),
            "workflow".into(),
        ),
        5 => (
            "Export a Growth package".into(),
            "Open Grow Content, run an SEO pipeline, and export the distribution package.".into(),
            "growth".into(),
        ),
        6 => (
            "Activate the feedback loop".into(),
            "Keep using the platform. At 50 successful completions the Smart Router starts self-optimizing.".into(),
            "metrics".into(),
        ),
        _ => (
            "Full capability unlocked".into(),
            "You've reached Level 7. The Smart Router is learning from your execution history.".into(),
            "metrics".into(),
        ),
    };

    // Persist evaluated milestones so they're stable across calls
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let _ = sqlx::query(
        "UPDATE user_progression SET
            chat_done=?, multimodel_done=?, ide_done=?, skill_done=?,
            system_done=?, growth_done=?, feedback_done=?, updated_at=?
         WHERE id = 1",
    )
    .bind(chat_done as i64)
    .bind(multimodel_done as i64)
    .bind(ide_done as i64)
    .bind(skill_done as i64)
    .bind(system_done as i64)
    .bind(growth_done as i64)
    .bind(feedback_done as i64)
    .bind(&now)
    .execute(pool)
    .await;

    Ok(UserProgression {
        level,
        chat_done,
        multimodel_done,
        ide_done,
        skill_done,
        system_done,
        growth_done,
        feedback_done,
        next_step_title,
        next_step_desc,
        next_step_tab,
    })
}
