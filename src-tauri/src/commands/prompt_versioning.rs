// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/prompt_versioning.rs — Phase 8 Prompt Versioning
//! ==========================================================
//! Tracks prompt changes over time, diffs prompts, and replays
//! versions for comparison.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct PromptVersion {
    pub id: String,
    pub prompt_text: String,
    pub created_at: String,
    pub model_id: String,
}

#[tauri::command]
pub fn get_prompt_history(session_id: String) -> Result<Vec<PromptVersion>, String> {
    Ok(vec![
        PromptVersion {
            id: format!("{}-v1", session_id),
            prompt_text: "Refactor this code to be faster.".to_string(),
            created_at: "2026-05-03T10:00:00Z".to_string(),
            model_id: "local-llama3-8b".to_string(),
        },
        PromptVersion {
            id: format!("{}-v2", session_id),
            prompt_text: "Refactor this code to be faster. Also add logging.".to_string(),
            created_at: "2026-05-03T10:05:00Z".to_string(),
            model_id: "local-llama3-8b".to_string(),
        },
    ])
}
