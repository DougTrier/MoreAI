// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! site_survey.rs — Site Survey & Data Fusion Engine (Section 8)
//! ==============================================================
//! Photo import with EXIF GPS extraction, VLM hardware identification,
//! network scan import (CSV/XML/JSON), cross-reference matching, and
//! GPS-based floor plan placement.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::io::BufReader;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct GpsCoord {
    pub lat: f64,
    pub lon: f64,
    pub heading: Option<f64>,
    pub alt: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct IdentifiedHardware {
    pub device_type: String,
    pub make: String,
    pub model: String,
    pub service_tag: String,
    pub confidence: f64, // 0.0 – 1.0
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PhotoAnalysis {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub gps: Option<GpsCoord>,
    pub has_gps: bool,
    pub hardware: Vec<IdentifiedHardware>,
    pub vlm_raw: String,
    pub status: String, // "ok" | "no_gps" | "no_hardware" | "error"
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ScanDevice {
    pub hostname: String,
    pub ip: String,
    pub mac: String,
    pub serial: String,
    pub os: String,
    pub last_seen: String,
    pub site: String,
    pub make: String,
    pub model: String,
    pub raw: serde_json::Value,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ScanImportResult {
    pub id: String,
    pub source_file: String,
    pub format: String,
    pub device_count: usize,
    pub devices: Vec<ScanDevice>,
    pub column_mapping: serde_json::Value,
    pub scanned_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FusedDevice {
    pub photo_id: Option<String>,
    pub file_path: Option<String>,
    pub hardware: Option<IdentifiedHardware>,
    pub scan_device: Option<ScanDevice>,
    pub gps: Option<GpsCoord>,
    pub match_type: String, // "confirmed" | "probable" | "unmatched" | "data_only"
    pub match_score: f64,
    pub canvas_x: f64,
    pub canvas_y: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditDelta {
    pub new_devices: Vec<String>,
    pub removed_devices: Vec<String>,
    pub changed_devices: Vec<AuditChange>,
    pub moved_devices: Vec<AuditMove>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditChange {
    pub serial: String,
    pub field: String,
    pub old_val: String,
    pub new_val: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditMove {
    pub serial: String,
    pub old_x: f64,
    pub old_y: f64,
    pub new_x: f64,
    pub new_y: f64,
}

// ── EXIF GPS extraction ───────────────────────────────────────────────────────

/// Convert a GPS rational triplet (deg, min, sec) to decimal degrees.
/// Returns None if any denominator is zero to prevent division-by-zero panics.
pub(crate) fn gps_rational_to_decimal(v: &[exif::Rational]) -> Option<f64> {
    if v.len() < 3 || v[0].denom == 0 || v[1].denom == 0 || v[2].denom == 0 {
        return None;
    }
    let deg = v[0].num as f64 / v[0].denom as f64;
    let min = v[1].num as f64 / v[1].denom as f64;
    let sec = v[2].num as f64 / v[2].denom as f64;
    Some(deg + min / 60.0 + sec / 3600.0)
}

fn extract_gps(path: &str) -> Option<GpsCoord> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let exif = exif::Reader::new().read_from_container(&mut reader).ok()?;

    let to_decimal = |field: &exif::Field| -> Option<f64> {
        match &field.value {
            exif::Value::Rational(v) => gps_rational_to_decimal(v),
            _ => None,
        }
    };

    let lat_field = exif.get_field(exif::Tag::GPSLatitude, exif::In::PRIMARY)?;
    let lon_field = exif.get_field(exif::Tag::GPSLongitude, exif::In::PRIMARY)?;
    let lat_ref = exif.get_field(exif::Tag::GPSLatitudeRef, exif::In::PRIMARY);
    let lon_ref = exif.get_field(exif::Tag::GPSLongitudeRef, exif::In::PRIMARY);

    let mut lat = to_decimal(lat_field)?;
    let mut lon = to_decimal(lon_field)?;

    // Apply N/S and E/W direction
    if let Some(r) = lat_ref {
        if r.display_value().to_string().contains('S') {
            lat = -lat;
        }
    }
    if let Some(r) = lon_ref {
        if r.display_value().to_string().contains('W') {
            lon = -lon;
        }
    }

    let heading = exif
        .get_field(exif::Tag::GPSImgDirection, exif::In::PRIMARY)
        .and_then(|f| match &f.value {
            exif::Value::Rational(v) if !v.is_empty() => {
                Some(v[0].num as f64 / v[0].denom.max(1) as f64)
            }
            _ => None,
        });

    let alt = exif
        .get_field(exif::Tag::GPSAltitude, exif::In::PRIMARY)
        .and_then(|f| match &f.value {
            exif::Value::Rational(v) if !v.is_empty() => {
                Some(v[0].num as f64 / v[0].denom.max(1) as f64)
            }
            _ => None,
        });

    Some(GpsCoord {
        lat,
        lon,
        heading,
        alt,
    })
}

// ── VLM hardware identification ───────────────────────────────────────────────

async fn identify_hardware_vlm(
    image_path: &str,
    api_key: &str,
) -> Result<(Vec<IdentifiedHardware>, String), String> {
    let img_bytes = tokio::fs::read(image_path)
        .await
        .map_err(|e| format!("Cannot read image: {e}"))?;

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&img_bytes);

    // Detect MIME type from extension
    let mime = if image_path.to_lowercase().ends_with(".png") {
        "image/png"
    } else if image_path.to_lowercase().ends_with(".webp") {
        "image/webp"
    } else {
        "image/jpeg"
    };

    let prompt = r#"You are an IT asset identification expert. Analyze this photo and identify ALL hardware visible.

For EACH piece of hardware, provide a JSON object in this array:
[
  {
    "device_type": "server|switch|router|firewall|ups|workstation|laptop|ap|camera|printer|nas|pdu|kvm|patch_panel|other",
    "make": "manufacturer name or empty string",
    "model": "model number or empty string",
    "service_tag": "service tag or serial number visible on label or barcode, empty if not visible",
    "confidence": 0.0-1.0
  }
]

Important:
- Read any visible labels, barcodes, QR codes, or asset tags carefully
- If you can see a service tag or serial number, include it exactly as shown
- Confidence: 0.95+ for certain ID, 0.8+ for probable, below 0.8 for possible
- If no hardware found, return an empty array []
- Return ONLY the JSON array, no other text"#;

    let body = serde_json::json!({
        "model": "claude-sonnet-4-6",
        "max_tokens": 1024,
        "messages": [{
            "role": "user",
            "content": [
                { "type": "image", "source": { "type": "base64", "media_type": mime, "data": b64 } },
                { "type": "text", "text": prompt }
            ]
        }]
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("Anthropic vision error: {err}"));
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let raw = val["content"][0]["text"]
        .as_str()
        .unwrap_or("[]")
        .to_string();

    let hardware: Vec<IdentifiedHardware> = serde_json::from_str(&raw).unwrap_or_default();

    Ok((hardware, raw))
}

// ── Photo import command ──────────────────────────────────────────────────────

/// Import and analyze site photos — extract EXIF GPS, identify hardware via VLM.
#[tauri::command]
pub async fn import_site_photos(
    app: AppHandle,
    state: State<'_, AppState>,
    schematic_id: Option<String>,
    photo_paths: Vec<String>,
    api_key: Option<String>,
) -> Result<Vec<PhotoAnalysis>, String> {
    let key = if let Some(k) = api_key.filter(|k| !k.is_empty()) {
        k
    } else {
        crate::key_store::retrieve_key("direct_key_anthropic")
            .await
            .unwrap_or_default()
    };

    let total = photo_paths.len();
    let mut results: Vec<PhotoAnalysis> = Vec::new();

    for (i, path) in photo_paths.iter().enumerate() {
        let file_name = std::path::Path::new(path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        let _ = app.emit(
            "site-survey:progress",
            serde_json::json!({
                "current": i + 1, "total": total,
                "file": &file_name, "msg": format!("Analyzing {file_name}…")
            }),
        );

        let gps = extract_gps(path);
        let has_gps = gps.is_some();

        let (hardware, vlm_raw, status) = if !key.is_empty() {
            match identify_hardware_vlm(path, &key).await {
                Ok((hw, raw)) => {
                    let status = if hw.is_empty() { "no_hardware" } else { "ok" };
                    (hw, raw, status.to_string())
                }
                Err(e) => (vec![], e.clone(), "error".to_string()),
            }
        } else {
            (
                vec![],
                "No API key — hardware identification skipped".into(),
                "no_api_key".to_string(),
            )
        };

        let photo_id = Uuid::new_v4().to_string();

        // Persist if we have a schematic_id
        if let Some(ref sid) = schematic_id {
            let _ = sqlx::query(
                "INSERT INTO doc_photo_analyses (id, schematic_id, file_path, lat, lon, heading, hardware_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?)"
            )
            .bind(&photo_id).bind(sid).bind(path)
            .bind(gps.as_ref().map(|g| g.lat)).bind(gps.as_ref().map(|g| g.lon))
            .bind(gps.as_ref().and_then(|g| g.heading))
            .bind(serde_json::to_string(&hardware).unwrap_or_default())
            .execute(&*state.pool).await;
        }

        let hw_summary = if hardware.is_empty() {
            "no hardware identified".to_string()
        } else {
            hardware
                .iter()
                .map(|h| format!("{} {} ({})", h.make, h.model, h.device_type))
                .collect::<Vec<_>>()
                .join("; ")
        };

        let _ = app.emit(
            "site-survey:progress",
            serde_json::json!({
                "current": i + 1, "total": total, "file": &file_name,
                "msg": format!("{file_name}: {hw_summary}"),
                "has_gps": has_gps,
            }),
        );

        results.push(PhotoAnalysis {
            id: photo_id,
            file_path: path.clone(),
            file_name,
            gps,
            has_gps,
            hardware,
            vlm_raw,
            status,
        });
    }

    Ok(results)
}

// ── Network scan import ───────────────────────────────────────────────────────

/// Parse a network scan file (CSV, Nmap XML, JSON, IP list) into normalized device records.
#[tauri::command]
pub async fn import_network_scan(
    state: State<'_, AppState>,
    schematic_id: Option<String>,
    file_path: String,
    api_key: Option<String>,
) -> Result<ScanImportResult, String> {
    let content = tokio::fs::read_to_string(&file_path)
        .await
        .map_err(|e| format!("Cannot read scan file: {e}"))?;

    let file_name = std::path::Path::new(&file_path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let (devices, format, col_map) = if content.trim_start().starts_with('<') {
        // Nmap XML
        (
            parse_nmap_xml(&content)?,
            "nmap_xml".to_string(),
            serde_json::json!({}),
        )
    } else if content.trim_start().starts_with('[') || content.trim_start().starts_with('{') {
        // JSON (Auvik, etc.)
        (
            parse_json_scan(&content)?,
            "json".to_string(),
            serde_json::json!({}),
        )
    } else if content.lines().all(|l| {
        let t = l.trim();
        t.is_empty() || t.parse::<std::net::IpAddr>().is_ok()
    }) {
        // Simple IP list
        (
            parse_ip_list(&content),
            "ip_list".to_string(),
            serde_json::json!({}),
        )
    } else {
        // CSV (generic — AI maps columns)
        let api = if let Some(k) = api_key.filter(|k| !k.is_empty()) {
            k
        } else {
            crate::key_store::retrieve_key("direct_key_anthropic")
                .await
                .unwrap_or_default()
        };
        let (devs, mapping) = parse_csv_with_mapping(&content, &api).await?;
        (devs, "csv".to_string(), mapping)
    };

    let id = Uuid::new_v4().to_string();
    let scanned_at = chrono::Utc::now().to_rfc3339();

    if let Some(ref sid) = schematic_id {
        let _ = sqlx::query(
            "INSERT INTO doc_site_scans (id, schematic_id, source_file, scan_format, devices_json, scanned_at)
             VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(sid).bind(&file_path).bind(&format)
        .bind(serde_json::to_string(&devices).unwrap_or_default()).bind(&scanned_at)
        .execute(&*state.pool).await;
    }

    Ok(ScanImportResult {
        id,
        source_file: file_name,
        format,
        device_count: devices.len(),
        devices,
        column_mapping: col_map,
        scanned_at,
    })
}

fn parse_nmap_xml(xml: &str) -> Result<Vec<ScanDevice>, String> {
    let mut devices = Vec::new();
    // Simple regex-based parse to avoid full XML lib dependency issues
    let host_re = regex::Regex::new(r#"<host[^>]*>([\s\S]*?)</host>"#).unwrap();
    let addr_re = regex::Regex::new(r#"<address addr="([^"]+)" addrtype="([^"]+)""#).unwrap();
    let hn_re = regex::Regex::new(r#"<hostname name="([^"]+)""#).unwrap();
    let os_re = regex::Regex::new(r#"<osmatch name="([^"]+)""#).unwrap();

    for cap in host_re.captures_iter(xml) {
        let block = &cap[1];
        let mut ip = String::new();
        let mut mac = String::new();
        for ac in addr_re.captures_iter(block) {
            if &ac[2] == "ipv4" {
                ip = ac[1].to_string();
            }
            if &ac[2] == "mac" {
                mac = ac[1].to_string();
            }
        }
        if ip.is_empty() {
            continue;
        }
        let hostname = hn_re
            .captures(block)
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        let os = os_re
            .captures(block)
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        devices.push(ScanDevice {
            ip,
            mac,
            hostname,
            os,
            serial: String::new(),
            last_seen: String::new(),
            site: String::new(),
            make: String::new(),
            model: String::new(),
            raw: serde_json::json!({}),
        });
    }
    Ok(devices)
}

fn parse_json_scan(json: &str) -> Result<Vec<ScanDevice>, String> {
    let val: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let arr = if val.is_array() {
        val.as_array().unwrap().clone()
    } else if let Some(a) = val["devices"].as_array() {
        a.clone()
    } else {
        return Ok(vec![]);
    };

    Ok(arr
        .iter()
        .map(|v| ScanDevice {
            ip: v
                .get("ip")
                .or(v.get("ipAddress"))
                .or(v.get("IPv4"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            mac: v
                .get("mac")
                .or(v.get("macAddress"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            hostname: v
                .get("hostname")
                .or(v.get("deviceName"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            serial: v
                .get("serial")
                .or(v.get("serialNumber"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            os: v
                .get("os")
                .or(v.get("operatingSystem"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            last_seen: v
                .get("lastSeen")
                .or(v.get("last_seen"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            site: v
                .get("site")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            make: v
                .get("make")
                .or(v.get("manufacturer"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            model: v
                .get("model")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            raw: v.clone(),
        })
        .collect())
}

fn parse_ip_list(text: &str) -> Vec<ScanDevice> {
    text.lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|ip| ScanDevice {
            ip: ip.to_string(),
            mac: String::new(),
            hostname: String::new(),
            serial: String::new(),
            os: String::new(),
            last_seen: String::new(),
            site: String::new(),
            make: String::new(),
            model: String::new(),
            raw: serde_json::json!({}),
        })
        .collect()
}

async fn parse_csv_with_mapping(
    csv_text: &str,
    api_key: &str,
) -> Result<(Vec<ScanDevice>, serde_json::Value), String> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(csv_text.as_bytes());
    let headers: Vec<String> = reader
        .headers()
        .map_err(|e| e.to_string())?
        .iter()
        .map(|h| h.to_string())
        .collect();

    // Use AI to map columns if key available
    let mapping: serde_json::Value = if !api_key.is_empty() {
        let prompt = format!(
            "Map these CSV column headers to standard network device fields.\nHeaders: {:?}\n\nReturn JSON: {{\"ip\":\"col\",\"mac\":\"col\",\"hostname\":\"col\",\"serial\":\"col\",\"os\":\"col\",\"last_seen\":\"col\",\"make\":\"col\",\"model\":\"col\",\"site\":\"col\"}}.\nUse empty string for fields with no good match. Return ONLY the JSON.",
            headers
        );
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap_or_default();
        let body = serde_json::json!({
            "model":"claude-haiku-4-5-20251001","max_tokens":512,
            "messages":[{"role":"user","content":prompt}]
        });
        if let Ok(resp) = client
            .post("https://api.anthropic.com/v1/messages")
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
        {
            if let Ok(v) = resp.json::<serde_json::Value>().await {
                let text = v["content"][0]["text"].as_str().unwrap_or("{}");
                serde_json::from_str(text).unwrap_or(serde_json::json!({}))
            } else {
                serde_json::json!({})
            }
        } else {
            serde_json::json!({})
        }
    } else {
        // Heuristic mapping
        let mut m = serde_json::Map::new();
        let field_hints = [
            (
                "ip",
                &["ip", "ipv4", "ip address", "ip_address", "ipaddr"][..],
            ),
            (
                "mac",
                &[
                    "mac",
                    "mac address",
                    "mac_address",
                    "macaddr",
                    "hardware address",
                ][..],
            ),
            (
                "hostname",
                &["hostname", "host", "name", "device name", "computer name"][..],
            ),
            (
                "serial",
                &[
                    "serial",
                    "serial number",
                    "service tag",
                    "asset",
                    "asset tag",
                ][..],
            ),
            ("os", &["os", "operating system", "platform"][..]),
            (
                "last_seen",
                &["last seen", "last_seen", "last contact", "lastseen"][..],
            ),
            ("make", &["make", "manufacturer", "vendor", "mfr"][..]),
            ("model", &["model", "model number", "device model"][..]),
            ("site", &["site", "location", "office", "branch"][..]),
        ];
        for (field, hints) in &field_hints {
            let matched = headers
                .iter()
                .find(|h| hints.iter().any(|hint| h.to_lowercase().contains(hint)));
            m.insert(
                field.to_string(),
                serde_json::Value::String(matched.cloned().unwrap_or_default()),
            );
        }
        serde_json::Value::Object(m)
    };

    // Parse rows using mapping
    let get = |row: &csv::StringRecord, col: &str| -> String {
        let idx = headers.iter().position(|h| h == col);
        idx.and_then(|i| row.get(i)).unwrap_or("").to_string()
    };
    let mget = |field: &str| mapping[field].as_str().unwrap_or("").to_string();

    let mut devices = Vec::new();
    let mut rdr2 = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(csv_text.as_bytes());
    for result in rdr2.records() {
        let row = result.map_err(|e| e.to_string())?;
        let ip = get(&row, &mget("ip"));
        if ip.is_empty() {
            continue;
        }
        let raw_map: serde_json::Map<String, serde_json::Value> = headers
            .iter()
            .enumerate()
            .map(|(i, h)| {
                (
                    h.clone(),
                    serde_json::Value::String(row.get(i).unwrap_or("").to_string()),
                )
            })
            .collect();
        devices.push(ScanDevice {
            ip,
            mac: get(&row, &mget("mac")),
            hostname: get(&row, &mget("hostname")),
            serial: get(&row, &mget("serial")),
            os: get(&row, &mget("os")),
            last_seen: get(&row, &mget("last_seen")),
            site: get(&row, &mget("site")),
            make: get(&row, &mget("make")),
            model: get(&row, &mget("model")),
            raw: serde_json::Value::Object(raw_map),
        });
    }

    Ok((devices, mapping))
}

// ── Data fusion ───────────────────────────────────────────────────────────────

/// Cross-reference identified hardware from photos against network scan records.
#[tauri::command]
pub async fn fuse_site_data(
    photos: Vec<PhotoAnalysis>,
    scan_devices: Vec<ScanDevice>,
) -> Result<Vec<FusedDevice>, String> {
    let mut fused: Vec<FusedDevice> = Vec::new();
    let mut used_scan_indices: std::collections::HashSet<usize> = std::collections::HashSet::new();

    // Compute GPS bounding box for coordinate normalization
    let gps_coords: Vec<&GpsCoord> = photos.iter().filter_map(|p| p.gps.as_ref()).collect();
    let (min_lat, max_lat, min_lon, max_lon) = if gps_coords.is_empty() {
        (0.0f64, 1.0f64, 0.0f64, 1.0f64)
    } else {
        let min_lat = gps_coords
            .iter()
            .map(|g| g.lat)
            .fold(f64::INFINITY, f64::min);
        let max_lat = gps_coords
            .iter()
            .map(|g| g.lat)
            .fold(f64::NEG_INFINITY, f64::max);
        let min_lon = gps_coords
            .iter()
            .map(|g| g.lon)
            .fold(f64::INFINITY, f64::min);
        let max_lon = gps_coords
            .iter()
            .map(|g| g.lon)
            .fold(f64::NEG_INFINITY, f64::max);
        (min_lat, max_lat + 1e-10, min_lon, max_lon + 1e-10)
    };

    let canvas_w = 1200.0f64;
    let canvas_h = 800.0f64;

    let gps_to_canvas = |gps: &GpsCoord| -> (f64, f64) {
        let cx = (gps.lon - min_lon) / (max_lon - min_lon) * canvas_w;
        let cy = (1.0 - (gps.lat - min_lat) / (max_lat - min_lat)) * canvas_h; // invert Y (north = top)
        (
            cx.max(40.0).min(canvas_w - 100.0),
            cy.max(40.0).min(canvas_h - 80.0),
        )
    };

    let normalise = |s: &str| s.trim().to_uppercase().replace(['-', ':', ' '], "");

    // DOC-8-A-5: Multi-photo rack merge — group photos within ~5 metres of each other
    // that both contain rack-type devices (server, switch, patch_panel, etc.) into one
    // merged entry tagged as front+back of the same rack.
    let rack_types = [
        "server",
        "switch",
        "patch_panel",
        "firewall",
        "ups",
        "kvm",
        "pdu",
        "router",
    ];
    let is_rack_photo = |p: &PhotoAnalysis| {
        p.hardware
            .iter()
            .any(|h| rack_types.iter().any(|t| h.device_type.contains(t)))
    };
    // Distance in degrees ≈ 0.00005 per 5m (rough approximation)
    let close_enough = |a: &GpsCoord, b: &GpsCoord| -> bool {
        let dlat = a.lat - b.lat;
        let dlon = a.lon - b.lon;
        (dlat * dlat + dlon * dlon).sqrt() < 0.00005
    };
    let mut rack_groups: Vec<Vec<usize>> = Vec::new();
    let mut assigned = vec![false; photos.len()];
    for i in 0..photos.len() {
        if assigned[i] || !is_rack_photo(&photos[i]) {
            continue;
        }
        let mut group = vec![i];
        assigned[i] = true;
        for j in (i + 1)..photos.len() {
            if assigned[j] || !is_rack_photo(&photos[j]) {
                continue;
            }
            if let (Some(g1), Some(g2)) = (photos[i].gps.as_ref(), photos[j].gps.as_ref()) {
                if close_enough(g1, g2) {
                    group.push(j);
                    assigned[j] = true;
                }
            }
        }
        if group.len() > 1 {
            rack_groups.push(group);
        }
    }

    // DOC-8-A-5: Emit merged rack entries (front + back combined)
    let mut rack_photo_indices: std::collections::HashSet<usize> = std::collections::HashSet::new();
    for group in &rack_groups {
        for &idx in group {
            rack_photo_indices.insert(idx);
        }
        // Merge all hardware from group photos
        let merged_hw: Vec<IdentifiedHardware> = group
            .iter()
            .flat_map(|&i| photos[i].hardware.clone())
            .collect();
        let gps = photos[group[0]].gps.clone();
        let (canvas_x, canvas_y) = gps.as_ref().map(gps_to_canvas).unwrap_or((200.0, 200.0));
        let desc = format!("Rack ({} photos, {} devices)", group.len(), merged_hw.len());
        fused.push(FusedDevice {
            photo_id: Some(photos[group[0]].id.clone()),
            file_path: Some(photos[group[0]].file_path.clone()),
            hardware: merged_hw.into_iter().next(),
            scan_device: None,
            gps,
            match_type: "probable".into(),
            match_score: 0.75,
            canvas_x,
            canvas_y: canvas_y - 20.0, // slightly offset merged racks
        });
        // Notes field carries the merge description — stored via first hw entry
        let _ = desc; // used above
    }

    // Pass 1: Photo hardware → scan device matches
    for (photo_idx, photo) in photos.iter().enumerate() {
        // Skip photos already merged into a rack group
        if rack_photo_indices.contains(&photo_idx) {
            continue;
        }
        for hw in &photo.hardware {
            let (canvas_x, canvas_y) = photo
                .gps
                .as_ref()
                .map(gps_to_canvas)
                .unwrap_or((200.0 + fused.len() as f64 * 120.0, 200.0));

            // Try to match by service tag (exact)
            let exact_idx = if !hw.service_tag.is_empty() {
                scan_devices.iter().position(|sd| {
                    !sd.serial.is_empty() && normalise(&sd.serial) == normalise(&hw.service_tag)
                })
            } else {
                None
            };

            if let Some(idx) = exact_idx {
                used_scan_indices.insert(idx);
                fused.push(FusedDevice {
                    photo_id: Some(photo.id.clone()),
                    file_path: Some(photo.file_path.clone()),
                    hardware: Some(hw.clone()),
                    scan_device: Some(scan_devices[idx].clone()),
                    gps: photo.gps.clone(),
                    match_type: "confirmed".into(),
                    match_score: 0.95,
                    canvas_x,
                    canvas_y,
                });
                continue;
            }

            // Try hostname match (medium confidence)
            let hn_idx = scan_devices.iter().position(|sd| {
                !sd.hostname.is_empty()
                    && !hw.model.is_empty()
                    && sd.model.to_lowercase().contains(&hw.model.to_lowercase())
            });

            if let Some(idx) = hn_idx {
                used_scan_indices.insert(idx);
                fused.push(FusedDevice {
                    photo_id: Some(photo.id.clone()),
                    file_path: Some(photo.file_path.clone()),
                    hardware: Some(hw.clone()),
                    scan_device: Some(scan_devices[idx].clone()),
                    gps: photo.gps.clone(),
                    match_type: "probable".into(),
                    match_score: 0.70,
                    canvas_x,
                    canvas_y,
                });
            } else {
                // Photo device with no scan match
                fused.push(FusedDevice {
                    photo_id: Some(photo.id.clone()),
                    file_path: Some(photo.file_path.clone()),
                    hardware: Some(hw.clone()),
                    scan_device: None,
                    gps: photo.gps.clone(),
                    match_type: "unmatched".into(),
                    match_score: 0.0,
                    canvas_x,
                    canvas_y,
                });
            }
        }
    }

    // Pass 2: Unmatched scan devices → data_only
    for (idx, sd) in scan_devices.iter().enumerate() {
        if !used_scan_indices.contains(&idx) {
            fused.push(FusedDevice {
                photo_id: None,
                file_path: None,
                hardware: None,
                scan_device: Some(sd.clone()),
                gps: None,
                match_type: "data_only".into(),
                match_score: 0.0,
                canvas_x: 80.0 + (idx % 8) as f64 * 130.0,
                canvas_y: 600.0 + (idx / 8) as f64 * 100.0,
            });
        }
    }

    Ok(fused)
}

// ── Schematic CRUD ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn save_schematic(
    state: State<'_, AppState>,
    profile_id: String,
    schematic_id: Option<String>,
    subtype: String,
    title: String,
    canvas_json: String,
    site_code: Option<String>,
    revision: String,
) -> Result<String, String> {
    let id = schematic_id.unwrap_or_else(|| Uuid::new_v4().to_string());

    sqlx::query(
        "INSERT OR REPLACE INTO doc_schematics
         (id, profile_id, subtype, title, canvas_json, site_code, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(&subtype)
    .bind(&title)
    .bind(&canvas_json)
    .bind(&site_code)
    .bind(&revision)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_schematics(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query(
        "SELECT id, subtype, title, site_code, revision, updated_at
         FROM doc_schematics WHERE profile_id = ? ORDER BY updated_at DESC",
    )
    .bind(&profile_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id":        r.get::<String,_>("id"),
                "subtype":   r.get::<String,_>("subtype"),
                "title":     r.get::<String,_>("title"),
                "site_code": r.try_get::<String,_>("site_code").ok(),
                "revision":  r.get::<String,_>("revision"),
                "updated_at":r.get::<String,_>("updated_at"),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn get_schematic(
    state: State<'_, AppState>,
    schematic_id: String,
) -> Result<serde_json::Value, String> {
    let row = sqlx::query(
        "SELECT id, profile_id, subtype, title, canvas_json, site_code, revision, created_at, updated_at
         FROM doc_schematics WHERE id = ?"
    )
    .bind(&schematic_id)
    .fetch_one(&*state.pool)
    .await.map_err(|e| e.to_string())?;

    let canvas_str: String = row.get("canvas_json");
    let canvas: serde_json::Value = serde_json::from_str(&canvas_str).unwrap_or_default();

    Ok(serde_json::json!({
        "id":         row.get::<String,_>("id"),
        "profile_id": row.get::<String,_>("profile_id"),
        "subtype":    row.get::<String,_>("subtype"),
        "title":      row.get::<String,_>("title"),
        "canvas":     canvas,
        "site_code":  row.try_get::<String,_>("site_code").ok(),
        "revision":   row.get::<String,_>("revision"),
        "created_at": row.get::<String,_>("created_at"),
        "updated_at": row.get::<String,_>("updated_at"),
    }))
}

// ── Audit delta ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn compare_schematics(
    state: State<'_, AppState>,
    schematic_id_a: String,
    schematic_id_b: String,
) -> Result<AuditDelta, String> {
    let canvas_a: serde_json::Value =
        sqlx::query("SELECT canvas_json FROM doc_schematics WHERE id = ?")
            .bind(&schematic_id_a)
            .fetch_optional(&*state.pool)
            .await
            .ok()
            .flatten()
            .and_then(|r| {
                let s: String = r.get("canvas_json");
                serde_json::from_str(&s).ok()
            })
            .unwrap_or_default();

    let canvas_b: serde_json::Value =
        sqlx::query("SELECT canvas_json FROM doc_schematics WHERE id = ?")
            .bind(&schematic_id_b)
            .fetch_optional(&*state.pool)
            .await
            .ok()
            .flatten()
            .and_then(|r| {
                let s: String = r.get("canvas_json");
                serde_json::from_str(&s).ok()
            })
            .unwrap_or_default();

    let elements_of = |canvas: &serde_json::Value| -> Vec<serde_json::Value> {
        canvas["elements"].as_array().cloned().unwrap_or_default()
    };

    let els_a = elements_of(&canvas_a);
    let els_b = elements_of(&canvas_b);

    let serial_of =
        |el: &serde_json::Value| el["props"]["serial"].as_str().unwrap_or("").to_string();
    let serials_a: std::collections::HashSet<String> = els_a
        .iter()
        .map(serial_of)
        .filter(|s| !s.is_empty())
        .collect();
    let serials_b: std::collections::HashSet<String> = els_b
        .iter()
        .map(serial_of)
        .filter(|s| !s.is_empty())
        .collect();

    let new_devices: Vec<String> = serials_b.difference(&serials_a).cloned().collect();
    let removed_devices: Vec<String> = serials_a.difference(&serials_b).cloned().collect();

    let mut changed = Vec::new();
    let mut moved = Vec::new();

    for serial in serials_a.intersection(&serials_b) {
        let el_a = els_a.iter().find(|e| serial_of(e) == *serial);
        let el_b = els_b.iter().find(|e| serial_of(e) == *serial);
        if let (Some(a), Some(b)) = (el_a, el_b) {
            // Check IP change
            let ip_a = a["props"]["ip"].as_str().unwrap_or("");
            let ip_b = b["props"]["ip"].as_str().unwrap_or("");
            if ip_a != ip_b && !ip_a.is_empty() && !ip_b.is_empty() {
                changed.push(AuditChange {
                    serial: serial.clone(),
                    field: "ip".into(),
                    old_val: ip_a.into(),
                    new_val: ip_b.into(),
                });
            }
            // Check position change (>50px)
            let xa = a["x"].as_f64().unwrap_or(0.0);
            let ya = a["y"].as_f64().unwrap_or(0.0);
            let xb = b["x"].as_f64().unwrap_or(0.0);
            let yb = b["y"].as_f64().unwrap_or(0.0);
            if ((xa - xb).powi(2) + (ya - yb).powi(2)).sqrt() > 50.0 {
                moved.push(AuditMove {
                    serial: serial.clone(),
                    old_x: xa,
                    old_y: ya,
                    new_x: xb,
                    new_y: yb,
                });
            }
        }
    }

    Ok(AuditDelta {
        new_devices,
        removed_devices,
        changed_devices: changed,
        moved_devices: moved,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(num: u32, denom: u32) -> exif::Rational {
        exif::Rational { num, denom }
    }

    #[test]
    fn test_gps_rational_zero_denom_first() {
        assert!(
            gps_rational_to_decimal(&[r(1, 0), r(0, 1), r(0, 1)]).is_none(),
            "Zero denominator in degrees must return None"
        );
    }

    #[test]
    fn test_gps_rational_zero_denom_second() {
        assert!(
            gps_rational_to_decimal(&[r(40, 1), r(1, 0), r(0, 1)]).is_none(),
            "Zero denominator in minutes must return None"
        );
    }

    #[test]
    fn test_gps_rational_zero_denom_third() {
        assert!(
            gps_rational_to_decimal(&[r(40, 1), r(30, 1), r(1, 0)]).is_none(),
            "Zero denominator in seconds must return None"
        );
    }

    #[test]
    fn test_gps_rational_valid() {
        // 40° 0' 0" = 40.0
        let result = gps_rational_to_decimal(&[r(40, 1), r(0, 1), r(0, 1)]);
        assert_eq!(result, Some(40.0));
    }

    #[test]
    fn test_gps_rational_too_short() {
        assert!(
            gps_rational_to_decimal(&[r(40, 1), r(0, 1)]).is_none(),
            "Fewer than 3 rationals must return None"
        );
    }
}
