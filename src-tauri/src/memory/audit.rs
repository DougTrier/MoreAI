// AOIL Subsystem 18: Memory Audit Trail (Full Spec)
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::time::{SystemTime, UNIX_EPOCH};
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::AppState;
use super::{AuditEntry, TimeRange};

#[derive(Debug, Serialize, Deserialize)]
pub struct AuditFilter {
    pub memory_table: Option<String>,
    pub entry_id: Option<String>,
    pub event_type: Option<String>, // 'operation' column
    pub actor: Option<String>,
    pub time_range: Option<TimeRange>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AuditExport {
    pub timestamp: String,
    pub range: TimeRange,
    pub events: Vec<AuditEntry>,
    pub signature: String,
}

#[tauri::command]
pub async fn query_audit(state: tauri::State<'_, AppState>, filter: AuditFilter) -> Result<Vec<AuditEntry>, String> {
    let pool = &*state.memory_pool;
    
    let mut query_str = "SELECT id, operation, memory_table, memory_id, actor, previous_value, new_value, timestamp FROM memory_audit_log WHERE 1=1".to_string();
    
    // We build the query dynamically
    if let Some(ref table) = filter.memory_table {
        query_str.push_str(&format!(" AND memory_table = '{}'", table.replace("'", "''")));
    }
    if let Some(ref eid) = filter.entry_id {
        query_str.push_str(&format!(" AND memory_id = '{}'", eid.replace("'", "''")));
    }
    if let Some(ref ev) = filter.event_type {
        query_str.push_str(&format!(" AND operation = '{}'", ev.replace("'", "''")));
    }
    if let Some(ref act) = filter.actor {
        query_str.push_str(&format!(" AND actor = '{}'", act.replace("'", "''")));
    }
    if let Some(ref range) = filter.time_range {
        query_str.push_str(&format!(" AND timestamp >= '{}' AND timestamp <= '{}'", range.start.replace("'", "''"), range.end.replace("'", "''")));
    }
    
    query_str.push_str(" ORDER BY timestamp DESC");
    
    let rows = sqlx::query_as::<_, (String, String, String, String, String, Option<String>, Option<String>, String)>(&query_str)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(|(id, operation, memory_table, memory_id, actor, previous_value, new_value, timestamp)| AuditEntry {
        id,
        operation,
        memory_table,
        memory_id,
        actor,
        previous_value,
        new_value,
        timestamp,
    }).collect())
}

#[tauri::command]
pub async fn export_audit(state: tauri::State<'_, AppState>, range: TimeRange) -> Result<AuditExport, String> {
    // 1. Fetch events
    let filter = AuditFilter {
        memory_table: None,
        entry_id: None,
        event_type: None,
        actor: None,
        time_range: Some(TimeRange { start: range.start.clone(), end: range.end.clone() }),
    };
    let events = query_audit(state.clone(), filter).await?;
    
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let timestamp = format!("{}", duration.as_secs());
    
    // 2. Generate JSON payload for signature
    let payload = serde_json::to_string(&events).map_err(|e| e.to_string())?;
    
    // 3. Create HMAC signature
    // In production, we'd retrieve this key from `keys.db`.
    // For now, we simulate pulling a master key.
    let hmac_key = b"simulate_keys_db_master_key";
    let mut mac = Hmac::<Sha256>::new_from_slice(hmac_key).map_err(|e| e.to_string())?;
    mac.update(payload.as_bytes());
    let result = mac.finalize();
    let signature = hex::encode(result.into_bytes());

    Ok(AuditExport {
        timestamp,
        range,
        events,
        signature,
    })
}

// ─────────────────────────────────────────────────────────────────
// Risk 4 Mitigation: Governance Drift (Integrity Scoring & Rollback)
// ─────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct RuleHealth {
    pub rule_id: String,
    pub rule_key: String,
    pub tier: String,
    pub enforcement_count: i64,
    pub override_count: i64,
    pub override_rate: f64,
    pub recommendation: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GovernanceHealthReport {
    pub generated_at: String,
    pub window_days: i64,
    pub rules: Vec<RuleHealth>,
    pub redundant_rules: Vec<String>,
}

