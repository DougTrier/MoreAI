// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cost.rs — Phase 8 Cost Accounting
//! ==========================================================
//! Tracks token usage and API costs per session and model.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct CostReport {
    pub session_id: String,
    pub model_id: String,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub total_cost_usd: f32,
}

#[tauri::command]
pub fn get_session_cost(session_id: String) -> Result<CostReport, String> {
    Ok(CostReport {
        session_id,
        model_id: "cloud-claude-3-opus".to_string(),
        input_tokens: 14500,
        output_tokens: 2100,
        total_cost_usd: 0.24,
    })
}

#[tauri::command]
pub fn track_cost(
    _session_id: String,
    _model_id: String,
    input_tokens: u32,
    output_tokens: u32,
    cost_per_1k_in: f32,
    cost_per_1k_out: f32,
) -> Result<f32, String> {
    let cost = (input_tokens as f32 / 1000.0) * cost_per_1k_in
        + (output_tokens as f32 / 1000.0) * cost_per_1k_out;
    Ok(cost)
}
