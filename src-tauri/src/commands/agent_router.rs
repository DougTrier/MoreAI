// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    CodeGeneration,
    CodeExplanation,
    Debug,
    Refactor,
    GeneralChat,
    Summarization,
    Extraction,
    CreativeWriting,
    Translation,
    MathReasoning,
    Planning,
}

impl Capability {
    pub fn as_str(&self) -> &'static str {
        match self {
            Capability::CodeGeneration => "code_generation",
            Capability::CodeExplanation => "code_explanation",
            Capability::Debug => "debug",
            Capability::Refactor => "refactor",
            Capability::GeneralChat => "general_chat",
            Capability::Summarization => "summarization",
            Capability::Extraction => "extraction",
            Capability::CreativeWriting => "creative_writing",
            Capability::Translation => "translation",
            Capability::MathReasoning => "math_reasoning",
            Capability::Planning => "planning",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "code_generation" => Some(Capability::CodeGeneration),
            "code_explanation" => Some(Capability::CodeExplanation),
            "debug" => Some(Capability::Debug),
            "refactor" => Some(Capability::Refactor),
            "general_chat" => Some(Capability::GeneralChat),
            "summarization" => Some(Capability::Summarization),
            "extraction" => Some(Capability::Extraction),
            "creative_writing" => Some(Capability::CreativeWriting),
            "translation" => Some(Capability::Translation),
            "math_reasoning" => Some(Capability::MathReasoning),
            "planning" => Some(Capability::Planning),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrivacyLevel {
    High,
    Medium,
    Low,
}

impl PrivacyLevel {
    pub fn from_str(s: &str) -> Option<Self> {
        match s.to_lowercase().as_str() {
            "high" => Some(PrivacyLevel::High),
            "medium" => Some(PrivacyLevel::Medium),
            "low" => Some(PrivacyLevel::Low),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderChoice {
    pub provider: String,
    pub model: String,
    pub expected_cost_usd: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RoutingResult {
    pub output: String,
    pub provider_used: String,
    pub model_used: String,
    pub cost_usd: f64,
    pub latency_ms: u64,
    pub decision_id: String,
    pub capability: String,
    pub complexity: u8,
}

pub async fn classify_prompt(prompt: &str, pool: &SqlitePool) -> Result<(Capability, u8), String> {
    let mut hasher = Sha256::new();
    hasher.update(prompt.as_bytes());
    let prompt_hash = hex::encode(hasher.finalize());

    // Check cache
    let cached = sqlx::query!(
        "SELECT capability, complexity FROM classification_cache WHERE prompt_hash = ?",
        prompt_hash
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(row) = cached {
        if let Some(cap) = Capability::from_str(&row.capability) {
            return Ok((cap, row.complexity as u8));
        }
    }

    // Basic heuristic classification since backend LLM classifier is unavailable.
    // Does NOT persist to DB to avoid polluting the cache with heuristic guesses.
    Ok(classify_heuristic(prompt))
}

/// Pure heuristic — no DB, no async. Extracted so tests exercise production logic directly.
pub(crate) fn classify_heuristic(prompt: &str) -> (Capability, u8) {
    let lower = prompt.to_lowercase();
    let cap = if lower.contains("code")
        || lower.contains("function")
        || lower.contains("struct")
        || lower.contains("impl")
    {
        Capability::CodeGeneration
    } else if lower.contains("summarize") || lower.contains("tldr") {
        Capability::Summarization
    } else if lower.contains("search") || lower.contains("find") {
        Capability::Extraction
    } else {
        Capability::GeneralChat
    };
    let complexity = if prompt.len() > 500 {
        3
    } else if prompt.len() > 100 {
        2
    } else {
        1
    };
    (cap, complexity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_heuristic_code_prompt() {
        let (cap, complexity) = classify_heuristic("Write a function to parse JSON");
        assert_eq!(cap, Capability::CodeGeneration);
        assert_eq!(complexity, 1);
    }

    #[test]
    fn test_heuristic_general_chat() {
        let (cap, complexity) = classify_heuristic("Hello, how are you?");
        assert_eq!(cap, Capability::GeneralChat);
        assert_eq!(complexity, 1);
    }

    #[test]
    fn test_heuristic_summarize() {
        let (cap, _) = classify_heuristic("Please summarize this document");
        assert_eq!(cap, Capability::Summarization);
    }

    #[test]
    fn test_heuristic_complexity_high() {
        let long = "a".repeat(501);
        let (_, complexity) = classify_heuristic(&long);
        assert_eq!(complexity, 3);
    }

    #[test]
    fn test_heuristic_complexity_medium() {
        let mid = "a".repeat(101);
        let (_, complexity) = classify_heuristic(&mid);
        assert_eq!(complexity, 2);
    }

    #[test]
    fn test_heuristic_does_not_persist() {
        // classify_heuristic is pure — no DB side-effects possible.
        // Calling it twice with the same prompt is deterministic.
        let r1 = classify_heuristic("find something");
        let r2 = classify_heuristic("find something");
        assert_eq!(r1, r2);
    }
}

pub async fn pick_provider(
    cap: Capability,
    complexity: u8,
    budget_usd: f64,
    privacy: PrivacyLevel,
    pool: &SqlitePool,
) -> ProviderChoice {
    let cap_str = cap.as_str();

    // T49: Hardware-Aware Orchestration
    // Read real-time hardware status (RAM, CPU, VRAM)
    let hardware_stress =
        if let Ok(metrics) = crate::commands::performance_monitor::get_runtime_metrics() {
            metrics.ram_percent > 85.0 || metrics.vram_percent > 85.0 || metrics.cpu_percent > 85.0
        } else {
            false
        };

    // Auto-shift: if under hardware stress, explicitly route simple drafting tasks to small/fast models
    if hardware_stress && complexity < 3 && privacy != PrivacyLevel::High {
        // Only reserve heavy GPU usage for complex generation (complexity >= 3).
        // Otherwise, shift to small model.
        if cap == Capability::GeneralChat
            || cap == Capability::Summarization
            || cap == Capability::Extraction
            || cap == Capability::Planning
        {
            return ProviderChoice {
                provider: "local".to_string(),
                model: "llama-3.1-8b".to_string(),
                expected_cost_usd: 0.0,
            };
        }
    }

    // T3.4: Specialist dispatch
    if privacy == PrivacyLevel::High || privacy == PrivacyLevel::Medium {
        let cap_pattern = format!("%{}%", cap_str);
        let _specialist = sqlx::query!(
            "SELECT id, model_name FROM models WHERE provider_type = 'local_lora' AND endpoint_url LIKE ?",
            cap_pattern
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        // Actually the spec says "query models table ... where skill's training capability matches".
        // A better approach is to join skill_compilations on model_name = skill_name
        let specialist = sqlx::query!(
            r#"
            SELECT m.provider_type, m.model_name, s.eval_score 
            FROM models m 
            JOIN skill_compilations s ON m.model_name = s.skill_name 
            WHERE m.provider_type = 'local_lora' AND s.capability = ? AND s.eval_score > 0.7
            ORDER BY s.eval_score DESC LIMIT 1
            "#,
            cap_str
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some(spec) = specialist {
            return ProviderChoice {
                provider: "local".to_string(),
                model: spec.model_name,
                expected_cost_usd: 0.0,
            };
        }
    }

    if privacy == PrivacyLevel::High {
        return ProviderChoice {
            provider: "local".to_string(),
            model: "llama-3.1-8b".to_string(),
            expected_cost_usd: 0.0,
        };
    }

    // T3.3 Smart picker — runtime query (NULL-safe across SQLite aggregates).
    use sqlx::Row;
    let complexity_i64 = complexity as i64;
    let matrix_best = sqlx::query(
        r#"
        SELECT provider, model, avg_cost_usd,
            (COALESCE(avg_user_rating, 3.0) / 5.0) * 0.4 +
            COALESCE(success_rate, 1.0) * 0.3 +
            (1.0 / MAX(COALESCE(avg_latency_ms, 100), 10)) * 0.1 +
            (1.0 / MAX(COALESCE(avg_cost_usd, 0.001), 0.0001)) * 0.2 AS score
        FROM router_quality_matrix
        WHERE capability = ? AND complexity <= ? AND sample_count >= 5
        ORDER BY score DESC LIMIT 1
        "#,
    )
    .bind(cap_str)
    .bind(complexity_i64)
    .fetch_optional(pool)
    .await
    .unwrap_or(None);

    if let Some(best) = matrix_best {
        let avg_cost: Option<f64> = best.try_get("avg_cost_usd").ok();
        let cost = avg_cost.unwrap_or(0.0);
        if cost <= budget_usd {
            return ProviderChoice {
                provider: best.try_get::<String, _>("provider").unwrap_or_default(),
                model: best.try_get::<String, _>("model").unwrap_or_default(),
                expected_cost_usd: cost,
            };
        }
    }

    // Fallback to T1.3 hard-coded matrix
    let choice = match cap {
        Capability::CodeGeneration => {
            if complexity <= 3 {
                ("local", "deepseek-coder", 0.0)
            } else {
                ("deepseek", "deepseek-pro", 0.01)
            }
        }
        Capability::CodeExplanation => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("gemini", "gemini-flash", 0.005)
            } else {
                ("deepseek", "deepseek-pro", 0.01)
            }
        }
        Capability::Debug => {
            if complexity <= 3 {
                ("local", "deepseek-coder", 0.0)
            } else {
                ("deepseek", "deepseek-pro", 0.01)
            }
        }
        Capability::Refactor => {
            if complexity <= 2 {
                ("local", "deepseek-coder", 0.0)
            } else if complexity == 3 {
                ("deepseek", "deepseek-pro", 0.01)
            } else {
                ("anthropic", "claude-3-5-sonnet", 0.03)
            }
        }
        Capability::GeneralChat => {
            if complexity <= 3 {
                ("gemini", "gemini-flash", 0.005)
            } else {
                ("deepseek", "deepseek-pro", 0.01)
            }
        }
        Capability::Summarization => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("gemini", "gemini-flash", 0.005)
            } else {
                ("deepseek", "deepseek-flash", 0.001)
            }
        }
        Capability::Extraction => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("gemini", "gemini-flash", 0.005)
            } else {
                ("deepseek", "deepseek-flash", 0.001)
            }
        }
        Capability::CreativeWriting => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("gemini", "gemini-pro", 0.02)
            } else {
                ("anthropic", "claude-3-5-sonnet", 0.03)
            }
        }
        Capability::Translation => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("gemini", "gemini-flash", 0.005)
            } else {
                ("gemini", "gemini-pro", 0.02)
            }
        }
        Capability::MathReasoning => {
            if complexity <= 2 {
                ("local", "deepseek-coder", 0.0)
            } else if complexity == 3 {
                ("deepseek", "deepseek-pro", 0.01)
            } else {
                ("anthropic", "claude-3-5-sonnet", 0.03)
            }
        }
        Capability::Planning => {
            if complexity <= 2 {
                ("local", "llama-3.1-8b", 0.0)
            } else if complexity == 3 {
                ("deepseek", "deepseek-pro", 0.01)
            } else {
                ("anthropic", "claude-3-5-sonnet", 0.03)
            }
        }
    };

