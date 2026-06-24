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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelHardwareFitRequest {
    pub model_name: String,
    pub provider_type: Option<String>,
    pub source_class: Option<String>,
    pub capability: Option<String>,
    pub required_ram_mb: Option<u32>,
    pub required_vram_mb: Option<u32>,
    pub required_disk_gb: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelHardwareFitResult {
    pub fit: String, // good | acceptable | risky | unsupported
    pub reason: String,
    pub recommendation: String,
    pub hardware_note: String,
    pub can_continue: bool,
    pub prefer_hosted_api: bool,
    pub required_ram_mb: u32,
    pub required_vram_mb: u32,
    pub required_disk_gb: u32,
    pub profile: SystemProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedGpuProfile {
    pub name: String,
    pub vendor: String,
    pub vram_total_mb: u32,
    pub vram_available_mb: u32,
    pub is_dedicated: bool,
    pub acceleration: Vec<String>,
    pub detection_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedHardwareProfile {
    pub cpu_name: String,
    pub cpu_cores: u32,
    pub ram_total_mb: u32,
    pub disk_free_gb: u32,
    pub os: String,
    pub architecture: String,
    pub gpus: Vec<SharedGpuProfile>,
    pub primary_gpu_vendor: String,
    pub supported_acceleration: Vec<String>,
    pub mac_unified_memory: bool,
    pub arm_ai_chip: bool,
    pub capability_tier: String,
    pub hardware_note: String,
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

fn read_cpu_name() -> String {
    let mut sys = System::new_all();
    sys.refresh_all();
    sys.cpus()
        .first()
        .map(|cpu| cpu.brand().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Unknown CPU".to_string())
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

fn latest_hardware_profile_from_row(row: sqlx::sqlite::SqliteRow) -> SystemProfile {
    use sqlx::Row;
    SystemProfile {
        id: row.try_get::<i64, _>("id").ok(),
        vram_total_mb: row.try_get::<i64, _>("vram_total_mb").unwrap_or(0).max(0) as u32,
        vram_available_mb: row
            .try_get::<i64, _>("vram_available_mb")
            .unwrap_or(0)
            .max(0) as u32,
        ram_total_mb: row.try_get::<i64, _>("ram_total_mb").unwrap_or(0).max(0) as u32,
        cpu_cores: row.try_get::<i64, _>("cpu_cores").unwrap_or(0).max(0) as u32,
        disk_free_gb: row.try_get::<i64, _>("disk_free_gb").unwrap_or(0).max(0) as u32,
        has_gpu: row.try_get::<i64, _>("has_gpu").unwrap_or(0) != 0,
        gpu_name: row.try_get::<Option<String>, _>("gpu_name").ok().flatten(),
        scanned_at: row.try_get::<String, _>("scanned_at").unwrap_or_default(),
    }
}

fn infer_param_b(model_name: &str) -> Option<u32> {
    let lower = model_name.to_lowercase();
    for marker in [
        "405b", "120b", "110b", "90b", "72b", "70b", "34b", "32b", "27b", "22b", "16b", "14b",
        "13b", "12b", "9b", "8b", "7b", "4b", "3b", "2b", "1b",
    ] {
        if lower.contains(marker) {
            return marker.trim_end_matches('b').parse().ok();
        }
    }
    None
}

fn infer_model_requirements(req: &ModelHardwareFitRequest) -> (u32, u32, u32) {
    let name = req.model_name.to_lowercase();
    let source = req.source_class.as_deref().unwrap_or("").to_lowercase();
    let capability = req.capability.as_deref().unwrap_or("").to_lowercase();
    let mut ram_mb = req.required_ram_mb.unwrap_or(0);
    let mut vram_mb = req.required_vram_mb.unwrap_or(0);
    let mut disk_gb = req.required_disk_gb.unwrap_or(0);

    if ram_mb == 0 || disk_gb == 0 {
        if name.contains("bitnet") || name.contains("b1.58") {
            let params = infer_param_b(&name).unwrap_or(3);
            ram_mb = ram_mb.max(match params {
                0..=3 => 2_500,
                4..=8 => 5_000,
                9..=14 => 9_000,
                15..=34 => 22_000,
                _ => 48_000,
            });
            disk_gb = disk_gb.max(match params {
                0..=3 => 3,
                4..=8 => 6,
                9..=14 => 10,
                15..=34 => 24,
                _ => 50,
            });
        } else if let Some(params) = infer_param_b(&name) {
            let quant_factor = if name.contains("q4") {
                0.65
            } else if name.contains("q5") {
                0.8
            } else if name.contains("q6") {
                0.95
            } else if name.contains("q8") {
                1.25
            } else {
                1.05
            };
            let estimated = ((params as f32) * 1024.0 * quant_factor).round() as u32;
            ram_mb = ram_mb.max(estimated + 2_048);
            disk_gb = disk_gb.max((estimated / 1024).max(2));
            if !source.contains("local_llm")
                && (capability.contains("image") || source.contains("image"))
            {
                vram_mb = vram_mb.max(6_000);
            }
        }
    }

    if capability.contains("image")
        || source.contains("local_image")
        || name.contains("sdxl")
        || name.contains("flux")
    {
        ram_mb = ram_mb.max(12_000);
        vram_mb = vram_mb.max(if name.contains("flux") || name.contains("xl") {
            12_000
        } else {
            6_000
        });
        disk_gb = disk_gb.max(if name.contains("flux") || name.contains("xl") {
            14
        } else {
            8
        });
    }
    if capability.contains("video")
        || source.contains("local_video")
        || name.contains("video")
        || name.contains("wan")
    {
        ram_mb = ram_mb.max(24_000);
        vram_mb = vram_mb.max(12_000);
        disk_gb = disk_gb.max(16);
    }
    if capability.contains("music") || name.contains("musicgen") || name.contains("ace-step") {
        ram_mb = ram_mb.max(8_000);
        vram_mb = vram_mb.max(4_000);
        disk_gb = disk_gb.max(4);
    }

    (ram_mb.max(2_000), vram_mb, disk_gb.max(1))
}

fn hardware_note(profile: &SystemProfile) -> String {
    let ram_gb = profile.ram_total_mb / 1024;
    if profile.has_gpu && profile.vram_total_mb > 0 {
        format!(
            "{} GB RAM, {} GB VRAM ({})",
            ram_gb,
            profile.vram_total_mb / 1024,
            profile.gpu_name.as_deref().unwrap_or("GPU")
        )
    } else {
        format!("{ram_gb} GB RAM, CPU-only or no discrete GPU detected")
    }
}

fn infer_gpu_vendor(name: &str) -> String {
    let lower = name.to_lowercase();
    if lower.contains("nvidia")
        || lower.contains("geforce")
        || lower.contains("rtx")
        || lower.contains("quadro")
    {
        "nvidia".into()
    } else if lower.contains("amd")
        || lower.contains("radeon")
        || lower.contains("rx ")
        || lower.contains("firepro")
    {
        "amd".into()
    } else if lower.contains("intel")
        || lower.contains("arc")
        || lower.contains("iris")
        || lower.contains("uhd")
    {
        "intel".into()
    } else if lower.contains("apple")
        || lower.contains("m1")
        || lower.contains("m2")
        || lower.contains("m3")
        || lower.contains("m4")
    {
        "apple".into()
    } else if lower.contains("qualcomm") || lower.contains("snapdragon") || lower.contains("npu") {
        "arm_ai".into()
    } else {
        "unknown".into()
    }
}

fn acceleration_for_vendor(vendor: &str) -> Vec<String> {
    match vendor {
        "nvidia" => vec!["cuda".into(), "directml".into(), "vulkan".into()],
        "amd" => vec!["rocm".into(), "directml".into(), "vulkan".into()],
        "intel" => vec!["openvino".into(), "directml".into(), "vulkan".into()],
        "apple" => vec!["metal".into(), "coreml".into()],
        "arm_ai" => vec!["npu".into(), "directml".into()],
        _ => Vec::new(),
    }
}

fn dedupe_strings(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        if !value.is_empty() && !out.iter().any(|existing| existing == &value) {
            out.push(value);
        }
    }
    out
}

fn capability_tier(ram_total_mb: u32, best_vram_mb: u32, has_accelerator: bool) -> String {
    if best_vram_mb >= 16_000 || (cfg!(target_os = "macos") && ram_total_mb >= 48_000) {
        "pro".into()
    } else if best_vram_mb >= 8_000 || (cfg!(target_os = "macos") && ram_total_mb >= 32_000) {
        "performance".into()
    } else if best_vram_mb >= 4_000 || has_accelerator {
        "standard".into()
    } else {
        "lite".into()
    }
}

fn build_shared_hardware_profile() -> SharedHardwareProfile {
    let (ram_total_mb, cpu_cores) = read_system_info();
    let disk_free_gb = read_disk_free_gb();
    let cpu_name = read_cpu_name();
    let (vram_total_mb, vram_available_mb, has_gpu, gpu_name) = read_gpu_info();
    let os = std::env::consts::OS.to_string();
    let architecture = std::env::consts::ARCH.to_string();
    let gpu_name = gpu_name.unwrap_or_else(|| "CPU / integrated graphics".to_string());
    let vendor = if has_gpu {
        infer_gpu_vendor(&gpu_name)
    } else {
        "none".into()
    };
    let acceleration = acceleration_for_vendor(&vendor);
    let mac_unified_memory = os == "macos" && architecture.contains("aarch64");
    let arm_ai_chip = architecture.contains("aarch64")
        || architecture.contains("arm64")
        || vendor == "apple"
        || vendor == "arm_ai";
    let mut supported_acceleration = acceleration.clone();
    if mac_unified_memory {
        supported_acceleration.push("unified_memory".into());
    }
    if arm_ai_chip {
        supported_acceleration.push("arm_ai".into());
    }
    supported_acceleration = dedupe_strings(supported_acceleration);
    let tier = capability_tier(
        ram_total_mb,
        vram_total_mb,
        !supported_acceleration.is_empty(),
    );
    let gpus = if has_gpu {
        vec![SharedGpuProfile {
            name: gpu_name.clone(),
            vendor: vendor.clone(),
            vram_total_mb,
            vram_available_mb,
            is_dedicated: vram_total_mb >= 512 && vendor != "intel",
            acceleration,
            detection_source: if vendor == "nvidia" {
                "nvidia-smi-or-wmi".into()
            } else {
                "wmi-or-system".into()
            },
        }]
    } else {
        Vec::new()
    };
    let hardware_note = if has_gpu {
        format!(
            "{} CPU core(s), {} GB RAM, {} GB VRAM, {} GPU acceleration: {}",
            cpu_cores,
            ram_total_mb / 1024,
            vram_total_mb / 1024,
            vendor,
            supported_acceleration.join(", ")
        )
    } else {
        format!(
            "{} CPU core(s), {} GB RAM, CPU-safe local models recommended",
            cpu_cores,
            ram_total_mb / 1024
        )
    };

    SharedHardwareProfile {
        cpu_name,
        cpu_cores,
        ram_total_mb,
        disk_free_gb,
        os,
        architecture,
        gpus,
        primary_gpu_vendor: vendor,
        supported_acceleration,
        mac_unified_memory,
        arm_ai_chip,
        capability_tier: tier,
        hardware_note,
        scanned_at: chrono::Utc::now().to_rfc3339(),
    }
}

fn score_fit(req: ModelHardwareFitRequest, profile: SystemProfile) -> ModelHardwareFitResult {
    let source = req.source_class.as_deref().unwrap_or("").to_lowercase();
    let provider = req.provider_type.as_deref().unwrap_or("").to_lowercase();
    let hosted = source == "online_api"
        || provider == "openrouter"
        || provider == "openai"
        || provider == "anthropic"
        || provider == "google";
    let (required_ram_mb, required_vram_mb, required_disk_gb) = infer_model_requirements(&req);
    let usable_vram_mb = if profile.vram_available_mb > 0 {
        profile.vram_available_mb.saturating_sub(1_024)
    } else if profile.has_gpu {
        profile.vram_total_mb.saturating_sub(2_048)
    } else {
        0
    };
    let usable_ram_mb = profile.ram_total_mb.saturating_sub(2_048);
    let disk_ok = profile.disk_free_gb >= required_disk_gb;

    if hosted {
        return ModelHardwareFitResult {
            fit: "good".into(),
            reason: "Hosted/API models run on the provider side, so local RAM/VRAM is not the limiting factor.".into(),
            recommendation: "Use this hosted route when you want speed or your local hardware is not a good fit.".into(),
            hardware_note: hardware_note(&profile),
            can_continue: true,
            prefer_hosted_api: false,
            required_ram_mb,
            required_vram_mb,
            required_disk_gb,
            profile,
        };
    }

    let gpu_ok = required_vram_mb > 0 && usable_vram_mb >= required_vram_mb;
    let cpu_ok = usable_ram_mb >= required_ram_mb;
    let fit = if disk_ok && gpu_ok && cpu_ok {
        "good"
    } else if disk_ok && required_vram_mb == 0 && cpu_ok {
        "good"
    } else if disk_ok && (gpu_ok || cpu_ok) {
        "acceptable"
    } else if disk_ok && usable_ram_mb >= required_ram_mb.saturating_mul(7) / 10 {
        "risky"
    } else {
        "unsupported"
    };

    let reason = match fit {
        "good" => "Detected hardware has enough practical headroom for this local model.".to_string(),
        "acceptable" => "This model may run, but one hardware dimension is close to the edge.".to_string(),
        "risky" => "This model is larger than the detected headroom. It may be slow, unstable, or fail to load.".to_string(),
        _ => "This model is not a good fit for the detected local hardware.".to_string(),
    };
    let recommendation = if fit == "unsupported" || fit == "risky" {
        "Prefer a smaller local model, a BitNet/llama.cpp CPU model, or a hosted API route such as OpenRouter.".to_string()
    } else {
        "This is a reasonable local choice. More AI should still verify the runtime before marking it ready.".to_string()
    };

    ModelHardwareFitResult {
        fit: fit.into(),
        reason,
        recommendation,
        hardware_note: hardware_note(&profile),
        can_continue: fit != "unsupported",
        prefer_hosted_api: fit == "unsupported" || fit == "risky",
        required_ram_mb,
        required_vram_mb,
        required_disk_gb,
        profile,
    }
}

pub(crate) async fn latest_or_detect_system_profile(
    pool: &sqlx::SqlitePool,
) -> Result<SystemProfile, String> {
    let existing = sqlx::query(
        r#"
        SELECT id, vram_total_mb, vram_available_mb, ram_total_mb,
               cpu_cores, disk_free_gb, has_gpu, gpu_name, scanned_at
        FROM system_profiles
        ORDER BY id DESC
        LIMIT 1
        "#,
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to read hardware profile: {e}"))?;

    if let Some(row) = existing {
        return Ok(latest_hardware_profile_from_row(row));
    }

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
    Ok(SystemProfile {
        id: None,
        vram_total_mb,
        vram_available_mb,
        ram_total_mb,
        cpu_cores,
        disk_free_gb,
        has_gpu,
        gpu_name,
        scanned_at: chrono::Utc::now().to_rfc3339(),
    })
}

pub(crate) fn score_model_hardware_fit_for_profile(
    request: ModelHardwareFitRequest,
    profile: SystemProfile,
) -> ModelHardwareFitResult {
    score_fit(request, profile)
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
    let mut nsmi = std::process::Command::new("nvidia-smi");
    crate::commands::process_utils::hide_window(&mut nsmi);
    if let Ok(out) = nsmi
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
    {
        let mut wmi = std::process::Command::new("powershell");
        crate::commands::process_utils::hide_window(&mut wmi);
        if let Ok(out) = wmi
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

#[tauri::command]
pub async fn score_model_hardware_fit(
    request: ModelHardwareFitRequest,
    state: tauri::State<'_, AppState>,
) -> Result<ModelHardwareFitResult, String> {
    let profile = latest_or_detect_system_profile(&state.pool).await?;

    Ok(score_fit(request, profile))
}

#[tauri::command]
pub async fn get_shared_hardware_profile() -> Result<SharedHardwareProfile, String> {
    tokio::task::spawn_blocking(build_shared_hardware_profile)
        .await
        .map_err(|e| format!("Failed to scan hardware profile: {e}"))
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

    fn test_profile(ram_total_mb: u32, vram_total_mb: u32, has_gpu: bool) -> SystemProfile {
        SystemProfile {
            id: None,
            vram_total_mb,
            vram_available_mb: vram_total_mb,
            ram_total_mb,
            cpu_cores: 8,
            disk_free_gb: 250,
            has_gpu,
            gpu_name: has_gpu.then(|| "Test GPU".to_string()),
            scanned_at: "2026-06-09T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn hardware_fit_prefers_cpu_safe_bitnet_on_no_gpu() {
        let result = score_fit(
            ModelHardwareFitRequest {
                model_name: "Llama-3.2-3B-Instruct-BitNet".into(),
                provider_type: Some("llama_cpp".into()),
                source_class: Some("local_llm".into()),
                capability: Some("chat".into()),
                required_ram_mb: None,
                required_vram_mb: None,
                required_disk_gb: None,
            },
            test_profile(16_384, 0, false),
        );
        assert_eq!(result.fit, "good");
        assert!(!result.prefer_hosted_api);
    }

    #[test]
    fn hardware_fit_marks_large_local_model_risky_or_unsupported() {
        let result = score_fit(
            ModelHardwareFitRequest {
                model_name: "llama3.3:70b-instruct-q4_K_M".into(),
                provider_type: Some("ollama".into()),
                source_class: Some("local_llm".into()),
                capability: Some("chat".into()),
                required_ram_mb: None,
                required_vram_mb: None,
                required_disk_gb: None,
            },
            test_profile(12_288, 0, false),
        );
        assert!(matches!(result.fit.as_str(), "risky" | "unsupported"));
        assert!(result.prefer_hosted_api);
    }

    #[test]
    fn hardware_fit_hosted_models_are_not_blocked_by_local_vram() {
        let result = score_fit(
            ModelHardwareFitRequest {
                model_name: "gpt-5.5".into(),
                provider_type: Some("openai".into()),
                source_class: Some("online_api".into()),
                capability: Some("chat".into()),
                required_ram_mb: None,
                required_vram_mb: None,
                required_disk_gb: None,
            },
            test_profile(4_096, 0, false),
        );
        assert_eq!(result.fit, "good");
        assert!(result.can_continue);
    }

    #[test]
    fn vendor_detection_covers_major_acceleration_paths() {
        assert_eq!(infer_gpu_vendor("NVIDIA GeForce RTX 4080"), "nvidia");
        assert!(acceleration_for_vendor("nvidia").contains(&"cuda".to_string()));
        assert_eq!(infer_gpu_vendor("AMD Radeon RX 7900 XTX"), "amd");
        assert!(acceleration_for_vendor("amd").contains(&"rocm".to_string()));
        assert_eq!(infer_gpu_vendor("Intel Arc A770"), "intel");
        assert!(acceleration_for_vendor("intel").contains(&"openvino".to_string()));
        assert_eq!(infer_gpu_vendor("Apple M4 Max"), "apple");
        assert!(acceleration_for_vendor("apple").contains(&"metal".to_string()));
        assert_eq!(
            infer_gpu_vendor("Qualcomm Snapdragon X Elite NPU"),
            "arm_ai"
        );
        assert!(acceleration_for_vendor("arm_ai").contains(&"npu".to_string()));
    }
}
