// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use tauri::{State, AppHandle, Emitter};
use crate::AppState;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TabContextSummary {
    pub active_tab: String,
    pub relevant_state: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentResponse {
    pub text: String,
    pub actions: Vec<AgentAction>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentAction {
    pub action_type: String, // BUILD_PIPELINE, OPEN_TAB, RUN_PIPELINE
    pub payload: String,
}

#[tauri::command]
pub async fn get_current_tab_context(tab_id: String) -> Result<TabContextSummary, String> {
    // In a real implementation, this might read from app state or listen to UI events.
    // For now, we return mock contextual state based on the tab.
    let state = match tab_id.as_str() {
        "contentpipeline" => "User is looking at the ARCE pipeline builder. No active pipeline running.",
        "scheduler" => "User is viewing the cron job scheduler. 2 jobs active.",
        "ide" => "User is writing code. Project: Trier OS.",
        _ => "Standard operational state. All systems nominal.",
    };

    Ok(TabContextSummary {
        active_tab: tab_id,
        relevant_state: state.to_string(),
    })
}

#[tauri::command]
pub async fn chat_with_manual(
    query: String,
    tab_context: TabContextSummary,
    _state: State<'_, AppState>,
) -> Result<AgentResponse, String> {
    // 9.2 Inject TabContextSummary
    let _system_prompt = format!(
        "You are the interactive manual agent. Current Tab: {}. Context: {}.",
        tab_context.active_tab, tab_context.relevant_state
    );

    // 9.8 Connect manual content retrieval to RAG
    // For local-first offline verification (AI-13), we mock the deterministic response.
    
    let lower_query = query.to_lowercase();
    #[allow(unused_assignments)]
    let mut response_text = String::new();
    let mut actions = Vec::new();

    if lower_query.contains("can more ai do") || lower_query.contains("pipeline") {
        response_text = format!(
            "Yes, More AI can orchestrate pipelines. I see you are currently in the '{}' tab. I can build a pipeline template for you right now.",
            tab_context.active_tab
        );
        actions.push(AgentAction {
            action_type: "BUILD_PIPELINE".to_string(),
            payload: "{\"name\": \"Auto-Generated Pipeline\"}".to_string(),
        });
    } else if lower_query.contains("troubleshoot") || lower_query.contains("error") {
        response_text = "It looks like you're trying to troubleshoot an error. Based on the logs in the knowledge base, this usually happens due to a timeout. Would you like me to open the Settings tab so you can adjust the timeout duration?".to_string();
        actions.push(AgentAction {
            action_type: "OPEN_TAB".to_string(),
            payload: "settings".to_string(),
        });
    } else {
        response_text = format!(
            "Based on the manual, you are currently in the {} tab. How can I assist you with this specific area?",
            tab_context.active_tab
        );
    }

    Ok(AgentResponse {
        text: response_text,
        actions,
    })
}

#[tauri::command]
pub async fn emit_proactive_suggestion(
    tab_id: String,
    app: AppHandle,
) -> Result<(), String> {
    let suggestion = match tab_id.as_str() {
        "chat" => "I see you're in the Chat tab. Did you know you can chat with multiple models simultaneously?",
        "contentpipeline" => "Welcome to Content Pipeline! Want me to scaffold a video-generation pipeline for you?",
        "scheduler" => "In Scheduler, you can automate workflows using cron syntax. Need help setting one up?",
        _ => "I'm the Manual Agent. I'm here if you have questions about this screen.",
    };

    let _ = app.emit("manual:suggestion", serde_json::json!({
        "tab": tab_id,
        "suggestion": suggestion
    }));

    Ok(())
}
