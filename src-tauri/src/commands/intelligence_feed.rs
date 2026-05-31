// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/intelligence_feed.rs — Phase 22B Tool Intelligence Feed
//! =================================================================
//! Scans the local OpenRouter catalog for models that could upgrade
//! existing workers or introduce new capabilities. All analysis runs
//! locally — no data leaves the machine.

use crate::AppState;
use serde::Serialize;

#[derive(Serialize, Clone)]
pub struct ModelSuggestion {
    pub id: String,
    pub category: String,
    pub current: Option<String>,
    pub suggested: String,
    pub reason: String,
    pub source: String,
    pub score: Option<f64>,
    pub created_at: String,
    pub dismissed: bool,
}

#[derive(Serialize)]
pub struct DigestEntry {
    pub model_id: String,
    pub display_name: String,
    pub category: String,
    pub description: String,
    pub added_at: String,
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_model_suggestions(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ModelSuggestion>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, category, current, suggested, reason, source, score, created_at, dismissed
         FROM model_suggestions WHERE dismissed = 0 ORDER BY created_at DESC LIMIT 20",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| ModelSuggestion {
            id: r.get("id"),
            category: r.get("category"),
            current: r.get("current"),
            suggested: r.get("suggested"),
            reason: r.get("reason"),
            source: r.get("source"),
            score: r.get("score"),
            created_at: r.get("created_at"),
            dismissed: r.get::<i64, _>("dismissed") != 0,
        })
        .collect())
}

#[tauri::command]
pub async fn dismiss_suggestion(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("UPDATE model_suggestions SET dismissed = 1 WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Scans the local OpenRouter catalog for models not yet added, grouped by
/// capability category. Returns newly created suggestions (ignores duplicates).
#[tauri::command]
pub async fn scan_for_model_upgrades(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ModelSuggestion>, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    // Find models in OpenRouter catalog not already added as workers
    let catalog_rows = sqlx::query(
        "SELECT c.id, c.name, c.description, c.provider
         FROM openrouter_catalog c
         WHERE NOT EXISTS (
             SELECT 1 FROM models m
             WHERE m.model_name = c.id OR m.display_name LIKE '%' || c.name || '%'
         )
         ORDER BY RANDOM()
         LIMIT 10",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut created: Vec<ModelSuggestion> = Vec::new();

    for row in &catalog_rows {
        let model_id: String = row.get("id");
        let _name: String = row.get("name");
        let desc: Option<String> = row.get("description");
        let category: String = row
            .get::<Option<String>, _>("provider")
            .unwrap_or_else(|| "general".into());

        let reason = format!(
            "Available in OpenRouter catalog from provider '{category}'. {}",
            desc.as_deref()
                .unwrap_or("")
                .chars()
                .take(120)
                .collect::<String>()
        );

        let id = uuid::Uuid::new_v4().to_string();
        let res = sqlx::query(
            "INSERT OR IGNORE INTO model_suggestions (id, category, suggested, reason, source, created_at)
             VALUES (?, ?, ?, ?, 'openrouter', ?)"
        )
        .bind(&id).bind(&category).bind(&model_id).bind(&reason).bind(&now)
        .execute(pool).await;

        if res.map(|r| r.rows_affected()).unwrap_or(0) > 0 {
            created.push(ModelSuggestion {
                id,
                category,
                current: None,
                suggested: model_id,
                reason,
                source: "openrouter".into(),
                score: None,
                created_at: now.clone(),
                dismissed: false,
            });
        }
    }

    if created.is_empty() {
        // Return existing undismissed suggestions
        return get_model_suggestions(state).await;
    }

    Ok(created)
}

/// Returns the most recently added models in the local OpenRouter catalog —
/// a simple "what's new in AI" digest based on the last catalog sync.
#[tauri::command]
pub async fn get_ai_digest(state: tauri::State<'_, AppState>) -> Result<Vec<DigestEntry>, String> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, name, provider, description, last_synced_at
         FROM openrouter_catalog
         ORDER BY last_synced_at DESC
         LIMIT 15",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| DigestEntry {
            model_id: r.get("id"),
            display_name: r.get("name"),
            category: r.get::<Option<String>, _>("provider").unwrap_or_default(),
            description: r
                .get::<Option<String>, _>("description")
                .unwrap_or_default(),
            added_at: r.get("last_synced_at"),
        })
        .collect())
}
