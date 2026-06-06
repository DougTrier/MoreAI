// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! hardware_scan.rs — Easy Button Hardware Scan Command
//! =====================================================
//! Implements SystemProfile and the scan_hardware Tauri command for
//! the Easy Button / Auto-Swarm feature track.
//!
//! SystemProfile maps exactly to the system_profiles DB table
//! (migration 0181_system_profiles.sql).  One row is written per
//! scan — the most recent row is used by the headroom calculator.
//!
//! -- GOVERNANCE --
//!   AI-1:  No provider logic here — pure hardware detection only.
//!   AI-3:  No hardcoded paths — data dir resolved via app_handle.
//!   AI-13: Fully offline — no network calls.
//!   AI-22: No terminal instructions — runs entirely inside the app.
//!
//! -- INVARIANTS --
//!   - Never panics on missing GPU — has_gpu = false, vram = 0, name = ""
//!   - All DB writes use the existing AppState pool
//!   - Uses sysinfo crate already in Cargo.toml (no new deps)

use crate::AppState;
use serde::{Deserialize, Serialize};
use sysinfo::{Disks, System};

// ─── Struct ─────────────────────────────────────────────────────────────────

/// Hardware profile captured during a scan.
/// Fields match the system_profiles migration schema exactly.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemProfile {
    pub id: Option<i64>, // None before DB insert
    pub vram_total_mb: u32,
    pub vram_available_mb: u32,
    pub ram_total_mb: u32,
    pub cpu_cores: u32,
    pub disk_free_gb: u32,
    pub has_gpu: bool,
    pub gpu_name: Option<String>,
    pub scanned_at: String,
}

// ─── Detection Helpers ────────────────────────────────────────────────────────

/// Read RAM total (MB) and CPU core count via sysinfo.
fn read_system_info() -> (u32, u32) {
    let mut sys = System::new_all();
    sys.refresh_all();

    let ram_total_mb = (sys.total_memory() / 1024 / 1024) as u32;
    let cpu_cores = sys.cpus().len() as u32;
    (ram_total_mb, cpu_cores)
}

/// Read disk free space (GB) for the app data drive via sysinfo Disks.
/// Falls back to 0 if detection fails — never panics.
fn read_disk_free_gb() -> u32 {
    let disks = Disks::new_with_refreshed_list();
    // Find the disk that contains the app data path (typically C:\ on Windows)
    // Use the disk with the most available space as a safe fallback.
    disks
        .iter()
        .map(|d| d.available_space() / 1024 / 1024 / 1024)
        .max()
        .unwrap_or(0) as u32
}

/// Read GPU VRAM via nvidia-smi (primary) or WMI powershell fallback.
/// Returns (vram_total_mb, vram_available_mb, has_gpu, gpu_name).
/// Never panics: returns (0, 0, false, None) when no GPU is found.
fn parse_wmi_gpu_info(line: &str) -> Option<(u32, u32, bool, Option<String>)> {
    let mut parts = line.splitn(2, '|');
    let name = parts.next()?.trim().to_string();
    let bytes: u64 = parts.next()?.trim().parse().ok()?;
    let mb = (bytes / 1024 / 1024) as u32;
    let nl = name.to_lowercase();
    let is_discrete = mb >= 512 && !nl.contains("microsoft") && !nl.contains("basic display");
    if mb > 0 && !name.is_empty() && is_discrete {
        // WMI reports adapter total only. Used/free VRAM is unknown for this path.
        Some((mb, 0, true, Some(name)))
    } else {
        None
    }
}

