// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/execution_debt.rs — I7: Execution Debt Tracker
//! =========================================================
//! Scans execution_traces and cli_commands for patterns that indicate
//! unverified, low-confidence, or security-path debt. Stores classified
//! items in execution_debt (migration 0256). The scan is idempotent —
//! re-running it never creates duplicate items.
//!
//! Debt types:
//!   unverified         — output accepted but confidence was never measured
//!   rework             — run needed >2 retries before acceptance
//!   low_confidence_model — accepted output with confidence_score < 0.40
//!   security_path      — cli_command completed on shell:exec / fs:delete / untrusted-write path
//!
//! Registered Tauri commands:
//!   scan_and_classify_debt()
//!   get_debt_items(risk_level?, status?, limit?)
//!   get_debt_summary()
//!   resolve_debt_item(id, resolution, note?)

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Return types ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DebtItem {
    pub id: String,
    pub source_id: String,
    pub source_table: String,
    pub risk_level: String,
    pub debt_type: String,
    pub description: String,
    pub model_id: Option<String>,
    pub task_type: Option<String>,
    pub status: String,
    pub resolved_at: Option<String>,
    pub resolution_note: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DebtSummary {
    pub total_open: i64,
    pub critical_count: i64,
    pub high_count: i64,
    pub medium_count: i64,
    pub low_count: i64,
    pub total_resolved: i64,
    pub total_dismissed: i64,
    pub last_scan: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ScanResult {
    pub new_items_created: i64,
    pub already_tracked: i64,
    pub scanned_traces: i64,
    pub scanned_commands: i64,
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Insert one debt item, ignoring the row if UNIQUE(source_id, debt_type) already exists.
/// Returns true if a new row was created.
async fn insert_debt(
    pool: &sqlx::SqlitePool,
    source_id: &str,
    source_table: &str,
    risk_level: &str,
    debt_type: &str,
    description: &str,
    model_id: Option<&str>,
    task_type: Option<&str>,
) -> Result<bool, String> {
    let id = Uuid::new_v4().to_string();
    let now = now_utc();

    let rows_affected = sqlx::query(
        "INSERT OR IGNORE INTO execution_debt
             (id, source_id, source_table, risk_level, debt_type, description,
              model_id, task_type, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)",
    )
    .bind(&id)
    .bind(source_id)
    .bind(source_table)
    .bind(risk_level)
    .bind(debt_type)
    .bind(description)
    .bind(model_id)
    .bind(task_type)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?
    .rows_affected();

    Ok(rows_affected > 0)
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Scan execution_traces and cli_commands for debt patterns.
/// Idempotent — safe to call multiple times; duplicates are silently ignored.
#[tauri::command]
pub async fn scan_and_classify_debt(state: State<'_, AppState>) -> Result<ScanResult, String> {
    let pool = &*state.pool;
    let mut new_items: i64 = 0;
    let mut already_tracked: i64 = 0;

    // ── Scan 1: execution_traces ──────────────────────────────────────────────
    //
    // Pull traces that might carry debt. Use query() because execution_debt is a
    // new table whose schema isn't in the offline sqlx cache yet.

    let traces = sqlx::query(
        r#"SELECT
            et.id,
            et.model_id,
            et.task_type,
            et.confidence_score,
            et.retries,
            et.output_accepted,
            COALESCE(m.name, et.model_id) AS model_name
           FROM execution_traces et
           LEFT JOIN models m ON m.id = et.model_id
           WHERE et.output_accepted = 1
             AND et.created_at >= datetime('now', '-90 days')"#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let scanned_traces = traces.len() as i64;

    for row in &traces {
        use sqlx::Row;
        let id: String = row.try_get("id").unwrap_or_default();
        let model_id: Option<String> = row.try_get("model_id").ok();
        let task_type: Option<String> = row.try_get("task_type").ok();
        let conf: Option<f64> = row.try_get("confidence_score").ok().flatten();
        let retries: i64 = row.try_get::<i64, _>("retries").unwrap_or(0);
        let model_name: String = row.try_get("model_name").unwrap_or_default();

        // Debt type 1 — low_confidence_model
        // Accepted output but confidence score was measured and is below threshold.
        if let Some(c) = conf {
            if c < 0.40 {
                let desc = format!(
                    "Accepted output from {} has low confidence score ({:.2}). \
                     Consider re-running with a higher-quality model.",
                    model_name, c
                );
                if insert_debt(
                    pool,
                    &id,
                    "execution_traces",
                    "medium",
                    "low_confidence_model",
                    &desc,
                    model_id.as_deref(),
                    task_type.as_deref(),
                )
                .await?
                {
                    new_items += 1;
                } else {
                    already_tracked += 1;
                }
            }
        }

        // Debt type 2 — unverified
        // Accepted output with no confidence measurement at all.
        if conf.is_none() {
            let desc = format!(
                "Output from {} was accepted but no confidence score was recorded. \
                 Quality of this output is unverified.",
                model_name
            );
            if insert_debt(
                pool,
                &id,
                "execution_traces",
                "low",
                "unverified",
                &desc,
                model_id.as_deref(),
                task_type.as_deref(),
            )
            .await?
            {
                new_items += 1;
            } else {
                already_tracked += 1;
            }
        }

        // Debt type 3 — rework
        // Output was eventually accepted but required excessive retries.
        if retries > 2 {
            let desc = format!(
                "{} required {} retries before producing an accepted output. \
                 Review whether task framing or model selection needs improvement.",
                model_name, retries
            );
            if insert_debt(
                pool,
                &id,
                "execution_traces",
                "low",
                "rework",
                &desc,
                model_id.as_deref(),
                task_type.as_deref(),
            )
            .await?
            {
                new_items += 1;
            } else {
                already_tracked += 1;
            }
        }
    }

    // ── Scan 2: cli_commands — security-path debt ─────────────────────────────
    //
    // Find completed commands that touched high-risk permission paths.

    let commands = sqlx::query(
        r#"SELECT id, intent, command, permissions_json, trust_domain, issued_at
           FROM cli_commands
           WHERE status = 'completed'
             AND issued_at >= datetime('now', '-90 days')"#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let scanned_commands = commands.len() as i64;

    for row in &commands {
        use sqlx::Row;
        let id: String = row.try_get("id").unwrap_or_default();
        let intent: String = row.try_get("intent").unwrap_or_default();
        let perms: String = row
            .try_get("permissions_json")
            .unwrap_or_else(|_| "[]".to_string());
        let domain: String = row.try_get("trust_domain").unwrap_or_default();

        // Classify security-path risk using the same logic as risk_predictor::score_cli_command
        let perms_list: Vec<String> = serde_json::from_str(&perms).unwrap_or_default();
        let risk = crate::commands::risk_predictor::score_cli_command(&perms_list, &domain);

        if risk == "high" {
            // Determine what made it high-risk for a meaningful description
            let reason = if perms_list.iter().any(|p| p == "shell:exec") {
                "shell:exec permission — arbitrary shell execution"
            } else if perms_list.iter().any(|p| p.starts_with("fs:delete")) {
                "fs:delete permission — file deletion"
            } else {
                "untrusted write on external/p2p/federated domain"
            };

            let desc = format!(
                "CLI command completed with high-risk permission: {}. \
                 Intent: \"{}\". Verify this was intentional and the output is correct.",
                reason,
                if intent.len() > 80 {
                    &intent[..80]
                } else {
                    &intent
                }
            );

            if insert_debt(
                pool,
                &id,
                "cli_commands",
                "high",
                "security_path",
                &desc,
                None,
                None,
            )
            .await?
            {
                new_items += 1;
            } else {
                already_tracked += 1;
            }
        }
    }

    Ok(ScanResult {
        new_items_created: new_items,
        already_tracked,
        scanned_traces,
        scanned_commands,
    })
}

/// Return open (or all) debt items, ordered by risk level then date.
#[tauri::command]
pub async fn get_debt_items(
    state: State<'_, AppState>,
    risk_level: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<DebtItem>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(200).min(500);
    let status_filter = status.as_deref().unwrap_or("open");

    // Map risk level to sort order for display (critical > high > medium > low)
    let rows = match risk_level.as_deref() {
        Some(lvl) => sqlx::query(
            r#"SELECT id, source_id, source_table, risk_level, debt_type,
                          description, model_id, task_type, status,
                          resolved_at, resolution_note, created_at
                   FROM execution_debt
                   WHERE status = ? AND risk_level = ?
                   ORDER BY CASE risk_level
                     WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                     WHEN 'medium'   THEN 2 ELSE 3 END,
                     created_at DESC
                   LIMIT ?"#,
        )
        .bind(status_filter)
        .bind(lvl)
        .bind(lim)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?,
        None => sqlx::query(
            r#"SELECT id, source_id, source_table, risk_level, debt_type,
                          description, model_id, task_type, status,
                          resolved_at, resolution_note, created_at
                   FROM execution_debt
                   WHERE status = ?
                   ORDER BY CASE risk_level
                     WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                     WHEN 'medium'   THEN 2 ELSE 3 END,
                     created_at DESC
                   LIMIT ?"#,
        )
        .bind(status_filter)
        .bind(lim)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?,
    };

    use sqlx::Row;
    let items = rows
        .iter()
        .map(|r| DebtItem {
            id: r.try_get("id").unwrap_or_default(),
            source_id: r.try_get("source_id").unwrap_or_default(),
            source_table: r.try_get("source_table").unwrap_or_default(),
            risk_level: r.try_get("risk_level").unwrap_or_default(),
            debt_type: r.try_get("debt_type").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            model_id: r.try_get("model_id").ok().flatten(),
            task_type: r.try_get("task_type").ok().flatten(),
            status: r.try_get("status").unwrap_or_default(),
            resolved_at: r.try_get("resolved_at").ok().flatten(),
            resolution_note: r.try_get("resolution_note").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect();

    Ok(items)
}

/// Aggregate debt counts by risk level and status.
#[tauri::command]
pub async fn get_debt_summary(state: State<'_, AppState>) -> Result<DebtSummary, String> {
    let pool = &*state.pool;

    // Counts per status + level in one pass
    let rows = sqlx::query(
        "SELECT status, risk_level, COUNT(*) as cnt
         FROM execution_debt
         GROUP BY status, risk_level",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut summary = DebtSummary {
        total_open: 0,
        critical_count: 0,
        high_count: 0,
        medium_count: 0,
        low_count: 0,
        total_resolved: 0,
        total_dismissed: 0,
        last_scan: None,
    };

    use sqlx::Row;
    for r in &rows {
        let status: String = r.try_get("status").unwrap_or_default();
        let risk_level: String = r.try_get("risk_level").unwrap_or_default();
        let cnt: i64 = r.try_get("cnt").unwrap_or(0);

        match status.as_str() {
            "open" => {
                summary.total_open += cnt;
                match risk_level.as_str() {
                    "critical" => summary.critical_count += cnt,
                    "high" => summary.high_count += cnt,
                    "medium" => summary.medium_count += cnt,
                    _ => summary.low_count += cnt,
                }
            }
            "resolved" => summary.total_resolved += cnt,
            "dismissed" => summary.total_dismissed += cnt,
            _ => {}
        }
    }

    // Last scan time = most recent created_at across all items
    let last: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT MAX(created_at) FROM execution_debt")
            .fetch_one(pool)
            .await
            .unwrap_or(None);
    summary.last_scan = last;

    Ok(summary)
}

/// Mark a debt item as resolved or dismissed.
#[tauri::command]
pub async fn resolve_debt_item(
    state: State<'_, AppState>,
    id: String,
    resolution: String, // "resolved" | "dismissed"
    note: Option<String>,
) -> Result<(), String> {
    if !matches!(resolution.as_str(), "resolved" | "dismissed") {
        return Err("resolution must be 'resolved' or 'dismissed'".to_string());
    }
    let pool = &*state.pool;
    let now = now_utc();

    sqlx::query(
        "UPDATE execution_debt
         SET status = ?, resolved_at = ?, resolution_note = ?
         WHERE id = ? AND status = 'open'",
    )
    .bind(&resolution)
    .bind(&now)
    .bind(note.as_deref())
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
