// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! knowledge.rs — Phase 8: Local Knowledge Index
//! ===============================================
//! SQLite FTS5-backed workspace indexing and search.
//! All indexed content stays on-device — AI-13 local-first invariant.
//!
//! Tables (migration 0034):
//!   knowledge_files — metadata per indexed file (path, hash, size, word count)
//!   knowledge_fts   — FTS5 virtual table (porter unicode61 tokenizer)
//!
//! Index pipeline:
//!   1. Walk directory, skip binary/large files
//!   2. Compute SHA-256; skip if hash unchanged (knowledge_files.file_hash)
//!   3. INSERT OR REPLACE into knowledge_files + knowledge_fts
//!
//! Search: FTS5 MATCH query with BM25 ranking, returns top-N snippets.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct KnowledgeFile {
    pub file_id: String,
    pub file_path: String,
    pub title: String,
    pub size_bytes: i64,
    pub word_count: i64,
    pub indexed_at: String,
    pub file_hash: String,
}

#[derive(Serialize, Clone)]
pub struct SearchResult {
    pub file_id: String,
    pub file_path: String,
    pub title: String,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Serialize, Clone)]
pub struct IndexStats {
    pub file_count: i64,
    pub word_count: i64,
    pub last_indexed_at: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct IngestResult {
    pub file_id: String,
    pub file_path: String,
    pub word_count: i64,
    pub skipped: bool,
    pub reason: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct IndexDirectoryResult {
    pub indexed: i64,
    pub skipped: i64,
    pub errors: Vec<String>,
    pub duration_ms: u64,
}

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

const MAX_FILE_BYTES: u64 = 1_000_000; // 1 MB — skip large files
const MAX_RESULTS: i64 = 20;

const SKIP_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "bmp", "ico", "svg", "webp", "mp3", "mp4", "wav", "ogg", "flac",
    "zip", "tar", "gz", "7z", "rar", "exe", "dll", "so", "dylib", "pdf", "xlsx",
    "pptx", // docx removed — we extract text from it
    "lock", "sum", "glb", "gltf", "obj", "fbx",
];

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn file_sha256(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).ok()?;
    let mut h = Sha256::new();
    h.update(&bytes);
    Some(hex::encode(h.finalize()))
}

fn count_words(text: &str) -> i64 {
    text.split_whitespace().count() as i64
}

fn extract_snippet(content: &str, query: &str, max_chars: usize) -> String {
    let lower_content = content.to_lowercase();
    let lower_query = query.to_lowercase();
    let first_term = lower_query.split_whitespace().next().unwrap_or("");

    let start = if first_term.is_empty() {
        0
    } else {
        lower_content
            .find(first_term)
            .unwrap_or(0)
            .saturating_sub(60)
    };

    let slice: String = content.chars().skip(start).take(max_chars).collect();
    if start > 0 {
        format!("...{}", slice.trim())
    } else {
        slice.trim().to_string()
    }
}

fn should_skip(path: &Path) -> bool {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if SKIP_EXTENSIONS.contains(&ext.to_lowercase().as_str()) {
            return true;
        }
    }
    // Skip hidden files/dirs
    path.components().any(|c| {
        c.as_os_str()
            .to_str()
            .map(|s| s.starts_with('.'))
            .unwrap_or(false)
    })
}

fn title_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("untitled")
        .to_string()
}

/// Extract plain text from a DOCX file (ZIP + XML).
fn extract_docx_text(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut xml_content = String::new();

    // Read word/document.xml
    if let Ok(mut entry) = archive.by_name("word/document.xml") {
        use std::io::Read;
        entry
            .read_to_string(&mut xml_content)
            .map_err(|e| e.to_string())?;
    } else {
        return Err("No word/document.xml found in DOCX".to_string());
    }

    // Strip XML tags — keep only text content
    let mut out = String::new();
    let mut in_tag = false;
    let mut last_was_space = false;
    for ch in xml_content.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => {
                if ch.is_whitespace() {
                    if !last_was_space {
                        out.push(' ');
                        last_was_space = true;
                    }
                } else {
                    out.push(ch);
                    last_was_space = false;
                }
            }
            _ => {}
        }
    }
    Ok(out.trim().to_string())
}

