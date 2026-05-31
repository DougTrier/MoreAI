// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/translation.rs — Phase 16 Real-Time AI Translation
//! ============================================================
//! Zero-setup offline translation via argostranslate (Python).
//!   1. Embeds translation_server.py in the binary.
//!   2. Auto-installs argostranslate + langdetect via pip (one-time).
//!   3. Launches the server on port 7868 and keeps it running.
//!   4. Language packs download on demand and cache to AppData.
//! All translation runs fully offline after pack installation.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};

const SERVER_SCRIPT: &str = include_str!("../../../translation_server.py");
const SERVER_PORT: u16 = 7868;

static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None);

fn health_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/")
}
fn translate_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/translate")
}
fn detect_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/detect")
}
fn langs_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/languages")
}
fn avail_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/available")
}
fn install_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/install_pack")
}
fn bulk_url() -> String {
    format!("http://127.0.0.1:{SERVER_PORT}/translate_bulk")
}

fn emit(app: &tauri::AppHandle, msg: impl Into<String>) {
    let _ = app.emit(
        "translation:progress",
        serde_json::json!({ "msg": msg.into() }),
    );
}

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

fn kill_server() {
    if let Ok(mut g) = SERVER_PID.lock() {
        if let Some(pid) = g.take() {
            let _ = kill_process(pid);
        }
    }
    if let Some(pid) = pid_on_port(SERVER_PORT) {
        let _ = kill_process(pid);
    }
}

async fn runs_ok(cmd: &str, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .status()
        .await
        .map_or(false, |s| s.success())
}

async fn runs_ok_path(cmd: &Path, args: &[&str]) -> bool {
    tokio::process::Command::new(cmd)
        .args(args)
        .status()
        .await
        .map_or(false, |s| s.success())
}

async fn get_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    for cmd in ["python", "python3"] {
        if runs_ok(cmd, &["--version"]).await {
            return Ok(PathBuf::from(cmd));
        }
    }
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        let embedded = data.join("python_embed").join("python.exe");
        if embedded.exists() {
            return Ok(embedded);
        }
    }
    Err("Python 3.10+ is required. Install it from https://python.org".to_string())
}

async fn pip(py: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd_args = vec!["-m", "pip"];
    cmd_args.extend_from_slice(args);
    let ok = tokio::process::Command::new(py)
        .args(&cmd_args)
        .env("PYTHONUTF8", "1")
        .status()
        .await
        .map_err(|e| format!("pip launch failed: {e}"))?
        .success();
    if ok {
        Ok(())
    } else {
        Err("pip non-zero exit".to_string())
    }
}

async fn auto_pip_install(app: &tauri::AppHandle, py: &Path) -> Result<(), String> {
    let fast_check =
        "import argostranslate.translate; import langdetect; import fastapi; import uvicorn";
    if runs_ok_path(py, &["-c", fast_check]).await {
        emit(app, "Translation packages ready ✓");
        return Ok(());
    }
    emit(
        app,
        "Installing translation packages (argostranslate, ~50 MB, one-time)…",
    );
    pip(
        py,
        &[
            "install",
            "--quiet",
            "argostranslate",
            "langdetect",
            "fastapi",
            "uvicorn",
        ],
    )
    .await
    .map_err(|e| format!("Translation package install failed: {e}"))?;
    emit(app, "Translation packages installed ✓");
    Ok(())
}

fn extract_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("translation_server.py");
    std::fs::write(&p, SERVER_SCRIPT)
        .map_err(|e| format!("Cannot write translation server: {e}"))?;
    Ok(p)
}

fn launch_server(script: &Path, py: &Path) -> Result<(), String> {
    let mut child = std::process::Command::new(py)
        .arg(script)
        .spawn()
        .map_err(|e| format!("Cannot start translation server: {e}"))?;
    let pid = child.id();
    *SERVER_PID.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(pid);
    // AUDIT-CRIT-012: Reap on exit — prevents zombie/orphan accumulation
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ── Public commands ───────────────────────────────────────────────────────────

/// Start the translation server if not already running. Called by the UI on first use.
#[tauri::command]
pub async fn ensure_translation_server(app: tauri::AppHandle) -> Result<(), String> {
    if server_alive().await {
        return Ok(());
    }
    emit(&app, "Preparing translation engine…");
    let script = extract_script(&app)?;
    let py = get_python(&app).await?;
    auto_pip_install(&app, &py).await?;
    emit(&app, "Starting translation server…");
    launch_server(&script, &py)?;
    for i in 0..60u32 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if server_alive().await {
            emit(&app, "Translation engine ready ✓");
            return Ok(());
        }
        if i == 10 {
            emit(&app, "Loading translation models…");
        }
    }
    Err("Translation server did not start in 60 seconds.".to_string())
}

