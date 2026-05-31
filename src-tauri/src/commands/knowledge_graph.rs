// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/knowledge_graph.rs — Knowledge Graph CRUD
//! ===================================================
//! Manages kg_nodes and kg_edges tables. Nodes are typed concepts extracted
//! from sessions; edges are directed, weighted relationships between concepts.
//! Feeds agent routing, context injection, and the intent classifier.
//! Local-first — no cloud dependency.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct KgNode {
    pub id: Option<String>,
    pub node_type: String,
    pub label: String,
    pub properties: String,
    pub source_session_id: Option<String>,
    pub confidence: f64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct KgEdge {
    pub id: Option<String>,
    pub from_node_id: String,
    pub to_node_id: String,
    pub relation_type: String,
    pub weight: f64,
    pub properties: String,
    pub source_session_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KgNeighborhood {
    pub origin_id: String,
    pub nodes: Vec<KgNode>,
    pub edges: Vec<KgEdge>,
}

#[tauri::command]
pub async fn add_kg_node(
    state: State<'_, AppState>,
    node_type: String,
    label: String,
    properties: Option<String>,
    source_session_id: Option<String>,
    confidence: Option<f64>,
) -> Result<KgNode, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let props = properties.unwrap_or_else(|| "{}".to_string());
    let conf = confidence.unwrap_or(1.0_f64).clamp(0.0, 1.0);
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query!(
        r#"INSERT INTO kg_nodes (id, node_type, label, properties, source_session_id, confidence, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
        id, node_type, label, props, source_session_id, conf, now, now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(KgNode {
        id: Some(id),
        node_type,
        label,
        properties: props,
        source_session_id,
        confidence: conf,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn add_kg_edge(
    state: State<'_, AppState>,
    from_node_id: String,
    to_node_id: String,
    relation_type: String,
    weight: Option<f64>,
    properties: Option<String>,
    source_session_id: Option<String>,
) -> Result<KgEdge, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let w = weight.unwrap_or(1.0_f64).clamp(0.0, 10.0);
    let props = properties.unwrap_or_else(|| "{}".to_string());
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query!(
        r#"INSERT INTO kg_edges (id, from_node_id, to_node_id, relation_type, weight, properties, source_session_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
        id, from_node_id, to_node_id, relation_type, w, props, source_session_id, now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(KgEdge {
        id: Some(id),
        from_node_id,
        to_node_id,
        relation_type,
        weight: w,
        properties: props,
        source_session_id,
        created_at: now,
    })
}

/// Return all nodes directly connected to `node_id` (single hop), plus the edges.
#[tauri::command]
pub async fn get_related_kg_nodes(
    state: State<'_, AppState>,
    node_id: String,
    relation_type: Option<String>,
) -> Result<KgNeighborhood, String> {
    let pool = &*state.pool;

    let edges: Vec<KgEdge> = if let Some(ref rt) = relation_type {
        sqlx::query_as!(
            KgEdge,
            r#"SELECT id, from_node_id, to_node_id, relation_type, weight,
                      properties, source_session_id, created_at
               FROM kg_edges WHERE from_node_id = ? AND relation_type = ?"#,
            node_id,
            rt
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query_as!(
            KgEdge,
            r#"SELECT id, from_node_id, to_node_id, relation_type, weight,
                      properties, source_session_id, created_at
               FROM kg_edges WHERE from_node_id = ?"#,
            node_id
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    let neighbor_ids: Vec<String> = edges.iter().map(|e| e.to_node_id.clone()).collect();
    let mut nodes: Vec<KgNode> = Vec::new();
    for nid in &neighbor_ids {
        if let Ok(Some(n)) = sqlx::query_as!(KgNode,
            "SELECT id, node_type, label, properties, source_session_id, confidence, created_at, updated_at FROM kg_nodes WHERE id = ?",
            nid)
        .fetch_optional(pool).await {
            nodes.push(n);
        }
    }

    Ok(KgNeighborhood {
        origin_id: node_id,
        nodes,
        edges,
    })
}

#[tauri::command]
pub async fn query_kg_by_type(
    state: State<'_, AppState>,
    node_type: String,
    limit: Option<i64>,
) -> Result<Vec<KgNode>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50).min(200);
    sqlx::query_as!(KgNode,
        r#"SELECT id, node_type, label, properties, source_session_id, confidence, created_at, updated_at
           FROM kg_nodes WHERE node_type = ? ORDER BY confidence DESC, created_at DESC LIMIT ?"#,
        node_type, lim)
    .fetch_all(pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_kg_nodes(
    state: State<'_, AppState>,
    limit: Option<i64>,
    node_type_filter: Option<String>,
) -> Result<Vec<KgNode>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(100).min(500);
    if let Some(ref nt) = node_type_filter {
        sqlx::query_as!(KgNode,
            r#"SELECT id, node_type, label, properties, source_session_id, confidence, created_at, updated_at
               FROM kg_nodes WHERE node_type = ? ORDER BY created_at DESC LIMIT ?"#,
            nt, lim)
        .fetch_all(pool).await.map_err(|e| e.to_string())
    } else {
        sqlx::query_as!(KgNode,
            r#"SELECT id, node_type, label, properties, source_session_id, confidence, created_at, updated_at
               FROM kg_nodes ORDER BY created_at DESC LIMIT ?"#,
            lim)
        .fetch_all(pool).await.map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn delete_kg_node(state: State<'_, AppState>, node_id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "DELETE FROM kg_edges WHERE from_node_id = ? OR to_node_id = ?",
        node_id,
        node_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query!("DELETE FROM kg_nodes WHERE id = ?", node_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_kg_stats(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;
    let node_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM kg_nodes")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    let edge_count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM kg_edges")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "node_count": node_count, "edge_count": edge_count }))
}
