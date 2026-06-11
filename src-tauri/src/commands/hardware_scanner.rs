// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! hardware_scanner.rs — Phase 5A: Hardware Capability Scanner
//! =============================================================
//! Scans CPU, RAM, GPU/VRAM, and disk space. Maps detected hardware
//! to a capability tier and produces model recommendations that tell
//! the user exactly what can run locally vs. needs a bridge/cloud.
//!
//! Capability tiers:
//!   Lite        — CPU-only or < 4 GB VRAM
//!   Standard    — 4–8 GB VRAM
//!   Performance — 8–16 GB VRAM
//!   Pro         — 16+ GB VRAM
//!
//! Called on app startup and from Settings → Hardware → Scan Now.
//! Results are emitted as-is — no caching. Users can re-scan after
//! adding hardware or downloading models.

use serde::Serialize;
use std::path::PathBuf;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct GpuInfo {
    pub name: String,
    pub vram_mb: u64,
    pub is_dedicated: bool,
    pub source: String, // "nvidia-smi" | "wmi"
}

#[derive(Serialize, Clone)]
pub struct HardwareScan {
    pub cpu_cores: u32,
    pub cpu_name: String,
    pub ram_total_mb: u64,
    pub ram_available_mb: u64,
    pub gpus: Vec<GpuInfo>,
    pub best_vram_mb: u64,
    pub disk_cache_free_gb: u64,
    pub capability_tier: String, // "lite" | "standard" | "performance" | "pro"
    pub scanned_at: String,
}

#[derive(Serialize, Clone)]
pub struct ModelRecommendation {
    pub task: String,
    pub model_name: String,
    pub fits_locally: bool,
    pub vram_needed_gb: f32,
    pub note: String, // e.g. "use bridge" | "fits" | "needs 2 GB more"
}

#[derive(Serialize, Clone)]
pub struct RecommendedStack {
    pub scan: HardwareScan,
    pub recommendations: Vec<ModelRecommendation>,
}

// ─────────────────────────────────────────────
// Hardware detection
// ─────────────────────────────────────────────

fn get_cpu_info() -> (u32, String) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("powershell");
        super::process_utils::hide_window(&mut cmd);
        let out = cmd
            .args([
                "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                "-Command",
                "Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfLogicalProcessors | ForEach-Object { \"$($_.Name)|$($_.NumberOfLogicalProcessors)\" }",
            ])
            .output();

        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            let line = text.lines().next().unwrap_or("").trim().to_string();
            let mut parts = line.splitn(2, '|');
            let name = parts.next().unwrap_or("Unknown CPU").trim().to_string();
            let cores = parts
                .next()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0u32);
            return (cores, name);
        }
    }
    (0, "Unknown CPU".to_string())
}

fn get_ram_mb() -> (u64, u64) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("powershell");
        super::process_utils::hide_window(&mut cmd);
        let out = cmd
            .args([
                "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                "-Command",
                "Get-CimInstance Win32_OperatingSystem | ForEach-Object { \"$($_.TotalVisibleMemorySize)|$($_.FreePhysicalMemory)\" }",
            ])
            .output();

        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            let line = text.lines().next().unwrap_or("").trim().to_string();
            let mut parts = line.splitn(2, '|');
            // WMI returns KB
            let total_kb: u64 = parts
                .next()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            let free_kb: u64 = parts
                .next()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            return (total_kb / 1024, free_kb / 1024);
        }
    }
    (0, 0)
}

fn get_disk_free_gb(path: &PathBuf) -> u64 {
    #[cfg(target_os = "windows")]
    {
        let drive = path.to_string_lossy();
        let drive_letter = drive.chars().next().unwrap_or('C');
        let mut cmd = std::process::Command::new("powershell");
        super::process_utils::hide_window(&mut cmd);
        let out = cmd
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &format!(
                    "Get-PSDrive {} | ForEach-Object {{ $_.Free }}",
                    drive_letter
                ),
            ])
            .output();

        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Ok(bytes) = text.trim().parse::<u64>() {
                return bytes / (1024 * 1024 * 1024);
            }
        }
    }
    0
}

fn get_best_gpu() -> (u64, Vec<GpuInfo>) {
    // Try nvidia-smi first (no 4 GB WMI cap)
    let mut nsmi = std::process::Command::new("nvidia-smi");
    super::process_utils::hide_window(&mut nsmi);
    if let Ok(out) = nsmi
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        let text = String::from_utf8_lossy(&out.stdout);
        let gpus: Vec<GpuInfo> = text
            .lines()
            .filter_map(|line| {
                let line = line.trim();
                let pos = line.rfind(',')?;
                let name = line[..pos].trim().to_string();
                let mb: u64 = line[pos + 1..].trim().parse().ok()?;
                if mb == 0 || name.is_empty() {
                    return None;
                }
                Some(GpuInfo {
                    name,
                    vram_mb: mb,
                    is_dedicated: true,
                    source: "nvidia-smi".into(),
                })
            })
            .collect();

        if !gpus.is_empty() {
            let best = gpus.iter().map(|g| g.vram_mb).max().unwrap_or(0);
            return (best, gpus);
        }
    }

    // WMI fallback
    let mut wmi = std::process::Command::new("powershell");
    super::process_utils::hide_window(&mut wmi);
    if let Ok(out) = wmi
        .args([
            "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
            "-Command",
            "Get-CimInstance Win32_VideoController | ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }",
        ])
        .output()
    {
        let text = String::from_utf8_lossy(&out.stdout);
        let gpus: Vec<GpuInfo> = text.lines().filter_map(|line| {
            let mut parts = line.splitn(2, '|');
            let name  = parts.next()?.trim().to_string();
            let bytes: u64 = parts.next()?.trim().parse().ok()?;
            let mb = bytes / (1024 * 1024);
            if name.is_empty() || mb < 256 { return None; }
            let nl = name.to_lowercase();
            if nl.contains("microsoft") || nl.contains("basic display") { return None; }
            let is_dedicated = mb >= 512 && !nl.contains("intel");
            Some(GpuInfo { name, vram_mb: mb, is_dedicated, source: "wmi".into() })
        }).collect();

        if !gpus.is_empty() {
            let best = gpus.iter().filter(|g| g.is_dedicated).map(|g| g.vram_mb).max()
                .unwrap_or_else(|| gpus.iter().map(|g| g.vram_mb).max().unwrap_or(0));
            return (best, gpus);
        }
    }

    (0, vec![])
}

