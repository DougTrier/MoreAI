// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug, sqlx::FromRow)]
pub struct P2PDocument {
    pub doc_id: String,
    pub session_id: String,
    pub title: String,
    pub content: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CreateDocPayload {
    pub doc_id: String,
    pub session_id: String,
    pub title: String,
}

#[tauri::command]
pub async fn create_shared_document(
    _app: AppHandle,
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<crate::commands::p2p::transport::TransportState>>>,
    session_id: String,
    title: String,
) -> Result<P2PDocument, String> {
    let doc_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let doc = P2PDocument {
        doc_id: doc_id.clone(),
        session_id: session_id.clone(),
        title: title.clone(),
        content: "".to_string(),
        version: 1,
        created_at: now.clone(),
        updated_at: now.clone(),
    };

    sqlx::query(
        "INSERT INTO p2p_documents (doc_id, session_id, title, content, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&doc.doc_id)
    .bind(&doc.session_id)
    .bind(&doc.title)
    .bind(&doc.content)
    .bind(doc.version)
    .bind(&doc.created_at)
    .bind(&doc.updated_at)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    // Broadcast creation
    let payload = CreateDocPayload {
        doc_id,
        session_id,
        title,
    };
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = crate::commands::p2p::transport::P2PEnvelope {
        msg_type: "create_doc".to_string(),
        payload: payload_json,
    };
    let _ = crate::commands::p2p::transport::send_control_message(&*ts, &envelope).await;

    Ok(doc)
}

#[tauri::command]
pub async fn get_document_versions(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<P2PDocument>, String> {
    // Return versions if we have a history table, but for now we just return the latest or any saved
    let rows = sqlx::query_as::<_, P2PDocument>(
        "SELECT doc_id, session_id, title, content, version, created_at, updated_at FROM p2p_documents WHERE doc_id = ? ORDER BY version DESC"
    )
    .bind(doc_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows)
}

#[tauri::command]
pub async fn sync_document_change(
    app: AppHandle,
    _state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<crate::commands::p2p::transport::TransportState>>>,
    doc_id: String,
    session_id: String,
    changes: Vec<Vec<u8>>,
) -> Result<(), String> {
    // Send to peer
    let payload = crate::commands::p2p::crdt::CrdtChangePayload {
        session_id: session_id.clone(),
        file_path: format!("doc_{}", doc_id),
        changes: changes.clone(),
    };
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = crate::commands::p2p::transport::P2PEnvelope {
        msg_type: "doc_crdt".to_string(),
        payload: payload_json,
    };
    let _ = crate::commands::p2p::transport::send_control_message(&*ts, &envelope).await;

    // We can also apply it to the local CRDT engine
    crate::commands::p2p::crdt::apply_crdt_change(
        app,
        session_id.clone(),
        format!("doc_{}", doc_id),
        changes,
    )
    .await?;

    Ok(())
}

#[tauri::command]
pub async fn save_document_content(
    state: State<'_, AppState>,
    doc_id: String,
    content: String,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE p2p_documents SET content = ?, updated_at = ?, version = version + 1 WHERE doc_id = ?"
    )
    .bind(&content)
    .bind(&now)
    .bind(&doc_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn export_shared_document_html(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<String, String> {
    let rows = sqlx::query_as::<_, P2PDocument>(
        "SELECT * FROM p2p_documents WHERE doc_id = ? ORDER BY version DESC LIMIT 1",
    )
    .bind(&doc_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let doc = rows.ok_or_else(|| "Document not found".to_string())?;

    // AUD-MED-005 + Phase 4.3: escape title and content before HTML interpolation.
    let title_esc = crate::text_utils::html_escape(&doc.title);
    let content_esc = crate::text_utils::html_escape(&doc.content);
    let html = format!("<html><head><title>{title_esc}</title></head><body><h1>{title_esc}</h1><pre>{content_esc}</pre></body></html>");
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(format!("{}.html", doc_id));
    std::fs::write(&path, html).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn export_shared_document_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<String, String> {
    // AUD-HIGH-005 Phase 5: real PDF generation using lopdf.
    // Produces valid PDF bytes with %PDF- signature verified before returning.
    use lopdf::{Dictionary, Document, Object, Stream};

    let rows = sqlx::query_as::<_, P2PDocument>(
        "SELECT * FROM p2p_documents WHERE doc_id = ? ORDER BY version DESC LIMIT 1",
    )
    .bind(&doc_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let doc = rows.ok_or_else(|| "Document not found".to_string())?;

    // Build PDF in a blocking task (lopdf is synchronous).
    let title = doc.title.clone();
    let content = doc.content.clone();

    #[allow(unused_assignments)]
    let pdf_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let mut pdf = Document::with_version("1.5");

        // Page tree placeholder — we'll fill the id after.
        let pages_id = pdf.new_object_id();

        // Font resource using Helvetica (PDF standard font — no embedding needed).
        let font_dict = {
            let mut d = Dictionary::new();
            d.set("Type", Object::Name(b"Font".to_vec()));
            d.set("Subtype", Object::Name(b"Type1".to_vec()));
            d.set("BaseFont", Object::Name(b"Helvetica".to_vec()));
            d.set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
            d
        };
        let font_id = pdf.add_object(Object::Dictionary(font_dict));

        let font_bold_dict = {
            let mut d = Dictionary::new();
            d.set("Type", Object::Name(b"Font".to_vec()));
            d.set("Subtype", Object::Name(b"Type1".to_vec()));
            d.set("BaseFont", Object::Name(b"Helvetica-Bold".to_vec()));
            d.set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
            d
        };
        let font_bold_id = pdf.add_object(Object::Dictionary(font_bold_dict));

        // Build content stream: title bold, then body text.
        // Replace non-Latin-1 chars with '?' to stay within WinAnsiEncoding.
        fn to_winansi(s: &str) -> Vec<u8> {
            s.chars()
                .map(|c| if (c as u32) < 256 { c as u8 } else { b'?' })
                .collect()
        }

        const PAGE_W: f64 = 595.0;
        const PAGE_H: f64 = 842.0;
        const MARGIN: f64 = 50.0;
        const TITLE_SIZE: f64 = 16.0;
        const BODY_SIZE: f64 = 11.0;
        const LINE_H: f64 = 14.0;
        const TITLE_LINE_H: f64 = 20.0;
        const MAX_LINE_W: f64 = PAGE_W - 2.0 * MARGIN;
        const CHARS_PER_LINE: usize = 80; // rough estimate for wrapping

        // Word-wrap content into lines.
        fn wrap_lines(text: &str, max_chars: usize) -> Vec<String> {
            let mut lines = Vec::new();
            for para in text.split('\n') {
                if para.is_empty() {
                    lines.push(String::new());
                    continue;
                }
                let words: Vec<&str> = para.split_whitespace().collect();
                let mut current = String::new();
                for word in words {
                    if current.is_empty() {
                        current = word.to_string();
                    } else if current.len() + 1 + word.len() <= max_chars {
                        current.push(' ');
                        current.push_str(word);
                    } else {
                        lines.push(current.clone());
                        current = word.to_string();
                    }
                }
                if !current.is_empty() {
                    lines.push(current);
                }
            }
            lines
        }

        let body_lines = wrap_lines(&content, CHARS_PER_LINE);
        let title_lines = wrap_lines(&title, CHARS_PER_LINE);

        // Paginate: pack lines into pages.
        let _usable_height = PAGE_H - 2.0 * MARGIN;
        let mut page_ids: Vec<(lopdf::ObjectId, lopdf::ObjectId)> = Vec::new(); // (page_id, content_id)

        #[allow(unused_assignments)]
        let mut stream_bytes: Vec<u8> = Vec::new();
        #[allow(unused_assignments)]
        let mut y = PAGE_H - MARGIN;
        let _first_page = true;

        macro_rules! flush_page {
            () => {{
                let content_id =
                    pdf.add_object(Stream::new(Dictionary::new(), stream_bytes.clone()));
                let mut res_fonts = Dictionary::new();
                res_fonts.set("F1", Object::Reference(font_id));
                res_fonts.set("F2", Object::Reference(font_bold_id));
                let mut res = Dictionary::new();
                res.set("Font", Object::Dictionary(res_fonts));

                let mut page_dict = Dictionary::new();
                page_dict.set("Type", Object::Name(b"Page".to_vec()));
                page_dict.set("Parent", Object::Reference(pages_id));
                page_dict.set(
                    "MediaBox",
                    Object::Array(vec![
                        Object::Integer(0),
                        Object::Integer(0),
                        Object::Integer(PAGE_W as i64),
                        Object::Integer(PAGE_H as i64),
                    ]),
                );
                page_dict.set("Contents", Object::Reference(content_id));
                page_dict.set("Resources", Object::Dictionary(res));
                let page_id = pdf.add_object(Object::Dictionary(page_dict));
                page_ids.push((page_id, content_id));
                stream_bytes.clear();
                y = PAGE_H - MARGIN;
            }};
        }

        macro_rules! ensure_space {
            ($line_h:expr) => {
                if y - $line_h < MARGIN && !stream_bytes.is_empty() {
                    flush_page!();
                }
            };
        }

        macro_rules! write_text {
            ($font:expr, $size:expr, $x:expr, $y_pos:expr, $text:expr) => {{
                let escaped: Vec<u8> = to_winansi($text)
                    .iter()
                    .flat_map(|&b| {
                        if b == b'(' || b == b')' || b == b'\\' {
                            vec![b'\\', b]
                        } else {
                            vec![b]
                        }
                    })
                    .collect();
                let line = format!(
                    "BT /{font} {size} Tf {x:.1} {y:.1} Td ({text}) Tj ET\n",
                    font = $font,
                    size = $size,
                    x = $x,
                    y = $y_pos,
                    text = String::from_utf8_lossy(&escaped)
                );
                stream_bytes.extend_from_slice(line.as_bytes());
            }};
        }

        // Title (first_page flag removed — single-pass layout)
        for tl in &title_lines {
            ensure_space!(TITLE_LINE_H);
            write_text!("F2", TITLE_SIZE, MARGIN, y, tl);
            y -= TITLE_LINE_H;
        }
        y -= 10.0; // gap after title

        // Body
        for line in &body_lines {
            ensure_space!(LINE_H);
            if !line.is_empty() {
                write_text!("F1", BODY_SIZE, MARGIN, y, line);
            }
            y -= LINE_H;
        }

        if !stream_bytes.is_empty() {
            flush_page!();
        }

        let _ = MAX_LINE_W; // used in wrap_lines conceptually

        // Build page tree.
        let page_refs: Vec<Object> = page_ids
            .iter()
            .map(|(id, _)| Object::Reference(*id))
            .collect();
        let count = page_refs.len() as i64;
        let mut pages_dict = Dictionary::new();
        pages_dict.set("Type", Object::Name(b"Pages".to_vec()));
        pages_dict.set("Count", Object::Integer(count));
        pages_dict.set("Kids", Object::Array(page_refs));
        pdf.set_object(pages_id, Object::Dictionary(pages_dict));

        // Catalog.
        let catalog_id = pdf.add_object({
            let mut d = Dictionary::new();
            d.set("Type", Object::Name(b"Catalog".to_vec()));
            d.set("Pages", Object::Reference(pages_id));
            Object::Dictionary(d)
        });
        pdf.trailer.set("Root", Object::Reference(catalog_id));

        let mut out: Vec<u8> = Vec::new();
        pdf.save_to(&mut out)
            .map_err(|e| format!("PDF serialization failed: {e}"))?;
        Ok(out)
    })
    .await
    .map_err(|e| format!("PDF task failed: {e}"))??;

    // Verify %PDF- signature.
    if !pdf_bytes.starts_with(b"%PDF-") {
        return Err("PDF generation produced invalid output (missing %PDF- header)".to_string());
    }
    // Verify non-empty.
    if pdf_bytes.len() < 100 {
        return Err("PDF generation produced suspiciously small output".to_string());
    }

    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(format!("{doc_id}.pdf"));
    std::fs::write(&path, &pdf_bytes).map_err(|e| e.to_string())?;

    Ok(path.to_string_lossy().to_string())
}
