// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! engine.rs — Streaming Parallel Execution Engine
//! ==================================================
//! Manages the lifecycle of a session. Spawns independent Tokio tasks
//! for each selected model. Uses the TestAdapter for Phase 1D Step 1.

use tauri::{AppHandle, State, Emitter};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use chrono::Utc;
use std::sync::Arc;
use tokio::sync::Mutex;
use std::collections::HashMap;
use sha2::{Sha256, Digest};
use std::fs;
use std::path::PathBuf;

use crate::AppState;
use crate::adapters::{ModelAdapter, StreamDonePayload, StreamErrorPayload, AdapterEvent};
use crate::adapters::test_adapter::TestAdapter;
use crate::adapters::openai_adapter::OpenAIAdapter;
// Store cancellation tokens for active sessions
// Map<session_id, CancellationToken>
pub struct EngineState {
    pub cancel_tokens: Mutex<HashMap<String, CancellationToken>>,
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct ContextFile {
    pub name: String,
    pub path: String,
    pub size: usize,
    pub content: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct ContextFileMetadata {
    pub name: String,
    pub path: String,
    pub size: usize,
}

#[derive(serde::Deserialize)]
pub struct EvaluateBoundariesInput {
    pub model_ids: Vec<String>,
    pub context_files: Option<Vec<ContextFileMetadata>>,
}

#[derive(serde::Serialize)]
pub struct BoundaryEvaluation {
    pub is_valid: bool,
    pub errors: Vec<String>,
    pub offending_files: Vec<String>,
}

#[tauri::command]
pub async fn evaluate_boundaries(
    state: State<'_, AppState>,
    input: EvaluateBoundariesInput,
) -> Result<BoundaryEvaluation, String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() || !governance_dir.is_dir() {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec!["Governance folder missing. Execution blocked.".to_string()],
            offending_files: vec![],
        });
    }

    #[derive(serde::Deserialize, Default)]
    struct Boundaries {
        max_context_file_size_bytes: Option<usize>,
        blocked_file_patterns: Option<Vec<String>>,
        local_only_paths: Option<Vec<String>>,
        blocked_cloud_paths: Option<Vec<String>>,
    }

    let boundaries_path = governance_dir.join("boundaries.json");
    if !boundaries_path.exists() {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec!["Boundary Policy missing (boundaries.json). Execution blocked.".to_string()],
            offending_files: vec![],
        });
    }

    let boundaries_content = fs::read_to_string(&boundaries_path)
        .map_err(|e| format!("Failed to read boundaries.json: {}", e))?;

    if boundaries_content.len() > 1024 * 1024 {
        return Ok(BoundaryEvaluation {
            is_valid: false,
            errors: vec!["boundaries.json is oversized. Execution blocked.".to_string()],
            offending_files: vec![],
        });
    }

    let boundaries: Boundaries = match serde_json::from_str(&boundaries_content) {
        Ok(b) => b,
        Err(e) => {
            return Ok(BoundaryEvaluation {
                is_valid: false,
                errors: vec![format!("Malformed boundaries.json: {}. Execution blocked.", e)],
                offending_files: vec![],
            });
        }
    };

    let mut any_cloud = false;
    for mid in &input.model_ids {
        let row = sqlx::query!("SELECT source_class FROM models WHERE id = ?", mid)
            .fetch_optional(&*state.pool)
            .await
            .map_err(|e| format!("DB error: {}", e))?;
        if let Some(r) = row {
            if r.source_class != "local_llm" && r.source_class != "local_api" {
                any_cloud = true;
                break;
            }
        }
    }

    let mut errors = Vec::new();
    let mut offending_files = Vec::new();

    if let Some(files) = &input.context_files {
        for file in files {
            let mut file_has_error = false;
            
            // Rule 2: Max Context Size
            if let Some(limit) = boundaries.max_context_file_size_bytes {
                if file.size > limit {
                    errors.push(format!("File '{}' exceeds maximum allowed context size of {} bytes.", file.name, limit));
                    file_has_error = true;
                }
            }

            let path_lower = file.path.to_lowercase();
            let name_lower = file.name.to_lowercase();

            // Rule 1: Blocked file patterns
            if let Some(patterns) = &boundaries.blocked_file_patterns {
                for pat in patterns {
                    let pat_lower = pat.to_lowercase();
                    let is_match = if pat_lower.starts_with("*.") {
                        name_lower.ends_with(&pat_lower[1..])
                    } else if pat_lower.ends_with("*") {
                        name_lower.starts_with(&pat_lower[..pat_lower.len()-1])
                    } else {
                        name_lower == pat_lower
                    };
                    if is_match {
                        errors.push(format!("File '{}' matches globally blocked pattern '{}'.", file.name, pat));
                        file_has_error = true;
                    }
                }
            }

            // Rule 3: Cloud Blocked
            if any_cloud {
                if let Some(local_only) = &boundaries.local_only_paths {
                    for lp in local_only {
                        if path_lower.contains(&lp.to_lowercase()) {
                            errors.push(format!("Context file '{}' contains local-only path '{}', but cloud models are selected.", file.name, lp));
                            file_has_error = true;
                        }
                    }
                }
                if let Some(cloud_blocked) = &boundaries.blocked_cloud_paths {
                    for cp in cloud_blocked {
                        if path_lower.contains(&cp.to_lowercase()) {
                            errors.push(format!("Context file '{}' contains cloud-blocked path '{}', but cloud models are selected.", file.name, cp));
                            file_has_error = true;
                        }
                    }
                }
            }

            if file_has_error {
                offending_files.push(file.name.clone());
            }
        }
    }

    Ok(BoundaryEvaluation {
        is_valid: errors.is_empty(),
        errors,
        offending_files,
    })
}