fn read_file_content(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "docx" {
        extract_docx_text(path)
    } else {
        std::fs::read_to_string(path).map_err(|e| format!("Cannot read file: {e}"))
    }
}

/// Extract plain text from a PDF using lopdf.
fn extract_pdf_text(path: &Path) -> Result<String, String> {
    let doc = lopdf::Document::load(path).map_err(|e| format!("Cannot open PDF: {e}"))?;
    let pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    if pages.is_empty() {
        return Ok(String::new());
    }
    doc.extract_text(&pages)
        .map_err(|e| format!("Cannot extract PDF text: {e}"))
}

fn strip_xml_tags(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len() / 2);
    let mut in_tag = false;
    for ch in xml.chars() {
        match ch {
            '<' => {
                in_tag = true;
            }
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn read_zip_entry_text(path: &Path, entry_name: &str) -> Option<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut entry = archive.by_name(entry_name).ok()?;
    let mut s = String::new();
    entry.read_to_string(&mut s).ok()?;
    Some(s)
}

fn zip_entry_names(path: &Path) -> Vec<String> {
    let Ok(file) = std::fs::File::open(path) else {
        return vec![];
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return vec![];
    };
    (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
        .collect()
}

/// Extract all <t>…</t> values from an Office XML shared strings table.
fn parse_shared_strings(xml: &str) -> Vec<String> {
    let mut shared = Vec::new();
    let mut pos = 0;
    while pos < xml.len() {
        if let Some(open) = xml[pos..].find("<t") {
            let abs_open = pos + open;
            if let Some(gt) = xml[abs_open..].find('>') {
                let content_start = abs_open + gt + 1;
                if let Some(close) = xml[content_start..].find("</t>") {
                    shared.push(xml[content_start..content_start + close].to_string());
                    pos = content_start + close + 4;
                    continue;
                }
            }
        }
        break;
    }
    shared
}

/// Extract cell text from an XLSX file (Office Open XML — ZIP+XML).
fn extract_xlsx_text(path: &Path) -> Result<String, String> {
    // Load shared strings (most cell text lives here)
    let shared = read_zip_entry_text(path, "xl/sharedStrings.xml")
        .map(|xml| parse_shared_strings(&xml))
        .unwrap_or_default();

    let sheet_entry_names: Vec<String> = zip_entry_names(path)
        .into_iter()
        .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
        .collect();

    let mut out = String::new();
    for entry_name in &sheet_entry_names {
        let Some(xml) = read_zip_entry_text(path, entry_name) else {
            continue;
        };

        // Shared-string references: cells with t="s" attribute
        let mut pos = 0;
        while let Some(c_start) = xml[pos..].find("<c ") {
            let abs = pos + c_start;
            let tag_end = xml[abs..].find('>').unwrap_or(0);
            let tag = &xml[abs..abs + tag_end];
            let is_shared = tag.contains("t=\"s\"");
            // Find <v>…</v> within this cell
            if let Some(vs) = xml[abs..].find("<v>") {
                let v_content_start = abs + vs + 3;
                if let Some(ve) = xml[v_content_start..].find("</v>") {
                    let val = xml[v_content_start..v_content_start + ve].trim();
                    if is_shared {
                        if let Ok(idx) = val.parse::<usize>() {
                            if let Some(s) = shared.get(idx) {
                                out.push_str(s);
                                out.push('\t');
                            }
                        }
                    }
                    pos = v_content_start + ve + 4;
                    continue;
                }
            }
            pos = abs + 1;
        }
        // Inline strings
        let mut pos2 = 0;
        while let Some(is_start) = xml[pos2..].find("<is>") {
            let abs = pos2 + is_start + 4;
            if let Some(is_end) = xml[abs..].find("</is>") {
                out.push_str(strip_xml_tags(&xml[abs..abs + is_end]).trim());
                out.push('\t');
                pos2 = abs + is_end + 5;
                continue;
            }
            break;
        }
        out.push('\n');
    }
    Ok(out.trim().to_string())
}

/// Extract slide text from a PPTX file (Office Open XML — ZIP+XML).
fn extract_pptx_text(path: &Path) -> Result<String, String> {
    let slide_entry_names: Vec<String> = zip_entry_names(path)
        .into_iter()
        .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
        .collect();

    let mut out = String::new();
    for (idx, entry_name) in slide_entry_names.iter().enumerate() {
        let Some(xml) = read_zip_entry_text(path, entry_name) else {
            continue;
        };
        out.push_str(&format!("--- Slide {} ---\n", idx + 1));
        // Extract <a:t>…</a:t> text runs
        let mut pos = 0;
        while let Some(start) = xml[pos..].find("<a:t>") {
            let abs = pos + start + 5;
            if let Some(end) = xml[abs..].find("</a:t>") {
                let text = &xml[abs..abs + end];
                if !text.trim().is_empty() {
                    out.push_str(text);
                    out.push(' ');
                }
                pos = abs + end + 6;
                continue;
            }
            break;
        }
        out.push('\n');
    }
    Ok(out.trim().to_string())
}

/// Extract plain text from a file for use as chat context.
/// Handles PDF (lopdf), DOCX/XLSX/PPTX (ZIP+XML), and plain text.
/// Called from ChatWorkspace when the user attaches a document.
#[tauri::command]
pub async fn extract_file_text_for_chat(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("File not found: {path}"));
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let raw = match ext.as_str() {
        "pdf" => extract_pdf_text(p)?,
        "docx" => extract_docx_text(p)?,
        "xlsx" | "xls" => extract_xlsx_text(p)?,
        "pptx" | "ppt" => extract_pptx_text(p)?,
        "doc" => {
            return Err("Legacy .doc format is not supported for text extraction. \
             Please save the file as .docx (Word 2007+) and re-attach."
                .to_string())
        }
        _ => std::fs::read_to_string(p).map_err(|e| format!("Cannot read file: {e}"))?,
    };
    // Cap at 500 KB of extracted text to avoid overwhelming the model context
    const MAX_CHARS: usize = 500_000;
    if raw.len() > MAX_CHARS {
        Ok(format!(
            "{}\n\n[… content truncated at 500 KB]",
            crate::text_utils::truncate_bytes(&raw, MAX_CHARS)
        ))
    } else {
        Ok(raw)
    }
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Index a single file into knowledge_files + knowledge_fts.
/// Skips the file if the hash matches the stored hash (no content change).
#[tauri::command]
pub async fn ingest_document(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<IngestResult, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let path = PathBuf::from(&file_path);

    if should_skip(&path) {
        return Ok(IngestResult {
            file_id: String::new(),
            file_path,
            word_count: 0,
            skipped: true,
            reason: Some("binary or hidden file".to_string()),
        });
    }

    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot stat file: {e}"))?;

    if meta.len() > MAX_FILE_BYTES {
        return Ok(IngestResult {
            file_id: String::new(),
            file_path,
            word_count: 0,
            skipped: true,
            reason: Some(format!("file too large ({} bytes)", meta.len())),
        });
    }

    let hash = file_sha256(&path).ok_or_else(|| "Cannot read file for hashing".to_string())?;

    // Check existing hash — skip if unchanged
    let existing: Option<String> =
        sqlx::query("SELECT file_id FROM knowledge_files WHERE file_path=? AND file_hash=?")
            .bind(&file_path)
            .bind(&hash)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
            .map(|r| r.try_get("file_id").unwrap_or_default());

    if let Some(fid) = existing {
        return Ok(IngestResult {
            file_id: fid,
            file_path,
            word_count: 0,
            skipped: true,
            reason: Some("unchanged (hash match)".to_string()),
        });
    }

    let content = read_file_content(&path)?;

    let word_count = count_words(&content);
    let title = title_from_path(&path);
    let now = chrono::Utc::now().to_rfc3339();

    // Check for existing file_id to reuse (update path)
    let file_id_row: Option<String> =
        sqlx::query("SELECT file_id FROM knowledge_files WHERE file_path=?")
            .bind(&file_path)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
            .map(|r| r.try_get("file_id").unwrap_or_default());

    let file_id = file_id_row.unwrap_or_else(|| Uuid::new_v4().to_string());

    sqlx::query(
        "INSERT INTO knowledge_files (file_id, file_path, title, file_hash, size_bytes, indexed_at, word_count)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_path) DO UPDATE SET
           title=excluded.title, file_hash=excluded.file_hash,
           size_bytes=excluded.size_bytes, indexed_at=excluded.indexed_at, word_count=excluded.word_count"
    )
    .bind(&file_id).bind(&file_path).bind(&title).bind(&hash)
    .bind(meta.len() as i64).bind(&now).bind(word_count)
    .execute(pool).await
    .map_err(|e| format!("DB error inserting file record: {e}"))?;

    // Delete stale FTS row then reinsert
    sqlx::query("DELETE FROM knowledge_fts WHERE file_id=?")
        .bind(&file_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error deleting stale FTS: {e}"))?;

    sqlx::query("INSERT INTO knowledge_fts (file_id, title, content) VALUES (?, ?, ?)")
        .bind(&file_id)
        .bind(&title)
        .bind(&content)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error inserting FTS content: {e}"))?;

    Ok(IngestResult {
        file_id,
        file_path,
        word_count,
        skipped: false,
        reason: None,
    })
}

/// Walk a directory recursively and index every eligible file.
/// Respects MAX_FILE_BYTES and SKIP_EXTENSIONS.
#[tauri::command]
pub async fn index_workspace_directory(
    state: State<'_, AppState>,
    dir_path: String,
) -> Result<IndexDirectoryResult, String> {
    let start = std::time::Instant::now();
    let root = PathBuf::from(&dir_path);

    if !root.exists() {
        return Err(format!("Directory not found: {dir_path}"));
    }

    let mut indexed: i64 = 0;
    let mut skipped: i64 = 0;
    let mut errors: Vec<String> = vec![];

    // Collect files first (avoid holding async state across recursion)
    let files = collect_files(&root);

    for path in files {
        let path_str = path.to_string_lossy().to_string();
        match ingest_document(state.clone(), path_str.clone()).await {
            Ok(r) if r.skipped => skipped += 1,
            Ok(_) => indexed += 1,
            Err(e) => errors.push(format!("{path_str}: {e}")),
        }
    }

    Ok(IndexDirectoryResult {
        indexed,
        skipped,
        errors,
        duration_ms: start.elapsed().as_millis() as u64,
    })
}

fn collect_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };

    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.is_dir() {
            // Skip common non-code dirs
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if matches!(
                name,
                "node_modules" | ".git" | "target" | "dist" | "__pycache__" | ".venv"
            ) {
                continue;
            }
            out.extend(collect_files(&path));
        } else {
            out.push(path);
        }
    }
    out
}

