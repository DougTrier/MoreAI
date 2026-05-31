use crate::AppState;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
pub struct ExtractedPattern {
    pub id: String,
    pub pattern_type: String,
    pub description: String,
    pub confidence: f64,
    pub trigger_events: String,
    pub acknowledged: bool,
    pub rejected: bool,
    pub created_at: String,
    pub updated_at: String,
}

fn current_timestamp() -> String {
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    format!("{}", duration.as_secs())
}

#[tauri::command]
pub async fn extract_patterns(state: tauri::State<'_, AppState>) -> Result<usize, String> {
    // Stub for pattern extraction engine logic.
    // In production, this would query personal_workflow_memory for raw events,
    // identify naming conventions, routing preferences, etc.
    let pool = &*state.memory_pool;

    // Example: Simulated extraction logic
    // Let's pretend we found a new naming convention pattern
    let id = Uuid::new_v4().to_string();
    let ts = current_timestamp();
    let events_json = "[\"event_id_1\", \"event_id_2\"]".to_string();

    sqlx::query(
        "INSERT INTO extracted_patterns (id, pattern_type, description, confidence, trigger_events, acknowledged, rejected, created_at, updated_at) 
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)"
    )
    .bind(&id)
    .bind("naming_convention")
    .bind("camelCase used in 94% of IDE sessions")
    .bind(0.3)
    .bind(&events_json)
    .bind(&ts)
    .bind(&ts)
    .execute(pool)
    .await
    .map_err(|e| format!("Pattern insertion failed: {}", e))?;

    // Return the number of new patterns extracted
    Ok(1)
}

#[tauri::command]
pub async fn list_extracted_patterns(
    state: tauri::State<'_, AppState>,
    include_rejected: bool,
) -> Result<Vec<ExtractedPattern>, String> {
    let pool = &*state.memory_pool;
    let query = if include_rejected {
        "SELECT id, pattern_type, description, confidence, trigger_events, acknowledged, rejected, created_at, updated_at FROM extracted_patterns ORDER BY confidence DESC"
    } else {
        "SELECT id, pattern_type, description, confidence, trigger_events, acknowledged, rejected, created_at, updated_at FROM extracted_patterns WHERE rejected = 0 ORDER BY confidence DESC"
    };

    let rows = sqlx::query_as::<
        _,
        (
            String,
            String,
            String,
            f64,
            String,
            bool,
            bool,
            String,
            String,
        ),
    >(query)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Fetch failed: {}", e))?;

    let patterns = rows
        .into_iter()
        .map(|row| ExtractedPattern {
            id: row.0,
            pattern_type: row.1,
            description: row.2,
            confidence: row.3,
            trigger_events: row.4,
            acknowledged: row.5,
            rejected: row.6,
            created_at: row.7,
            updated_at: row.8,
        })
        .collect();

    Ok(patterns)
}

#[tauri::command]
pub async fn acknowledge_pattern(
    state: tauri::State<'_, AppState>,
    pattern_id: String,
) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let ts = current_timestamp();

    let row = sqlx::query_as::<_, (String, f64)>(
        "SELECT description, confidence FROM extracted_patterns WHERE id = ?",
    )
    .bind(&pattern_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or("Pattern not found")?;

    sqlx::query("UPDATE extracted_patterns SET acknowledged = 1, updated_at = ? WHERE id = ?")
        .bind(&ts)
        .bind(&pattern_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    // Acknowledgment promotes them to PersonalWorkflowMemory at their current confidence
    let key = format!("pattern_{}", pattern_id);
    let zero = 0;
    sqlx::query(
        "INSERT INTO personal_workflow_memory (id, key, value, confidence, reinforcement_count, last_reinforced_at, decay_rate, provenance, created_at, updated_at, locked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET confidence=excluded.confidence, updated_at=excluded.updated_at"
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&key)
    .bind(&row.0)
    .bind(row.1)
    .bind(zero)
    .bind(&ts)
    .bind(0.05)
    .bind("user_acknowledged_pattern")
    .bind(&ts)
    .bind(&ts)
    .bind(false)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    super::log_audit(
        pool,
        "acknowledge",
        "extracted_patterns",
        &pattern_id,
        "user",
        None,
        None,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn reject_pattern(
    state: tauri::State<'_, AppState>,
    pattern_id: String,
) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let ts = current_timestamp();

    // User correction (reject pattern) immediately lowers confidence and logs a rejection event
    sqlx::query("UPDATE extracted_patterns SET rejected = 1, confidence = confidence - 0.1, updated_at = ? WHERE id = ?")
        .bind(&ts)
        .bind(&pattern_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    super::log_audit(
        pool,
        "reject",
        "extracted_patterns",
        &pattern_id,
        "user",
        None,
        None,
    )
    .await?;
    Ok(())
}
