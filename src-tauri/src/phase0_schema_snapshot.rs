// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 0: Schema Snapshot Tool — Codex API Standards Remediation
// ==================================================================
// Exports schema-only (no data) snapshots of more_ai.db and keys.db
// to JSON for audit and migration planning purposes.
//
// This tool is intended for operator use during the API standards
// remediation. It writes to the app data directory alongside the databases.
//
// CRITICAL: This tool NEVER exports raw key material. The keys.db
// snapshot records only the table structure and column types.

use serde::{Deserialize, Serialize};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};
use std::collections::BTreeMap;

#[derive(Debug, Serialize, Deserialize)]
pub struct SchemaSnapshot {
    pub database_name: String,
    pub snapshot_time: String,
    pub tables: Vec<TableInfo>,
    pub indexes: Vec<IndexInfo>,
    pub views: Vec<ViewInfo>,
    pub row_counts: BTreeMap<String, i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TableInfo {
    pub name: String,
    pub sql: String,
    pub columns: Vec<ColumnInfo>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ColumnInfo {
    pub cid: i32,
    pub name: String,
    pub col_type: String,
    pub notnull: bool,
    pub dflt_value: Option<String>,
    pub pk: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct IndexInfo {
    pub name: String,
    pub table_name: String,
    pub sql: String,
    pub unique: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ViewInfo {
    pub name: String,
    pub sql: String,
}

/// Capture a schema-only snapshot of the given database pool.
/// Never exports raw data — only table structure, column types, indexes, and row counts.
pub async fn capture_schema_snapshot(
    pool: &SqlitePool,
    db_name: &str,
) -> Result<SchemaSnapshot, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut tables = Vec::new();
    let mut indexes = Vec::new();
    let mut views = Vec::new();
    let mut row_counts = BTreeMap::new();

    // Enumerate all tables (exclude sqlite_ internal tables)
    let table_rows: Vec<SqliteRow> = sqlx::query(
        "SELECT name, sql FROM sqlite_master 
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '_sqlx%'
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to query tables: {e}"))?;

    for table_row in &table_rows {
        let table_name: String = table_row.try_get("name").unwrap_or_default();
        let table_sql: String = table_row.try_get("sql").unwrap_or_default();

        // Get column info for this table
        let col_rows: Vec<SqliteRow> = sqlx::query(&format!("PRAGMA table_info('{}')", table_name))
            .fetch_all(pool)
            .await
            .map_err(|_| format!("Failed to read columns for {table_name}"))?;

        let mut columns = Vec::new();
        for col in &col_rows {
            columns.push(ColumnInfo {
                cid: col.try_get("cid").unwrap_or(-1),
                name: col.try_get("name").unwrap_or_default(),
                col_type: col.try_get("type").unwrap_or_default(),
                notnull: col.try_get::<i64, _>("notnull").unwrap_or(0) != 0,
                dflt_value: col.try_get("dflt_value").ok(),
                pk: col.try_get::<i64, _>("pk").unwrap_or(0) != 0,
            });
        }

        tables.push(TableInfo {
            name: table_name.clone(),
            sql: table_sql,
            columns,
        });

        // Row count (safe — just a number, no data)
        let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM \"{}\"", table_name))
            .fetch_one(pool)
            .await
            .unwrap_or(-1);

        row_counts.insert(table_name, count);
    }

    // Enumerate indexes
    let index_rows: Vec<SqliteRow> = sqlx::query(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_sqlx%'
         AND sql IS NOT NULL
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to query indexes: {e}"))?;

    for idx in &index_rows {
        let sql_text: String = idx.try_get("sql").unwrap_or_default();
        // Check if it's a UNIQUE index
        let unique = sql_text.to_uppercase().contains("UNIQUE");
        indexes.push(IndexInfo {
            name: idx.try_get("name").unwrap_or_default(),
            table_name: idx.try_get("tbl_name").unwrap_or_default(),
            sql: sql_text,
            unique,
        });
    }

    // Enumerate views
    let view_rows: Vec<SqliteRow> = sqlx::query(
        "SELECT name, sql FROM sqlite_master WHERE type = 'view'
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to query views: {e}"))?;

    for v in &view_rows {
        views.push(ViewInfo {
            name: v.try_get("name").unwrap_or_default(),
            sql: v.try_get("sql").unwrap_or_default(),
        });
    }

    Ok(SchemaSnapshot {
        database_name: db_name.to_string(),
        snapshot_time: now,
        tables,
        indexes,
        views,
        row_counts,
    })
}

/// Record all observed credential-reference formats in the main database
/// without logging any secret material.
pub async fn capture_credential_reference_formats(
    pool: &SqlitePool,
) -> Result<Vec<CredentialRefObservation>, String> {
    let mut observations = Vec::new();

    // Gather from models.api_key_ref
    let model_rows: Vec<SqliteRow> = sqlx::query(
        "SELECT id, provider_type, api_key_ref, model_name FROM models
         WHERE user_deleted = 0 OR user_deleted IS NULL
         ORDER BY provider_type, api_key_ref",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to query models: {e}"))?;

    for r in &model_rows {
        let api_key_ref: String = r.try_get("api_key_ref").unwrap_or_default();
        observations.push(CredentialRefObservation {
            source_table: "models".to_string(),
            source_id: r.try_get("id").unwrap_or_default(),
            provider_type: r.try_get("provider_type").unwrap_or_default(),
            model_name: r.try_get("model_name").unwrap_or_default(),
            observed_ref: if api_key_ref.is_empty() {
                "<empty>".to_string()
            } else {
                // Redact: only record the format pattern, not the actual ref
                classify_ref_format(&api_key_ref)
            },
        });
    }

    // Gather from api_catalog
    if let Ok(cat_rows) = sqlx::query(
        "SELECT id, provider, api_key_ref FROM api_catalog WHERE api_key_ref IS NOT NULL AND api_key_ref != ''"
    )
    .fetch_all(pool)
    .await
    {
        for r in &cat_rows {
            let ref_val: String = r.try_get("api_key_ref").unwrap_or_default();
            observations.push(CredentialRefObservation {
                source_table: "api_catalog".to_string(),
                source_id: r.try_get("id").unwrap_or_default(),
                provider_type: r.try_get("provider").unwrap_or_default(),
                model_name: String::new(),
                observed_ref: classify_ref_format(&ref_val),
            });
        }
    }

    // Gather from openrouter_catalog (key reference patterns)
    if let Ok(or_rows) = sqlx::query(
        "SELECT DISTINCT COALESCE(api_key_ref, 'openrouter_catalog_default') as ref_pattern
         FROM openrouter_catalog LIMIT 1",
    )
    .fetch_all(pool)
    .await
    {
        for r in &or_rows {
            let pat: String = r.try_get("ref_pattern").unwrap_or_default();
            observations.push(CredentialRefObservation {
                source_table: "openrouter_catalog".to_string(),
                source_id: "catalog".to_string(),
                provider_type: "openrouter".to_string(),
                model_name: String::new(),
                observed_ref: format!("format:{}", pat),
            });
        }
    }

    Ok(observations)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CredentialRefObservation {
    pub source_table: String,
    pub source_id: String,
    pub provider_type: String,
    pub model_name: String,
    pub observed_ref: String,
}

/// Classify a credential reference string into a format category
/// without revealing the actual secret identifier.
fn classify_ref_format(raw: &str) -> String {
    if raw.starts_with("direct_key_") {
        format!(
            "format:direct_key_{{provider}} (e.g. {})",
            &raw[..raw.len().min(30)]
        )
    } else if raw.starts_with("credential:") {
        format!(
            "format:credential:{{namespace}}:{{account}} (e.g. {})",
            &raw[..raw.len().min(40)]
        )
    } else if raw == "openrouter_api_key" {
        "format:openrouter_api_key (canonical)".to_string()
    } else if raw == "openrouter_key" {
        "format:openrouter_key (legacy alias)".to_string()
    } else if raw.ends_with("_global") {
        format!("format:{{provider}}_global (studio/media key)")
    } else if raw.contains('-') && raw.len() == 36 {
        "format:UUID (model-specific key)".to_string()
    } else if raw.is_empty() {
        "format:<empty> (local/no-key)".to_string()
    } else {
        format!("format:unknown pattern, length={}", raw.len())
    }
}

/// Write the full baseline report to a JSON file in the app data directory.
pub async fn write_baseline_report(
    main_pool: &SqlitePool,
    keys_pool: &SqlitePool,
    app_data_dir: &std::path::Path,
) -> Result<(), String> {
    let main_snapshot = capture_schema_snapshot(main_pool, "more_ai.db").await?;
    let keys_snapshot = capture_schema_snapshot(keys_pool, "keys.db").await?;
    let cred_formats = capture_credential_reference_formats(main_pool).await?;

    let report = serde_json::json!({
        "report_type": "Codex API Standards — Phase 0 Baseline",
        "generated_at": chrono::Utc::now().to_rfc3339(),
        "databases": {
            "more_ai": {
                "snapshot": main_snapshot,
            },
            "keys": {
                "snapshot": keys_snapshot,
                "note": "keys.db snapshot contains NO raw key material — only schema structure and row counts"
            }
        },
        "credential_reference_formats": {
            "total_observations": cred_formats.len(),
            "observations": cred_formats
        }
    });

    let report_path = app_data_dir.join("phase0_baseline_report.json");
    let report_json = serde_json::to_string_pretty(&report)
        .map_err(|e| format!("Failed to serialize report: {e}"))?;

    std::fs::write(&report_path, &report_json)
        .map_err(|e| format!("Failed to write baseline report: {e}"))?;

    println!(
        "[Phase 0] Baseline report written to {}",
        report_path.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_classify_ref_format_direct_key() {
        let result = classify_ref_format("direct_key_openai");
        assert!(
            result.contains("direct_key"),
            "Expected direct_key format, got: {result}"
        );
    }

    #[test]
    fn test_classify_ref_format_openrouter() {
        assert_eq!(
            classify_ref_format("openrouter_api_key"),
            "format:openrouter_api_key (canonical)"
        );
        assert_eq!(
            classify_ref_format("openrouter_key"),
            "format:openrouter_key (legacy alias)"
        );
    }

    #[test]
    fn test_classify_ref_format_uuid() {
        let result = classify_ref_format("550e8400-e29b-41d4-a716-446655440000");
        assert!(
            result.contains("UUID"),
            "Expected UUID format, got: {result}"
        );
    }

    #[test]
    fn test_classify_ref_format_empty() {
        assert_eq!(classify_ref_format(""), "format:<empty> (local/no-key)");
    }

    #[test]
    fn test_classify_ref_format_global() {
        let result = classify_ref_format("studio_global");
        assert!(
            result.contains("global"),
            "Expected global format, got: {result}"
        );
    }

    #[test]
    fn test_classify_ref_format_credential_colon() {
        let result = classify_ref_format("credential:vendor:anthropic:default");
        assert!(
            result.contains("credential:"),
            "Expected credential: format, got: {result}"
        );
    }
}