    if choice.2 > budget_usd {
        ProviderChoice {
            provider: "local".to_string(),
            model: "llama-3.1-8b".to_string(),
            expected_cost_usd: 0.0,
        }
    } else {
        ProviderChoice {
            provider: choice.0.to_string(),
            model: choice.1.to_string(),
            expected_cost_usd: choice.2,
        }
    }
}

#[tauri::command]
pub async fn route_and_execute(
    prompt: String,
    privacy: Option<String>,
    budget_usd: Option<f64>,
    fanout: Option<bool>,
    state: State<'_, AppState>,
) -> Result<RoutingResult, String> {
    let pool = &*state.pool;
    let privacy_level = privacy
        .and_then(|p| PrivacyLevel::from_str(&p))
        .unwrap_or(PrivacyLevel::Medium);
    let budget = budget_usd.unwrap_or(0.10);
    let do_fanout = fanout.unwrap_or(false);

    let (cap, complexity) = classify_prompt(&prompt, pool).await?;
    let provider_choice = pick_provider(cap.clone(), complexity, budget, privacy_level, pool).await;

    // Phase 7.2: dispatch through the real model_completion adapter.
    // Resolve the model_id from the provider_choice (model field is the model UUID or name).
    let model_id = sqlx::query_scalar::<_, String>(
        "SELECT id FROM models WHERE model_name = ? AND enabled = 1 LIMIT 1",
    )
    .bind(&provider_choice.model)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .or_else(|| {
        // provider_choice.model may already be a UUID
        if provider_choice.model.len() == 36 {
            Some(provider_choice.model.clone())
        } else {
            None
        }
    })
    .ok_or_else(|| {
        format!(
            "unavailable: no enabled model matching '{}' found in the model registry.",
            provider_choice.model
        )
    })?;

    let completion_req = crate::commands::model_completion::CompletionRequest {
        model_id: model_id.clone(),
        system: format!(
            "You are an AI assistant helping with a {} task. Be concise and accurate.",
            cap.as_str()
        ),
        user: prompt.clone(),
        max_tokens: Some(1024),
    };

    let result = crate::commands::model_completion::complete(pool, completion_req).await?;

    // Write real analytics row — only after a real adapter result.
    let decision_id = Uuid::new_v4().to_string();
    let mut hasher = Sha256::new();
    hasher.update(prompt.as_bytes());
    let prompt_hash = hex::encode(hasher.finalize());
    let now = Utc::now().to_rfc3339();
    let complexity_i64 = complexity as i64;
    let do_fanout_i64 = do_fanout as i64;
    let cap_str = cap.as_str().to_string();
    let latency_i64 = result.latency_ms as i64;
    let input_tokens_i64 = result.input_tokens as i64;
    let output_tokens_i64 = result.output_tokens as i64;

    if let Err(e) = sqlx::query!(
        "INSERT INTO routing_decisions
         (id, prompt_hash, capability, complexity, provider_chosen, model_chosen, fanout,
          latency_ms, input_tokens, output_tokens, cost_usd, success, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
        decision_id,
        prompt_hash,
        cap_str,
        complexity_i64,
        result.provider_type,
        result.model_name,
        do_fanout_i64,
        latency_i64,
        input_tokens_i64,
        output_tokens_i64,
        result.cost_usd,
        now
    )
    .execute(pool)
    .await
    {
        tracing::warn!(target: "agent_router", "analytics write failed: {e}");
    }

    Ok(RoutingResult {
        output: result.text,
        provider_used: result.provider_type,
        model_used: result.model_name,
        cost_usd: result.cost_usd,
        latency_ms: result.latency_ms,
        decision_id,
        capability: cap.as_str().to_string(),
        complexity,
    })
}

#[tauri::command]
pub async fn record_user_rating(
    decision_id: String,
    rating: u8,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query!(
        "UPDATE routing_decisions SET user_rating = ? WHERE id = ?",
        rating,
        decision_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SavedAgent {
    pub id: String,
    pub name: String,
    pub description: String,
    pub config_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[tauri::command]
pub async fn save_agent(
    name: String,
    description: String,
    config_json: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query!(
        "INSERT INTO saved_agents (id, name, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id, name, description, config_json, now, now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_saved_agents(state: State<'_, AppState>) -> Result<Vec<SavedAgent>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!("SELECT * FROM saved_agents ORDER BY updated_at DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|row| SavedAgent {
            id: row.id,
            name: row.name,
            description: row.description,
            config_json: row.config_json,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
        .collect())
}

#[tauri::command]
pub async fn load_agent(id: String, state: State<'_, AppState>) -> Result<SavedAgent, String> {
    let pool = &*state.pool;

    let row = sqlx::query!("SELECT * FROM saved_agents WHERE id = ?", id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(SavedAgent {
        id: row.id,
        name: row.name,
        description: row.description,
        config_json: row.config_json,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

#[tauri::command]
pub async fn delete_saved_agent(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query!("DELETE FROM saved_agents WHERE id = ?", id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
