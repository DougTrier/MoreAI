// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/hardware_vision.rs — Phase 38 Multimodal Hardware Vision
//! ==================================================================
//! Photo → VLM (Ollama LLaVA / Qwen-VL / moondream) → HardwarePart.
//!
//! Entry point for the Legacy Hardware Recovery pipeline. Uses local Ollama
//! vision models exclusively — zero internet required (AI-13).
//!
//! FLOW
//! -----
//! 1. `analyze_hardware_photo` — reads image from disk, base64-encodes it,
//!    looks up the chosen model's endpoint from the registry, POSTs to
//!    Ollama `/api/chat` with a structured JSON-extraction prompt, parses
//!    the response, stores the HardwarePart in SQLite, and returns it.
//! 2. `inject_part_into_ide_context` — copies the HardwarePart into the
//!    context_registry table (type = "hardware_part") so Phase 27's IDE
//!    system-prompt builder can inject hardware constraints automatically.

use base64::{engine::general_purpose, Engine as _};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Data Types
// ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwarePart {
    pub id: String,
    pub vlm_model_used: String,
    pub image_filename: String,
    pub manufacturer: Option<String>,
    pub model_number: Option<String>,
    pub part_number: Option<String>,
    pub serial_number: Option<String>,
    pub revision: Option<String>,
    pub description: Option<String>,
    pub form_factor: Option<String>,
    pub connector_types: Vec<String>,
    pub protocol_clues: Vec<String>,
    pub electrical_ratings: serde_json::Value,
    pub confidence_overall: f64,
    pub confidence_fields: serde_json::Value,
    pub raw_vlm_response: Option<String>,
    pub injected_to_ide: bool,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

// ─────────────────────────────────────────────
// VLM Prompt
// ─────────────────────────────────────────────

const VISION_PROMPT: &str = r#"You are an expert industrial hardware identification system.

Analyze this image and extract ALL visible identification information from nameplates, PCB silkscreen, adhesive labels, etched markings, and stickers.

Return ONLY valid JSON — no markdown fences, no explanation, no preamble. Use exactly this structure:
{
  "manufacturer": "manufacturer name or null",
  "model_number": "model or series number or null",
  "part_number": "catalog or part number or null",
  "serial_number": "serial number or null",
  "revision": "hardware revision or null",
  "description": "one-sentence description of what this hardware is",
  "form_factor": "one of: PCB / nameplate / industrial-panel / connector-block / VFD / PLC / sensor / relay / power-supply / motor / HMI / other",
  "connector_types": ["list each connector type visible, e.g. DB9, RJ45, DIN41612, terminal-block, M12, BNC"],
  "protocol_clues": ["list protocol hints visible, e.g. RS-232, RS-485, Modbus, Profibus, CAN, Ethernet, HART, DeviceNet, EtherNet/IP"],
  "electrical_ratings": {
    "voltage": "rated voltage as string or null",
    "current": "rated current as string or null",
    "power": "rated power as string or null",
    "frequency": "rated frequency as string or null"
  },
  "confidence": {
    "overall": 0.85,
    "manufacturer": 0.9,
    "model_number": 0.8,
    "part_number": 0.7,
    "serial_number": 0.95
  }
}

Confidence scoring: 1.0 = clearly legible text, 0.5 = partially obscured or ambiguous, 0.0 = field not visible.
If a field has no visible information, set it to null and confidence to 0.0."#;

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn parse_vlm_json(raw: &str) -> serde_json::Value {
    let trimmed = raw.trim();
    // Direct parse
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return v;
    }
    // Strip markdown code fences
    let inner = if let Some(start) = trimmed.find("```json") {
        let after = &trimmed[start + 7..];
        if let Some(end) = after.rfind("```") {
            after[..end].trim()
        } else {
            trimmed
        }
    } else if let Some(start) = trimmed.find("```") {
        let after = &trimmed[start + 3..];
        if let Some(end) = after.rfind("```") {
            after[..end].trim()
        } else {
            trimmed
        }
    } else {
        // Try to extract first {...} block
        if let (Some(s), Some(e)) = (trimmed.find('{'), trimmed.rfind('}')) {
            &trimmed[s..=e]
        } else {
            trimmed
        }
    };
    serde_json::from_str::<serde_json::Value>(inner).unwrap_or(serde_json::Value::Null)
}

