// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/workflow.rs — Phase 8 Task Chains / Orchestration
//! ==========================================================
//! Defines multi-step workflows where different models perform
//! distinct roles (Analyze -> Generate Fix -> Validate)

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct WorkflowStep {
    pub step_name: String,
    pub model_id: String,
    pub instruction: String,
    pub role: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub steps: Vec<WorkflowStep>,
}

#[tauri::command]
pub fn get_workflow_presets() -> Vec<Workflow> {
    vec![
        Workflow {
            id: "wf-code-review".to_string(),
            name: "Code Review & Fix".to_string(),
            steps: vec![
                WorkflowStep {
                    step_name: "Analyze Code".to_string(),
                    model_id: "local-llama3-8b".to_string(),
                    instruction: "Analyze the provided file for security vulnerabilities or logical errors.".to_string(),
                    role: "Analyzer".to_string(),
                },
                WorkflowStep {
                    step_name: "Generate Fix".to_string(),
                    model_id: "cloud-claude-3-opus".to_string(),
                    instruction: "Generate a comprehensive patch to fix any identified vulnerabilities.".to_string(),
                    role: "Developer".to_string(),
                },
                WorkflowStep {
                    step_name: "Validate Fix".to_string(),
                    model_id: "local-llama3-8b".to_string(),
                    instruction: "Ensure the patch meets strict Antigravity guidelines and correctly resolves the issue.".to_string(),
                    role: "Reviewer".to_string(),
                }
            ]
        },
        Workflow {
            id: "wf-doc-gen".to_string(),
            name: "Documentation Generator".to_string(),
            steps: vec![
                WorkflowStep {
                    step_name: "Extract Metadata".to_string(),
                    model_id: "local-llama3-8b".to_string(),
                    instruction: "Extract all functions, params, and return types from the code.".to_string(),
                    role: "Extractor".to_string(),
                },
                WorkflowStep {
                    step_name: "Draft Documentation".to_string(),
                    model_id: "cloud-claude-3-sonnet".to_string(),
                    instruction: "Write comprehensive developer documentation in Markdown.".to_string(),
                    role: "Technical Writer".to_string(),
                }
            ]
        }
    ]
}