fn capability_tier(vram_mb: u64) -> &'static str {
    let gb = vram_mb / 1024;
    if gb < 4 {
        "lite"
    } else if gb < 8 {
        "standard"
    } else if gb < 16 {
        "performance"
    } else {
        "pro"
    }
}

// ─────────────────────────────────────────────
// Model recommendation table
// ─────────────────────────────────────────────

struct ModelSpec {
    task: &'static str,
    name: &'static str,
    vram_gb: f32,
}

const MODEL_SPECS: &[ModelSpec] = &[
    ModelSpec {
        task: "Chat / Writing",
        name: "DeepSeek-V3 (local)",
        vram_gb: 3.0,
    },
    ModelSpec {
        task: "Code",
        name: "DeepSeek-Coder (local)",
        vram_gb: 3.5,
    },
    ModelSpec {
        task: "Documents / RAG",
        name: "Mistral 7B (local)",
        vram_gb: 5.0,
    },
    ModelSpec {
        task: "Image Generation",
        name: "SDXL (local)",
        vram_gb: 6.0,
    },
    ModelSpec {
        task: "Video Generation",
        name: "LTX-Video (local, fast)",
        vram_gb: 6.0,
    },
    ModelSpec {
        task: "3D — Fast",
        name: "SPAR3D (local)",
        vram_gb: 6.0,
    },
    ModelSpec {
        task: "3D — Balanced",
        name: "TRELLIS (local)",
        vram_gb: 8.0,
    },
    ModelSpec {
        task: "3D — Quality",
        name: "Hunyuan3D (local)",
        vram_gb: 10.0,
    },
    ModelSpec {
        task: "Music Generation",
        name: "ACE-Step (local)",
        vram_gb: 6.0,
    },
    ModelSpec {
        task: "Voice Cloning",
        name: "XTTS v2 (local; Chatterbox unavailable)",
        vram_gb: 4.0,
    },
];

fn build_recommendations(vram_mb: u64) -> Vec<ModelRecommendation> {
    let vram_gb = vram_mb as f32 / 1024.0;
    MODEL_SPECS
        .iter()
        .map(|spec| {
            let fits = vram_gb >= spec.vram_gb;
            let note = if fits {
                "fits locally".to_string()
            } else {
                let gap = spec.vram_gb - vram_gb;
                format!("needs {:.0} GB more VRAM — use bridge or cloud", gap)
            };
            ModelRecommendation {
                task: spec.task.to_string(),
                model_name: spec.name.to_string(),
                fits_locally: fits,
                vram_needed_gb: spec.vram_gb,
                note,
            }
        })
        .collect()
}

// ─────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────

/// Full hardware scan — CPU, RAM, GPU, disk, capability tier.
#[tauri::command]
pub async fn get_hardware_scan(app: tauri::AppHandle) -> HardwareScan {
    use tauri::Manager;
    let (cpu_cores, cpu_name) = get_cpu_info();
    let (ram_total_mb, ram_available_mb) = get_ram_mb();
    let (best_vram_mb, gpus) = get_best_gpu();

    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let disk_cache_free_gb = get_disk_free_gb(&cache_dir);

    let tier = capability_tier(best_vram_mb).to_string();

    HardwareScan {
        cpu_cores,
        cpu_name,
        ram_total_mb,
        ram_available_mb,
        gpus,
        best_vram_mb,
        disk_cache_free_gb,
        capability_tier: tier,
        scanned_at: chrono::Utc::now().to_rfc3339(),
    }
}

/// Full hardware scan + model recommendations in one call.
#[tauri::command]
pub async fn get_recommended_stack(app: tauri::AppHandle) -> RecommendedStack {
    let scan = get_hardware_scan(app).await;
    let recommendations = build_recommendations(scan.best_vram_mb);
    RecommendedStack {
        scan,
        recommendations,
    }
}

/// Pre-launch check: does this machine meet the minimum VRAM for a given server?
/// Returns Ok(()) if requirements are met, Err with a user-facing message if not.
#[tauri::command]
pub async fn check_launch_requirements(
    server: String,
    required_vram_gb: f32,
) -> Result<(), String> {
    let (best_vram_mb, _) = get_best_gpu();
    let available_gb = best_vram_mb as f32 / 1024.0;

    if available_gb < required_vram_gb {
        return Err(format!(
            "{} requires {:.0} GB VRAM. Detected: {:.1} GB. \
             Consider using a Bridge Node or cloud model instead.",
            server, required_vram_gb, available_gb
        ));
    }
    Ok(())
}