/// Full-text search across indexed files using FTS5 MATCH.
/// Returns top-N results ranked by BM25, with snippets.
#[tauri::command]
pub async fn query_knowledge_index(
    state: State<'_, AppState>,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<SearchResult>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    if query.trim().is_empty() {
        return Ok(vec![]);
    }

    let max = limit.unwrap_or(MAX_RESULTS).min(100);

    // FTS5: rank() is BM25 (lower = better), so ORDER BY rank ASC
    let rows = sqlx::query(
        "SELECT f.file_id, f.file_path, f.title, fts.content, rank
         FROM knowledge_fts fts
         JOIN knowledge_files f ON f.file_id = fts.file_id
         WHERE knowledge_fts MATCH ?
         ORDER BY rank
         LIMIT ?",
    )
    .bind(&query)
    .bind(max)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("FTS query error: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| {
            let content: String = r.try_get("content").unwrap_or_default();
            let snippet = extract_snippet(&content, &query, 200);
            SearchResult {
                file_id: r.try_get("file_id").unwrap_or_default(),
                file_path: r.try_get("file_path").unwrap_or_default(),
                title: r.try_get("title").unwrap_or_default(),
                snippet,
                rank: r.try_get::<f64, _>("rank").unwrap_or(0.0),
            }
        })
        .collect())
}

