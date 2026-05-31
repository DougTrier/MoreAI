// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::process::Child;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;

const SERVER_SCRIPT: &str = include_str!("../../../dmarc_server.py");
const SERVER_PORT: u16 = 7873;

pub struct DmarcServerState {
    pub process: Mutex<Option<Child>>,
}

impl DmarcServerState {
    pub fn new() -> Self {
        Self {
            process: Mutex::new(None),
        }
    }
}

fn find_python() -> Option<String> {
    for candidate in &["python3", "python", "py"] {
        if std::process::Command::new(candidate)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(candidate.to_string());
        }
    }
    None
}

async fn write_dmarc_script(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let script = dir.join("dmarc_server.py");
    tokio::fs::write(&script, SERVER_SCRIPT)
        .await
        .map_err(|e| e.to_string())?;
    Ok(script)
}

#[derive(Serialize, Deserialize)]
pub struct DmarcDomain {
    pub id: String,
    pub domain: String,
    pub added_at: String,
    pub notes: Option<String>,
    pub active: bool,
}

#[tauri::command]
pub async fn ensure_dmarc_server(app_handle: AppHandle) -> Result<(), String> {
    let state: State<'_, DmarcServerState> = app_handle.state();
    let mut process_guard = state.process.lock().await;

    // Health-check existing process
    if process_guard.is_some() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(2))
            .build()
            .unwrap();
        if client
            .get(format!("http://127.0.0.1:{SERVER_PORT}/"))
            .send()
            .await
            .is_ok()
        {
            return Ok(());
        }
    }

    if let Some(mut child) = process_guard.take() {
        let _ = child.kill();
    }

    let python = find_python().ok_or("Python not found on PATH — install Python 3.10+")?;
    let script = write_dmarc_script(&app_handle).await?;

    #[cfg(target_os = "windows")]
    let child = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new(&python)
            .arg(&script)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to start dmarc_server.py: {e}"))?
    };
    #[cfg(not(target_os = "windows"))]
    let child = std::process::Command::new(&python)
        .arg(&script)
        .spawn()
        .map_err(|e| format!("Failed to start dmarc_server.py: {e}"))?;

    *process_guard = Some(child);

    let client = reqwest::Client::new();
    for _ in 0..60u32 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if client
            .get(format!("http://127.0.0.1:{SERVER_PORT}/"))
            .send()
            .await
            .is_ok()
        {
            return Ok(());
        }
    }

    Err("DMARC server failed to start within 30 s.".into())
}

#[tauri::command]
pub async fn stop_dmarc_server(state: State<'_, DmarcServerState>) -> Result<(), String> {
    let mut process_guard = state.process.lock().await;
    if let Some(mut child) = process_guard.take() {
        let _ = child.kill();
    }
    Ok(())
}

