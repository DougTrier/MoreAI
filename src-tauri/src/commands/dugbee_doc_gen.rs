// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_doc_gen.rs — D6: Document Generation Agent
// ==================================================
// "DugBee, write me a paper on the dairy life based on the book I have in this directory."
//
// Pipeline:
//   1. LIST   — scan source_dir for readable files (.txt, .md)
//   2. READ   — read each file's content, concatenate (truncated to 16KB)
//   3. DRAFT  — send to brain with structured writing prompt (intro/body/conclusion)
//   4. WRITE  — save draft to ~/Documents/DugBee_Drafts/<slug>.md
//   5. OPEN   — open the file in Word (if installed) or the default .md viewer
//   6. REPORT — push to briefing bus so DugBee speaks the result
//
// Supported source formats: .txt, .md
// Output formats: .md (default), .txt
//
// PDF and .docx source reading is not yet supported — users should export to .txt first.
//
// NOTE: Uses sqlx::query() (non-macro) throughout — document_drafts is migration 0290.
//
// Commands exposed to the frontend:
//   doc_gen_start   — scan, draft, write, open — full pipeline
//   doc_gen_list    — recent drafts
//   doc_gen_open    — open a draft file by ID

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::path::{Path, PathBuf};
use tauri::{command, State};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocDraft {
    pub id: String,
    pub topic: String,
    pub source_dir: String,
    pub files_read: Vec<String>,
    pub format: String,
    pub output_path: Option<String>,
    pub word_count: Option<i64>,
    pub status: String,
    pub error_message: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

fn row_to_draft(row: &sqlx::sqlite::SqliteRow) -> DocDraft {
    let files_json: Option<String> = row.get("files_read");
    let files_read: Vec<String> = files_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();
    DocDraft {
        id: row.get("id"),
        topic: row.get("topic"),
        source_dir: row.get("source_dir"),
        files_read,
        format: row.get("format"),
        output_path: row.get("output_path"),
        word_count: row.get("word_count"),
        status: row.get("status"),
        error_message: row.get("error_message"),
        created_at: row.get("created_at"),
        completed_at: row.get("completed_at"),
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const MAX_SOURCE_BYTES: usize = 16_384; // 16 KB — fits comfortably in brain context

/// Scan a directory for readable source files.
/// Returns (list of filenames, combined text content).
fn scan_source_dir(dir: &Path) -> Result<(Vec<String>, String), String> {
    if !dir.exists() {
        return Err(format!("Directory does not exist: {}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("Path is not a directory: {}", dir.display()));
    }

    let readable_ext = ["txt", "md", "markdown", "rst"];
    let mut files_found: Vec<String> = Vec::new();
    let mut combined = String::new();

    let entries = std::fs::read_dir(dir).map_err(|e| format!("Failed to read directory: {e}"))?;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !readable_ext.contains(&ext.as_str()) {
            continue;
        }

        match std::fs::read_to_string(&path) {
            Ok(content) => {
                let fname = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("unknown")
                    .to_string();
                files_found.push(fname.clone());
                combined.push_str(&format!("\n\n=== {} ===\n{}", fname, content));
                if combined.len() >= MAX_SOURCE_BYTES {
                    combined.truncate(MAX_SOURCE_BYTES);
                    combined.push_str("\n[...content truncated to fit AI context...]");
                    break;
                }
            }
            Err(e) => {
                combined.push_str(&format!(
                    "\n\n=== {} (read error: {}) ===\n",
                    path.file_name().and_then(|n| n.to_str()).unwrap_or("?"),
                    e
                ));
            }
        }
    }

    if files_found.is_empty() {
        return Err(format!(
            "No readable files found in {}. Supported formats: .txt, .md",
            dir.display()
        ));
    }

    Ok((files_found, combined))
}

/// Build the writing prompt and query the brain.
async fn draft_document(topic: &str, source_content: &str) -> Result<String, String> {
    let prompt = format!(
        "You are a professional document writer. Write a well-structured document based on the \
         source material provided below.\n\
         \n\
         Topic: {topic}\n\
         \n\
         Instructions:\n\
         - Write 3–5 paragraphs: Introduction, 2–3 body paragraphs, and a Conclusion.\n\
         - Use clear, professional, readable language.\n\
         - Cite key ideas from the source material.\n\
         - Do NOT use markdown headers (no #, ##, ###). Write in plain paragraphs.\n\
         - Do NOT use bullet points. Flowing prose only.\n\
         - Target length: 400–600 words.\n\
         \n\
         Source material:\n\
         {source_content}"
    );

    let brain = crate::commands::dugbee_brain::select_brain_for_input(&prompt);
    match crate::commands::dugbee_brain::query_brain_long_form(&prompt, &brain).await {
        Ok(text) if !text.is_empty() => Ok(text),
        Ok(_) => Err(
            "Brain returned an empty response — try again or check your AI connection.".to_string(),
        ),
        Err(e) => Err(format!("AI draft failed: {e}")),
    }
}

/// Convert topic to a safe filename slug.
fn topic_to_slug(topic: &str) -> String {
    topic
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .to_string()
}

/// Get (or create) the DugBee_Drafts output directory.
fn drafts_dir() -> Result<PathBuf, String> {
    let docs = dirs::document_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Documents")))
        .ok_or_else(|| "Could not locate Documents folder".to_string())?;
    let drafts = docs.join("DugBee_Drafts");
    std::fs::create_dir_all(&drafts)
        .map_err(|e| format!("Failed to create DugBee_Drafts directory: {e}"))?;
    Ok(drafts)
}

/// Write the draft to disk and return the output path.
fn write_draft(topic: &str, content: &str, format: &str) -> Result<PathBuf, String> {
    let dir = drafts_dir()?;
    let ext = if format == "txt" { "txt" } else { "md" };
    let slug = topic_to_slug(topic);
    let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let filename = format!("{slug}_{ts}.{ext}");
    let path = dir.join(&filename);

    // Add a simple markdown header for .md files
    let final_content = if ext == "md" {
        format!(
            "# {topic}\n\n*Generated by DugBee — {}*\n\n---\n\n{content}\n",
            chrono::Utc::now().format("%Y-%m-%d")
        )
    } else {
        format!(
            "{topic}\nGenerated by DugBee — {}\n\n{content}\n",
            chrono::Utc::now().format("%Y-%m-%d")
        )
    };

    std::fs::write(&path, final_content).map_err(|e| format!("Failed to write draft: {e}"))?;

    Ok(path)
}

/// Count approximate words in a string.
fn word_count(text: &str) -> i64 {
    text.split_whitespace().count() as i64
}

/// Open the draft file using the OS default application (Word, Notepad, etc.)
fn open_file_in_os(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .spawn()
            .map_err(|e| format!("Failed to open file: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {e}"))?;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Start a document generation session.
/// Scans source_dir, reads files, drafts via AI, writes to disk, opens the file.
#[command]
pub async fn doc_gen_start(
    topic: String,
    source_dir: String,
    format: Option<String>,
    state: State<'_, AppState>,
) -> Result<DocDraft, String> {
    let pool = &*state.pool;
    let fmt = format.as_deref().unwrap_or("md").to_string();
    let id = format!("doc_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Create session record
    sqlx::query(
        "INSERT INTO document_drafts (id, topic, source_dir, files_read, format, status, created_at)
         VALUES (?, ?, ?, '[]', ?, 'generating', ?)"
    )
    .bind(&id)
    .bind(&topic)
    .bind(&source_dir)
    .bind(&fmt)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("doc_gen_start insert: {e}"))?;

    let source_path = PathBuf::from(&source_dir);

    // Scan source directory
    let (files_found, source_content) = match scan_source_dir(&source_path) {
        Ok(result) => result,
        Err(e) => {
            sqlx::query(
                "UPDATE document_drafts SET status='failed', error_message=?, completed_at=? WHERE id=?"
            )
            .bind(&e)
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .ok();

            crate::commands::dugbee_briefing_bus::bus_push(
                "doc_gen",
                "Document Generator",
                &format!("Document generation failed: {e}"),
                None,
                "high",
                false,
                vec![],
            )
            .await;

            return Err(e);
        }
    };

    let files_json = serde_json::to_string(&files_found).unwrap_or_default();
    sqlx::query("UPDATE document_drafts SET files_read=? WHERE id=?")
        .bind(&files_json)
        .bind(&id)
        .execute(pool)
        .await
        .ok();

    // Draft with AI
    let draft_text = match draft_document(&topic, &source_content).await {
        Ok(text) => text,
        Err(e) => {
            sqlx::query(
                "UPDATE document_drafts SET status='failed', error_message=?, completed_at=? WHERE id=?"
            )
            .bind(&e)
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .ok();

            crate::commands::dugbee_briefing_bus::bus_push(
                "doc_gen",
                "Document Generator",
                &format!("Draft failed: {e}"),
                None,
                "high",
                false,
                vec![],
            )
            .await;

            return Err(e);
        }
    };

    let wc = word_count(&draft_text);

    // Write to disk
    let output_path = match write_draft(&topic, &draft_text, &fmt) {
        Ok(p) => p,
        Err(e) => {
            sqlx::query(
                "UPDATE document_drafts SET status='failed', error_message=?, completed_at=? WHERE id=?"
            )
            .bind(&e)
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .ok();
            return Err(e);
        }
    };

    let output_path_str = output_path.to_string_lossy().to_string();
    let completed_now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query(
        "UPDATE document_drafts
         SET status='done', output_path=?, word_count=?, completed_at=? WHERE id=?",
    )
    .bind(&output_path_str)
    .bind(wc)
    .bind(&completed_now)
    .bind(&id)
    .execute(pool)
    .await
    .ok();

    // Open in OS default app
    let _ = open_file_in_os(&output_path); // non-fatal if this fails

    // Push to briefing bus
    let briefing = format!(
        "Document ready — '{topic}' ({wc} words). \
         Based on {} file{}. Saved to DugBee_Drafts.",
        files_found.len(),
        if files_found.len() == 1 { "" } else { "s" }
    );

    crate::commands::dugbee_briefing_bus::bus_push(
        "doc_gen",
        "Document Generator",
        &briefing,
        Some(format!("Output: {output_path_str}")),
        "normal",
        false,
        vec![],
    )
    .await;

    // Return final record
    let row = sqlx::query(
        "SELECT id, topic, source_dir, files_read, format, output_path, word_count,
                status, error_message, created_at, completed_at
         FROM document_drafts WHERE id=?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("doc_gen_start fetch: {e}"))?;

    Ok(row_to_draft(&row))
}

/// List recent document drafts.
#[command]
pub async fn doc_gen_list(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<DocDraft>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, topic, source_dir, files_read, format, output_path, word_count,
                status, error_message, created_at, completed_at
         FROM document_drafts
         ORDER BY created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("doc_gen_list: {e}"))?;
    Ok(rows.iter().map(row_to_draft).collect())
}

/// Open a draft file by its record ID using the OS default app.
#[command]
pub async fn doc_gen_open(draft_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT output_path FROM document_drafts WHERE id=?")
        .bind(&draft_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("doc_gen_open fetch: {e}"))?
        .ok_or_else(|| format!("Draft '{draft_id}' not found"))?;

    let path_str: Option<String> = row.get("output_path");
    let path_str = path_str.ok_or_else(|| "Draft has no output file yet".to_string())?;
    let path = PathBuf::from(&path_str);

    if !path.exists() {
        return Err(format!("Draft file no longer exists: {path_str}"));
    }

    open_file_in_os(&path)
}
