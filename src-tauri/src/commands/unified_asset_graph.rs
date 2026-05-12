// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug)]
pub struct EntityRecord {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub description: Option<String>,
    pub entity_type: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct LinkedAsset {
    pub id: String,
    pub asset_type: String, // 'game_asset', 'saved_agent', 'avatar_job', etc.
    pub name: String,
    pub created_at: String,
}

#[tauri::command]
pub async fn create_entity(
    name: String,
    description: Option<String>,
    entity_type: String,
    project_id: String,
    state: State<'_, AppState>,
) -> Result<EntityRecord, String> {
    let pool = state.pool.clone();
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO entities (id, project_id, name, description, entity_type, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"
    )
    .bind(&id)
    .bind(&project_id)
    .bind(&name)
    .bind(&description)
    .bind(&entity_type)
    .bind(&now)
    .bind(&now)
    .execute(&pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(EntityRecord {
        id,
        project_id,
        name,
        description,
        entity_type,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn list_entities(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<EntityRecord>, String> {
    let pool = state.pool.clone();

    let rows = sqlx::query("SELECT id, project_id, name, description, entity_type, created_at, updated_at FROM entities WHERE project_id = ?1 ORDER BY created_at DESC")
        .bind(&project_id)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut entities = Vec::new();
    for row in rows {
        let description: Option<String> = row.try_get("description").unwrap_or(None);
        entities.push(EntityRecord {
            id: row.get("id"),
            project_id: row.get("project_id"),
            name: row.get("name"),
            description,
            entity_type: row.get("entity_type"),
            created_at: row.get("created_at"),
            updated_at: row.get("updated_at"),
        });
    }

    Ok(entities)
}

#[tauri::command]
pub async fn link_asset_to_entity(
    entity_id: String,
    asset_id: String,
    asset_table: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = state.pool.clone();
    
    // Prevent SQL injection by validating table name
    let valid_tables = ["game_assets", "saved_agents", "avatar_jobs"];
    if !valid_tables.contains(&asset_table.as_str()) {
        return Err("Invalid asset table".to_string());
    }

    let q = format!("UPDATE {} SET entity_id = ?1 WHERE id = ?2", asset_table);
    
    sqlx::query(&q)
        .bind(&entity_id)
        .bind(&asset_id)
        .execute(&pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn get_entity_assets(
    entity_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<LinkedAsset>, String> {
    let pool = state.pool.clone();
    let mut assets = Vec::new();

    // Game Assets
    let ga_rows = sqlx::query("SELECT id, name, created_at FROM game_assets WHERE entity_id = ?1")
        .bind(&entity_id)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
    for row in ga_rows {
        assets.push(LinkedAsset {
            id: row.get("id"),
            asset_type: "game_asset".to_string(),
            name: row.get("name"),
            created_at: row.get("created_at"),
        });
    }

    // Saved Agents
    let sa_rows = sqlx::query("SELECT id, name, created_at FROM saved_agents WHERE entity_id = ?1")
        .bind(&entity_id)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
    for row in sa_rows {
        assets.push(LinkedAsset {
            id: row.get("id"),
            asset_type: "saved_agent".to_string(),
            name: row.get("name"),
            created_at: row.get("created_at"),
        });
    }

    // Avatar Jobs
    let aj_rows = sqlx::query("SELECT id, file_name as name, created_at FROM avatar_jobs WHERE entity_id = ?1")
        .bind(&entity_id)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
    for row in aj_rows {
        assets.push(LinkedAsset {
            id: row.get("id"),
            asset_type: "avatar_job".to_string(),
            name: row.get("name"),
            created_at: row.get("created_at"),
        });
    }

    assets.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(assets)
}
