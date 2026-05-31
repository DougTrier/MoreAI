use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct RoleLibraryEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub capability_tags: String, // JSON
    pub min_context_window: i64,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct RoleManifest {
    pub id: String,
    pub session_id: String,
    pub model_id: String,
    pub roles: String, // JSON array of role names/ids
    pub confidence: f64,
    pub locked_at: String,
}

#[tauri::command]
pub async fn get_role_library(state: State<'_, AppState>) -> Result<Vec<RoleLibraryEntry>, String> {
    let rows = sqlx::query_as::<_, RoleLibraryEntry>("SELECT * FROM role_library")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_role_manifest(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<RoleManifest>, String> {
    let rows =
        sqlx::query_as::<_, RoleManifest>("SELECT * FROM role_manifest WHERE session_id = ?")
            .bind(session_id)
            .fetch_all(&*state.pool)
            .await
            .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn run_role_hash(
    session_id: String,
    active_model_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<RoleManifest>, String> {
    let library = get_role_library(state.clone()).await?;
    let num_models = active_model_ids.len();
    if num_models == 0 {
        return Err("No active models".to_string());
    }

    // Clear existing manifest for this session
    sqlx::query("DELETE FROM role_manifest WHERE session_id = ?")
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut manifests = Vec::new();
    let locked_at = Utc::now().to_rfc3339();

    if num_models == 1 {
        // 1 model = all roles sequential
        let roles: Vec<String> = library.iter().map(|r| r.name.clone()).collect();
        let roles_json = serde_json::to_string(&roles).unwrap_or_default();
        manifests.push(RoleManifest {
            id: Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            model_id: active_model_ids[0].clone(),
            roles: roles_json,
            confidence: 1.0,
            locked_at: locked_at.clone(),
        });
    } else if num_models == 2 {
        // split 3+3
        let roles1: Vec<String> = library.iter().take(3).map(|r| r.name.clone()).collect();
        let roles2: Vec<String> = library
            .iter()
            .skip(3)
            .take(3)
            .map(|r| r.name.clone())
            .collect();

        manifests.push(RoleManifest {
            id: Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            model_id: active_model_ids[0].clone(),
            roles: serde_json::to_string(&roles1).unwrap_or_default(),
            confidence: 0.95,
            locked_at: locked_at.clone(),
        });
        manifests.push(RoleManifest {
            id: Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            model_id: active_model_ids[1].clone(),
            roles: serde_json::to_string(&roles2).unwrap_or_default(),
            confidence: 0.95,
            locked_at: locked_at.clone(),
        });
    } else if num_models >= 3 && num_models <= 5 {
        // merge by capability roughly (round robin)
        for (i, model) in active_model_ids.iter().enumerate() {
            let mut roles = Vec::new();
            for (j, role) in library.iter().enumerate() {
                if j % num_models == i {
                    roles.push(role.name.clone());
                }
            }
            manifests.push(RoleManifest {
                id: Uuid::new_v4().to_string(),
                session_id: session_id.clone(),
                model_id: model.clone(),
                roles: serde_json::to_string(&roles).unwrap_or_default(),
                confidence: 0.9,
                locked_at: locked_at.clone(),
            });
        }
    } else {
        // 6+ = 1:1
        for (i, model) in active_model_ids.iter().enumerate() {
            let role = if i < library.len() {
                vec![library[i].name.clone()]
            } else {
                vec![]
            };
            manifests.push(RoleManifest {
                id: Uuid::new_v4().to_string(),
                session_id: session_id.clone(),
                model_id: model.clone(),
                roles: serde_json::to_string(&role).unwrap_or_default(),
                confidence: 0.85,
                locked_at: locked_at.clone(),
            });
        }
    }

    // Save to DB
    for m in &manifests {
        sqlx::query(
            "INSERT INTO role_manifest (id, session_id, model_id, roles, confidence, locked_at) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(&m.id)
        .bind(&m.session_id)
        .bind(&m.model_id)
        .bind(&m.roles)
        .bind(m.confidence)
        .bind(&m.locked_at)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(manifests)
}

#[tauri::command]
pub async fn update_role_manifest(
    session_id: String,
    manifest_updates: Vec<RoleManifest>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("DELETE FROM role_manifest WHERE session_id = ?")
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    for m in &manifest_updates {
        sqlx::query(
            "INSERT INTO role_manifest (id, session_id, model_id, roles, confidence, locked_at) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(&m.id)
        .bind(&m.session_id)
        .bind(&m.model_id)
        .bind(&m.roles)
        .bind(m.confidence)
        .bind(&m.locked_at)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
