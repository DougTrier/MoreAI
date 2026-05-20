// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, State, Manager};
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
    let payload = CreateDocPayload { doc_id, session_id, title };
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
        changes: changes.clone() 
    };
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = crate::commands::p2p::transport::P2PEnvelope {
        msg_type: "doc_crdt".to_string(),
        payload: payload_json,
    };
    let _ = crate::commands::p2p::transport::send_control_message(&*ts, &envelope).await;
    
    // We can also apply it to the local CRDT engine
    crate::commands::p2p::crdt::apply_crdt_change(app, session_id.clone(), format!("doc_{}", doc_id), changes).await?;
    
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
    let rows = sqlx::query_as::<_, P2PDocument>("SELECT * FROM p2p_documents WHERE doc_id = ? ORDER BY version DESC LIMIT 1")
        .bind(&doc_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
        
    let doc = rows.ok_or_else(|| "Document not found".to_string())?;
    
    let html = format!("<html><head><title>{}</title></head><body><h1>{}</h1><pre>{}</pre></body></html>", doc.title, doc.title, doc.content);
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join(format!("{}.html", doc_id));
    std::fs::write(&path, html).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn export_shared_document_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<String, String> {
    // Simulated PDF export for Phase 4
    let path = export_shared_document_html(app, state, doc_id).await?;
    let pdf_path = path.replace(".html", ".pdf");
    std::fs::copy(&path, &pdf_path).map_err(|e| e.to_string())?;
    Ok(pdf_path)
}