#[derive(serde::Deserialize)]
pub struct ExecutePromptInput {
    pub prompt: String,
    pub model_ids: Vec<String>,
    pub context_files: Option<Vec<ContextFile>>,
    pub session_id: String,
    pub compliance_block: String,
}

#[tauri::command]
pub async fn execute_prompt(
    app: AppHandle,
    state: State<'_, AppState>,
    engine_state: State<'_, EngineState>,
    antigravity_state: State<'_, crate::antigravity_gate::AntigravityState>,
    input: ExecutePromptInput,
) -> Result<String, String> {
    if input.model_ids.is_empty() {
        return Err("No models selected".to_string());
    }

    // ANTIGRAVITY GATE (Phase X-D)
    let mut workspace_path = dirs::home_dir().map(|h| h.join(".more_ai")).unwrap_or_default();
    if !workspace_path.join("ANTIGRAVITY.md").exists() {
        if let Ok(cwd) = std::env::current_dir() {
            if cwd.join("../ANTIGRAVITY.md").exists() {
                workspace_path = cwd.join("..");
            } else if cwd.join("ANTIGRAVITY.md").exists() {
                workspace_path = cwd;
            }
        }
    }
    
    let content = crate::antigravity_gate::read_antigravity_file(&workspace_path)
        .map_err(|e| format!("ANTIGRAVITY compliance validation failed: {}", e))?;
    let current_hash = crate::antigravity_gate::compute_antigravity_hash(&content);
    
    let challenge = {
        let challenges = antigravity_state.challenges.lock().await;
        challenges.get(&input.session_id).cloned().ok_or("ANTIGRAVITY compliance validation failed: No active challenge found for session")?
    };
    
    #[derive(Clone, serde::Serialize)]
    struct TracePayload {
        timestamp: String,
        message: String,
    }
    
    let emit_trace = |app: &AppHandle, msg: &str| {
        let _ = tauri::Emitter::emit(app, "stream:trace", TracePayload {
            timestamp: Utc::now().to_rfc3339(),
            message: msg.to_string(),
        });
    };
    
    if let Err(e) = crate::antigravity_gate::validate_compliance_response(&challenge, &input.compliance_block, &current_hash, 60) {
        let err_msg = format!("ANTIGRAVITY compliance validation failed: {}", e);
        emit_trace(&app, &format!("antigravity:validation_failed:{}", e));
        return Err(err_msg);
    }
    
    // Consume on success
    {
        let mut challenges = antigravity_state.challenges.lock().await;
        challenges.remove(&input.session_id);
    }
    emit_trace(&app, "antigravity:validation_passed");

    // Phase 0: Governance Folder Injection (Phase 3A)
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    if !governance_dir.exists() || !governance_dir.is_dir() {
        let err_msg = "Governance folder missing or invalid. Execution blocked. Please create ~/.more_ai/governance";
        emit_trace(&app, err_msg);
        return Err(err_msg.to_string());
    }

    let meta_files = input.context_files.as_ref().map(|files| {
        files.iter().map(|f| ContextFileMetadata {
            name: f.name.clone(),
            path: f.path.clone(),
            size: f.size,
        }).collect()
    });

    let eval_input = EvaluateBoundariesInput {
        model_ids: input.model_ids.clone(),
        context_files: meta_files,
    };

    let boundary_eval = evaluate_boundaries(state.clone(), eval_input).await.unwrap_or_else(|e| {
        BoundaryEvaluation {
            is_valid: false,
            errors: vec![format!("Boundary evaluation failed: {}", e)],
            offending_files: vec![],
        }
    });

    let mut boundary_decision = serde_json::json!({
        "status": if boundary_eval.is_valid { "allowed" } else { "blocked" },
        "reasons": boundary_eval.errors
    }).to_string();

    let mut governance_files_meta = Vec::new();
    let mut governance_content = String::new();
    let mut hasher = Sha256::new();
    let mut total_size = 0;

    let mut entries: Vec<PathBuf> = fs::read_dir(&governance_dir)
        .map_err(|e| format!("Failed to read governance folder: {}", e))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
        .collect();

    // Sort deterministically
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    for path in entries {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        let content = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read governance file {}: {}", name, e))?;
        
        total_size += content.len();
        if total_size > 204800 { // 200KB limit
            let err_msg = format!("Governance content exceeds 200KB limit (file: {}). Execution blocked.", name);
            emit_trace(&app, &err_msg);
            return Err(err_msg);
        }

        governance_content.push_str(&format!("--- Governance: {} ---\n{}\n\n", name, content));
        
        hasher.update(name.as_bytes());
        hasher.update(content.as_bytes());
        
        governance_files_meta.push(name);
    }

    let governance_hash = hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect::<String>();
    let governance_files_json = serde_json::to_string(&governance_files_meta)
        .map_err(|e| format!("Failed to serialize governance files: {}", e))?;

    emit_trace(&app, &format!("Governance loaded: {} files, Hash: {}", governance_files_meta.len(), &governance_hash[..8]));

    let system_prompt_opt = if governance_content.is_empty() {
        None
    } else {
        Some(governance_content)
    };

    // Phase 4E: Model Trust Profile validation
    let trust_config = match crate::commands::governance::get_model_trust_state() {
        Ok(c) => c,
        Err(e) => {
            let err_msg = format!("Governance blocked: {}", e);
            emit_trace(&app, &err_msg);
            return Err(err_msg);
        }
    };

    let mut trust_decisions = std::collections::HashMap::new();
    let selected_models_str = input.model_ids.iter().map(|id| format!("'{}'", id)).collect::<Vec<_>>().join(",");
    let q = format!("SELECT id, source_class FROM models WHERE id IN ({})", selected_models_str);
    if let Ok(rows) = sqlx::query(&q).fetch_all(&*state.pool).await {
        for row in rows {
            use sqlx::Row;
            let id: String = row.try_get("id").unwrap_or_default();
            let sc: String = row.try_get("source_class").unwrap_or_default();
            
            let policy = trust_config.model_overrides.get(&id)
                .or_else(|| trust_config.source_class_policies.get(&sc))
                .unwrap_or(&trust_config.default_policy);
                
            trust_decisions.insert(id.clone(), serde_json::to_string(policy).unwrap_or_default());
            
            emit_trace(&app, &format!("🛡️ Trust Profile ({}): risk={:?}, actions={:?}", id, policy.risk_level, policy.allowed_actions));
            
            let has_suggest = policy.allowed_actions.contains(&crate::commands::governance::AllowedAction::Suggest);
            let has_draft = policy.allowed_actions.contains(&crate::commands::governance::AllowedAction::Draft);
            if !has_suggest && !has_draft {
                let msg = format!("Trust policy violation: model '{}' is not authorized to execute prompts (requires Suggest or Draft action).", id);
                emit_trace(&app, &msg);
                return Err(msg);
            }
        }
    }

    let session_id = input.session_id.clone();
    let now = Utc::now().to_rfc3339();

    // 1. Create Session Row
    let selected_models_json = serde_json::to_string(&input.model_ids)
        .map_err(|e| format!("Failed to serialize models: {e}"))?;

    let context_files_json = match &input.context_files {
        Some(files) => {
            let metadata: Vec<ContextFileMetadata> = files.iter().map(|f| ContextFileMetadata {
                name: f.name.clone(),
                path: f.path.clone(),
                size: f.size,
            }).collect();
            serde_json::to_string(&metadata).unwrap_or_else(|_| "[]".to_string())
        },
        None => "[]".to_string(),
    };

    let initial_status = if boundary_eval.is_valid { "running" } else { "blocked" };

    sqlx::query(
        "INSERT INTO sessions (id, prompt, selected_models, context_files, status, created_at, governance_hash, governance_files, boundary_decision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&session_id)
    .bind(&input.prompt)
    .bind(&selected_models_json)
    .bind(&context_files_json)
    .bind(initial_status)
    .bind(&now)
    .bind(&governance_hash)
    .bind(&governance_files_json)
    .bind(&boundary_decision)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to create session: {e}"))?;

    // 2. Fetch model details
    let mut models_to_run = Vec::new();
    for m_id in &input.model_ids {
        let model = sqlx::query!(
            "SELECT id, display_name, provider_type, endpoint_url, model_name, source_class, cert_fingerprint, health_status, cost_tier, shareable 
             FROM models WHERE id = ?",
            m_id
        )
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| format!("Database error: {e}"))?;

        if let Some(m) = model {
            // Phase 8C Enforcements for P2P/Bridge models
            if m.source_class.contains("bridge") || m.source_class == "p2p_friend_share" {
                if m.health_status.as_deref() != Some("online") {
                    let err = format!("Execution blocked: Bridge node '{}' is not online.", m.display_name);
                    emit_trace(&app, &err);
                    return Err(err);
                }
                if m.shareable == 0 {
                    let err = format!("Execution blocked: Bridge node '{}' is not marked as shareable.", m.display_name);
                    emit_trace(&app, &err);
                    return Err(err);
                }
