// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use automerge::transaction::Transactable;
use automerge::{AutoCommit, ObjType, ReadDoc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

fn crdt_docs() -> &'static Arc<Mutex<HashMap<(String, String), AutoCommit>>> {
    static CRDT_DOCS: OnceLock<Arc<Mutex<HashMap<(String, String), AutoCommit>>>> = OnceLock::new();
    CRDT_DOCS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CrdtChangePayload {
    pub session_id: String,
    pub file_path: String,
    pub changes: Vec<Vec<u8>>,
}

#[derive(Serialize, Clone)]
pub struct CrdtTextUpdated {
    pub session_id: String,
    pub file_path: String,
    pub text: String,
}

/// Return the ObjId of the Text object at "text" key, creating it if absent.
fn get_or_create_text_obj(doc: &mut AutoCommit) -> Result<automerge::ObjId, String> {
    match doc
        .get(automerge::ROOT, "text")
        .map_err(|e| e.to_string())?
    {
        Some((_, obj_id)) => Ok(obj_id),
        None => doc
            .put_object(automerge::ROOT, "text", ObjType::Text)
            .map_err(|e| format!("Failed to create Text object: {}", e)),
    }
}

#[tauri::command]
pub async fn apply_crdt_change(
    app: AppHandle,
    session_id: String,
    file_path: String,
    changes: Vec<Vec<u8>>,
) -> Result<(), String> {
    let mut docs = crdt_docs()
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let key = (session_id.clone(), file_path.clone());
    let doc = docs.entry(key).or_insert_with(AutoCommit::new);

    let mut parsed = Vec::new();
    for bytes in changes {
        let change = automerge::Change::from_bytes(bytes)
            .map_err(|e| format!("Invalid CRDT change: {}", e))?;
        parsed.push(change);
    }
    doc.apply_changes(parsed)
        .map_err(|e| format!("Failed to apply changes: {}", e))?;

    // Read resolved text and notify the editor so it can update without re-triggering our own CRDT ops
    let text = match doc
        .get(automerge::ROOT, "text")
        .map_err(|e| e.to_string())?
    {
        Some((_, text_id)) => doc.text(&text_id).unwrap_or_default(),
        None => String::new(),
    };
    let _ = app.emit(
        "p2p:crdt_text_updated",
        CrdtTextUpdated {
            session_id,
            file_path,
            text,
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn get_crdt_change(
    session_id: String,
    file_path: String,
    heads: Vec<Vec<u8>>,
) -> Result<Vec<Vec<u8>>, String> {
    let mut docs = crdt_docs()
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let key = (session_id, file_path);
    if let Some(doc) = docs.get_mut(&key) {
        let mut parsed_heads = Vec::new();
        for h in heads {
            let hash = automerge::ChangeHash::try_from(h.as_slice())
                .map_err(|e| format!("Invalid hash: {}", e))?;
            parsed_heads.push(hash);
        }
        Ok(doc
            .get_changes(&parsed_heads)
            .into_iter()
            .map(|c| c.raw_bytes().to_vec())
            .collect())
    } else {
        Ok(vec![])
    }
}

/// Replace the entire document text (used on initial file load into CRDT).
#[tauri::command]
pub async fn set_crdt_text(
    session_id: String,
    file_path: String,
    new_text: String,
) -> Result<Vec<Vec<u8>>, String> {
    let mut docs = crdt_docs()
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let key = (session_id, file_path);
    let doc = docs.entry(key).or_insert_with(AutoCommit::new);
    let text_id = get_or_create_text_obj(doc)?;
    let current_len = doc.text(&text_id).map(|t| t.chars().count()).unwrap_or(0);
    doc.splice_text(&text_id, 0, current_len as isize, &new_text)
        .map_err(|e| format!("Failed to set text: {}", e))?;
    Ok(doc
        .get_changes(&[])
        .into_iter()
        .map(|c| c.raw_bytes().to_vec())
        .collect())
}

#[tauri::command]
pub async fn get_crdt_text(session_id: String, file_path: String) -> Result<String, String> {
    let docs = crdt_docs()
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let key = (session_id, file_path);
    if let Some(doc) = docs.get(&key) {
        match doc
            .get(automerge::ROOT, "text")
            .map_err(|e| e.to_string())?
        {
            Some((_, text_id)) => Ok(doc.text(&text_id).unwrap_or_default()),
            None => Ok(String::new()),
        }
    } else {
        Ok(String::new())
    }
}

/// Apply a single character-level edit from Monaco's onDidChangeModelContent.
/// index / delete_count map directly to Monaco's rangeOffset / rangeLength.
#[tauri::command]
pub async fn splice_crdt_text(
    session_id: String,
    file_path: String,
    index: usize,
    delete_count: usize,
    insert: String,
) -> Result<Vec<Vec<u8>>, String> {
    let mut docs = crdt_docs()
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let key = (session_id, file_path);
    let doc = docs.entry(key).or_insert_with(AutoCommit::new);
    let text_id = get_or_create_text_obj(doc)?;
    let heads_before: Vec<automerge::ChangeHash> = doc.get_heads().to_vec();
    doc.splice_text(&text_id, index, delete_count as isize, &insert)
        .map_err(|e| format!("Failed to splice text: {}", e))?;
    Ok(doc
        .get_changes(&heads_before)
        .into_iter()
        .map(|c| c.raw_bytes().to_vec())
        .collect())
}

#[tauri::command]
pub async fn broadcast_crdt_changes(
    ts: tauri::State<
        '_,
        std::sync::Arc<tokio::sync::Mutex<crate::commands::p2p::transport::TransportState>>,
    >,
    session_id: String,
    file_path: String,
    changes: Vec<Vec<u8>>,
) -> Result<(), String> {
    let payload = CrdtChangePayload {
        session_id,
        file_path,
        changes,
    };
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = crate::commands::p2p::transport::P2PEnvelope {
        msg_type: "crdt".to_string(),
        payload: payload_json,
    };
    let _ = crate::commands::p2p::transport::send_control_message(&*ts, &envelope).await;
    Ok(())
}
