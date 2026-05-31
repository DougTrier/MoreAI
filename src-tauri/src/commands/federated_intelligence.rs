// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/federated_intelligence.rs — Federated Execution Intelligence
//! ======================================================================
//! Exports anonymized execution metrics packages for optional P2P sharing
//! and imports optimization profiles from peer nodes via the Bridge Agent.
//! Privacy gate: only aggregate statistics are exported — never raw prompts,
//! outputs, or user-identifying session data.
//! Local-first — federation is fully opt-in; the app functions without it.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct FederatedMetric {
    pub id: String,
    pub peer_node_id: String,
    pub task_type: String,
    pub model_id_hash: String,
    pub avg_latency_ms: f64,
    pub avg_quality_score: f64,
    pub success_rate: f64,
    pub sample_count: i64,
    pub received_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExportPackage {
    pub source_node_id: String,
    pub export_timestamp: String,
    pub task_type_metrics: Vec<TaskTypeAggregate>,
    pub schema_version: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TaskTypeAggregate {
    pub task_type: String,
    pub model_id_hash: String,
    pub avg_latency_ms: f64,
    pub avg_quality_score: f64,
    pub success_rate: f64,
    pub sample_count: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FederatedInsight {
    pub task_type: String,
    pub model_id_hash: String,
    pub peer_avg_latency_ms: f64,
    pub peer_avg_quality: f64,
    pub peer_success_rate: f64,
    pub peer_sample_count: i64,
    pub source_node_count: i64,
}

/// Export anonymized local execution metrics for optional sharing.
/// Aggregates by task_type + hashed model_id — never exports raw sessions.
#[tauri::command]
pub async fn export_execution_metrics_for_federation(
    state: State<'_, AppState>,
    node_id: String,
    min_sample_count: Option<i64>,
) -> Result<ExportPackage, String> {
    let pool = &*state.pool;
    let min_samples = min_sample_count.unwrap_or(5);

    // Aggregate local execution_metrics by source_class + model_id
    // Use source_class as a proxy for task_type; hash model_id for privacy.
    let rows = sqlx::query!(
        r#"SELECT
             COALESCE(em.source_class, 'unknown') as task_type,
             em.model_id,
             CAST(AVG(COALESCE(em.latency_ms, 0)) AS REAL) as avg_latency,
             0.5 as avg_quality,
             CAST(SUM(CASE WHEN em.status = 'complete' THEN 1.0 ELSE 0.0 END) / COUNT(*) AS REAL) as success_rate,
             COUNT(*) as sample_count
           FROM execution_metrics em
           WHERE em.start_ts > datetime('now', '-30 days')
           GROUP BY em.source_class, em.model_id
           HAVING COUNT(*) >= ?"#,
        min_samples
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let task_type_metrics: Vec<TaskTypeAggregate> = rows
        .iter()
        .map(|r| {
            // Hash model_id for privacy
            use std::hash::{Hash, Hasher};
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            r.model_id.hash(&mut hasher);
            let hash = format!("{:x}", hasher.finish());

            TaskTypeAggregate {
                task_type: r.task_type.clone(),
                model_id_hash: hash,
                avg_latency_ms: r.avg_latency,
                avg_quality_score: r.avg_quality,
                success_rate: r.success_rate,
                sample_count: r.sample_count,
            }
        })
        .collect();

    Ok(ExportPackage {
        source_node_id: node_id,
        export_timestamp: chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string(),
        task_type_metrics,
        schema_version: "1.0".to_string(),
    })
}

/// Import a federated metrics package from a peer node.
/// Validates schema version and applies privacy checks before storing.
#[tauri::command]
pub async fn import_federated_metrics(
    state: State<'_, AppState>,
    package: ExportPackage,
) -> Result<usize, String> {
    let pool = &*state.pool;

    if package.schema_version != "1.0" {
        return Err(format!(
            "Unsupported schema version: {}",
            package.schema_version
        ));
    }
    if package.task_type_metrics.is_empty() {
        return Ok(0);
    }

    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut imported = 0usize;

    for metric in &package.task_type_metrics {
        // Reject samples with suspiciously low counts (possible fingerprinting)
        if metric.sample_count < 3 {
            continue;
        }
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query!(
            r#"INSERT INTO federated_execution_metrics
               (id, peer_node_id, task_type, model_id_hash, avg_latency_ms,
                avg_quality_score, success_rate, sample_count, received_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
            id,
            package.source_node_id,
            metric.task_type,
            metric.model_id_hash,
            metric.avg_latency_ms,
            metric.avg_quality_score,
            metric.success_rate,
            metric.sample_count,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        imported += 1;
    }

    Ok(imported)
}

/// Get aggregated federated insights for a task type — what do peer nodes report?
#[tauri::command]
pub async fn get_federated_insights(
    state: State<'_, AppState>,
    task_type: Option<String>,
) -> Result<Vec<FederatedInsight>, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    let rows = if let Some(ref tt) = task_type {
        sqlx::query(
            r#"SELECT task_type,
                      model_id_hash,
                      AVG(avg_latency_ms) as peer_avg_latency_ms,
                      AVG(avg_quality_score) as peer_avg_quality,
                      AVG(success_rate) as peer_success_rate,
                      SUM(sample_count) as peer_sample_count,
                      COUNT(DISTINCT peer_node_id) as source_node_count
               FROM federated_execution_metrics
               WHERE task_type = ?
               GROUP BY task_type, model_id_hash
               ORDER BY peer_avg_quality DESC"#,
        )
        .bind(tt)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query(
            r#"SELECT task_type,
                      model_id_hash,
                      AVG(avg_latency_ms) as peer_avg_latency_ms,
                      AVG(avg_quality_score) as peer_avg_quality,
                      AVG(success_rate) as peer_success_rate,
                      SUM(sample_count) as peer_sample_count,
                      COUNT(DISTINCT peer_node_id) as source_node_count
               FROM federated_execution_metrics
               GROUP BY task_type, model_id_hash
               ORDER BY task_type, peer_avg_quality DESC"#,
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    Ok(rows
        .iter()
        .map(|r| FederatedInsight {
            task_type: r.try_get::<String, _>("task_type").unwrap_or_default(),
            model_id_hash: r.try_get::<String, _>("model_id_hash").unwrap_or_default(),
            peer_avg_latency_ms: r
                .try_get::<Option<f64>, _>("peer_avg_latency_ms")
                .ok()
                .flatten()
                .unwrap_or(0.0),
            peer_avg_quality: r
                .try_get::<Option<f64>, _>("peer_avg_quality")
                .ok()
                .flatten()
                .unwrap_or(0.5),
            peer_success_rate: r
                .try_get::<Option<f64>, _>("peer_success_rate")
                .ok()
                .flatten()
                .unwrap_or(0.0),
            peer_sample_count: r
                .try_get::<Option<i64>, _>("peer_sample_count")
                .ok()
                .flatten()
                .unwrap_or(0),
            source_node_count: r.try_get::<i64, _>("source_node_count").unwrap_or(0),
        })
        .collect())
}

#[tauri::command]
pub async fn list_federated_peer_nodes(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    sqlx::query_scalar!(
        "SELECT DISTINCT peer_node_id FROM federated_execution_metrics ORDER BY peer_node_id"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
    .map(|v| v.into_iter().collect())
}

#[tauri::command]
pub async fn clear_federated_metrics_from_peer(
    state: State<'_, AppState>,
    peer_node_id: String,
) -> Result<u64, String> {
    let pool = &*state.pool;
    let result = sqlx::query!(
        "DELETE FROM federated_execution_metrics WHERE peer_node_id = ?",
        peer_node_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(result.rows_affected())
}