#[tauri::command]
pub async fn get_governance_health_report(state: tauri::State<'_, AppState>) -> Result<GovernanceHealthReport, String> {
    let pool = &*state.memory_pool;
    
    // 30 day window
    let thirty_days_ago = (SystemTime::now() - std::time::Duration::from_secs(30 * 24 * 60 * 60))
        .duration_since(UNIX_EPOCH).unwrap().as_secs();
    
    // Fetch all active rules
    let active_rules = sqlx::query_as::<_, (String, String, String)>(
        "SELECT id, rule_key, tier FROM governance_memory WHERE tier != 'deprecated'"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    let mut rules_health = Vec::new();
    let mut redundant_rules = Vec::new();

    for (id, key, tier) in active_rules {
        // Count enforcements
        let enc_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM memory_audit_log WHERE memory_table = 'governance_memory' AND memory_id = ? AND operation = 'enforce' AND timestamp >= ?"
        )
        .bind(&id).bind(&thirty_days_ago.to_string())
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        // Count overrides
        let ovr_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM memory_audit_log WHERE memory_table = 'governance_memory' AND memory_id = ? AND operation = 'override' AND timestamp >= ?"
        )
        .bind(&id).bind(&thirty_days_ago.to_string())
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        let override_rate = if enc_count > 0 { (ovr_count as f64) / (enc_count as f64) } else { 0.0 };
        
        let mut recommendation = None;
        if override_rate > 0.6 && tier == "hard_constraint" {
            recommendation = Some("You're frequently overriding this rule. Should it be downgraded to Strong Preference?".to_string());
        }

        if enc_count == 0 {
            redundant_rules.push(key.clone());
        }

        rules_health.push(RuleHealth {
            rule_id: id,
            rule_key: key,
            tier,
            enforcement_count: enc_count,
            override_count: ovr_count,
            override_rate,
            recommendation,
        });
    }

    Ok(GovernanceHealthReport {
        generated_at: chrono::Utc::now().to_rfc3339(),
        window_days: 30,
        rules: rules_health,
        redundant_rules,
    })
}

#[tauri::command]
pub async fn rollback_governance_change(state: tauri::State<'_, AppState>, audit_id: String) -> Result<(), String> {
    let pool = &*state.memory_pool;
    
    // Find the audit log entry
    let (memory_id, operation, prev_val) = sqlx::query_as::<_, (String, String, Option<String>)>(
        "SELECT memory_id, operation, previous_value FROM memory_audit_log WHERE id = ? AND memory_table = 'governance_memory'"
    )
    .bind(&audit_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?
    .ok_or("Audit entry not found or not a governance change")?;

    if operation != "update" && operation != "delete" {
        return Err("Can only rollback updates or deletes".to_string());
    }

    let prev = prev_val.ok_or("No previous value to rollback to")?;
    // prev is JSON containing the old rule_value, tier, etc.
    let old_data: serde_json::Value = serde_json::from_str(&prev).map_err(|e| format!("Invalid JSON in previous_value: {}", e))?;

    let old_tier = old_data["tier"].as_str().unwrap_or("hard_constraint");
    let old_value = old_data["rule_value"].as_str().unwrap_or("");
    let old_key = old_data["rule_key"].as_str().unwrap_or("");

    if operation == "delete" {
        // Re-insert
        sqlx::query(
            "INSERT INTO governance_memory (id, rule_key, rule_value, tier, locked, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)"
        )
        .bind(&memory_id).bind(old_key).bind(old_value).bind(old_tier)
        .bind(chrono::Utc::now().to_rfc3339()).bind(chrono::Utc::now().to_rfc3339())
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;
    } else {
        // Update
        sqlx::query(
            "UPDATE governance_memory SET rule_value = ?, tier = ?, updated_at = ? WHERE id = ?"
        )
        .bind(old_value).bind(old_tier).bind(chrono::Utc::now().to_rfc3339()).bind(&memory_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;
    }

    // Log the rollback
    let rollback_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO memory_audit_log (id, operation, memory_table, memory_id, actor, previous_value, new_value, timestamp) VALUES (?, 'rollback', 'governance_memory', ?, 'user', NULL, NULL, ?)"
    )
    .bind(rollback_id).bind(&memory_id).bind(chrono::Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(())
}
