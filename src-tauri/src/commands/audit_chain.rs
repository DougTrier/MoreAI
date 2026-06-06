// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 37 — Cryptographic Audit Chain
// SHA-256 hash chain stored in SQLite; EU AI Act Art. 12/13/14/17 compliance.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use tauri::State;

/// AUD-CRIT-008: Resolve the current verified governance pack hash from app_config.
/// Returns the stored hash, or "not-computed" if it has not been set yet.
/// Callers must pass this to every audit append — an empty hash breaks the audit chain.
pub async fn resolve_governance_hash(pool: &sqlx::SqlitePool) -> String {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM app_config WHERE key = 'governance_hash' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| "not-computed".into())
}

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AuditEntry {
    pub id: String,
    pub chain_position: i64,
    pub previous_hash: String,
    pub entry_hash: String,
    pub session_id: String,
    pub entry_type: String,
    pub payload_hash: String,
    pub payload_ref: String,
    pub payload_preview: Option<String>,
    pub actor: String,
    pub governance_hash: String,
    pub timestamp: String,
}

/// AUDIT-CRIT-009: governance_hash is now a plain String (not Option).
/// Callers must supply the current governance pack hash. Empty string is
/// accepted but logged as a warning so existing callers (e.g. browser.rs)
/// continue to work while governance wiring is completed incrementally.
/// Every field that was previously stored-but-not-hashed is now hashed (CRIT-010).
#[derive(Debug, Deserialize)]
pub struct AppendEntryInput {
    pub session_id: String,
    pub entry_type: String,
    pub payload: String,
    pub payload_ref: String,
    pub payload_preview: Option<String>,
    pub actor: String,
    pub governance_hash: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ChainVerificationResult {
    pub total_entries: i64,
    pub chain_valid: bool,
    pub first_broken_link: Option<i64>,
    pub tamper_evidence: Vec<String>,
}

// ── Hashing ───────────────────────────────────────────────────────────────────

fn sha256(data: &str) -> String {
    let mut h = Sha256::new();
    h.update(data.as_bytes());
    hex::encode(h.finalize())
}

/// AUDIT-CRIT-010: Hash ALL fields that must be immutable — chain_position,
/// previous_hash, session_id, actor, entry_type, payload_hash, payload_ref,
/// governance_hash, timestamp. Previously only 4 of 9 were hashed, allowing
/// actor/session/governance tampering without breaking chain verification.
fn compute_entry_hash(
    chain_position: i64,
    prev: &str,
    session_id: &str,
    actor: &str,
    entry_type: &str,
    payload_hash: &str,
    payload_ref: &str,
    governance_hash: &str,
    ts: &str,
) -> String {
    sha256(&format!(
        "{chain_position}|{prev}|{session_id}|{actor}|{entry_type}|{payload_hash}|{payload_ref}|{governance_hash}|{ts}"
    ))
}

fn map_entry(row: &sqlx::sqlite::SqliteRow) -> AuditEntry {
    AuditEntry {
        id: row.get("id"),
        chain_position: row.get("chain_position"),
        previous_hash: row.get("previous_hash"),
        entry_hash: row.get("entry_hash"),
        session_id: row.get("session_id"),
        entry_type: row.get("entry_type"),
        payload_hash: row.get("payload_hash"),
        payload_ref: row.get("payload_ref"),
        payload_preview: row.get("payload_preview"),
        actor: row.get("actor"),
        governance_hash: row.get("governance_hash"),
        timestamp: row.get("timestamp"),
    }
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn append_audit_entry(
    state: State<'_, AppState>,
    input: AppendEntryInput,
) -> Result<AuditEntry, String> {
    append_internal(&*state.pool, input).await
}

pub async fn append_internal(
    pool: &sqlx::SqlitePool,
    input: AppendEntryInput,
) -> Result<AuditEntry, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let timestamp = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let payload_hash = sha256(&input.payload);

    // AUD-CRIT-008: Reject empty governance hashes on executable production audit paths.
    // Use resolve_governance_hash() to obtain the hash before calling append_internal.
    if input.governance_hash.is_empty() {
        return Err(format!(
            "audit_chain: governance_hash is required for entry_type='{}' actor='{}'. \
             Call audit_chain::resolve_governance_hash(pool).await before appending. \
             This prevents audit entries from being created without verified governance evidence.",
            input.entry_type, input.actor
        ));
    }

    // AUDIT-HIGH-010 fix: Wrap head-read + entry-insert + head-update in a single transaction.
    // SQLite serializes write transactions — the second concurrent caller blocks at BEGIN until
    // the first commits, then reads the updated head before computing its chain_position.
    // The UNIQUE INDEX on chain_position (migration 0060) provides a final safety net.
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    let head = sqlx::query(
        "SELECT last_position, last_hash FROM audit_chain_head WHERE chain_id='global'",
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let chain_position: i64 = head.get::<i64, _>("last_position") + 1;
    let previous_hash: String = head.get("last_hash");

    // AUDIT-CRIT-010: Hash ALL immutable fields — chain_position, previous_hash, session_id,
    // actor, entry_type, payload_hash, payload_ref, governance_hash, timestamp.
    // Previously only 4 of 9 were hashed, allowing actor/session/governance tampering.
    let entry_hash = compute_entry_hash(
        chain_position,
        &previous_hash,
        &input.session_id,
        &input.actor,
        &input.entry_type,
        &payload_hash,
        &input.payload_ref,
        &input.governance_hash,
        &timestamp,
    );

    sqlx::query(
        r#"INSERT INTO audit_entries
           (id, chain_position, previous_hash, entry_hash, session_id, entry_type,
            payload_hash, payload_ref, payload_preview, actor, governance_hash, timestamp)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"#,
    )
    .bind(&id)
    .bind(chain_position)
    .bind(&previous_hash)
    .bind(&entry_hash)
    .bind(&input.session_id)
    .bind(&input.entry_type)
    .bind(&payload_hash)
    .bind(&input.payload_ref)
    .bind(&input.payload_preview)
    .bind(&input.actor)
    .bind(&input.governance_hash)
    .bind(&timestamp)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "UPDATE audit_chain_head SET last_position=?, last_hash=?, last_updated=datetime('now') WHERE chain_id='global'"
    ).bind(chain_position).bind(&entry_hash)
    .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(AuditEntry {
        id,
        chain_position,
        previous_hash,
        entry_hash,
        session_id: input.session_id,
        entry_type: input.entry_type,
        payload_hash,
        payload_ref: input.payload_ref,
        payload_preview: input.payload_preview,
        actor: input.actor,
        governance_hash: input.governance_hash,
        timestamp,
    })
}

#[tauri::command]
pub async fn verify_audit_chain(
    state: State<'_, AppState>,
) -> Result<ChainVerificationResult, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    verify_internal(pool).await
}

