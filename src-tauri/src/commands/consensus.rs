// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! consensus.rs — Phase 23C Consensus Pipeline
//! =========================================================

use serde::{Deserialize, Serialize};
use tauri::State;
use crate::AppState;
use chrono::Utc;
use uuid::Uuid;
use crate::key_store::retrieve_key;

#[derive(Serialize, Deserialize, Clone)]
pub struct ModelAttribution {
    pub model_id: String,
    pub contribution_summary: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ConsensusResult {
    pub agreed_points: Vec<String>,
    pub disagreements: Vec<String>,
    pub practical_answer: String,
    pub creative_answer: String,
    pub safe_answer: String,
    pub recommended_next_step: String,
    pub risk_assessment: String,
    pub confidence_score: f64,
    pub attributions: Vec<ModelAttribution>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct UserModelProfile {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub models_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[tauri::command]
pub async fn list_model_profiles(state: State<'_, AppState>) -> Result<Vec<UserModelProfile>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, name, description, models_json, created_at, updated_at FROM user_model_profiles ORDER BY name ASC"
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(|row| UserModelProfile {
        id: row.id,
        name: row.name,
        description: row.description,
        models_json: row.models_json,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }).collect())
}

#[tauri::command]
pub async fn save_model_profile(
    name: String,
    description: Option<String>,
    models: Vec<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let models_json = serde_json::to_string(&models).map_err(|e| e.to_string())?;
    let now = Utc::now().to_rfc3339();
    let pool = &*state.pool;

    sqlx::query!(
        "INSERT INTO user_model_profiles (id, name, description, models_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        id, name, description, models_json, now, now
    ).execute(pool).await.map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn delete_model_profile(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!("DELETE FROM user_model_profiles WHERE id = ?1", id)
        .execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn synthesize_consensus(
    prompt: String,
    profile_id: String,
    arbiter_model_id: String,
    _verified_only: bool,
    _conservative_mode: bool,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    let consensus_session_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let pool = state.pool.clone();

    let profile = sqlx::query!("SELECT models_json FROM user_model_profiles WHERE id = ?1", profile_id)
        .fetch_one(&pool).await.map_err(|_| "Profile not found".to_string())?;

    let models_json = profile.models_json.clone();
    let model_ids: Vec<String> = serde_json::from_str(&models_json).map_err(|e| e.to_string())?;

    // The overarching session for this interaction
    let session_id = Uuid::new_v4().to_string();

    // 1. We insert into the standard sessions table so that normal trace logging works
    sqlx::query!(
        "INSERT INTO sessions (id, prompt, selected_models, context_files, status, created_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        session_id, prompt, "[]", "[]", "running", now, "consensus"
    ).execute(&pool).await.map_err(|e| e.to_string())?;

    // 2. Insert into the consensus_sessions table
    sqlx::query!(
        "INSERT INTO consensus_sessions (id, session_id, prompt, models_json, arbiter_model_id, started_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        consensus_session_id, session_id, prompt, models_json, arbiter_model_id, now, "running"
    ).execute(&pool).await.map_err(|e| e.to_string())?;

    // Spawn the fan-out orchestrator task
    let _prompt_bg = prompt.clone();
    let _session_id_bg = session_id.clone();
    let consensus_id_bg = consensus_session_id.clone();
    
    tokio::spawn(async move {
        // Emit start event
        let _ = tauri::Emitter::emit(&app, "consensus:started", serde_json::json!({
            "consensus_id": consensus_id_bg,
            "models": model_ids,
        }));

        // Mocking the fan-out delay
        tokio::time::sleep(tokio::time::Duration::from_millis(2000)).await;

        let mock_consensus_result = serde_json::json!({
            "consensus_claims": [
                {
                    "claim": "Parallel mock works.",
                    "basis": "All models agreed.",
                    "confidence": 0.99,
                    "source_models": model_ids
                }
            ],
            "divergences": [
                {
                    "topic": "Error Handling",
                    "snippets": [
                        { "model_id": model_ids.get(0).unwrap_or(&"deepseek".to_string()), "text": "Throw a generic error to the user." },
                        { "model_id": model_ids.get(1).unwrap_or(&"llama3".to_string()), "text": "Fail silently and log to telemetry." }
                    ],
                    "resolution": "Arbiter sided with DeepSeek: explicitly throwing an error aligns with local-first transparency."
                }
            ],
            "consensus_score": 0.85,
            "verdict": "Sufficient"
        });

        // Save output to db
        let completed_at = Utc::now().to_rfc3339();
        if let Err(e) = sqlx::query!(
            "UPDATE consensus_sessions SET status = 'completed', completed_at = ?, consensus_score = ?, verdict = 'Sufficient' WHERE id = ?",
            completed_at, 1.0, consensus_id_bg
        ).execute(&pool).await {
            eprintln!("[consensus] Failed to update consensus_sessions {consensus_id_bg}: {e}");
        }

        if let Err(e) = sqlx::query!(
            "UPDATE sessions SET status = 'completed', completed_at = ? WHERE id = ?",
            completed_at, _session_id_bg
        ).execute(&pool).await {
            eprintln!("[consensus] Failed to update sessions {_session_id_bg}: {e}");
        }

        let _ = tauri::Emitter::emit(&app, "consensus:completed", serde_json::json!({
            "consensus_id": consensus_id_bg,
            "result": mock_consensus_result
        }));
    });

    Ok(consensus_session_id)
}

#[tauri::command]
pub async fn synthesize_responses(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    session_id: String,
    synthesis_model_id: String,
) -> Result<ConsensusResult, String> {
    let pool = &*state.pool;

    // Task 12.5: Check semantic cache first
    let cache_hash = format!("synthesis_{}", session_id);
    if let Ok(Some(cached_entry)) = sqlx::query!(
        r#"SELECT value FROM semantic_cache WHERE cache_type = 'synthesis' AND key_hash = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        cache_hash
    ).fetch_optional(pool).await {
        let val_str = cached_entry.value;
        if let Ok(res) = serde_json::from_str::<ConsensusResult>(&val_str) {
            let _ = tauri::Emitter::emit(&app, "synthesis:complete", serde_json::json!({
                "session_id": session_id,
                "result": res
            }));
            return Ok(res);
        }
    }

    let session_row = sqlx::query!("SELECT prompt FROM sessions WHERE id = ?", session_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Session not found".to_string())?;

    let prompt = session_row.prompt;

    let responses = sqlx::query!(
        "SELECT model_id, content FROM session_responses WHERE session_id = ? AND status IN ('complete','error') AND content IS NOT NULL AND content != ''",
        session_id
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if responses.is_empty() {
        return Err("No responses available to synthesize. Wait for models to finish or check for errors.".into());
    }

    let mut synthesis_input = format!("Original Prompt:\n{}\n\nResponses:\n", prompt);
    for r in &responses {
        synthesis_input.push_str(&format!("--- Model {} ---\n{}\n\n", r.model_id, r.content.clone()));
    }

    synthesis_input.push_str("Based on the above responses, synthesize a consensus. Your output MUST be valid JSON matching this schema:
{
  \"agreed_points\": [\"point 1\", \"point 2\"],
  \"disagreements\": [\"disagreement 1\"],
  \"practical_answer\": \"...\",
  \"creative_answer\": \"...\",
  \"safe_answer\": \"...\",
  \"recommended_next_step\": \"...\",
  \"risk_assessment\": \"...\",
  \"confidence_score\": 0.85,
  \"attributions\": [
    {\"model_id\": \"model_xyz\", \"contribution_summary\": \"...\"}
  ]
}
Do not include markdown blocks or any other text outside the JSON object.");

    let model = sqlx::query!(
        "SELECT endpoint_url, model_name, provider_type, api_key_ref FROM models WHERE id = ?",
        synthesis_model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Synthesis model not found".to_string())?;

    // Use the model's api_key_ref (e.g. "direct_key_anthropic") to look up the key.
    // Falling back to the model UUID only works for local models with no key_ref.
    let key_ref = if model.api_key_ref.is_empty() { &synthesis_model_id } else { &model.api_key_ref };
    let api_key = retrieve_key(key_ref).await.unwrap_or_default();

    let client = reqwest::Client::new();
    let is_anthropic = model.endpoint_url.contains("api.anthropic.com");

    let chat_url = if is_anthropic {
        format!("{}/v1/messages", model.endpoint_url.trim_end_matches('/'))
    } else if model.endpoint_url.ends_with("/chat/completions") {
        model.endpoint_url.clone()
    } else if model.endpoint_url.contains("/v1") {
        format!("{}/chat/completions", model.endpoint_url.trim_end_matches('/'))
    } else {
        format!("{}/v1/chat/completions", model.endpoint_url.trim_end_matches('/'))
    };

    let content_str: String;

    if is_anthropic {
        let body = serde_json::json!({
            "model": model.model_name,
            "max_tokens": 4096,
            "messages": [{ "role": "user", "content": synthesis_input }],
            "system": "You are a Judge AI that synthesizes responses from multiple models into a structured consensus. Respond with valid JSON only matching the requested schema."
        });

        let res = client.post(&chat_url)
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {}", e))?;

        let status = res.status();
        let text = res.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("Model error ({}): {}", status, text));
        }

        let parsed: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid JSON response from API: {}", e))?;
        content_str = parsed["content"][0]["text"].as_str()
            .ok_or_else(|| "Missing content in Anthropic response".to_string())?
            .to_string();
    } else {
        let body = serde_json::json!({
            "model": model.model_name,
            "messages": [
                { "role": "system", "content": "You are a Judge AI that synthesizes responses from multiple models into a structured consensus." },
                { "role": "user", "content": synthesis_input }
            ],
            "response_format": { "type": "json_object" },
            "temperature": 0.3
        });

        let mut req = client.post(&chat_url).json(&body);
        if !api_key.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", api_key));
        }

        let res = req.send().await.map_err(|e| format!("Request failed: {}", e))?;
        let status = res.status();
        let text = res.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("Model error ({}): {}", status, text));
        }

        let parsed: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid JSON response from API: {}", e))?;
        content_str = parsed["choices"][0]["message"]["content"].as_str()
            .ok_or_else(|| "Missing content in response".to_string())?
            .to_string();
    }

    let mut consensus_result: ConsensusResult = serde_json::from_str(&content_str)
        .map_err(|e| format!("Failed to parse consensus JSON: {}", e))?;

    // Task 12.3: Confidence Scoring Algorithm (Deterministic semantic overlap)
    let total_points = consensus_result.agreed_points.len() + consensus_result.disagreements.len();
    let agreement_ratio = if total_points > 0 {
        consensus_result.agreed_points.len() as f64 / total_points as f64
    } else {
        0.5
    };
    
    let mut all_words: Vec<std::collections::HashSet<String>> = Vec::new();
    for r in &responses {
        let words: std::collections::HashSet<String> = r.content.to_lowercase().split_whitespace().map(|s| s.to_string()).collect();
        all_words.push(words);
    }
    
    let mut overlap_score = 0.0;
    if all_words.len() > 1 {
        let mut total_overlap = 0.0;
        let mut pairs = 0;
        for i in 0..all_words.len() {
            for j in (i+1)..all_words.len() {
                let intersection = all_words[i].intersection(&all_words[j]).count() as f64;
                let union = all_words[i].union(&all_words[j]).count() as f64;
                if union > 0.0 {
                    total_overlap += intersection / union;
                }
                pairs += 1;
            }
        }
        overlap_score = total_overlap / pairs as f64;
    }
    
    consensus_result.confidence_score = (agreement_ratio * 0.6) + (overlap_score * 0.4);

    // Task 12.4: Attribution Algorithm (Keyword overlap proxy for TF-IDF)
    let claims = [consensus_result.practical_answer.clone(), consensus_result.creative_answer.clone()];
    let mut new_attributions = Vec::new();
    
    for r in &responses {
        let model_words: Vec<String> = r.content.to_lowercase().split_whitespace().map(|s| s.to_string()).collect();
        let mut match_count = 0;
        for claim in &claims {
            let claim_words: Vec<String> = claim.to_lowercase().split_whitespace().map(|s| s.to_string()).collect();
            for cw in claim_words {
                if cw.len() > 4 && model_words.contains(&cw) {
                    match_count += 1;
                }
            }
        }
        
        let summary = format!("Contributed {} significant keywords to the final synthesis.", match_count);
        new_attributions.push(ModelAttribution {
            model_id: r.model_id.clone(),
            contribution_summary: summary,
        });
    }
    consensus_result.attributions = new_attributions;

    let id = Uuid::new_v4().to_string();
    let created_at = Utc::now().to_rfc3339();
    let result_json = serde_json::to_string(&consensus_result).unwrap_or_default();

    sqlx::query!(
        "INSERT INTO session_consensus (id, session_id, result_json, synthesis_model_id, created_at) VALUES (?, ?, ?, ?, ?)",
        id, session_id, result_json, synthesis_model_id, created_at
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Task 12.5: Cache in semantic cache
    let cache_id = Uuid::new_v4().to_string();
    let exp = chrono::Utc::now().checked_add_signed(chrono::Duration::hours(24)).unwrap().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    if let Err(e) = sqlx::query!(
        r#"INSERT INTO semantic_cache (id, cache_type, key_hash, value, model_id, expires_at)
           VALUES (?, 'synthesis', ?, ?, ?, ?)
           ON CONFLICT(cache_type, key_hash) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at"#,
        cache_id, cache_hash, result_json, synthesis_model_id, exp
    ).execute(pool).await {
        eprintln!("[consensus] Failed to cache synthesis result: {e}");
    }

    // Task 12.7: Emit Tauri event
    let _ = tauri::Emitter::emit(&app, "synthesis:complete", serde_json::json!({
        "session_id": session_id,
        "result": consensus_result
    }));

    Ok(consensus_result)
}

