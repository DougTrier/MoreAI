// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// doc_extractor_server.py embedded via include_str! — touch this file to re-embed after script changes.

//! doc_extractor.rs — Document-to-Excel extraction pipeline
//! ==========================================================
//! Manages the Python extraction server on port 7872 and exposes
//! Tauri commands for scanning folders, reading Excel schemas,
//! running extraction jobs, and exporting results.

use serde::Serialize;
use sqlx::Row;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};
use uuid::Uuid;

use crate::AppState;

const SERVER_SCRIPT: &str = include_str!("../../../doc_extractor_server.py");
const SERVER_PORT: u16 = 7872;
static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/")
}
fn api_url(path: &str) -> String {
    format!("http://127.0.0.1:{SERVER_PORT}{path}")
}

fn emit(app: &tauri::AppHandle, event: &str, payload: serde_json::Value) {
    let _ = app.emit(event, payload);
}

// ── Server lifecycle ──────────────────────────────────────────────────────────

async fn server_alive() -> bool {
    let Ok(c) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    c.get(health_url()).send().await.is_ok()
}

fn pid_on_port(port: u16) -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("netstat")
            .args(["-ano"])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let needle = format!(":{port} ");
        for line in text.lines() {
            if line.contains(&needle) && line.to_uppercase().contains("LISTENING") {
                if let Some(pid) = line
                    .split_whitespace()
                    .last()
                    .and_then(|s| s.parse::<u32>().ok())
                {
                    if pid != 0 {
                        return Some(pid);
                    }
                }
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let out = std::process::Command::new("lsof")
            .args(["-ti", &format!(":{port}")])
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout)
            .trim()
            .parse::<u32>()
            .ok()
    }
}

fn kill_process(pid: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

fn find_python() -> Option<String> {
    for candidate in ["python3", "python", "py"] {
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

async fn write_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let script = dir.join("doc_extractor_server.py");
    tokio::fs::write(&script, SERVER_SCRIPT)
        .await
        .map_err(|e| e.to_string())?;
    Ok(script)
}

/// Start the Python server, wait up to 30 s for it to become healthy.
#[tauri::command]
pub async fn ensure_doc_extractor_server(app: tauri::AppHandle) -> Result<(), String> {
    if server_alive().await {
        return Ok(());
    }

    emit(
        &app,
        "doc-extract-progress",
        serde_json::json!({ "msg": "Starting Doc Extractor server…" }),
    );

    let python = find_python().ok_or("Python not found on PATH — install Python 3.10+")?;
    let script = write_script(&app).await?;

    #[cfg(target_os = "windows")]
    let child = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new(&python)
            .arg(&script)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?
    };
    #[cfg(not(target_os = "windows"))]
    let child = std::process::Command::new(&python)
        .arg(&script)
        .spawn()
        .map_err(|e| e.to_string())?;

    let pid = child.id();
    if let Ok(mut g) = SERVER_PID.lock() {
        *g = Some(pid);
    }

    for i in 0..60u32 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if server_alive().await {
            emit(
                &app,
                "doc-extract-progress",
                serde_json::json!({ "msg": "Doc Extractor server ready." }),
            );
            return Ok(());
        }
        if i % 10 == 9 {
            emit(
                &app,
                "doc-extract-progress",
                serde_json::json!({ "msg": format!("Waiting for server… ({}s)", (i+1)/2) }),
            );
        }
    }
    Err("Doc Extractor server failed to start within 30 s.".into())
}

/// Kill the extraction server.
#[tauri::command]
pub async fn stop_doc_extractor_server() -> Result<(), String> {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            kill_process(pid);
        }
    }
    if let Some(pid) = pid_on_port(SERVER_PORT) {
        kill_process(pid);
    }
    Ok(())
}

// ── Folder scan ───────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct FileManifestEntry {
    pub file_path: String,
    pub file_name: String,
    pub extension: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[tauri::command]