#[tauri::command]
pub async fn list_audit_entries(
    state: State<'_, AppState>,
    session_id: Option<String>,
    entry_type: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<AuditEntry>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let lim = limit.unwrap_or(200);

    let rows = match (&session_id, &entry_type) {
        (Some(s), Some(t)) => sqlx::query(
            "SELECT * FROM audit_entries WHERE session_id=? AND entry_type=? ORDER BY chain_position DESC LIMIT ?"
        ).bind(s).bind(t).bind(lim).fetch_all(pool).await,
        (Some(s), None) => sqlx::query(
            "SELECT * FROM audit_entries WHERE session_id=? ORDER BY chain_position DESC LIMIT ?"
        ).bind(s).bind(lim).fetch_all(pool).await,
        (None, Some(t)) => sqlx::query(
            "SELECT * FROM audit_entries WHERE entry_type=? ORDER BY chain_position DESC LIMIT ?"
        ).bind(t).bind(lim).fetch_all(pool).await,
        (None, None) => sqlx::query(
            "SELECT * FROM audit_entries ORDER BY chain_position DESC LIMIT ?"
        ).bind(lim).fetch_all(pool).await,
    }.map_err(|e| e.to_string())?;

    Ok(rows.iter().map(map_entry).collect())
}

#[tauri::command]
pub async fn get_audit_stats(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;

    let total: i64 = sqlx::query("SELECT COUNT(*) as cnt FROM audit_entries")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?
        .get("cnt");

    let head = sqlx::query(
        "SELECT last_position, last_hash, last_updated FROM audit_chain_head WHERE chain_id='global'"
    ).fetch_one(pool).await.map_err(|e| e.to_string())?;

    let type_rows = sqlx::query(
        "SELECT entry_type, COUNT(*) as cnt FROM audit_entries GROUP BY entry_type ORDER BY cnt DESC"
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;

    let by_type: serde_json::Map<String, serde_json::Value> = type_rows
        .iter()
        .map(|r| {
            (
                r.get::<String, _>("entry_type"),
                serde_json::json!(r.get::<i64, _>("cnt")),
            )
        })
        .collect();

    let last_hash: String = head.get("last_hash");
    Ok(serde_json::json!({
        "total_entries": total,
        "chain_head_position": head.get::<i64, _>("last_position"),
        "chain_head_hash": &last_hash[..16.min(last_hash.len())],
        "last_updated": head.get::<String, _>("last_updated"),
        "by_type": by_type,
    }))
}

#[tauri::command]
pub async fn export_audit_chain(
    state: State<'_, AppState>,
    session_id: Option<String>,
    format: String,
) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;

    let rows = if let Some(ref sid) = session_id {
        sqlx::query("SELECT * FROM audit_entries WHERE session_id=? ORDER BY chain_position ASC")
            .bind(sid)
            .fetch_all(pool)
            .await
    } else {
        sqlx::query("SELECT * FROM audit_entries ORDER BY chain_position ASC")
            .fetch_all(pool)
            .await
    }
    .map_err(|e| e.to_string())?;

    let entries: Vec<AuditEntry> = rows.iter().map(map_entry).collect();
    let verification = verify_internal(pool).await?;

    if format == "json" {
        return serde_json::to_string_pretty(&serde_json::json!({
            "exported_at": chrono::Utc::now().to_rfc3339(),
            "session_filter": session_id,
            "chain_verification": verification,
            "entries": entries,
        }))
        .map_err(|e| e.to_string());
    }

    // Markdown
    let date = chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S UTC")
        .to_string();
    let mut md = format!("# Cryptographic Audit Chain\n\n_Generated: {date}_\n\n");

    if let Some(ref sid) = session_id {
        md.push_str(&format!("**Session:** `{sid}`\n\n"));
    }

    md.push_str("## Chain Integrity\n\n");
    if verification.chain_valid {
        md.push_str(&format!(
            "✅ **VALID** — {} entries verified\n\n",
            verification.total_entries
        ));
    } else {
        md.push_str(&format!(
            "❌ **TAMPER DETECTED** — {} entries, first broken at position {}\n\n",
            verification.total_entries,
            verification.first_broken_link.map_or(-1, |p| p)
        ));
        for e in &verification.tamper_evidence {
            md.push_str(&format!("- {e}\n"));
        }
        md.push('\n');
    }

    md.push_str("## Audit Entries\n\n");
    md.push_str("| # | Timestamp | Type | Actor | Preview | Hash |\n");
    md.push_str("|---|-----------|------|-------|---------|------|\n");
    for e in &entries {
        let preview = e
            .payload_preview
            .as_deref()
            .unwrap_or("")
            .replace('|', "\\|");
        let hash_short = &e.entry_hash[..12.min(e.entry_hash.len())];
        md.push_str(&format!(
            "| {} | {} | `{}` | {} | {} | `{}…` |\n",
            e.chain_position,
            &e.timestamp[..19],
            e.entry_type,
            e.actor,
            preview,
            hash_short
        ));
    }

    md.push_str("\n---\n\n_Satisfies EU AI Act Art. 12 (record-keeping), Art. 13 (transparency), Art. 14 (human oversight), Art. 17 (quality management)._\n");
    Ok(md)
}

