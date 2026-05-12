// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/context_suggestions.rs — Phase 8 Context Suggestions Engine
//! ==========================================================
//! Recommends additional files to include in context based on
//! the currently active file or recent edits.

use serde::Serialize;

#[derive(Serialize)]
pub struct ContextSuggestion {
    pub file_path: String,
    pub reason: String,
    pub confidence: f32,
}

#[tauri::command]
pub fn suggest_context_files(active_file: String) -> Result<Vec<ContextSuggestion>, String> {
    let mut suggestions = Vec::new();
    
    if active_file.ends_with("user.ts") {
        suggestions.push(ContextSuggestion {
            file_path: "src/schema.sql".to_string(),
            reason: "Usually modified alongside user.ts".to_string(),
            confidence: 0.85,
        });
    } else if active_file.ends_with(".rs") {
        suggestions.push(ContextSuggestion {
            file_path: "Cargo.toml".to_string(),
            reason: "Dependencies might need updating".to_string(),
            confidence: 0.60,
        });
    } else if active_file.ends_with(".tsx") {
        suggestions.push(ContextSuggestion {
            file_path: "src/index.css".to_string(),
            reason: "Styling might need updating".to_string(),
            confidence: 0.40,
        });
    }
    
    Ok(suggestions)
}