/// Get index stats: total files, total words, last indexed timestamp.
#[tauri::command]
pub async fn get_knowledge_stats(state: State<'_, AppState>) -> Result<IndexStats, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row = sqlx::query(
        "SELECT COUNT(*) as file_count, COALESCE(SUM(word_count), 0) as word_count,
                MAX(indexed_at) as last_indexed_at
         FROM knowledge_files",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(IndexStats {
        file_count: row.try_get::<i64, _>("file_count").unwrap_or(0),
        word_count: row.try_get::<i64, _>("word_count").unwrap_or(0),
        last_indexed_at: row
            .try_get::<Option<String>, _>("last_indexed_at")
            .unwrap_or(None),
    })
}

/// List all indexed files, optionally filtered by title prefix.
#[tauri::command]
pub async fn list_indexed_files(
    state: State<'_, AppState>,
    title_filter: Option<String>,
) -> Result<Vec<KnowledgeFile>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let rows =
        match title_filter {
            Some(ref f) => {
                let like = format!("%{}%", f);
                sqlx::query(
                "SELECT file_id, file_path, title, file_hash, size_bytes, indexed_at, word_count
                 FROM knowledge_files WHERE title LIKE ? ORDER BY indexed_at DESC LIMIT 200"
            ).bind(like).fetch_all(pool).await
            }
            None => sqlx::query(
                "SELECT file_id, file_path, title, file_hash, size_bytes, indexed_at, word_count
             FROM knowledge_files ORDER BY indexed_at DESC LIMIT 200",
            )
            .fetch_all(pool)
            .await,
        }
        .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| KnowledgeFile {
            file_id: r.try_get("file_id").unwrap_or_default(),
            file_path: r.try_get("file_path").unwrap_or_default(),
            title: r.try_get("title").unwrap_or_default(),
            file_hash: r.try_get("file_hash").unwrap_or_default(),
            size_bytes: r.try_get::<i64, _>("size_bytes").unwrap_or(0),
            word_count: r.try_get::<i64, _>("word_count").unwrap_or(0),
            indexed_at: r.try_get("indexed_at").unwrap_or_default(),
        })
        .collect())
}

