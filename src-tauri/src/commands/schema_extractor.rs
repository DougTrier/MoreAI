// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/schema_extractor.rs — Phase 39 Technical Schema Extractor
//! ===================================================================
//! Converts raw technical documents (PDF datasheets, scanned paper manuals,
//! plain-text notes) into machine-readable HardwareSchema records.
//!
//! FLOW
//! -----
//! 1. `extract_hardware_schema` — reads the document from disk, extracts text
//!    (PDF via `pdftotext` subprocess; plain text/HTML read directly), hashes
//!    the source bytes, then calls an Ollama LLM with a structured extraction
//!    prompt. The JSON response is parsed into a HardwareSchema and stored.
//!
//! 2. The schema can optionally be linked to a HardwarePart (Phase 38) via
//!    `part_id`, allowing the full pipeline:
//!    Photo → HardwarePart → HardwareSchema → Protocol Adapters (Phase 40)
//!
//! PDF extraction requires poppler-utils (`pdftotext`) to be installed.
//! Plain-text and Markdown files are read directly. All LLM inference is
//! local-only via Ollama — zero internet required (AI-13).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Data Types
// ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareSchema {
    pub id: String,
    pub part_id: Option<String>,
    pub document_source: String,
    pub document_hash: String,
    pub document_type: String,
    pub raw_extracted_text: Option<String>,
    pub register_map: serde_json::Value,
    pub pinout: serde_json::Value,
    pub protocols: serde_json::Value,
    pub electrical_spec: serde_json::Value,
    pub timing_constraints: serde_json::Value,
    pub known_erratas: serde_json::Value,
    pub confidence_score: f64,
    pub llm_model_used: String,
    pub extraction_notes: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

// ─────────────────────────────────────────────
// LLM Extraction Prompt
// ─────────────────────────────────────────────

const EXTRACT_PROMPT_PREFIX: &str = r#"You are an expert technical documentation parser for industrial hardware.

Analyze the following text extracted from a hardware datasheet or technical manual.
Extract ALL structured technical information you can find.

Return ONLY valid JSON — no markdown fences, no explanation, no preamble.
Use exactly this structure (use empty arrays/objects for sections not found):

{
  "register_map": [
    {
      "address": "hex address e.g. 0x00",
      "name": "register name",
      "width": 8,
      "access": "R/W or R or W or R/W1C",
      "reset_value": "0x00",
      "description": "what this register controls"
    }
  ],
  "pinout": [
    {
      "number": "pin number or name",
      "name": "signal name",
      "direction": "Input / Output / Bidirectional / Power / GND",
      "description": "signal purpose"
    }
  ],
  "protocols": [
    {
      "type": "e.g. SPI / I2C / UART / RS-232 / RS-485 / Modbus / CAN",
      "baud_rate": "e.g. 9600 or null",
      "framing": "e.g. 8N1 or null",
      "timing_ns": "critical timing constraint in ns or null",
      "notes": "any protocol-specific notes"
    }
  ],
  "electrical_spec": {
    "vcc_min_v": null,
    "vcc_max_v": null,
    "vcc_typ_v": null,
    "icc_ma": null,
    "logic_high_v": null,
    "logic_low_v": null,
    "max_current_ma": null
  },
  "timing_constraints": [
    {
      "name": "constraint name e.g. tSU (setup time)",
      "setup_ns": null,
      "hold_ns": null,
      "propagation_ns": null,
      "notes": "additional timing notes"
    }
  ],
  "known_erratas": [
    {
      "title": "errata title",
      "description": "what is wrong",
      "workaround": "recommended fix or null"
    }
  ],
  "confidence": 0.85,
  "extraction_notes": "any observations about document quality, missing sections, or ambiguities"
}

Confidence: 1.0 = complete, high-quality datasheet with all sections. 0.0 = no usable technical content found.

DOCUMENT TEXT TO ANALYZE:
"#;

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

fn detect_doc_type(path: &str) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".pdf") {
        "pdf"
    } else if lower.ends_with(".html") || lower.ends_with(".htm") {
        "html"
    } else {
        "txt"
    }
}

fn parse_schema_json(raw: &str) -> serde_json::Value {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return v;
    }
    let inner = if let Some(s) = trimmed.find("```json") {
        let after = &trimmed[s + 7..];
        if let Some(e) = after.rfind("```") {
            after[..e].trim()
        } else {
            trimmed
        }
    } else if let Some(s) = trimmed.find("```") {
        let after = &trimmed[s + 3..];
        if let Some(e) = after.rfind("```") {
            after[..e].trim()
        } else {
            trimmed
        }
    } else if let (Some(s), Some(e)) = (trimmed.find('{'), trimmed.rfind('}')) {
        &trimmed[s..=e]
    } else {
        trimmed
    };
    serde_json::from_str::<serde_json::Value>(inner)
        .unwrap_or(serde_json::Value::Object(Default::default()))
}

