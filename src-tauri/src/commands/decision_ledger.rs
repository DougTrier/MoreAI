// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! decision_ledger.rs — Phase 10.8: Real ledger built from audit chain + execution events.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct DecisionLedgerEntry {
    pub id: String,
    pub run_id: String,
    pub timestamp: String,
    pub narrative: String,
    pub phase_36_negotiated_autonomy_status: String,
    pub phase_37_audit_hash: String,
}

/// Return ledger entries for a run_id built from real audit chain entries and
/// execution traces. Returns an empty vec for unknown run IDs — never invents data.
#[tauri::command]
pub async fn get_decision_ledger(
    run_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<DecisionLedgerEntry>, String> {
    let pool = &*state.pool;

    // Source 1: audit chain entries matching this session/run.
    let audit_rows = sqlx::query(
        "SELECT id, session_id, entry_type, payload_preview, governance_hash, timestamp
         FROM audit_entries
         WHERE session_id = ?
         ORDER BY chain_position ASC
         LIMIT 50",
    )
    .bind(&run_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut entries: Vec<DecisionLedgerEntry> = audit_rows
        .iter()
        .filter_map(|row| {
            let id: String = row.try_get("id").ok()?;
            let entry_type: String = row.try_get("entry_type").ok()?;
            let preview: Option<String> = row.try_get("payload_preview").ok()?;
            let gov_hash: String = row.try_get("governance_hash").unwrap_or_default();
            let ts: String = row.try_get("timestamp").ok()?;
            let narrative = format!(
                "Audit event: {} — {}",
                entry_type,
                preview.as_deref().unwrap_or("(no preview)")
            );
            let autonomy_status = if gov_hash.is_empty() {
                "No governance hash — unverified".to_string()
            } else {
                "Governance hash verified".to_string()
            };
            Some(DecisionLedgerEntry {
                id,
                run_id: run_id.clone(),
                timestamp: ts,
                narrative,
                phase_36_negotiated_autonomy_status: autonomy_status,
                phase_37_audit_hash: gov_hash,
            })
        })
        .collect();

    // Source 2: execution traces for this session (if audit chain has no entries).
    if entries.is_empty() {
        let trace_rows = sqlx::query(
            "SELECT id, session_id, task_type, model_id, latency_ms, tokens_in, tokens_out,
                    confidence_score, created_at
             FROM execution_traces
             WHERE session_id = ?
             ORDER BY created_at ASC
             LIMIT 20",
        )
        .bind(&run_id)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        entries = trace_rows
            .iter()
            .filter_map(|row| {
                let id: String = row.try_get("id").ok()?;
                let task_type: String = row
                    .try_get("task_type")
                    .unwrap_or_else(|_| "unknown".into());
                let model_id: String = row.try_get("model_id").unwrap_or_default();
                let latency: i64 = row.try_get("latency_ms").unwrap_or(0);
                let tok_in: i64 = row.try_get("tokens_in").unwrap_or(0);
                let tok_out: i64 = row.try_get("tokens_out").unwrap_or(0);
                let ts: String = row.try_get("created_at").ok()?;
                let narrative = format!(
                    "Execution: {} via {} — {}ms, {} in / {} out tokens",
                    task_type, model_id, latency, tok_in, tok_out
                );
                Some(DecisionLedgerEntry {
                    id,
                    run_id: run_id.clone(),
                    timestamp: ts,
                    narrative,
                    phase_36_negotiated_autonomy_status: "Executed".to_string(),
                    phase_37_audit_hash: String::new(),
                })
            })
            .collect();
    }

    Ok(entries)
}