/// Remove a file from the index by file_path.
#[tauri::command]
pub async fn remove_indexed_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row: Option<String> = sqlx::query("SELECT file_id FROM knowledge_files WHERE file_path=?")
        .bind(&file_path)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .map(|r| r.try_get("file_id").unwrap_or_default());

    if let Some(fid) = row {
        sqlx::query("DELETE FROM knowledge_fts WHERE file_id=?")
            .bind(&fid)
            .execute(pool)
            .await
            .map_err(|e| format!("DB error deleting FTS: {e}"))?;
        sqlx::query("DELETE FROM knowledge_files WHERE file_id=?")
            .bind(&fid)
            .execute(pool)
            .await
            .map_err(|e| format!("DB error deleting file record: {e}"))?;
    }
    Ok(())
}

// ─────────────────────────────────────────────
// LLM helper (same pattern as growth.rs)
// ─────────────────────────────────────────────

async fn llm_call(
    system: &str,
    user: &str,
    model_id: &str,
    state: &AppState,
) -> Result<String, String> {
    use crate::key_store;
    use sqlx::Row as _;

    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT endpoint_url, model_name, api_key_ref FROM models WHERE id = ?1 LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{}' not found", model_id))?;

    let endpoint: String = row.try_get("endpoint_url").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();
    let api_key = if !api_key_ref.is_empty() {
        key_store::retrieve_key(&api_key_ref)
            .await
            .unwrap_or_default()
    } else {
        String::new()
    };

    let client = reqwest::Client::new();
    if endpoint.contains("anthropic.com") {
        let body = serde_json::json!({
            "model": model_name, "max_tokens": 4096,
            "system": system,
            "messages": [{"role": "user", "content": user}]
        });
        let resp = client
            .post(format!("{}/messages", endpoint.trim_end_matches('/')))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["content"][0]["text"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected response: {json}"))
    } else {
        let body = serde_json::json!({
            "model": model_name, "max_tokens": 4096,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user}
            ]
        });
        let resp = client
            .post(format!(
                "{}/chat/completions",
                endpoint.trim_end_matches('/')
            ))
            .header("Authorization", format!("Bearer {}", api_key))
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected response: {json}"))
    }
}