// ── Internal ──────────────────────────────────────────────────────────────────

pub(crate) async fn verify_internal(
    pool: &sqlx::SqlitePool,
) -> Result<ChainVerificationResult, String> {
    // AUDIT-CRIT-010: Fetch all fields needed for the expanded hash formula.
    let rows = sqlx::query(
        "SELECT chain_position, previous_hash, entry_hash, session_id, actor, \
         entry_type, payload_hash, payload_ref, governance_hash, timestamp \
         FROM audit_entries ORDER BY chain_position ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total = rows.len() as i64;
    if total == 0 {
        return Ok(ChainVerificationResult {
            total_entries: 0,
            chain_valid: true,
            first_broken_link: None,
            tamper_evidence: vec![],
        });
    }

    let mut evidence: Vec<String> = vec![];
    let mut first_broken: Option<i64> = None;
    let mut prev_hash = "GENESIS".to_string();

    for row in &rows {
        let pos: i64 = row.get("chain_position");
        let row_prev: String = row.get("previous_hash");
        let row_hash: String = row.get("entry_hash");
        let session_id: String = row.get("session_id");
        let actor: String = row.get("actor");
        let entry_type: String = row.get("entry_type");
        let payload_hash: String = row.get("payload_hash");
        let payload_ref: String = row.get("payload_ref");
        let governance_hash: String = row.get("governance_hash");
        let timestamp: String = row.get("timestamp");

        // AUDIT-CRIT-010: Recompute with the full expanded hash formula.
        let expected = compute_entry_hash(
            pos,
            &row_prev,
            &session_id,
            &actor,
            &entry_type,
            &payload_hash,
            &payload_ref,
            &governance_hash,
            &timestamp,
        );

        if row_prev != prev_hash {
            if first_broken.is_none() {
                first_broken = Some(pos);
            }
            evidence.push(format!("Position {pos}: previous_hash chain break"));
        }
        if row_hash != expected {
            if first_broken.is_none() {
                first_broken = Some(pos);
            }
            evidence.push(format!(
                "Position {pos}: entry_hash mismatch — possible tamper"
            ));
        }
        prev_hash = row_hash;
    }

    Ok(ChainVerificationResult {
        total_entries: total,
        chain_valid: evidence.is_empty(),
        first_broken_link: first_broken,
        tamper_evidence: evidence,
    })
}