pub fn read_gpu_info() -> (u32, u32, bool, Option<String>) {
    // Try nvidia-smi for NVIDIA GPUs — most accurate VRAM reporting
    if let Ok(out) = std::process::Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total,memory.free",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = text.lines().next() {
                let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
                if parts.len() >= 3 {
                    let name: String = parts[0].to_string();
                    let total_mb: u32 = parts[1].parse().unwrap_or(0);
                    let free_mb: u32 = parts[2].parse().unwrap_or(0);
                    if total_mb > 0 {
                        return (total_mb, free_mb, true, Some(name));
                    }
                }
            }
        }
    }

    // Fallback: WMI via PowerShell (covers AMD / Intel Arc)
    // This can under-report VRAM on some systems (WMI 4 GB cap) but is a
    // best-effort fallback.
    #[cfg(target_os = "windows")]
    if let Ok(out) = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            "Get-CimInstance Win32_VideoController | \
             Where-Object { $_.AdapterRAM -gt 0 } | \
             Sort-Object AdapterRAM -Descending | \
             Select-Object -First 1 | \
             ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }",
        ])
        .output()
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let line = text.lines().next().unwrap_or("").trim().to_string();
            if let Some(info) = parse_wmi_gpu_info(&line) {
                return info;
            }
        }
    }

    // No GPU detected — CPU-only system (BitNet lanes will be used)
    (0, 0, false, None)
}

// ─── Tauri Command ────────────────────────────────────────────────────────────

/// Scan the system hardware and persist a SystemProfile row to the database.
///
/// Returns the full SystemProfile including the DB-assigned id.
/// Never panics — all hardware detection failures default to 0/false/None.
#[tauri::command]
pub async fn scan_hardware(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<SystemProfile, String> {
    // Collect hardware data — all fallible sections return safe defaults
    let (ram_total_mb, cpu_cores) = tokio::task::spawn_blocking(read_system_info)
        .await
        .unwrap_or((0, 0));

    let disk_free_gb = tokio::task::spawn_blocking(read_disk_free_gb)
        .await
        .unwrap_or(0);

    let (vram_total_mb, vram_available_mb, has_gpu, gpu_name) =
        tokio::task::spawn_blocking(read_gpu_info)
            .await
            .unwrap_or((0, 0, false, None));

    let scanned_at = chrono::Utc::now().to_rfc3339();

    // Persist to system_profiles table
    let row_id = sqlx::query!(
        r#"
        INSERT INTO system_profiles
            (vram_total_mb, vram_available_mb, ram_total_mb,
             cpu_cores, disk_free_gb, has_gpu, gpu_name, scanned_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        "#,
        vram_total_mb,
        vram_available_mb,
        ram_total_mb,
        cpu_cores,
        disk_free_gb,
        has_gpu,
        gpu_name,
        scanned_at,
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to save hardware scan: {e}"))?
    .last_insert_rowid();

    // Log for diagnostics (never surfaces to user)
    println!(
        "[More AI] Hardware scan complete — GPU: {} ({} MB VRAM), RAM: {} MB, CPU: {} cores, Disk: {} GB",
        gpu_name.as_deref().unwrap_or("none"),
        vram_total_mb,
        ram_total_mb,
        cpu_cores,
        disk_free_gb
    );

    let _ = app; // app_handle available for future event emission if needed

    Ok(SystemProfile {
        id: Some(row_id),
        vram_total_mb,
        vram_available_mb,
        ram_total_mb,
        cpu_cores,
        disk_free_gb,
        has_gpu,
        gpu_name,
        scanned_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amd_wmi_fallback_reports_total_but_not_unmeasured_free_vram() {
        let info = parse_wmi_gpu_info("AMD Radeon RX 7900 XTX|25769803776").expect("AMD fixture");
        assert_eq!(info.0, 24_576);
        assert_eq!(info.1, 0);
        assert!(info.2);
    }

    #[test]
    fn intel_wmi_fallback_reports_total_but_not_unmeasured_free_vram() {
        let info = parse_wmi_gpu_info("Intel Arc A770|17179869184").expect("Intel Arc fixture");
        assert_eq!(info.0, 16_384);
        assert_eq!(info.1, 0);
        assert!(info.2);
    }
}