fn json_field(v: &serde_json::Value, key: &str) -> serde_json::Value {
    v.get(key).cloned().unwrap_or(serde_json::Value::Null)
}

fn json_arr(v: &serde_json::Value, key: &str) -> serde_json::Value {
    v.get(key)
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(vec![]))
}

fn json_obj(v: &serde_json::Value, key: &str) -> serde_json::Value {
    v.get(key)
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Object(Default::default()))
}

fn map_schema(row: &sqlx::sqlite::SqliteRow) -> HardwareSchema {
    let parse_json = |col: &str| -> serde_json::Value {
        let s: String = row.try_get(col).unwrap_or_default();
        serde_json::from_str(&s).unwrap_or(serde_json::Value::Null)
    };

    HardwareSchema {
        id: row.get("id"),
        part_id: row.try_get("part_id").ok(),
        document_source: row.get("document_source"),
        document_hash: row.get("document_hash"),
        document_type: row.get("document_type"),
        raw_extracted_text: row.try_get("raw_extracted_text").ok(),
        register_map: parse_json("register_map"),
        pinout: parse_json("pinout"),
        protocols: parse_json("protocols"),
        electrical_spec: parse_json("electrical_spec"),
        timing_constraints: parse_json("timing_constraints"),
        known_erratas: parse_json("known_erratas"),
        confidence_score: row.get("confidence_score"),
        llm_model_used: row.get("llm_model_used"),
        extraction_notes: row.try_get("extraction_notes").ok(),
        status: row.get("status"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

/// Extract text from a file. Supports PDF (via pdftotext), plain text, HTML.
/// Returns (text_content, truncated_flag).
async fn extract_text(path: &str, doc_type: &str) -> Result<(String, bool), String> {
    const MAX_CHARS: usize = 16_000;

    if doc_type == "pdf" {
        // Try pdftotext (poppler-utils)
        let result = tokio::process::Command::new("pdftotext")
            .args(["-layout", path, "-"])
            .output()
            .await;

        match result {
            Ok(out) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout).to_string();
                let truncated = text.len() > MAX_CHARS;
                Ok((text.chars().take(MAX_CHARS).collect(), truncated))
            }
            Ok(out) => {
                let err = String::from_utf8_lossy(&out.stderr).to_string();
                Err(format!(
                    "pdftotext failed: {err}\n\
                     Install poppler-utils to enable PDF text extraction:\n\
                     - Windows: choco install poppler  OR  scoop install poppler\n\
                     - macOS: brew install poppler\n\
                     - Linux: sudo apt install poppler-utils"
                ))
            }
            Err(e) => Err(format!(
                "pdftotext not found ({e}).\n\
                 Install poppler-utils to enable PDF text extraction:\n\
                 - Windows: choco install poppler  OR  scoop install poppler\n\
                 - macOS: brew install poppler\n\
                 - Linux: sudo apt install poppler-utils"
            )),
        }
    } else {
        // Plain text / HTML
        let bytes = tokio::fs::read(path)
            .await
            .map_err(|e| format!("Cannot read file: {e}"))?;
        let text = String::from_utf8_lossy(&bytes).to_string();
        let truncated = text.len() > MAX_CHARS;
        Ok((text.chars().take(MAX_CHARS).collect(), truncated))
    }
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Extract a HardwareSchema from a technical document using an Ollama LLM.
#[tauri::command]
pub async fn extract_hardware_schema(
    state: tauri::State<'_, AppState>,
    doc_path: String,
    llm_model_id: String,
    part_id: Option<String>,
) -> Result<HardwareSchema, String> {
    let pool = &*state.pool;

    // 1. Resolve model
    let model_row =
        sqlx::query("SELECT endpoint_url, model_name, display_name FROM models WHERE id = ?")
            .bind(&llm_model_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
            .ok_or_else(|| format!("Model '{llm_model_id}' not found"))?;

    let endpoint_url: String = model_row.get("endpoint_url");
    let model_name: String = model_row.get("model_name");
    let display_name: String = model_row.get("display_name");

    // 2. Read source bytes for hashing
    let doc_bytes = tokio::fs::read(&doc_path)
        .await
        .map_err(|e| format!("Cannot read document '{doc_path}': {e}"))?;
    let doc_hash = sha256_hex(&doc_bytes);

    let filename = std::path::Path::new(&doc_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string();

    let doc_type = detect_doc_type(&doc_path);

    // 3. Extract text
    let (extracted_text, truncated) = extract_text(&doc_path, doc_type).await?;

    // 4. Build LLM prompt
    let prompt = format!("{EXTRACT_PROMPT_PREFIX}{extracted_text}");

    let trunc_note = if truncated {
        "Note: document was truncated to 16 000 characters for processing."
    } else {
        ""
    };

    // 5. Call Ollama
    let base = endpoint_url.trim_end_matches('/');
    let body = serde_json::json!({
        "model": model_name,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false,
        "options": { "temperature": 0.05, "num_predict": 2048 }
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{base}/api/chat"))
        .json(&body)
        .timeout(std::time::Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| format!("LLM request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Ollama returned {status}: {text}"));
    }

    let ollama_resp: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Ollama response: {e}"))?;

    let raw_content = ollama_resp
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();

    // 6. Parse schema JSON
    let parsed = parse_schema_json(&raw_content);

    let register_map = json_arr(&parsed, "register_map");
    let pinout = json_arr(&parsed, "pinout");
    let protocols = json_arr(&parsed, "protocols");
    let electrical_spec = json_obj(&parsed, "electrical_spec");
    let timing_constraints = json_arr(&parsed, "timing_constraints");
    let known_erratas = json_arr(&parsed, "known_erratas");
    let confidence = parsed
        .get("confidence")
        .and_then(|c| c.as_f64())
        .unwrap_or(0.0);

    let extraction_notes_val = json_field(&parsed, "extraction_notes");
    let mut notes = extraction_notes_val.as_str().unwrap_or("").to_string();
    if !trunc_note.is_empty() {
        if !notes.is_empty() {
            notes.push(' ');
        }
        notes.push_str(trunc_note);
    }

    let status = if confidence < 0.4 {
        "needs_review"
    } else {
        "extracted"
    };
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // 7. Persist
    sqlx::query(
        "INSERT INTO hardware_schemas
         (id, part_id, document_source, document_hash, document_type,
          raw_extracted_text, register_map, pinout, protocols,
          electrical_spec, timing_constraints, known_erratas,
          confidence_score, llm_model_used, extraction_notes, status,
          created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(&part_id)
    .bind(&filename)
    .bind(&doc_hash)
    .bind(doc_type)
    .bind(&extracted_text)
    .bind(register_map.to_string())
    .bind(pinout.to_string())
    .bind(protocols.to_string())
    .bind(electrical_spec.to_string())
    .bind(timing_constraints.to_string())
    .bind(known_erratas.to_string())
    .bind(confidence)
    .bind(&display_name)
    .bind(if notes.is_empty() { None } else { Some(notes) })
    .bind(status)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to save schema: {e}"))?;

    let row = sqlx::query("SELECT * FROM hardware_schemas WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Failed to retrieve saved schema: {e}"))?;

    Ok(map_schema(&row))
}

/// List all stored HardwareSchemas, optionally filtered by part_id.
#[tauri::command]
pub async fn list_hardware_schemas(
    state: tauri::State<'_, AppState>,
    part_id_filter: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<HardwareSchema>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(100);

    let rows = if let Some(ref pid) = part_id_filter {
        sqlx::query(
            "SELECT * FROM hardware_schemas WHERE part_id = ? ORDER BY created_at DESC LIMIT ?",
        )
        .bind(pid)
        .bind(lim)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
    } else {
        sqlx::query("SELECT * FROM hardware_schemas ORDER BY created_at DESC LIMIT ?")
            .bind(lim)
            .fetch_all(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
    };

    Ok(rows.iter().map(map_schema).collect())
}

/// Fetch a single HardwareSchema by ID.
#[tauri::command]
pub async fn get_hardware_schema(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<HardwareSchema, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM hardware_schemas WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Schema '{id}' not found"))?;
    Ok(map_schema(&row))
}

/// Delete a HardwareSchema record.
#[tauri::command]
pub async fn delete_hardware_schema(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM hardware_schemas WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Update the status of a HardwareSchema.
#[tauri::command]
pub async fn confirm_hardware_schema(
    state: tauri::State<'_, AppState>,
    id: String,
    status: String,
) -> Result<HardwareSchema, String> {
    let allowed = ["extracted", "needs_review", "confirmed"];
    if !allowed.contains(&status.as_str()) {
        return Err(format!("Invalid status '{status}'"));
    }
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE hardware_schemas SET status = ?, updated_at = ? WHERE id = ?")
        .bind(&status)
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    let row = sqlx::query("SELECT * FROM hardware_schemas WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| "Schema not found after update".to_string())?;
    Ok(map_schema(&row))
}

/// Link an existing schema to a HardwarePart from Phase 38.
#[tauri::command]
pub async fn link_schema_to_part(
    state: tauri::State<'_, AppState>,
    schema_id: String,
    part_id: String,
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE hardware_schemas SET part_id = ?, updated_at = ? WHERE id = ?")
        .bind(&part_id)
        .bind(&now)
        .bind(&schema_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}
