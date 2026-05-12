use sqlx::SqlitePool;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use crate::AppState;

fn current_timestamp() -> String {
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    format!("{}", duration.as_secs())
}

#[tauri::command]
pub async fn record_event(state: tauri::State<'_, AppState>, surface: String, event_type: String, payload: String) -> Result<(), String> {
    let pool = &*state.memory_pool;
    let id = Uuid::new_v4().to_string();
    let ts = current_timestamp();

    sqlx::query(
        "INSERT INTO event_buffer (id, surface, event_type, payload, timestamp) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&surface)
    .bind(&event_type)
    .bind(&payload)
    .bind(&ts)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn flush_event_buffer(state: tauri::State<'_, AppState>) -> Result<usize, String> {
    let pool = &*state.memory_pool;
    
    // 1. Read all buffered events
    let rows = sqlx::query_as::<_, (String, String, String, String, String)>(
        "SELECT id, surface, event_type, payload, timestamp FROM event_buffer ORDER BY timestamp ASC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if rows.is_empty() {
        return Ok(0);
    }

    let count = rows.len();
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    // 2. Insert into personal_workflow_memory
    for (id, surface, event_type, payload, ts) in rows {
        let key = format!("event_{}_{}", surface, event_type);
        // We set confidence to 0.3 as a baseline for a new event (Task 2.2 config baseline).
        let value = payload;
        let provenance = format!("captured_event:{}", surface);
        let zero = 0;
        
        sqlx::query(
            "INSERT INTO personal_workflow_memory (id, key, value, confidence, reinforcement_count, last_reinforced_at, decay_rate, provenance, created_at, updated_at, locked)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
             value=excluded.value, confidence=excluded.confidence, updated_at=excluded.updated_at"
        )
        .bind(&id)
        .bind(&key)
        .bind(&value)
        .bind(0.3) // Baseline confidence
        .bind(zero)
        .bind(&ts)
        .bind(0.05)
        .bind(&provenance)
        .bind(&ts)
        .bind(&ts)
        .bind(false)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    // 3. Clear buffer
    sqlx::query("DELETE FROM event_buffer")
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(count)
}