// ─────────────────────────────────────────────
// 15B — RAG Chat
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct RagCitation {
    pub file_path: String,
    pub title: String,
    pub snippet: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RagAnswer {
    pub answer: String,
    pub citations: Vec<RagCitation>,
    pub chunk_count: usize,
}

#[tauri::command]
pub async fn rag_chat(
    state: State<'_, AppState>,
    question: String,
    model_id: String,
    max_chunks: Option<i64>,
) -> Result<RagAnswer, String> {
    let chunks = max_chunks.unwrap_or(5).min(10);

    // 1. Retrieve relevant chunks via FTS5
    let results = query_knowledge_index(state.clone(), question.clone(), Some(chunks)).await?;

    if results.is_empty() {
        return Ok(RagAnswer {
            answer: "No relevant documents found in your knowledge base for this question. Try indexing more files first.".to_string(),
            citations: vec![],
            chunk_count: 0,
        });
    }

    // 2. Build context from top chunks
    let context = results
        .iter()
        .enumerate()
        .map(|(i, r)| {
            format!(
                "[Source {}] {} ({})\n{}",
                i + 1,
                r.title,
                r.file_path,
                r.snippet
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n---\n\n");

    let system = "You are a helpful research assistant. Answer the question using ONLY the provided document context. \
        Cite your sources by referring to them as [Source N]. \
        If the context doesn't contain enough information to answer, say so clearly. \
        Do not hallucinate or add information not present in the sources.";

    let user = format!(
        "Document context:\n\n{}\n\n---\n\nQuestion: {}",
        context, question
    );

    let answer = llm_call(&system, &user, &model_id, &state).await?;

    let citations = results
        .iter()
        .map(|r| RagCitation {
            file_path: r.file_path.clone(),
            title: r.title.clone(),
            snippet: r.snippet.clone(),
        })
        .collect();

    Ok(RagAnswer {
        answer,
        citations,
        chunk_count: results.len(),
    })
}

// ─────────────────────────────────────────────
// 15D — AI Research Agent
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct ResearchReport {
    pub summary: String,
    pub key_findings: Vec<String>,
    pub sources_used: Vec<String>,
    pub gaps_identified: Vec<String>,
    pub markdown_report: String,
}

#[tauri::command]
pub async fn research_agent(
    state: State<'_, AppState>,
    question: String,
    model_id: String,
    kb_only: bool,
) -> Result<ResearchReport, String> {
    // Step 1: query KB
    let kb_results = query_knowledge_index(state.clone(), question.clone(), Some(8)).await?;

    let kb_context = if kb_results.is_empty() {
        "(No relevant documents found in knowledge base)".to_string()
    } else {
        kb_results
            .iter()
            .enumerate()
            .map(|(i, r)| format!("[KB Source {}] {} — {}", i + 1, r.title, r.snippet))
            .collect::<Vec<_>>()
            .join("\n\n")
    };

    let sources_used: Vec<String> = kb_results.iter().map(|r| r.title.clone()).collect();

    let system = "You are a thorough research analyst. Generate a structured research report based on the provided sources. \
        Be precise, cite sources by number, and clearly flag what is known vs. unknown. \
        Respond ONLY with the report in the exact format requested.";

    let web_note = if kb_only {
        "Note: restricted to local knowledge base only — no web sources available."
    } else {
        "Note: using local knowledge base. Web search not available in this version."
    };

    let user = format!(
        r#"Research question: {}

Knowledge base sources:
{}

{}

Write a structured research report with these sections:
## Summary
(2-3 paragraph overview)

## Key Findings
(bullet list of 3-7 specific findings, each citing [KB Source N])

## Knowledge Gaps
(what the sources don't cover — honest about limitations)

## Sources Used
(list each source with a one-line description)"#,
        question, kb_context, web_note
    );

    let report = llm_call(&system, &user, &model_id, &state).await?;

    // Parse out key findings (lines starting with - or •)
    let key_findings: Vec<String> = report
        .lines()
        .filter(|l| l.trim_start().starts_with("- ") || l.trim_start().starts_with("• "))
        .map(|l| {
            l.trim()
                .trim_start_matches("- ")
                .trim_start_matches("• ")
                .to_string()
        })
        .take(10)
        .collect();

    let gaps: Vec<String> = report
        .lines()
        .skip_while(|l| !l.contains("Knowledge Gaps"))
        .skip(1)
        .take_while(|l| !l.starts_with("##"))
        .filter(|l| l.trim_start().starts_with("- ") || l.trim_start().starts_with("• "))
        .map(|l| l.trim().trim_start_matches("- ").to_string())
        .take(5)
        .collect();

    // Extract summary (first paragraph after ## Summary)
    let summary: String = report
        .lines()
        .skip_while(|l| !l.contains("Summary"))
        .skip(1)
        .take_while(|l| !l.starts_with("##"))
        .filter(|l| !l.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    Ok(ResearchReport {
        summary,
        key_findings,
        sources_used,
        gaps_identified: gaps,
        markdown_report: report,
    })
}