pub async fn scan_doc_folder(
    app: tauri::AppHandle,
    folder_path: String,
    include_subfolders: bool,
) -> Result<Vec<FileManifestEntry>, String> {
    ensure_doc_extractor_server(app.clone()).await?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.post(api_url("/scan_folder"))
        .json(&serde_json::json!({ "folder_path": folder_path, "include_subfolders": include_subfolders }))
        .send().await.map_err(|e| e.to_string())?;

    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let files = body["files"].as_array().cloned().unwrap_or_default();

    let entries: Vec<FileManifestEntry> = files
        .iter()
        .map(|f| FileManifestEntry {
            file_path: f["file_path"].as_str().unwrap_or("").to_string(),
            file_name: f["file_name"].as_str().unwrap_or("").to_string(),
            extension: f["extension"].as_str().unwrap_or("").to_string(),
            size_bytes: f["size_bytes"].as_u64().unwrap_or(0),
            sha256: f["sha256"].as_str().unwrap_or("").to_string(),
        })
        .collect();

    Ok(entries)
}

// ── Schema reading ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn read_excel_schema(
    app: tauri::AppHandle,
    excel_path: String,
) -> Result<serde_json::Value, String> {
    ensure_doc_extractor_server(app).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(api_url("/read_excel_schema"))
        .json(&serde_json::json!({ "excel_path": excel_path }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())
}

// ── Job management ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn create_extraction_job(
    state: tauri::State<'_, AppState>,
    folder_path: String,
    excel_path: String,
    schema_json: String,
    field_instructions: String,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO doc_extraction_jobs (id, folder_path, excel_path, schema_json, field_instructions, status)
         VALUES (?, ?, ?, ?, ?, 'pending')"
    )
    .bind(&id).bind(&folder_path).bind(&excel_path).bind(&schema_json).bind(&field_instructions)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn get_extraction_job(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> Result<serde_json::Value, String> {
    let row = sqlx::query(
        "SELECT id, folder_path, excel_path, schema_json, status, file_count, done_count, error_count, created_at, completed_at
         FROM doc_extraction_jobs WHERE id = ?"
    )
    .bind(&job_id)
    .fetch_one(&*state.pool).await.map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "id":           row.get::<String, _>("id"),
        "folder_path":  row.get::<String, _>("folder_path"),
        "excel_path":   row.get::<String, _>("excel_path"),
        "status":       row.get::<String, _>("status"),
        "file_count":   row.get::<i64, _>("file_count"),
        "done_count":   row.get::<i64, _>("done_count"),
        "error_count":  row.get::<i64, _>("error_count"),
        "created_at":   row.get::<String, _>("created_at"),
        "completed_at": row.try_get::<String, _>("completed_at").ok(),
    }))
}

