// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/replay.rs — Phase 8 Deterministic Replay Engine
//! ==========================================================
//! Allows exact replay of AI sessions by restoring the original
//! prompt, model selection, and context files (by hash).

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct ReplaySession {
    pub original_session_id: String,
    pub prompt: String,
    pub model_id: String,
    pub context_files: Vec<ContextFileHash>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ContextFileHash {
    pub path: String,
    pub sha256: String,
}

#[tauri::command]
pub fn create_replay_scenario(_session_id: String) -> Result<ReplaySession, String> {
    Err(
        "Replay scenario creation is temporarily disabled pending deterministic context logging."
            .to_string(),
    )
}

#[tauri::command]
pub fn execute_replay(_session_id: String) -> Result<String, String> {
    Err(
        "Replay execution is temporarily disabled pending deterministic runtime integration."
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_replay_unavailable() {
        assert!(create_replay_scenario("test".into()).is_err());
        assert!(execute_replay("test".into()).is_err());
    }
}
