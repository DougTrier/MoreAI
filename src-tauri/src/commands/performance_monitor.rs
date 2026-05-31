// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/performance_monitor.rs — Phase 21 Runtime Performance Monitor
//! =========================================================================
//! Real-time system metrics via sysinfo. Observes and warns; never forcibly
//! manages OS memory or hardware controls (AI-13 local-first invariant).

use crate::AppState;
use serde::Serialize;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::State;

#[derive(Serialize)]
pub struct SystemMetrics {
    pub cpu_percent: f32,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub ram_percent: f32,
    pub swap_used_mb: u64,
    pub swap_total_mb: u64,
    pub process_count: usize,
    pub uptime_secs: u64,
    pub load_avg_1m: Option<f64>,
    pub vram_percent: f32,
}

#[tauri::command]
pub fn get_runtime_metrics() -> Result<SystemMetrics, String> {
    use sysinfo::System;

    let mut sys = System::new();
    sys.refresh_memory();
    sys.refresh_cpu_usage();

    let ram_used_mb = sys.used_memory() / 1024 / 1024;
    let ram_total_mb = sys.total_memory() / 1024 / 1024;
    let ram_percent = if ram_total_mb > 0 {
        (ram_used_mb as f32 / ram_total_mb as f32) * 100.0
    } else {
        0.0
    };

    let swap_used_mb = sys.used_swap() / 1024 / 1024;
    let swap_total_mb = sys.total_swap() / 1024 / 1024;

    let cpu_percent = sys.global_cpu_usage();

    // Process count
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, false);
    let process_count = sys.processes().len();

    #[cfg(not(target_os = "windows"))]
    let load_avg_1m = {
        let la = System::load_average();
        Some(la.one)
    };
    #[cfg(target_os = "windows")]
    let load_avg_1m: Option<f64> = None;

    // VRAM utilization via nvidia-smi (NVIDIA only; returns 0.0 for other vendors)
    let vram_percent = {
        let mut cmd = std::process::Command::new("nvidia-smi");
        cmd.args([
            "--query-gpu=memory.used,memory.total",
            "--format=csv,noheader,nounits",
        ]);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        if let Ok(out) = cmd.output() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = text.lines().next() {
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() == 2 {
                    let used: f64 = parts[0].trim().parse().unwrap_or(0.0);
                    let total: f64 = parts[1].trim().parse().unwrap_or(0.0);
                    if total > 0.0 {
                        (used / total * 100.0) as f32
                    } else {
                        0.0
                    }
                } else {
                    0.0
                }
            } else {
                0.0
            }
        } else {
            0.0
        }
    };

    Ok(SystemMetrics {
        cpu_percent,
        ram_used_mb,
        ram_total_mb,
        ram_percent,
        swap_used_mb,
        swap_total_mb,
        process_count,
        uptime_secs: System::uptime(),
        load_avg_1m,
        vram_percent,
    })
}

#[tauri::command]
pub fn query_plugin_marketplace() -> Result<Vec<String>, String> {
    Ok(vec![
        "Docker Sandbox Connector (Phase 21 Extended)".to_string(),
        "M365 Copilot Agent Bridge (Phase 21 Extended)".to_string(),
    ])
}

#[derive(Serialize)]
pub struct LiveTokenStats {
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_usd: f64,
    pub session_count: i64,
}

/// Returns cumulative token stats for today's sessions.
/// Costs are estimated: $0.002/1K tokens for non-local, non-free tiers.
#[tauri::command]
pub async fn get_live_token_stats(state: State<'_, AppState>) -> Result<LiveTokenStats, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"
        SELECT
            COALESCE(SUM(token_estimate_in), 0)  AS "tokens_in!: i64",
            COALESCE(SUM(token_estimate_out), 0) AS "tokens_out!: i64",
            COALESCE(SUM(
                CASE WHEN cost_tier NOT IN ('local', 'free')
                THEN (token_estimate_in + token_estimate_out) * 0.000002
                ELSE 0.0 END
            ), 0.0)                               AS "cost_usd!: f64",
            COUNT(DISTINCT session_id)            AS "session_count!: i64"
        FROM execution_metrics
        WHERE date(start_ts) = date('now')
    "#
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(LiveTokenStats {
        tokens_in: row.tokens_in,
        tokens_out: row.tokens_out,
        cost_usd: row.cost_usd,
        session_count: row.session_count,
    })
}