#[tauri::command]
pub async fn list_extraction_jobs(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query(
        "SELECT id, folder_path, excel_path, status, file_count, done_count, error_count, created_at
         FROM doc_extraction_jobs ORDER BY created_at DESC LIMIT 100"
    )
    .fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id":          r.get::<String, _>("id"),
                "folder_path": r.get::<String, _>("folder_path"),
                "excel_path":  r.get::<String, _>("excel_path"),
                "status":      r.get::<String, _>("status"),
                "file_count":  r.get::<i64, _>("file_count"),
                "done_count":  r.get::<i64, _>("done_count"),
                "error_count": r.get::<i64, _>("error_count"),
                "created_at":  r.get::<String, _>("created_at"),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn delete_extraction_job(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM doc_extraction_jobs WHERE id = ?")
        .bind(&job_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Run extraction job ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn run_extraction_job(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    job_id: String,
    model_api_key: String,
    model_id: String,
) -> Result<(), String> {
    ensure_doc_extractor_server(app.clone()).await?;

    // Load job
    let job_row = sqlx::query("SELECT * FROM doc_extraction_jobs WHERE id = ?")
        .bind(&job_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let folder_path: String = job_row.get("folder_path");
    let schema_json: String = job_row.get("schema_json");
    let schema_fields: Vec<serde_json::Value> =
        serde_json::from_str(&schema_json).unwrap_or_default();

    // Mark running
    sqlx::query("UPDATE doc_extraction_jobs SET status = 'running' WHERE id = ?")
        .bind(&job_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    // Scan folder
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let scan_resp = client
        .post(api_url("/scan_folder"))
        .json(&serde_json::json!({ "folder_path": &folder_path, "include_subfolders": true }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;

    let files = scan_resp["files"].as_array().cloned().unwrap_or_default();
    let total = files.len() as i64;

    sqlx::query("UPDATE doc_extraction_jobs SET file_count = ? WHERE id = ?")
        .bind(total)
        .bind(&job_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let pool = state.pool.clone();
    let app2 = app.clone();
    let job_id2 = job_id.clone();
    let model_api_key2 = model_api_key.clone();
    let model_id2 = model_id.clone();
    let schema_fields2 = schema_fields.clone();

    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                eprintln!("[DocExtractor] HTTP client build failed: {e}");
                return;
            }
        };
        let mut done = 0i64;
        let mut errors = 0i64;

        // Fetch corrections for few-shot
        let corrections: Vec<serde_json::Value> = sqlx::query(
            "SELECT field_name, document_type, original_value, corrected_value FROM doc_extraction_corrections LIMIT 50"
        ).fetch_all(&pool).await
         .map(|rows| rows.iter().map(|r| serde_json::json!({
             "field_name": r.get::<String,_>("field_name"),
             "document_type": r.get::<String,_>("document_type"),
             "original_value": r.try_get::<String,_>("original_value").ok(),
             "corrected_value": r.get::<String,_>("corrected_value"),
         })).collect())
         .unwrap_or_default();

        for (idx, file_info) in files.iter().enumerate() {
            let file_path = file_info["file_path"].as_str().unwrap_or("");
            let file_name = file_info["file_name"].as_str().unwrap_or("");
            let extension = file_info["extension"].as_str().unwrap_or("");

            emit(
                &app2,
                "doc-extract-progress",
                serde_json::json!({
                    "job_id": &job_id2, "file": file_name,
                    "current": idx + 1, "total": total, "status": "parsing"
                }),
            );

            // Register file
            let file_id = Uuid::new_v4().to_string();
            if sqlx::query(
                "INSERT INTO doc_extraction_files (id, job_id, file_path, file_name, extension, parse_status)
                 VALUES (?, ?, ?, ?, ?, 'pending')"
            ).bind(&file_id).bind(&job_id2).bind(file_path).bind(file_name).bind(extension)
             .execute(&pool).await.is_err() {
                errors += 1; continue;
            }

            // Parse
            let parse_result = client
                .post(api_url("/parse"))
                .json(&serde_json::json!({ "file_path": file_path }))
                .send()
                .await;

            let parsed = match parse_result {
                Ok(r) => match r.json::<serde_json::Value>().await {
                    Ok(v) => v,
                    Err(_) => {
                        errors += 1;
                        continue;
                    }
                },
                Err(_) => {
                    errors += 1;
                    continue;
                }
            };

            let full_text = parsed["full_text"].as_str().unwrap_or("").to_string();
            let pages = parsed["pages"].as_array().cloned().unwrap_or_default();
            let ocr_used = parsed["ocr_used"].as_bool().unwrap_or(false);
            let quality = parsed["quality_score"].as_f64().unwrap_or(1.0);
            let doc_type = parsed["metadata"]["document_type"]
                .as_str()
                .unwrap_or("unknown")
                .to_string();

            let _ = sqlx::query(
                "UPDATE doc_extraction_files SET parse_status = 'done', ocr_used = ?, quality_score = ? WHERE id = ?"
            ).bind(ocr_used as i64).bind(quality).bind(&file_id)
             .execute(&pool).await;

            emit(
                &app2,
                "doc-extract-progress",
                serde_json::json!({
                    "job_id": &job_id2, "file": file_name,
                    "current": idx + 1, "total": total, "status": "extracting"
                }),
            );

            // Extract
            let extract_resp = client
                .post(api_url("/extract"))
                .json(&serde_json::json!({
                    "document_text": &full_text,
                    "pages": &pages,
                    "schema_fields": &schema_fields2,
                    "document_type": &doc_type,
                    "model_api_key": &model_api_key2,
                    "model_id": &model_id2,
                    "few_shot_corrections": &corrections,
                }))
                .send()
                .await;

            let extract_val = match extract_resp {
                Ok(r) => r.json::<serde_json::Value>().await.unwrap_or_default(),
                Err(_) => serde_json::Value::default(),
            };

            let results = extract_val["results"]
                .as_array()
                .cloned()
                .unwrap_or_default();

            // Verify pass
            let verify_resp = client
                .post(api_url("/verify"))
                .json(&serde_json::json!({
                    "document_text": &full_text,
                    "extraction_results": &results,
                }))
                .send()
                .await;

            let verified = if let Ok(resp) = verify_resp {
                resp.json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|v| v["results"].as_array().cloned())
                    .unwrap_or_else(|| results.clone())
            } else {
                results.clone()
            };

            // Persist results
            for result in &verified {
                let result_id = Uuid::new_v4().to_string();
                let field_name = result["field_name"].as_str().unwrap_or("");
                let extracted_val = result["value"].as_str();
                let confidence = result["confidence"].as_f64().unwrap_or(0.0);
                let evidence_text = result["evidence_text"].as_str();
                let evidence_page = result["evidence_page"].as_i64();
                let extraction_tier = result["extraction_tier"].as_str().unwrap_or("llm");

                let _ = sqlx::query(
                    "INSERT INTO doc_extraction_results
                     (id, job_id, file_id, field_name, extracted_value, confidence, evidence_text, evidence_page, extraction_tier, review_status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ).bind(&result_id).bind(&job_id2).bind(&file_id)
                 .bind(field_name).bind(extracted_val).bind(confidence)
                 .bind(evidence_text).bind(evidence_page).bind(extraction_tier)
                 .bind(if confidence >= 0.95 { "auto" } else { "pending" })
                 .execute(&pool).await;
            }

            done += 1;
            sqlx::query("UPDATE doc_extraction_jobs SET done_count = ? WHERE id = ?")
                .bind(done)
                .bind(&job_id2)
                .execute(&pool)
                .await
                .ok();

            emit(
                &app2,
                "doc-extract-file-done",
                serde_json::json!({
                    "job_id": &job_id2, "file_id": &file_id,
                    "file_name": file_name, "results": &verified
                }),
            );
        }

        let final_status = if errors == 0 {
            "done"
        } else if done == 0 {
            "error"
        } else {
            "done"
        };
        let _ = sqlx::query(
            "UPDATE doc_extraction_jobs SET status = ?, error_count = ?, done_count = ?,
             completed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
        )
        .bind(final_status)
        .bind(errors)
        .bind(done)
        .bind(&job_id2)
        .execute(&pool)
        .await;

        emit(
            &app2,
            "doc-extract-progress",
            serde_json::json!({
                "job_id": &job_id2, "status": final_status,
                "done": done, "errors": errors, "total": total
            }),
        );
    });

    Ok(())
}

// ── Results ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_extraction_results(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query(
        "SELECT r.id, r.file_id, f.file_name, r.field_name, r.extracted_value,
                r.confidence, r.evidence_text, r.evidence_page, r.extraction_tier,
                r.review_status, r.user_value
         FROM doc_extraction_results r
         JOIN doc_extraction_files f ON r.file_id = f.id
         WHERE r.job_id = ?
         ORDER BY f.file_name, r.field_name",
    )
    .bind(&job_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id":              r.get::<String, _>("id"),
                "file_id":         r.get::<String, _>("file_id"),
                "file_name":       r.get::<String, _>("file_name"),
                "field_name":      r.get::<String, _>("field_name"),
                "extracted_value": r.try_get::<String, _>("extracted_value").ok(),
                "confidence":      r.get::<f64, _>("confidence"),
                "evidence_text":   r.try_get::<String, _>("evidence_text").ok(),
                "evidence_page":   r.try_get::<i64, _>("evidence_page").ok(),
                "extraction_tier": r.get::<String, _>("extraction_tier"),
                "review_status":   r.get::<String, _>("review_status"),
                "user_value":      r.try_get::<String, _>("user_value").ok(),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn update_extraction_result(
    state: tauri::State<'_, AppState>,
    result_id: String,
    user_value: String,
    review_status: String,
) -> Result<(), String> {
    sqlx::query("UPDATE doc_extraction_results SET user_value = ?, review_status = ? WHERE id = ?")
        .bind(&user_value)
        .bind(&review_status)
        .bind(&result_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn save_correction_feedback(
    state: tauri::State<'_, AppState>,
    field_name: String,
    document_type: String,
    original_value: String,
    corrected_value: String,
) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO doc_extraction_corrections (id, field_name, document_type, original_value, corrected_value)
         VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&field_name).bind(&document_type).bind(&original_value).bind(&corrected_value)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── Export ────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn export_doc_excel(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    job_id: String,
    output_path: String,
    mode: String,
    include_audit_sheet: bool,
) -> Result<String, String> {
    ensure_doc_extractor_server(app.clone()).await?;

    let job_row =
        sqlx::query("SELECT excel_path, schema_json FROM doc_extraction_jobs WHERE id = ?")
            .bind(&job_id)
            .fetch_one(&*state.pool)
            .await
            .map_err(|e| e.to_string())?;

    let excel_path: String = job_row.get("excel_path");
    let schema_json: String = job_row.get("schema_json");
    let schema_fields: Vec<serde_json::Value> =
        serde_json::from_str(&schema_json).unwrap_or_default();

    // Gather all results grouped by file
    let results = sqlx::query(
        "SELECT f.file_name, r.field_name, r.extracted_value, r.user_value,
                r.confidence, r.evidence_text, r.evidence_page, r.extraction_tier, r.review_status
         FROM doc_extraction_results r
         JOIN doc_extraction_files f ON r.file_id = f.id
         WHERE r.job_id = ?
         ORDER BY f.file_name, r.field_name",
    )
    .bind(&job_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    // Group by file
    let mut file_map: std::collections::HashMap<
        String,
        serde_json::Map<String, serde_json::Value>,
    > = std::collections::HashMap::new();

    for row in &results {
        let file_name: String = row.get("file_name");
        let field_name: String = row.get("field_name");
        let extracted: Option<String> = row.try_get("extracted_value").ok();
        let user_val: Option<String> = row.try_get("user_value").ok();
        let confidence: f64 = row.get("confidence");
        let evidence: Option<String> = row.try_get("evidence_text").ok();
        let page: Option<i64> = row.try_get("evidence_page").ok();
        let tier: String = row.get("extraction_tier");
        let status: String = row.get("review_status");

        let final_val = user_val.filter(|v| !v.is_empty()).or(extracted);

        let entry = file_map.entry(file_name).or_default();
        entry.insert(
            field_name,
            serde_json::json!({
                "value": final_val,
                "confidence": confidence,
                "evidence_text": evidence,
                "evidence_page": page,
                "extraction_tier": tier,
                "review_status": status,
            }),
        );
    }

    let rows: Vec<serde_json::Value> = file_map
        .into_iter()
        .map(|(file_name, fields)| serde_json::json!({ "file_name": file_name, "fields": fields }))
        .collect();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(api_url("/write_excel"))
        .json(&serde_json::json!({
            "excel_path":          &excel_path,
            "output_path":         &output_path,
            "mode":                &mode,
            "rows":                rows,
            "schema_fields":       schema_fields,
            "include_audit_sheet": include_audit_sheet,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;

    Ok(resp["output_path"]
        .as_str()
        .unwrap_or(&output_path)
        .to_string())
}
