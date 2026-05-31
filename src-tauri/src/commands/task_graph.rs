// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/task_graph.rs — Phase 8 Task Graph Engine
//! ==========================================================
//! Manages parallel branching of tasks and their dependencies.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize, Deserialize, Clone)]
pub struct TaskNode {
    pub id: String,
    pub description: String,
    pub status: String, // "pending", "active", "blocked", "completed"
    pub assigned_model: Option<String>,
    pub dependencies: Vec<String>, // list of task IDs
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TaskGraph {
    pub graph_id: String,
    pub nodes: HashMap<String, TaskNode>,
}

#[tauri::command]
pub fn get_task_graph(graph_id: String) -> Result<TaskGraph, String> {
    let mut nodes = HashMap::new();
    nodes.insert(
        "task_1".to_string(),
        TaskNode {
            id: "task_1".to_string(),
            description: "Analyze auth module".to_string(),
            status: "completed".to_string(),
            assigned_model: Some("local-llama3-8b".to_string()),
            dependencies: vec![],
        },
    );
    nodes.insert(
        "task_2".to_string(),
        TaskNode {
            id: "task_2".to_string(),
            description: "Implement JWT validation".to_string(),
            status: "active".to_string(),
            assigned_model: Some("cloud-claude-3-opus".to_string()),
            dependencies: vec!["task_1".to_string()],
        },
    );

    Ok(TaskGraph { graph_id, nodes })
}