#[tauri::command]
pub async fn add_domain(
    state: State<'_, crate::AppState>,
    domain: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query("INSERT INTO dmarc_domains (id, domain) VALUES (?, ?)")
        .bind(&id)
        .bind(&domain)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_domains(state: State<'_, crate::AppState>) -> Result<Vec<DmarcDomain>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, domain, added_at, notes, active FROM dmarc_domains ORDER BY added_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let domains = rows
        .into_iter()
        .map(|row| DmarcDomain {
            id: row.try_get("id").unwrap_or_default(),
            domain: row.try_get("domain").unwrap_or_default(),
            added_at: row.try_get("added_at").unwrap_or_default(),
            notes: row.try_get("notes").ok(),
            active: row.try_get("active").unwrap_or(true),
        })
        .collect();

    Ok(domains)
}

#[tauri::command]
pub async fn remove_domain(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM dmarc_domains WHERE id = ?")
        .bind(domain_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// Additional stubs for Phase 1 backend to satisfy the React UI MVP requirements
#[derive(Serialize, Deserialize)]
pub struct DmarcDashboardStats {
    pub health_score: f64,
    pub dmarc_pass_rate: f64,
    pub spf_alignment_rate: f64,
    pub dkim_alignment_rate: f64,
    pub policy_p: String,
    pub known_senders: i64,
    pub unknown_senders: i64,
    pub suspicious_senders: i64,
}

#[tauri::command]
pub async fn get_domain_dashboard(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<DmarcDashboardStats, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT
           COALESCE(SUM(count), 0)                                              AS total_vol,
           COALESCE(SUM(CASE WHEN dmarc_pass = 1 THEN count ELSE 0 END), 0)    AS dmarc_pass_vol,
           COALESCE(SUM(CASE WHEN spf_result  = 'pass' THEN count ELSE 0 END), 0) AS spf_pass_vol,
           COALESCE(SUM(CASE WHEN dkim_result = 'pass' THEN count ELSE 0 END), 0) AS dkim_pass_vol
         FROM dmarc_records WHERE domain_id = ?",
    )
    .bind(&domain_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total_vol: i64 = row.try_get("total_vol").unwrap_or(0);
    let dmarc_pass_vol: i64 = row.try_get("dmarc_pass_vol").unwrap_or(0);
    let spf_pass_vol: i64 = row.try_get("spf_pass_vol").unwrap_or(0);
    let dkim_pass_vol: i64 = row.try_get("dkim_pass_vol").unwrap_or(0);

    let dmarc_pass_rate = if total_vol > 0 {
        dmarc_pass_vol as f64 / total_vol as f64
    } else {
        0.0
    };
    let spf_alignment_rate = if total_vol > 0 {
        spf_pass_vol as f64 / total_vol as f64
    } else {
        0.0
    };
    let dkim_alignment_rate = if total_vol > 0 {
        dkim_pass_vol as f64 / total_vol as f64
    } else {
        0.0
    };

    let known_senders: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM dmarc_sources WHERE domain_id = ? AND is_authorized = TRUE",
    )
    .bind(&domain_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let unknown_senders: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM dmarc_sources WHERE domain_id = ? AND is_authorized = FALSE AND fail_count = 0"
    ).bind(&domain_id).fetch_one(pool).await.unwrap_or(0);

    let suspicious_senders: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM dmarc_sources WHERE domain_id = ? AND is_authorized = FALSE AND fail_count > 0"
    ).bind(&domain_id).fetch_one(pool).await.unwrap_or(0);

    let policy_p = sqlx::query_scalar::<_, String>(
        "SELECT dmarc_record FROM dmarc_dns_snapshots WHERE domain_id = ? ORDER BY snapshot_at DESC LIMIT 1"
    )
    .bind(&domain_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .and_then(|rec| {
        rec.split(';')
           .find(|p| p.trim().starts_with("p="))
           .map(|p| p.trim().trim_start_matches("p=").to_string())
    })
    .unwrap_or_else(|| "unknown".to_string());

    let health_score = if total_vol == 0 {
        0.0
    } else {
        50.0 * dmarc_pass_rate + 25.0 * spf_alignment_rate + 25.0 * dkim_alignment_rate
    };

    Ok(DmarcDashboardStats {
        health_score,
        dmarc_pass_rate,
        spf_alignment_rate,
        dkim_alignment_rate,
        policy_p,
        known_senders,
        unknown_senders,
        suspicious_senders,
    })
}

#[tauri::command]
pub async fn get_domain_records(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows =
        sqlx::query("SELECT * FROM dmarc_records WHERE domain_id = ? ORDER BY id DESC LIMIT 100")
            .bind(domain_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "report_id".to_string(),
            serde_json::json!(row.try_get::<String, _>("report_id").unwrap_or_default()),
        );
        obj.insert(
            "source_ip".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("source_ip")
                .unwrap_or_default()),
        );
        obj.insert(
            "count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("count").unwrap_or_default()),
        );
        obj.insert(
            "disposition".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("disposition")
                .unwrap_or_default()),
        );
        obj.insert(
            "dkim_result".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("dkim_result")
                .unwrap_or_default()),
        );
        obj.insert(
            "spf_result".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("spf_result")
                .unwrap_or_default()),
        );
        obj.insert(
            "dmarc_pass".to_string(),
            serde_json::json!(row.try_get::<bool, _>("dmarc_pass").unwrap_or_default()),
        );
        obj.insert(
            "header_from".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("header_from")
                .unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn get_domain_sources(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows =
        sqlx::query("SELECT * FROM dmarc_sources WHERE domain_id = ? ORDER BY total_count DESC")
            .bind(domain_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "source_ip".to_string(),
            serde_json::json!(row.try_get::<String, _>("source_ip").unwrap_or_default()),
        );
        obj.insert(
            "reverse_dns".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("reverse_dns")
                .unwrap_or_default()),
        );
        obj.insert(
            "asn".to_string(),
            serde_json::json!(row.try_get::<Option<String>, _>("asn").unwrap_or_default()),
        );
        obj.insert(
            "asn_org".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("asn_org")
                .unwrap_or_default()),
        );
        obj.insert(
            "vendor_name".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("vendor_name")
                .unwrap_or_default()),
        );
        obj.insert(
            "is_authorized".to_string(),
            serde_json::json!(row.try_get::<bool, _>("is_authorized").unwrap_or_default()),
        );
        obj.insert(
            "total_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("total_count").unwrap_or_default()),
        );
        obj.insert(
            "pass_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("pass_count").unwrap_or_default()),
        );
        obj.insert(
            "fail_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("fail_count").unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn get_domain_reports(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows =
        sqlx::query("SELECT * FROM dmarc_reports WHERE domain_id = ? ORDER BY ingested_at DESC")
            .bind(domain_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "report_org".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("report_org")
                .unwrap_or_default()),
        );
        obj.insert(
            "report_id".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("report_id")
                .unwrap_or_default()),
        );
        obj.insert(
            "begin_date".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("begin_date")
                .unwrap_or_default()),
        );
        obj.insert(
            "end_date".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("end_date")
                .unwrap_or_default()),
        );
        obj.insert(
            "policy_p".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("policy_p")
                .unwrap_or_default()),
        );
        obj.insert(
            "ingested_at".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("ingested_at")
                .unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn get_domain_dns_history(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT * FROM dmarc_dns_snapshots WHERE domain_id = ? ORDER BY snapshot_at DESC",
    )
    .bind(domain_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "snapshot_at".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("snapshot_at")
                .unwrap_or_default()),
        );
        obj.insert(
            "spf_record".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("spf_record")
                .unwrap_or_default()),
        );
        obj.insert(
            "dmarc_record".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("dmarc_record")
                .unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn check_domain_dns(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<serde_json::Value, String> {
    // Determine domain name
    let pool = &*state.pool;
    let row = sqlx::query("SELECT domain FROM dmarc_domains WHERE id = ?")
        .bind(&domain_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let domain: String = row.try_get("domain").unwrap_or_default();

    // Call Python server
    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/check_dns"))
        .json(&serde_json::json!({ "domain": domain }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let data: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;

    // Store in DB
    let id = uuid::Uuid::new_v4().to_string();
    let spf_record = data.get("spf_record").and_then(|v| v.as_str());
    let dmarc_record = data.get("dmarc_record").and_then(|v| v.as_str());

    sqlx::query(
        "INSERT INTO dmarc_dns_snapshots (id, domain_id, spf_record, dmarc_record) VALUES (?, ?, ?, ?)"
    )
    .bind(id)
    .bind(domain_id)
    .bind(spf_record)
    .bind(dmarc_record)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(data)
}

#[tauri::command]
pub async fn upload_rua_files(
    state: State<'_, crate::AppState>,
    domain_id: String,
    file_paths: Vec<String>,
) -> Result<(), String> {
    let temp_dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;

    for path in &file_paths {
        let p = std::path::Path::new(path);
        if let Some(name) = p.file_name() {
            let dest = temp_dir.join(name);
            let _ = std::fs::copy(p, dest);
        }
    }

    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/parse_rua_batch"))
        .json(&serde_json::json!({ "folder_path": temp_dir.to_string_lossy().to_string() }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let _data: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;

    // Persist parsed reports to database
    if let Some(reports) = _data.get("reports").and_then(|r| r.as_array()) {
        for report in reports {
            let report_id_db = uuid::Uuid::new_v4().to_string();
            let report_org = report.get("org_name").and_then(|v| v.as_str());
            let report_id = report.get("report_id").and_then(|v| v.as_str());
            let begin = report.get("begin").and_then(|v| v.as_str());
            let end = report.get("end").and_then(|v| v.as_str());

            let policy_p = report
                .get("policy")
                .and_then(|p| p.get("p"))
                .and_then(|v| v.as_str());
            let policy_sp = report
                .get("policy")
                .and_then(|p| p.get("sp"))
                .and_then(|v| v.as_str());
            let policy_pct = report
                .get("policy")
                .and_then(|p| p.get("pct"))
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<i32>().ok());
            let policy_adkim = report
                .get("policy")
                .and_then(|p| p.get("adkim"))
                .and_then(|v| v.as_str());
            let policy_aspf = report
                .get("policy")
                .and_then(|p| p.get("aspf"))
                .and_then(|v| v.as_str());

            // INSERT INTO dmarc_reports
            if let Err(e) = sqlx::query(
                "INSERT OR IGNORE INTO dmarc_reports (id, domain_id, report_org, report_id, begin_date, end_date, policy_p, policy_sp, policy_pct, policy_adkim, policy_aspf)
                 VALUES (?, ?, ?, ?, datetime(?, 'unixepoch'), datetime(?, 'unixepoch'), ?, ?, ?, ?, ?)"
            )
            .bind(&report_id_db)
            .bind(&domain_id)
            .bind(report_org)
            .bind(report_id)
            .bind(begin)
            .bind(end)
            .bind(policy_p)
            .bind(policy_sp)
            .bind(policy_pct)
            .bind(policy_adkim)
            .bind(policy_aspf)
            .execute(&*state.pool)
            .await { eprintln!("[email_rep] Failed to insert dmarc_report {report_id_db}: {e}"); }

            // Re-fetch the actual report UUID in case it was an IGNORE
            let actual_report_id_row = sqlx::query("SELECT id FROM dmarc_reports WHERE domain_id = ? AND report_id = ? AND report_org = ?")
                .bind(&domain_id)
                .bind(report_id)
                .bind(report_org)
                .fetch_optional(&*state.pool)
                .await.unwrap_or(None);

            if let Some(row) = actual_report_id_row {
                let actual_report_id: String = row.try_get("id").unwrap_or(report_id_db);

                if let Some(records) = report.get("records").and_then(|r| r.as_array()) {
                    for record in records {
                        let record_id = uuid::Uuid::new_v4().to_string();
                        let source_ip = record.get("source_ip").and_then(|v| v.as_str());
                        let count = record.get("count").and_then(|v| v.as_i64()).unwrap_or(0);
                        let disposition = record.get("disposition").and_then(|v| v.as_str());
                        let dkim_result = record.get("dkim_result").and_then(|v| v.as_str());
                        let spf_result = record.get("spf_result").and_then(|v| v.as_str());
                        let dmarc_pass = record
                            .get("dmarc_pass")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        let header_from = record.get("header_from").and_then(|v| v.as_str());
                        let envelope_from = record.get("envelope_from").and_then(|v| v.as_str());
                        let dkim_domain = record.get("dkim_domain").and_then(|v| v.as_str());
                        let spf_domain = record.get("spf_domain").and_then(|v| v.as_str());

                        if let Err(e) = sqlx::query(
                            "INSERT OR IGNORE INTO dmarc_records (id, report_id, domain_id, source_ip, count, disposition, dkim_result, spf_result, dmarc_pass, header_from, envelope_from, dkim_domain, spf_domain)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                        )
                        .bind(&record_id)
                        .bind(&actual_report_id)
                        .bind(&domain_id)
                        .bind(source_ip)
                        .bind(count)
                        .bind(disposition)
                        .bind(dkim_result)
                        .bind(spf_result)
                        .bind(dmarc_pass)
                        .bind(header_from)
                        .bind(envelope_from)
                        .bind(dkim_domain)
                        .bind(spf_domain)
                        .execute(&*state.pool)
                        .await { eprintln!("[email_rep] Failed to insert dmarc_record {record_id}: {e}"); }

                        if let Some(ip) = source_ip {
                            let pass_count = if dmarc_pass { count } else { 0 };
                            let fail_count = if !dmarc_pass { count } else { 0 };

                            if let Err(e) = sqlx::query(
                                "INSERT INTO dmarc_sources (id, domain_id, source_ip, total_count, pass_count, fail_count)
                                 VALUES (?, ?, ?, ?, ?, ?)
                                 ON CONFLICT(domain_id, source_ip) DO UPDATE SET
                                    total_count = total_count + excluded.total_count,
                                    pass_count = pass_count + excluded.pass_count,
                                    fail_count = fail_count + excluded.fail_count,
                                    last_seen = CURRENT_TIMESTAMP"
                            )
                            .bind(uuid::Uuid::new_v4().to_string())
                            .bind(&domain_id)
                            .bind(ip)
                            .bind(count)
                            .bind(pass_count)
                            .bind(fail_count)
                            .execute(&*state.pool)
                            .await { eprintln!("[email_rep] Failed to upsert dmarc_source for {ip}: {e}"); }
                        }
                    }
                }
            }
        }
    }

    let _ = std::fs::remove_dir_all(temp_dir);
    Ok(())
}

#[tauri::command]
pub async fn fetch_rua_from_imap(
    state: State<'_, crate::AppState>,
    domain_id: String,
    imap_config: serde_json::Value,
) -> Result<(), String> {
    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/fetch_imap"))
        .json(&imap_config)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let data: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;

    let status = data
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("error");
    if status != "ok" {
        return Err("IMAP fetch failed".into());
    }

    // Trigger parsing of downloaded files
    if let Some(saved_paths) = data.get("saved_paths").and_then(|p| p.as_array()) {
        let mut paths_to_parse = Vec::new();
        for p in saved_paths {
            if let Some(path_str) = p.as_str() {
                paths_to_parse.push(path_str.to_string());
            }
        }
        if !paths_to_parse.is_empty() {
            // Call upload_rua_files to handle persistence
            let _ = upload_rua_files(state, domain_id, paths_to_parse).await;
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn generate_dns_recommendation(
    state: State<'_, crate::AppState>,
    domain_id: String,
    target_policy: String,
    target_pct: i32,
) -> Result<String, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT domain FROM dmarc_domains WHERE id = ?")
        .bind(&domain_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    let domain: String = row.try_get("domain").unwrap_or_default();

    let client = reqwest::Client::new();
    let res = client
        .post(format!(
            "http://127.0.0.1:{SERVER_PORT}/generate_dns_record"
        ))
        .json(&serde_json::json!({
            "domain": domain,
            "target_policy_level": target_policy,
            "pct": target_pct
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let data: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    let record = data
        .get("dmarc_record")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    Ok(record.to_string())
}

#[tauri::command]
pub async fn authorize_source(
    state: State<'_, crate::AppState>,
    domain_id: String,
    source_ip: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query(
        "UPDATE dmarc_sources SET is_authorized = TRUE WHERE domain_id = ? AND source_ip = ?",
    )
    .bind(domain_id)
    .bind(source_ip)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn label_source(
    state: State<'_, crate::AppState>,
    domain_id: String,
    source_ip: String,
    label: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE dmarc_sources SET vendor_name = ? WHERE domain_id = ? AND source_ip = ?")
        .bind(label)
        .bind(domain_id)
        .bind(source_ip)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_domain_alerts(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    // Run the alert engine first to generate any new alerts
    let pool = &*state.pool;
    if let Err(e) = sqlx::query("INSERT OR IGNORE INTO dmarc_alerts (id, domain_id, alert_type, severity, message) SELECT ?, ?, 'Unknown Source', 'warning', 'New unauthorized source detected: ' || source_ip FROM dmarc_sources WHERE domain_id = ? AND is_authorized = FALSE")
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&domain_id)
        .bind(&domain_id)
        .execute(pool)
        .await { eprintln!("[email_rep] Failed to insert unknown-source alert for {domain_id}: {e}"); }

    if let Err(e) = sqlx::query("INSERT OR IGNORE INTO dmarc_alerts (id, domain_id, alert_type, severity, message) SELECT ?, ?, 'SPF Limit Risk', 'warning', 'SPF lookup depth is approaching the 10 lookup limit.' FROM dmarc_dns_snapshots WHERE domain_id = ? AND spf_record LIKE '%include:%include:%include:%include:%include:%include:%include:%'")
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&domain_id)
        .bind(&domain_id)
        .execute(pool)
        .await { eprintln!("[email_rep] Failed to insert SPF-limit alert for {domain_id}: {e}"); }

    let rows = sqlx::query(
        "SELECT * FROM dmarc_alerts WHERE domain_id = ? AND dismissed_at IS NULL ORDER BY created_at DESC"
    )
    .bind(domain_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "alert_type".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("alert_type")
                .unwrap_or_default()),
        );
        obj.insert(
            "severity".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("severity")
                .unwrap_or_default()),
        );
        obj.insert(
            "message".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("message")
                .unwrap_or_default()),
        );
        obj.insert(
            "source_ip".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("source_ip")
                .unwrap_or_default()),
        );
        obj.insert(
            "created_at".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("created_at")
                .unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn dismiss_alert(
    state: State<'_, crate::AppState>,
    alert_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE dmarc_alerts SET dismissed_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(alert_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_domain_summaries(
    state: State<'_, crate::AppState>,
    domain_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let rows =
        sqlx::query("SELECT * FROM dmarc_summaries WHERE domain_id = ? ORDER BY created_at DESC")
            .bind(domain_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "id".to_string(),
            serde_json::json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "ai_summary".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("ai_summary")
                .unwrap_or_default()),
        );
        obj.insert(
            "reputation_score".to_string(),
            serde_json::json!(row
                .try_get::<f64, _>("reputation_score")
                .unwrap_or_default()),
        );
        obj.insert(
            "created_at".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("created_at")
                .unwrap_or_default()),
        );
        result.push(serde_json::Value::Object(obj));
    }
    Ok(result)
}

#[tauri::command]
pub async fn generate_domain_summary(
    app_handle: AppHandle,
    domain_id: String,
    period_start: String,
    period_end: String,
    _model_config: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let state: State<'_, crate::AppState> = app_handle.state();
    let pool = &*state.pool;

    // Fetch domain name
    let domain_row = sqlx::query("SELECT domain FROM dmarc_domains WHERE id = ?")
        .bind(&domain_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let domain_name = domain_row
        .as_ref()
        .and_then(|r| r.try_get::<Option<String>, _>("domain").ok().flatten())
        .unwrap_or_default();

    // Fetch records with spf_result and dkim_result
    let records = sqlx::query(
        "SELECT source_ip, count, dmarc_pass, spf_result, dkim_result FROM dmarc_records WHERE domain_id = ?"
    )
    .bind(&domain_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut records_json = Vec::new();
    for row in records {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "source_ip".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("source_ip")
                .unwrap_or_default()),
        );
        obj.insert(
            "count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("count").unwrap_or_default()),
        );
        obj.insert(
            "dmarc_pass".to_string(),
            serde_json::json!(row.try_get::<bool, _>("dmarc_pass").unwrap_or_default()),
        );
        obj.insert(
            "spf_result".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("spf_result")
                .unwrap_or_default()),
        );
        obj.insert(
            "dkim_result".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("dkim_result")
                .unwrap_or_default()),
        );
        records_json.push(serde_json::Value::Object(obj));
    }

    // Fetch sources
    let sources = sqlx::query(
        "SELECT source_ip, vendor_name, is_authorized, total_count, pass_count, fail_count FROM dmarc_sources WHERE domain_id = ?"
    )
    .bind(&domain_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut sources_json = Vec::new();
    for row in sources {
        let mut obj = serde_json::Map::new();
        obj.insert(
            "source_ip".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("source_ip")
                .unwrap_or_default()),
        );
        obj.insert(
            "vendor_name".to_string(),
            serde_json::json!(row
                .try_get::<Option<String>, _>("vendor_name")
                .unwrap_or_default()),
        );
        obj.insert(
            "is_authorized".to_string(),
            serde_json::json!(row.try_get::<bool, _>("is_authorized").unwrap_or_default()),
        );
        obj.insert(
            "total_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("total_count").unwrap_or_default()),
        );
        obj.insert(
            "pass_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("pass_count").unwrap_or_default()),
        );
        obj.insert(
            "fail_count".to_string(),
            serde_json::json!(row.try_get::<i64, _>("fail_count").unwrap_or_default()),
        );
        sources_json.push(serde_json::Value::Object(obj));
    }

    // Fetch latest DNS snapshot
    let dns_row = sqlx::query(
        "SELECT spf_record, dmarc_record, dkim_selectors_json, spf_lookup_depth FROM dmarc_dns_snapshots WHERE domain_id = ? ORDER BY snapshot_at DESC LIMIT 1"
    )
    .bind(&domain_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut dns_json = serde_json::Map::new();
    if let Some(dns_row) = dns_row {
        dns_json.insert(
            "spf_record".to_string(),
            serde_json::json!(dns_row
                .try_get::<Option<String>, _>("spf_record")
                .unwrap_or_default()),
        );
        dns_json.insert(
            "dmarc_record".to_string(),
            serde_json::json!(dns_row
                .try_get::<Option<String>, _>("dmarc_record")
                .unwrap_or_default()),
        );
        dns_json.insert(
            "spf_lookup_depth".to_string(),
            serde_json::json!(dns_row
                .try_get::<i64, _>("spf_lookup_depth")
                .unwrap_or_default()),
        );
        // Parse dkim_selectors_json array
        let selectors_raw = dns_row
            .try_get::<Option<String>, _>("dkim_selectors_json")
            .unwrap_or_default()
            .unwrap_or_default();
        let selectors: serde_json::Value =
            serde_json::from_str(&selectors_raw).unwrap_or(serde_json::json!([]));
        dns_json.insert("dkim_selectors".to_string(), selectors);
    } else {
        dns_json.insert("spf_record".to_string(), serde_json::json!(null));
        dns_json.insert("dmarc_record".to_string(), serde_json::json!(null));
        dns_json.insert("spf_lookup_depth".to_string(), serde_json::json!(0));
        dns_json.insert("dkim_selectors".to_string(), serde_json::json!([]));
    }

    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://127.0.0.1:{SERVER_PORT}/analyze"))
        .json(&serde_json::json!({
            "domain": domain_name,
            "records": records_json,
            "sources": sources_json,
            "dns": dns_json,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let summary_data: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;

    let id = uuid::Uuid::new_v4().to_string();
    let ai_summary = summary_data
        .get("summary_text")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ai_recommendations = summary_data
        .get("findings")
        .map(|v| v.to_string())
        .unwrap_or("[]".to_string());

    sqlx::query(
        "INSERT INTO dmarc_summaries (id, domain_id, period_start, period_end, ai_summary, ai_recommendations) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(id)
    .bind(domain_id)
    .bind(period_start)
    .bind(period_end)
    .bind(ai_summary)
    .bind(ai_recommendations)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(summary_data)
}

#[tauri::command]
pub async fn seed_demo_data(
    state: State<'_, crate::AppState>,
    domain_id: String,
    domain_name: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    // DNS snapshot
    let snap_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT OR IGNORE INTO dmarc_dns_snapshots (id, domain_id, spf_record, dmarc_record, health_score)
         VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&snap_id)
    .bind(&domain_id)
    .bind(format!("v=spf1 include:_spf.google.com include:sendgrid.net ~all"))
    .bind(format!("v=DMARC1; p=none; rua=mailto:dmarc@{domain_name}; ruf=mailto:dmarc@{domain_name}; pct=100"))
    .bind(78.0_f64)
    .execute(pool).await.map_err(|e| e.to_string())?;

    // Three realistic aggregate reports from major receivers
    let reporters = [
        (
            "google.com",
            "noreply-dmarc-support@google.com",
            "RPT-GOOGLE-001",
        ),
        ("yahoo.com", "postmaster@yahoo.com", "RPT-YAHOO-001"),
        ("microsoft.com", "dmarcreport@microsoft.com", "RPT-MSFT-001"),
    ];
    let mut report_ids = Vec::new();
    for (org, _email, rid) in &reporters {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT OR IGNORE INTO dmarc_reports
             (id, domain_id, report_org, report_id, begin_date, end_date, policy_p, policy_pct)
             VALUES (?, ?, ?, ?, datetime('now','-2 days'), datetime('now','-1 day'), 'none', 100)",
        )
        .bind(&id)
        .bind(&domain_id)
        .bind(org)
        .bind(rid)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        report_ids.push(id);
    }

    // Records: mostly passing, a few failures, one suspicious sender
    struct RecordSeed<'a> {
        report_idx: usize,
        source_ip: &'a str,
        count: i64,
        disposition: &'a str,
        dkim: &'a str,
        spf: &'a str,
        dmarc_pass: bool,
        header_from: &'a str,
    }
    let seeds = [
        RecordSeed {
            report_idx: 0,
            source_ip: "209.85.218.41",
            count: 1420,
            disposition: "none",
            dkim: "pass",
            spf: "pass",
            dmarc_pass: true,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 0,
            source_ip: "149.72.148.100",
            count: 312,
            disposition: "none",
            dkim: "pass",
            spf: "pass",
            dmarc_pass: true,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 1,
            source_ip: "209.85.218.41",
            count: 890,
            disposition: "none",
            dkim: "pass",
            spf: "pass",
            dmarc_pass: true,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 1,
            source_ip: "98.137.64.0",
            count: 45,
            disposition: "none",
            dkim: "pass",
            spf: "none",
            dmarc_pass: true,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 2,
            source_ip: "40.107.20.0",
            count: 670,
            disposition: "none",
            dkim: "pass",
            spf: "pass",
            dmarc_pass: true,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 2,
            source_ip: "198.51.100.5",
            count: 88,
            disposition: "none",
            dkim: "fail",
            spf: "fail",
            dmarc_pass: false,
            header_from: &domain_name,
        },
        RecordSeed {
            report_idx: 2,
            source_ip: "203.0.113.99",
            count: 17,
            disposition: "quarantine",
            dkim: "fail",
            spf: "fail",
            dmarc_pass: false,
            header_from: &domain_name,
        },
    ];
    for s in &seeds {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT OR IGNORE INTO dmarc_records
             (id, report_id, domain_id, source_ip, count, disposition, dkim_result, spf_result, dmarc_pass, header_from)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(&report_ids[s.report_idx]).bind(&domain_id)
        .bind(s.source_ip).bind(s.count).bind(s.disposition)
        .bind(s.dkim).bind(s.spf).bind(s.dmarc_pass).bind(s.header_from)
        .execute(pool).await.map_err(|e| e.to_string())?;
    }

    // Sources with enrichment
    struct SourceSeed<'a> {
        ip: &'a str,
        rdns: &'a str,
        asn: &'a str,
        org: &'a str,
        vendor: &'a str,
        authorized: bool,
        total: i64,
        pass: i64,
        fail: i64,
    }
    let sources = [
        SourceSeed {
            ip: "209.85.218.41",
            rdns: "mail-sor-f41.google.com",
            asn: "AS15169",
            org: "Google LLC",
            vendor: "Google Workspace",
            authorized: true,
            total: 2310,
            pass: 2310,
            fail: 0,
        },
        SourceSeed {
            ip: "149.72.148.100",
            rdns: "o1.sgrid.sendgrid.net",
            asn: "AS11377",
            org: "Twilio SendGrid",
            vendor: "SendGrid",
            authorized: true,
            total: 312,
            pass: 312,
            fail: 0,
        },
        SourceSeed {
            ip: "98.137.64.0",
            rdns: "mta5.am0.yahoodns.net",
            asn: "AS36647",
            org: "Yahoo! Inc.",
            vendor: "Yahoo Mail",
            authorized: true,
            total: 45,
            pass: 45,
            fail: 0,
        },
        SourceSeed {
            ip: "40.107.20.0",
            rdns: "mail-db8eur05on2020.outbound.protection.outlook.com",
            asn: "AS8075",
            org: "Microsoft Corp",
            vendor: "Microsoft 365",
            authorized: true,
            total: 670,
            pass: 670,
            fail: 0,
        },
        SourceSeed {
            ip: "198.51.100.5",
            rdns: "Unknown",
            asn: "AS64496",
            org: "Unknown ASN",
            vendor: "",
            authorized: false,
            total: 88,
            pass: 0,
            fail: 88,
        },
        SourceSeed {
            ip: "203.0.113.99",
            rdns: "Unknown",
            asn: "AS64497",
            org: "Suspicious Hosting",
            vendor: "",
            authorized: false,
            total: 17,
            pass: 0,
            fail: 17,
        },
    ];
    for s in &sources {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT OR IGNORE INTO dmarc_sources
             (id, domain_id, source_ip, reverse_dns, asn, asn_org, vendor_name, is_authorized, total_count, pass_count, fail_count)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(&domain_id).bind(s.ip).bind(s.rdns).bind(s.asn).bind(s.org)
        .bind(s.vendor).bind(s.authorized).bind(s.total).bind(s.pass).bind(s.fail)
        .execute(pool).await.map_err(|e| e.to_string())?;
    }

    // One alert for the suspicious sender
    let alert_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT OR IGNORE INTO dmarc_alerts (id, domain_id, alert_type, severity, message, source_ip)
         VALUES (?, ?, 'Unknown Sender', 'warning', 'New unauthorized source detected — 88 messages, 0% pass rate.', '198.51.100.5')"
    )
    .bind(&alert_id).bind(&domain_id)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(())
}