#[tauri::command]
pub async fn stop_translation_server() -> Result<(), String> {
    kill_server();
    Ok(())
}

/// Translate a block of text from one language to another.
#[tauri::command]
pub async fn translate_text(
    state: tauri::State<'_, crate::AppState>,
    text: String,
    from_lang: String,
    to_lang: String,
) -> Result<TranslationResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(translate_url())
        .json(&serde_json::json!({ "text": text, "from_lang": from_lang, "to_lang": to_lang }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        #[derive(Deserialize)]
        struct SrvErr {
            detail: Option<String>,
        }
        if let Ok(e) = serde_json::from_str::<SrvErr>(&body) {
            return Err(e.detail.unwrap_or(body));
        }
        return Err(body);
    }

    #[derive(Deserialize)]
    struct Resp {
        translated: String,
        from_lang: String,
        to_lang: String,
    }
    let r: Resp = resp
        .json()
        .await
        .map_err(|e| format!("Invalid response: {e}"))?;

    // Persist to history
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let chars = text.len() as i64;
    let _ = sqlx::query(
        "INSERT INTO translation_history (id, source_text, translated, from_lang, to_lang, char_count) VALUES (?,?,?,?,?,?)"
    ).bind(&id).bind(&text).bind(&r.translated).bind(&r.from_lang).bind(&r.to_lang).bind(chars)
     .execute(pool).await;

    Ok(TranslationResult {
        original_text: text,
        translated_text: r.translated,
        source_lang: r.from_lang,
        target_lang: r.to_lang,
    })
}

/// Translate an array of segments in one call (for SRT / subtitle translation).
#[tauri::command]
pub async fn translate_bulk(segments: Vec<BulkSegment>) -> Result<Vec<BulkResult>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(bulk_url())
        .json(&serde_json::json!({ "segments": segments }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;

    if !resp.status().is_success() {
        return Err(resp.text().await.unwrap_or_default());
    }

    #[derive(Deserialize)]
    struct Outer {
        results: Vec<BulkResult>,
    }
    let outer: Outer = resp
        .json()
        .await
        .map_err(|e| format!("Invalid response: {e}"))?;
    Ok(outer.results)
}

/// Detect the language of a text snippet.
#[tauri::command]
pub async fn detect_language(text: String) -> Result<DetectResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(detect_url())
        .json(&serde_json::json!({ "text": text }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;

    if !resp.status().is_success() {
        return Err(resp.text().await.unwrap_or_default());
    }
    resp.json::<DetectResult>()
        .await
        .map_err(|e| format!("Invalid response: {e}"))
}

/// List language pairs that have installed packs (ready to use).
#[tauri::command]
pub async fn list_installed_packs() -> Result<Vec<LangPair>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(langs_url())
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;
    #[derive(Deserialize)]
    struct Outer {
        languages: Vec<LangPair>,
    }
    let outer: Outer = resp
        .json()
        .await
        .map_err(|e| format!("Invalid response: {e}"))?;
    Ok(outer.languages)
}

/// List all language packs available for download from the Argostranslate index.
#[tauri::command]
pub async fn list_available_packs() -> Result<Vec<AvailablePack>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(avail_url())
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;
    #[derive(Deserialize)]
    struct Outer {
        packages: Vec<AvailablePack>,
    }
    let outer: Outer = resp
        .json()
        .await
        .map_err(|e| format!("Invalid response: {e}"))?;
    Ok(outer.packages)
}

