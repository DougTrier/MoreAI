// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! gpu.rs — GPU Adapter Enumeration & Windows GPU Preference
//! ===========================================================
//! Enumerates available GPU adapters via WMI and reads/writes the
//! Windows per-app GPU preference stored in:
//!   HKCU\Software\Microsoft\DirectX\UserGpuPreferences
//!
//! This is the same registry path used by Windows Settings > System >
//! Display > Graphics — so the preference is visible there too.
//!
//! Preference values:
//!   0 = Default (Windows decides)
//!   1 = Power saving (integrated / low-power GPU)
//!   2 = High performance (dedicated NVIDIA / AMD GPU)
//!
//! Changes take effect on the next application launch.

use serde::{Deserialize, Serialize};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GpuAdapter {
    pub name: String,
    pub vram_mb: u64,
    pub is_dedicated: bool,
}

/// Enumerate GPU adapters via PowerShell WMI query.
/// Returns empty list on any error (degrade gracefully on non-Windows or WMI unavailable).
#[tauri::command]
pub async fn list_gpu_adapters() -> Result<Vec<GpuAdapter>, String> {
    let mut cmd = std::process::Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Get-WmiObject Win32_VideoController | ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output().map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut adapters: Vec<GpuAdapter> = Vec::new();

    for line in stdout.lines() {
        let mut parts = line.splitn(2, '|');
        let name = match parts.next() {
            Some(n) => n.trim().to_string(),
            None => continue,
        };
        if name.is_empty() {
            continue;
        }
        let vram_bytes: u64 = parts
            .next()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let vram_mb = vram_bytes / (1024 * 1024);
        let name_lower = name.to_lowercase();
        let is_dedicated = vram_mb >= 512
            && !name_lower.contains("intel")
            && !name_lower.contains("microsoft")
            && !name_lower.contains("basic display");
        adapters.push(GpuAdapter {
            name,
            vram_mb,
            is_dedicated,
        });
    }

    Ok(adapters)
}

/// Accurate VRAM detection — tries nvidia-smi first (no 4 GB WMI cap), then WMI.
#[derive(Serialize, Clone, Debug)]
pub struct GpuVramDetail {
    pub name: String,
    pub dedicated_mb: u64,
    pub source: String, // "nvidia-smi" | "wmi"
}

#[tauri::command]
pub async fn get_vram_detail() -> Vec<GpuVramDetail> {
    // ── 1. nvidia-smi (NVIDIA only, but accurate — no 4 GB cap) ─────────────
    let mut nsmi = std::process::Command::new("nvidia-smi");
    nsmi.args([
        "--query-gpu=name,memory.total",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(windows)]
    nsmi.creation_flags(CREATE_NO_WINDOW);
    if let Ok(out) = nsmi.output() {
        let text = String::from_utf8_lossy(&out.stdout);
        let gpus: Vec<GpuVramDetail> = text
            .lines()
            .filter_map(|line| {
                // output: "NVIDIA GeForce RTX 4080, 16376"
                let line = line.trim();
                let pos = line.rfind(',')?;
                let name = line[..pos].trim().to_string();
                let mb: u64 = line[pos + 1..].trim().parse().ok()?;
                if mb == 0 {
                    return None;
                }
                Some(GpuVramDetail {
                    name,
                    dedicated_mb: mb,
                    source: "nvidia-smi".into(),
                })
            })
            .collect();
        if !gpus.is_empty() {
            return gpus;
        }
    }

    // ── 2. WMI fallback (all vendors — note: caps at 4 096 MB for big cards) ─
    let mut wmi = std::process::Command::new("powershell");
    wmi.args([
        "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
        "-Command",
        "Get-CimInstance Win32_VideoController | ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }",
    ]);
    #[cfg(windows)]
    wmi.creation_flags(CREATE_NO_WINDOW);
    if let Ok(out) = wmi.output() {
        let text = String::from_utf8_lossy(&out.stdout);
        return text
            .lines()
            .filter_map(|line| {
                let mut parts = line.splitn(2, '|');
                let name = parts.next()?.trim().to_string();
                let bytes: u64 = parts.next()?.trim().parse().ok()?;
                let mb = bytes / (1024 * 1024);
                if name.is_empty() || mb < 256 {
                    return None;
                }
                let nl = name.to_lowercase();
                if nl.contains("microsoft") || nl.contains("basic display") {
                    return None;
                }
                Some(GpuVramDetail {
                    name,
                    dedicated_mb: mb,
                    source: "wmi".into(),
                })
            })
            .collect();
    }

    vec![]
}

/// Read the current GPU preference for this executable (0/1/2).
#[tauri::command]
pub async fn get_gpu_preference() -> Result<u32, String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let exe_path = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey(r"Software\Microsoft\DirectX\UserGpuPreferences") {
            let val: String = key.get_value(&exe_path).unwrap_or_default();
            // format: "GpuPreference=2;"
            if let Some(inner) = val.strip_prefix("GpuPreference=") {
                if let Some(digit) = inner.strip_suffix(";") {
                    if let Ok(n) = digit.parse::<u32>() {
                        return Ok(n);
                    }
                }
            }
        }
    }
    Ok(0)
}

/// Set the GPU preference for this executable.
/// preference: 0=default (removes entry), 1=power saving, 2=high performance.
#[tauri::command]
pub async fn set_gpu_preference(preference: u32) -> Result<(), String> {
    if preference > 2 {
        return Err(
            "Invalid value — must be 0 (default), 1 (power saving), or 2 (high performance)."
                .into(),
        );
    }

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let exe_path = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(r"Software\Microsoft\DirectX\UserGpuPreferences")
            .map_err(|e| format!("Registry access failed: {}", e))?;

        if preference == 0 {
            let _ = key.delete_value(&exe_path); // restore Windows default
        } else {
            let value = format!("GpuPreference={};", preference);
            key.set_value(&exe_path, &value)
                .map_err(|e| format!("Failed to write registry: {}", e))?;
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = preference;
    }

    Ok(())
}
