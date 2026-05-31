// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct MatrixCell {
    pub capability: String,
    pub complexity: u8,
    pub provider: String,
    pub model: String,
    pub sample_count: u32,
    pub avg_user_rating: Option<f64>,
    pub success_rate: Option<f64>,
    pub avg_latency_ms: Option<u32>,
    pub avg_cost_usd: Option<f64>,
    pub last_used_at: String,
}

#[tauri::command]
pub async fn aggregate_router_quality(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    // Using simple approach: read all recent decisions, group, and upsert
    let cutoff = (Utc::now() - Duration::days(7)).to_rfc3339();

    // Runtime query — SQLite aggregates return NULL for empty groups, so the
    // sqlx::query! macro can't infer types. Using sqlx::query lets us decode each
    // column explicitly with NULL-safe fallbacks.
    use sqlx::Row;
    let rows = sqlx::query(
        r#"
        SELECT
            capability, complexity, provider_chosen as provider, model_chosen as model,
            COUNT(*) as sample_count,
            AVG(user_rating) as avg_rating,
            AVG(success) as success_rate,
            AVG(latency_ms) as avg_latency,
            AVG(cost_usd) as avg_cost,
            MAX(created_at) as last_used
        FROM routing_decisions
        WHERE created_at >= ?
        GROUP BY capability, complexity, provider_chosen, model_chosen
        "#,
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let now = Utc::now().to_rfc3339();

    for row in rows {
        let capability: String = row.try_get("capability").unwrap_or_default();
        let complexity: i64 = row.try_get("complexity").unwrap_or(0);
        let provider: String = row.try_get("provider").unwrap_or_default();
        let model: String = row.try_get("model").unwrap_or_default();
        let sample_count: i64 = row.try_get("sample_count").unwrap_or(0);
        let avg_rating: Option<f64> = row.try_get("avg_rating").ok();
        let success_rate: Option<f64> = row.try_get("success_rate").ok();
        let avg_latency: Option<f64> = row.try_get("avg_latency").ok();
        let avg_cost: Option<f64> = row.try_get("avg_cost").ok();
        let last_used: Option<String> = row.try_get("last_used").ok();
        let last_used_val = last_used.unwrap_or_else(|| now.clone());
        let avg_latency_i64 = avg_latency.map(|f| f as i64);

        sqlx::query(
            r#"
            INSERT INTO router_quality_matrix
            (capability, complexity, provider, model, sample_count, avg_user_rating, success_rate, avg_latency_ms, avg_cost_usd, last_used_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(capability, complexity, provider, model) DO UPDATE SET
                sample_count = excluded.sample_count,
                avg_user_rating = excluded.avg_user_rating,
                success_rate = excluded.success_rate,
                avg_latency_ms = excluded.avg_latency_ms,
                avg_cost_usd = excluded.avg_cost_usd,
                last_used_at = excluded.last_used_at
            "#,
        )
        .bind(&capability).bind(complexity).bind(&provider).bind(&model)
        .bind(sample_count).bind(avg_rating).bind(success_rate)
        .bind(avg_latency_i64).bind(avg_cost).bind(&last_used_val)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn get_router_quality_matrix(
    state: State<'_, AppState>,
) -> Result<Vec<MatrixCell>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT * FROM router_quality_matrix ORDER BY capability, complexity, avg_user_rating DESC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| MatrixCell {
            capability: r.capability,
            complexity: r.complexity as u8,
            provider: r.provider,
            model: r.model,
            sample_count: r.sample_count as u32,
            avg_user_rating: r.avg_user_rating,
            success_rate: r.success_rate,
            avg_latency_ms: r.avg_latency_ms.map(|v| v as u32),
            avg_cost_usd: r.avg_cost_usd,
            last_used_at: r.last_used_at,
        })
        .collect())
}