fn str_opt(v: &serde_json::Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn json_arr_to_vec(v: &serde_json::Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn get_f64(v: &serde_json::Value, key: &str) -> f64 {
    v.get(key).and_then(|x| x.as_f64()).unwrap_or(0.0)
}

fn map_part(row: &sqlx::sqlite::SqliteRow) -> HardwarePart {
    let connectors: Vec<String> = serde_json::from_str(
        row.try_get::<String, _>("connector_types")
            .as_deref()
            .unwrap_or("[]"),
    )
    .unwrap_or_default();
    let clues: Vec<String> = serde_json::from_str(
        row.try_get::<String, _>("protocol_clues")
            .as_deref()
            .unwrap_or("[]"),
    )
    .unwrap_or_default();
    let ratings: serde_json::Value = serde_json::from_str(
        row.try_get::<String, _>("electrical_ratings")
            .as_deref()
            .unwrap_or("{}"),
    )
    .unwrap_or(serde_json::Value::Object(Default::default()));
    let conf_fields: serde_json::Value = serde_json::from_str(
        row.try_get::<String, _>("confidence_fields")
            .as_deref()
            .unwrap_or("{}"),
    )
    .unwrap_or(serde_json::Value::Object(Default::default()));

    HardwarePart {
        id: row.get("id"),
        vlm_model_used: row.get("vlm_model_used"),
        image_filename: row.get("image_filename"),
        manufacturer: row.try_get("manufacturer").ok(),
        model_number: row.try_get("model_number").ok(),
        part_number: row.try_get("part_number").ok(),
        serial_number: row.try_get("serial_number").ok(),
        revision: row.try_get("revision").ok(),
        description: row.try_get("description").ok(),
        form_factor: row.try_get("form_factor").ok(),
        connector_types: connectors,
        protocol_clues: clues,
        electrical_ratings: ratings,
        confidence_overall: row.get("confidence_overall"),
        confidence_fields: conf_fields,
        raw_vlm_response: row.try_get("raw_vlm_response").ok(),
        injected_to_ide: row.get::<i64, _>("injected_to_ide") != 0,
        status: row.get("status"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Read an image file from disk, run VLM OCR via Ollama, persist the result.
#[tauri::command]
pub async fn analyze_hardware_photo(
    state: tauri::State<'_, AppState>,
    image_path: String,
    vlm_model_id: String,
) -> Result<HardwarePart, String> {
    let pool = &*state.pool;

    // 1. Resolve model endpoint + name from registry
    let row = sqlx::query("SELECT endpoint_url, model_name, display_name FROM models WHERE id = ?")
        .bind(&vlm_model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Model '{vlm_model_id}' not found in registry"))?;

    let endpoint_url: String = row.get("endpoint_url");
    let model_name: String = row.get("model_name");
    let display_name: String = row.get("display_name");

    // 2. Read image file and base64-encode it
    let img_bytes = tokio::fs::read(&image_path)
        .await
        .map_err(|e| format!("Cannot read image '{image_path}': {e}"))?;
    let img_b64 = general_purpose::STANDARD.encode(&img_bytes);

    let filename = std::path::Path::new(&image_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown.jpg")
        .to_string();

    // 3. Call Ollama vision model
    let base = endpoint_url.trim_end_matches('/');
    let ollama_url = format!("{base}/api/chat");

    let body = serde_json::json!({
        "model": model_name,
        "messages": [{
            "role": "user",
            "content": VISION_PROMPT,
            "images": [img_b64]
        }],
        "stream": false,
        "options": {
            "temperature": 0.1,
            "num_predict": 512
        }
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(&ollama_url)
        .json(&body)
        .timeout(std::time::Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("VLM request failed: {e}"))?;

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

    // 4. Parse VLM JSON output
    let parsed = parse_vlm_json(&raw_content);

    let manufacturer = str_opt(&parsed, "manufacturer");
    let model_number = str_opt(&parsed, "model_number");
    let part_number = str_opt(&parsed, "part_number");
    let serial_number = str_opt(&parsed, "serial_number");
    let revision = str_opt(&parsed, "revision");
    let description = str_opt(&parsed, "description");
    let form_factor = str_opt(&parsed, "form_factor");
    let connector_types = json_arr_to_vec(&parsed, "connector_types");
    let protocol_clues = json_arr_to_vec(&parsed, "protocol_clues");

    let ratings = parsed
        .get("electrical_ratings")
        .cloned()
        .unwrap_or(serde_json::Value::Object(Default::default()));

    let confidence_node = parsed
        .get("confidence")
        .cloned()
        .unwrap_or(serde_json::Value::Object(Default::default()));
    let confidence_overall = get_f64(&confidence_node, "overall");

    let mut conf_fields = serde_json::Map::new();
    for key in &[
        "manufacturer",
        "model_number",
        "part_number",
        "serial_number",
    ] {
        conf_fields.insert(
            key.to_string(),
            serde_json::json!(get_f64(&confidence_node, key)),
        );
    }

    let status = if confidence_overall < 0.5 {
        "needs_review"
    } else {
        "identified"
    };

    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // 5. Persist to DB
    sqlx::query(
        "INSERT INTO hardware_parts
         (id, vlm_model_used, image_filename,
          manufacturer, model_number, part_number, serial_number, revision,
          description, form_factor,
          connector_types, protocol_clues, electrical_ratings,
          confidence_overall, confidence_fields,
          raw_vlm_response, injected_to_ide, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)",
    )
    .bind(&id)
    .bind(&display_name)
    .bind(&filename)
    .bind(&manufacturer)
    .bind(&model_number)
    .bind(&part_number)
    .bind(&serial_number)
    .bind(&revision)
    .bind(&description)
    .bind(&form_factor)
    .bind(serde_json::to_string(&connector_types).unwrap_or_default())
    .bind(serde_json::to_string(&protocol_clues).unwrap_or_default())
    .bind(ratings.to_string())
    .bind(confidence_overall)
    .bind(serde_json::Value::Object(conf_fields).to_string())
    .bind(&raw_content)
    .bind(status)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to save hardware part: {e}"))?;

    // 6. Return the new record
    let row = sqlx::query("SELECT * FROM hardware_parts WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Failed to retrieve saved part: {e}"))?;

    Ok(map_part(&row))
}

/// List all identified hardware parts, newest first.
#[tauri::command]
pub async fn list_hardware_parts(
    state: tauri::State<'_, AppState>,
    status_filter: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<HardwarePart>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(100);

    let rows = if let Some(ref sf) = status_filter {
        sqlx::query(
            "SELECT * FROM hardware_parts WHERE status = ? ORDER BY created_at DESC LIMIT ?",
        )
        .bind(sf)
        .bind(lim)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
    } else {
        sqlx::query("SELECT * FROM hardware_parts ORDER BY created_at DESC LIMIT ?")
            .bind(lim)
            .fetch_all(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
    };

    Ok(rows.iter().map(map_part).collect())
}

/// Fetch a single hardware part by ID.
#[tauri::command]
pub async fn get_hardware_part(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<HardwarePart, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT * FROM hardware_parts WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Part '{id}' not found"))?;
    Ok(map_part(&row))
}

/// Delete a hardware part record.
#[tauri::command]
pub async fn delete_hardware_part(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM hardware_parts WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Update the status of a hardware part (identified → confirmed / needs_review).
#[tauri::command]
pub async fn confirm_hardware_part(
    state: tauri::State<'_, AppState>,
    id: String,
    status: String,
) -> Result<HardwarePart, String> {
    let allowed = ["identified", "needs_review", "confirmed"];
    if !allowed.contains(&status.as_str()) {
        return Err(format!("Invalid status '{status}'"));
    }
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE hardware_parts SET status = ?, updated_at = ? WHERE id = ?")
        .bind(&status)
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    let row = sqlx::query("SELECT * FROM hardware_parts WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| "Part not found after update".to_string())?;
    Ok(map_part(&row))
}

/// Inject a HardwarePart into the context_registry so the IDE system prompt
/// builder (Phase 27) can include hardware constraints automatically.
#[tauri::command]
pub async fn inject_part_into_ide_context(
    state: tauri::State<'_, AppState>,
    part_id: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT * FROM hardware_parts WHERE id = ?")
        .bind(&part_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Part '{part_id}' not found"))?;

    let part = map_part(&row);

    let name = [
        part.manufacturer.as_deref(),
        part.model_number.as_deref(),
        part.part_number.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" / ");
    let name = if name.is_empty() {
        "Unknown Hardware".to_string()
    } else {
        name
    };

    let data_json =
        serde_json::to_string_pretty(&part).map_err(|e| format!("Serialization error: {e}"))?;

    let ctx_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO context_registry
         (context_id, context_type, name, data_json, session_id, created_at)
         VALUES (?, 'hardware_part', ?, ?, NULL, ?)",
    )
    .bind(&ctx_id)
    .bind(&name)
    .bind(&data_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to inject context: {e}"))?;

    // Mark part as injected
    sqlx::query("UPDATE hardware_parts SET injected_to_ide = 1, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&part_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to mark injected: {e}"))?;

    Ok(ctx_id)
}