/// Download and install a language pack. May take 30–120 seconds depending on pack size.
#[tauri::command]
pub async fn install_language_pack(
    app: tauri::AppHandle,
    from_code: String,
    to_code: String,
) -> Result<(), String> {
    emit(
        &app,
        format!("Downloading language pack {from_code}→{to_code}…"),
    );
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(install_url())
        .json(&serde_json::json!({ "from_code": from_code, "to_code": to_code }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        #[derive(Deserialize)]
        struct SrvErr {
            detail: Option<String>,
        }
        if let Ok(e) = serde_json::from_str::<SrvErr>(&body) {
            return Err(e.detail.unwrap_or(body));
        }
        return Err(body);
    }
    emit(
        &app,
        format!("Language pack {from_code}→{to_code} installed ✓"),
    );
    Ok(())
}

/// Translate a plain-text or Markdown document file.
/// Returns { out_path, source_preview, translated_content }.
#[tauri::command]
pub async fn translate_document(
    state: tauri::State<'_, crate::AppState>,
    file_path: String,
    from_lang: String,
    to_lang: String,
) -> Result<DocumentTranslationResult, String> {
    let content =
        std::fs::read_to_string(&file_path).map_err(|e| format!("Cannot read file: {e}"))?;

    // Split into paragraphs to preserve structure; translate each
    let paragraphs: Vec<&str> = content.split("\n\n").collect();
    let segments: Vec<serde_json::Value> = paragraphs
        .iter()
        .map(|p| serde_json::json!({ "text": p, "from_lang": from_lang, "to_lang": to_lang }))
        .collect();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(bulk_url())
        .json(&serde_json::json!({ "segments": segments }))
        .send()
        .await
        .map_err(|e| format!("Cannot reach translation server: {e}"))?;
    if !resp.status().is_success() {
        return Err(resp.text().await.unwrap_or_default());
    }

    #[derive(Deserialize)]
    struct R {
        translated: Option<String>,
    }
    #[derive(Deserialize)]
    struct Outer {
        results: Vec<R>,
    }
    let outer: Outer = resp
        .json()
        .await
        .map_err(|e| format!("Invalid response: {e}"))?;

    let translated_doc: String = outer
        .results
        .iter()
        .map(|r| r.translated.as_deref().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n\n");

    // Save alongside original with language suffix
    let src = std::path::Path::new(&file_path);
    let stem = src.file_stem().unwrap_or_default().to_string_lossy();
    let ext = src.extension().unwrap_or_default().to_string_lossy();
    let parent = src.parent().unwrap_or(std::path::Path::new("."));
    let out_name = format!("{stem}_{to_lang}.{ext}");
    let out_path = parent.join(&out_name);
    std::fs::write(&out_path, &translated_doc)
        .map_err(|e| format!("Cannot write translated file: {e}"))?;

    // Persist to history
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let preview = content.chars().take(200).collect::<String>();
    let chars = content.len() as i64;
    let out_name_str = out_name.to_string();
    let _ = sqlx::query(
        "INSERT INTO translation_history (id, source_text, translated, from_lang, to_lang, char_count) VALUES (?,?,?,?,?,?)"
    ).bind(&id).bind(&preview).bind(&out_name_str).bind(&from_lang).bind(&to_lang).bind(chars)
     .execute(pool).await;

    Ok(DocumentTranslationResult {
        out_path: out_path.to_string_lossy().to_string(),
        source_preview: content,
        translated_content: translated_doc,
    })
}

/// Return recent translation history (newest first).
#[tauri::command]
pub async fn get_translation_history(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<TranslationRecord>, String> {
    use sqlx::Row;
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, source_text, translated, from_lang, to_lang, char_count, created_at FROM translation_history ORDER BY created_at DESC LIMIT 100"
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;
    let records = rows
        .iter()
        .map(|r| TranslationRecord {
            id: r.get("id"),
            source_text: r.get("source_text"),
            translated: r.get("translated"),
            from_lang: r.get("from_lang"),
            to_lang: r.get("to_lang"),
            char_count: r.get("char_count"),
            created_at: r.get("created_at"),
        })
        .collect();
    Ok(records)
}

// ── Data types ────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct DocumentTranslationResult {
    pub out_path: String,
    pub source_preview: String,
    pub translated_content: String,
}

#[derive(Serialize, Deserialize)]
pub struct TranslationResult {
    pub original_text: String,
    pub translated_text: String,
    pub source_lang: String,
    pub target_lang: String,
}

#[derive(Serialize, Deserialize)]
pub struct BulkSegment {
    pub text: String,
    pub from_lang: String,
    pub to_lang: String,
}

#[derive(Serialize, Deserialize)]
pub struct BulkResult {
    pub translated: String,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct DetectResult {
    pub lang_code: String,
    pub confidence: f64,
}

#[derive(Serialize, Deserialize)]
pub struct LangPair {
    pub from_code: String,
    pub from_name: String,
    pub to_code: String,
    pub to_name: String,
}

#[derive(Serialize, Deserialize)]
pub struct AvailablePack {
    pub from_code: String,
    pub from_name: String,
    pub to_code: String,
    pub to_name: String,
    pub size_mb: f64,
}

#[derive(Serialize, Deserialize)]
pub struct TranslationRecord {
    pub id: String,
    pub source_text: String,
    pub translated: String,
    pub from_lang: String,
    pub to_lang: String,
    pub char_count: i64,
    pub created_at: String,
}
