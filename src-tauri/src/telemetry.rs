// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::commands::engine::EngineState;
use serde::Serialize;
use std::time::Duration;
use sysinfo::System;
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::sleep;

#[derive(Serialize, Clone)]
pub struct ModelThroughput {
    pub model_id: String,
    pub display_name: String,
    pub provider_type: String,
    pub tokens_per_sec: f32,
}

#[derive(Serialize, Clone)]
pub struct TelemetryEvent {
    pub cpu_usage: f32, // percentage
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub active_tasks: u32,
    pub active_streams: u32,
    pub model_throughputs: Vec<ModelThroughput>,
    pub cpu_temp: Option<f32>,
    pub gpu_temp: Option<f32>,
    pub recommendations: Vec<String>,
}

pub fn start_telemetry_poller(app_handle: AppHandle) {
    tokio::spawn(async move {
        // Initialize sysinfo outside loop to maintain state for deltas.
        // NOTE: Components (hardware temperature sensors) are intentionally not used here.
        // On Windows, sysinfo::Components uses WMI which is COM-based. Calling COM APIs
        // from a tokio worker thread (which has no CoInitializeEx) corrupts the process-wide
        // COM apartment, crashing WebView2 on the next compositor operation (e.g. window drag).
        let mut sys = System::new();

        loop {
            // Safe interval
            sleep(Duration::from_secs(3)).await;

            sys.refresh_cpu_usage();
            sys.refresh_memory();

            let cpu_usage = sys.global_cpu_usage();
            let memory_used_mb = sys.used_memory() / 1024 / 1024;
            let memory_total_mb = sys.total_memory() / 1024 / 1024;

            // Temperature reading via sysinfo::Components is disabled on Windows — see note above.
            let cpu_temp: Option<f32> = None;

            let mut active_streams = 0;
            if let Some(engine_state) = app_handle.try_state::<EngineState>() {
                active_streams = engine_state.cancel_tokens.lock().await.len() as u32;
            }

            // To keep it simple, we track active streams. Task count can mirror streams for now or be queried from DB.
            let active_tasks = active_streams;

            // Calculate token throughput per model
            let mut model_throughputs = Vec::new();
            if let Some(app_state) = app_handle.try_state::<crate::AppState>() {
                let pool = &*app_state.pool;
                let five_mins_ago =
                    (chrono::Utc::now() - chrono::Duration::minutes(5)).to_rfc3339();
                if let Ok(rows) = sqlx::query!(
                    r#"SELECT m.id, m.display_name, m.provider_type, SUM(e.token_estimate_out) as total_out, SUM(e.latency_ms) as total_ms 
                       FROM execution_metrics e 
                       JOIN models m ON e.model_id = m.id 
                       WHERE e.start_ts > ? AND e.latency_ms IS NOT NULL AND e.latency_ms > 0
                       GROUP BY m.id, m.display_name, m.provider_type"#,
                    five_mins_ago
                ).fetch_all(pool).await {
                    for row in rows {
                        let total_out = row.total_out.unwrap_or(0);
                        let total_ms = row.total_ms.unwrap_or(0);
                        if total_ms > 0 && total_out > 0 {
                            let tps = (total_out as f64 / (total_ms as f64 / 1000.0)) as f32;
                            model_throughputs.push(ModelThroughput {
                                model_id: row.id,
                                display_name: row.display_name,
                                provider_type: row.provider_type,
                                tokens_per_sec: tps,
                            });
                        }
                    }
                }
            }

            let mut recommendations = Vec::new();

            if cpu_usage > 85.0 {
                recommendations.push(
                    "High CPU usage detected — consider switching to a cloud model".to_string(),
                );
            }
            if memory_total_mb > 0 && (memory_used_mb as f32 / memory_total_mb as f32) > 0.9 {
                recommendations
                    .push("System near memory capacity — large context may fail".to_string());
            }
            if let Some(t) = cpu_temp {
                if t > 85.0 {
                    recommendations.push(
                        "Thermal limit approaching — sustained performance may degrade".to_string(),
                    );
                }
            }

            let mut max_local_tps = 0.0;
            let mut max_bridge_tps = 0.0;
            let mut best_bridge_name = String::new();
            for m in &model_throughputs {
                if m.provider_type == "local_llm" && m.tokens_per_sec > max_local_tps {
                    max_local_tps = m.tokens_per_sec;
                }
                if m.provider_type == "bridge" && m.tokens_per_sec > max_bridge_tps {
                    max_bridge_tps = m.tokens_per_sec;
                    best_bridge_name = m.display_name.clone();
                }
            }

            if max_bridge_tps > max_local_tps && max_local_tps > 0.0 {
                recommendations.push(format!(
                    "Bridge node '{}' is currently faster than local execution",
                    best_bridge_name
                ));
            }

            let event = TelemetryEvent {
                cpu_usage,
                memory_used_mb,
                memory_total_mb,
                active_tasks,
                active_streams,
                model_throughputs,
                cpu_temp,
                gpu_temp: None, // Not strictly implemented to avoid crash/WMI issues, graceful fallback
                recommendations,
            };

            let _ = app_handle.emit("telemetry:update", event);
        }
    });
}
