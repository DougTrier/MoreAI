use super::{log_audit, DecayReport, MemoryScope};
use crate::AppState;
use std::time::{SystemTime, UNIX_EPOCH};

fn current_timestamp_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

const _THIRTY_DAYS: u64 = 30 * 24 * 60 * 60;
const _NINETY_DAYS: u64 = 90 * 24 * 60 * 60;

#[tauri::command]
pub async fn trigger_decay_job(state: tauri::State<'_, AppState>) -> Result<DecayReport, String> {
    let pool = &*state.memory_pool;
    let mut total_decayed = 0;
    let mut total_archived = 0;

    // We decay personal_workflow_memory, project_memory, code_brain, asset_memory
    let tables = vec![
        "personal_workflow_memory",
        "project_memory",
        "code_brain",
        "asset_memory",
    ];

    let now = current_timestamp_secs();

    for table in tables {
        // Apply temporal decay on a schedule (exponential decay of confidence based on recency)
        // Let's approximate: half-life is 30 days.
        // We will just lower the confidence directly.
        // SQL: confidence = confidence * exp(-ln(2) * (now - last_reinforced_at) / 30 days)
        // Since sqlite doesn't have exp natively without extensions, we will do it in Rust.

        let rows = sqlx::query_as::<_, (String, f64, String, bool)>(&format!(
            "SELECT id, confidence, last_reinforced_at, locked FROM {} WHERE archived = 0 AND locked = 0",
            table
        ))
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        for (id, mut confidence, last_reinforced_at, locked) in rows {
            if locked {
                continue;
            }
            let last_ts = last_reinforced_at.parse::<u64>().unwrap_or(now);
            if now > last_ts {
                let days_elapsed = (now - last_ts) as f64 / (24.0 * 3600.0);
                if days_elapsed > 1.0 {
                    // Risk 2 Mitigation: Confidence ceiling decay
                    let ceiling =
                        crate::memory::confidence::ConfidenceEngine::apply_ceiling(1.0, table);
                    let mut effective_days = days_elapsed;

                    if confidence >= ceiling * 0.99 {
                        if days_elapsed < 60.0 {
                            effective_days = 0.0; // Protected from decay
                        } else {
                            effective_days = days_elapsed - 60.0;
                        }
                    }

                    confidence = crate::memory::confidence::ConfidenceEngine::decay_step(
                        confidence,
                        effective_days,
                        None,
                    );

                    let mut archive = false;
                    // Stale memory archival: < 0.1 for 30+ days
                    if confidence < 0.1 && days_elapsed >= 30.0 {
                        archive = true;
                    }

                    if archive {
                        sqlx::query(&format!("UPDATE {} SET archived = 1, confidence = ?, updated_at = ? WHERE id = ?", table))
                            .bind(confidence)
                            .bind(now.to_string())
                            .bind(&id)
                            .execute(pool)
                            .await
                            .map_err(|e| e.to_string())?;
                        total_archived += 1;
                        log_audit(pool, "archive", table, &id, "system", None, None).await?;
                    } else {
                        sqlx::query(&format!(
                            "UPDATE {} SET confidence = ?, updated_at = ? WHERE id = ?",
                            table
                        ))
                        .bind(confidence)
                        .bind(now.to_string())
                        .bind(&id)
                        .execute(pool)
                        .await
                        .map_err(|e| e.to_string())?;
                        total_decayed += 1;
                    }
                }
            }
        }
    }

    Ok(DecayReport {
        entries_decayed: total_decayed,
        entries_archived: total_archived,
    })
}

#[tauri::command]
pub async fn contradict_memory(
    state: tauri::State<'_, AppState>,
    scope: MemoryScope,
    id: String,
) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let now = current_timestamp_secs().to_string();

    let is_locked: bool = sqlx::query_scalar(&format!(
        "SELECT locked FROM {} WHERE id = ?",
        scope.table_name()
    ))
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .unwrap_or(false);

    if is_locked {
        return Err("MemoryLocked".to_string());
    }

    // Lower confidence by contradiction weight (0.15)
    sqlx::query(&format!(
        "UPDATE {} SET confidence = MAX(0.0, confidence - 0.15), updated_at = ? WHERE id = ?",
        scope.table_name()
    ))
    .bind(&now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    log_audit(
        pool,
        "contradict",
        scope.table_name(),
        &id,
        "system",
        None,
        None,
    )
    .await?;
    Ok(())
}
