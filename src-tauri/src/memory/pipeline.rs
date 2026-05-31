// AOIL Subsystem 19: Continuous Learning Pipeline
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Serialize, Deserialize)]
pub struct LearningReport {
    pub events_processed: u32,
    pub candidates_extracted: u32,
    pub governance_blocked: u32,
    pub awaiting_review: u32,
    pub timestamp: String,
}

#[tauri::command]
pub async fn run_learning_pipeline(
    state: tauri::State<'_, AppState>,
) -> Result<LearningReport, String> {
    let pool = &*state.memory_pool;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;

    // Stage 1: INGESTION (Stubbed)
    // Stage 2: EXTRACTION (Stubbed)
    // Stage 3: GOVERNANCE VALIDATION (Stubbed)
    // Stage 4: CONFIDENCE SCORING (Stubbed)
    // Stage 5: MEMORY WRITE (Stubbed)

    // Auto-archive PENDING entries older than 7 days
    let seven_days_ago = now - (7 * 24 * 60 * 60);
    // created_at is stored as TEXT in personal_workflow_memory
    sqlx::query(
        "UPDATE personal_workflow_memory 
         SET status = 'ARCHIVED', updated_at = ?
         WHERE status = 'PENDING' AND CAST(created_at AS INTEGER) < ?",
    )
    .bind(now.to_string())
    .bind(seven_days_ago)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(LearningReport {
        events_processed: 0,
        candidates_extracted: 0,
        governance_blocked: 0,
        awaiting_review: 0,
        timestamp: now.to_string(),
    })
}

#[tauri::command]
pub async fn acknowledge_pending_memory(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string();

    // Risk 1 Mitigation: Minimum Signal Threshold
    // No pattern is promoted from PENDING to ACTIVE with fewer than 5 independent confirming events
    let reinforcement_count: Option<i64> =
        sqlx::query_scalar("SELECT reinforcement_count FROM personal_workflow_memory WHERE id = ?")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

    let rc = reinforcement_count.unwrap_or(0);
    if rc < 5 {
        return Err(format!("Minimum Signal Threshold not met. This pattern has {}/5 confirming events required for activation.", rc));
    }

    sqlx::query(
        "UPDATE personal_workflow_memory SET status = 'ACTIVE', updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    super::log_audit(
        pool,
        "acknowledge_pending",
        "personal_workflow_memory",
        &id,
        "user",
        None,
        Some("ACTIVE"),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn reject_pending_memory(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string();
    sqlx::query(
        "UPDATE personal_workflow_memory SET status = 'REJECTED', updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    super::log_audit(
        pool,
        "reject_pending",
        "personal_workflow_memory",
        &id,
        "user",
        None,
        Some("REJECTED"),
    )
    .await?;
    Ok(())
}

// Risk 1 Mitigation: Pollution Detection Heuristics
#[derive(Debug, Serialize, Deserialize)]
pub struct PollutionReport {
    pub demoted_to_low: u32,
    pub escalated_to_review: u32,
    pub timestamp: String,
}

#[tauri::command]
pub async fn scan_for_pollution(
    state: tauri::State<'_, AppState>,
) -> Result<PollutionReport, String> {
    // AUD-CRIT-006 Phase 3 implementation: evidence-backed failure-rate predicate.
    // Demotes only rows where:
    //   - status = 'ACTIVE'
    //   - total_uses >= 5 (minimum signal threshold — ignore entries with too few uses)
    //   - failure_rate = (total_uses - success_count) / total_uses > 0.4
    //   - last_reinforced_at is within the 14-day activity window
    // All updates run inside a transaction; rollback on any error.
    let pool = &*state.memory_pool;
    let now_str = chrono::Utc::now().to_rfc3339();
    let cutoff = chrono::Utc::now() - chrono::Duration::days(14);
    let cutoff_str = cutoff.to_rfc3339();

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    // Identify candidates: fetch IDs and evidence before updating.
    let candidates: Vec<(String, i64, i64)> = sqlx::query(
        "SELECT id, success_count, total_uses
         FROM personal_workflow_memory
         WHERE status = 'ACTIVE'
           AND total_uses >= 5
           AND last_reinforced_at >= ?
           AND CAST(total_uses - success_count AS REAL) / CAST(total_uses AS REAL) > 0.4",
    )
    .bind(&cutoff_str)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .filter_map(|row| {
        use sqlx::Row;
        let id: String = row.try_get("id").ok()?;
        let success: i64 = row.try_get("success_count").ok()?;
        let total: i64 = row.try_get("total_uses").ok()?;
        Some((id, success, total))
    })
    .collect();

    let demoted = candidates.len() as u32;

    // Update each candidate individually so we can embed evidence in the provenance field.
    for (id, success_count, total_uses) in &candidates {
        let failure_rate = (*total_uses - *success_count) as f64 / (*total_uses as f64);
        let evidence = format!(
            "pollution_scan: failure_rate={:.2} success={} total={} window=14d demoted_at={}",
            failure_rate, success_count, total_uses, now_str
        );
        sqlx::query(
            "UPDATE personal_workflow_memory
             SET confidence = confidence * 0.5,
                 provenance = ?,
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(&evidence)
        .bind(&now_str)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(PollutionReport {
        demoted_to_low: demoted,
        escalated_to_review: 0,
        timestamp: now_str,
    })
}
