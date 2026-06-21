// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! lockfile.rs — Phase 5B: Workflow Version Pinning
//! ==================================================
//! Pins the exact Python dependency versions that produced a known-good
//! generation run for each local server (music, video, voice, etc.).
//!
//! Lockfiles live at:  ~/.more_ai/locks/{server_name}.lock.json
//!
//! On "Lock Now":  capture current pip versions + SHA-256 of requirements
//! On app startup: compare running versions against the lockfile
//!   → DRIFT detected: surface banner with Restore / Update / Ignore options
//! On "Restore":   dev builds can pip install the exact pinned versions.
//!                 Release builds must use bundled runtime zips instead.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LockedPackage {
    pub name: String,
    pub version: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ServerLockfile {
    pub server: String,
    pub locked_at: String,
    pub packages: Vec<LockedPackage>,
    /// SHA-256 of the canonical sorted "name==version\n" requirements string
    pub requirements_hash: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct DriftReport {
    pub server: String,
    pub has_lockfile: bool,
    pub has_drift: bool,
    pub drifted_packages: Vec<PackageDrift>,
    pub missing_packages: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PackageDrift {
    pub name: String,
    pub locked: String,
    pub current: String,
}

// ─────────────────────────────────────────────
// Known server package manifests
// ─────────────────────────────────────────────

fn packages_for_server(server: &str) -> Vec<&'static str> {
    match server {
        "musicgen_server" => vec!["fastapi", "uvicorn", "pydantic", "torch", "torchaudio"],
        "voice_server" => vec!["fastapi", "uvicorn", "pydantic", "torch"],
        "video_server" => vec!["fastapi", "uvicorn", "pydantic", "torch"],
        "sfx_server" => vec!["fastapi", "uvicorn", "pydantic"],
        _ => vec!["fastapi", "uvicorn", "pydantic"],
    }
}

const KNOWN_SERVERS: &[&str] = &[
    "musicgen_server",
    "voice_server",
    "video_server",
    "sfx_server",
];

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn locks_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".more_ai")
        .join("locks")
}

fn lock_path(server: &str) -> PathBuf {
    locks_dir().join(format!("{}.lock.json", server))
}

fn hash_requirements(packages: &[LockedPackage]) -> String {
    use sha2::{Digest, Sha256};
    let mut sorted = packages.to_vec();
    sorted.sort_by(|a, b| a.name.cmp(&b.name));
    let req_str: String = sorted
        .iter()
        .map(|p| format!("{}=={}\n", p.name, p.version))
        .collect();
    let mut h = Sha256::new();
    h.update(req_str.as_bytes());
    hex::encode(h.finalize())
}

/// Run `python -m pip show <packages>` and parse the version for each.
fn pip_show_versions(packages: &[&str]) -> HashMap<String, String> {
    let mut result = HashMap::new();

    let out = std::process::Command::new("python")
        .args({
            let mut a = vec!["-m", "pip", "show"];
            a.extend_from_slice(packages);
            a
        })
        .env("PYTHONUTF8", "1")
        .output();

    let text = match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).to_string(),
        Err(_) => {
            // Try python3 as fallback
            if let Ok(o) = std::process::Command::new("python3")
                .args({
                    let mut a = vec!["-m", "pip", "show"];
                    a.extend_from_slice(packages);
                    a
                })
                .env("PYTHONUTF8", "1")
                .output()
            {
                String::from_utf8_lossy(&o.stdout).to_string()
            } else {
                return result;
            }
        }
    };

    let mut current_name = String::new();
    for line in text.lines() {
        if let Some(name) = line.strip_prefix("Name: ") {
            current_name = name.trim().to_lowercase();
        } else if let Some(ver) = line.strip_prefix("Version: ") {
            if !current_name.is_empty() {
                result.insert(current_name.clone(), ver.trim().to_string());
                current_name.clear();
            }
        }
    }
    result
}

#[cfg(debug_assertions)]
fn python_cmd() -> &'static str {
    if std::process::Command::new("python")
        .args(["--version"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        "python"
    } else {
        "python3"
    }
}

// ─────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────

/// Capture the current pip versions for a server and write its lockfile.
#[tauri::command]
pub async fn lock_server_deps(server: String) -> Result<ServerLockfile, String> {
    let pkg_names = packages_for_server(&server);
    let installed = pip_show_versions(&pkg_names);

    let packages: Vec<LockedPackage> = pkg_names
        .iter()
        .map(|name| LockedPackage {
            name: name.to_string(),
            version: installed
                .get(*name)
                .cloned()
                .unwrap_or_else(|| "unknown".into()),
        })
        .collect();

    let hash = hash_requirements(&packages);
    let lockfile = ServerLockfile {
        server: server.clone(),
        locked_at: chrono::Utc::now().to_rfc3339(),
        packages,
        requirements_hash: hash,
    };

    std::fs::create_dir_all(locks_dir())
        .map_err(|e| format!("Cannot create locks directory: {e}"))?;

    let json =
        serde_json::to_string_pretty(&lockfile).map_err(|e| format!("Serialize error: {e}"))?;

    std::fs::write(lock_path(&server), json).map_err(|e| format!("Cannot write lockfile: {e}"))?;

    Ok(lockfile)
}

/// Read a lockfile for a server. Returns None if not yet locked.
#[tauri::command]
pub async fn get_lock_status(server: String) -> Option<ServerLockfile> {
    let path = lock_path(&server);
    let content = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str(&content).ok()
}

/// Check whether current pip versions differ from the lockfile.
#[tauri::command]
pub async fn check_server_drift(server: String) -> DriftReport {
    let path = lock_path(&server);

    let lockfile: Option<ServerLockfile> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());

    let Some(lock) = lockfile else {
        return DriftReport {
            server,
            has_lockfile: false,
            has_drift: false,
            drifted_packages: vec![],
            missing_packages: vec![],
        };
    };

    let locked_map: HashMap<String, String> = lock
        .packages
        .iter()
        .map(|p| (p.name.clone(), p.version.clone()))
        .collect();

    let pkg_names: Vec<&str> = lock.packages.iter().map(|p| p.name.as_str()).collect();
    let current = pip_show_versions(&pkg_names);

    let mut drifted = vec![];
    let mut missing = vec![];

    for pkg in &lock.packages {
        match current.get(&pkg.name) {
            Some(v) if v != &pkg.version => drifted.push(PackageDrift {
                name: pkg.name.clone(),
                locked: pkg.version.clone(),
                current: v.clone(),
            }),
            None => missing.push(pkg.name.clone()),
            _ => {}
        }
    }
    let _ = locked_map;

    let has_drift = !drifted.is_empty() || !missing.is_empty();
    DriftReport {
        server,
        has_lockfile: true,
        has_drift,
        drifted_packages: drifted,
        missing_packages: missing,
    }
}

/// Check drift for all known servers at once (called on app startup).
#[tauri::command]
pub async fn check_all_server_drift() -> Vec<DriftReport> {
    let mut reports = vec![];
    for server in KNOWN_SERVERS {
        reports.push(check_server_drift(server.to_string()).await);
    }
    reports
}

/// Restore locked dependency versions via pip install.
#[tauri::command]
pub async fn restore_locked_deps(server: String) -> Result<(), String> {
    #[cfg(not(debug_assertions))]
    {
        let _ = server;
        return Err("Dependency restore through pip is disabled in production builds. Rebuild the bundled Python runtime zips with scripts/build-release.ps1 instead.".to_string());
    }

    #[cfg(debug_assertions)]
    {
        let path = lock_path(&server);
        let content = std::fs::read_to_string(&path)
            .map_err(|_| format!("No lockfile found for '{}'. Lock first.", server))?;

        let lock: ServerLockfile =
            serde_json::from_str(&content).map_err(|e| format!("Lockfile parse error: {e}"))?;

        let pinned: Vec<String> = lock
            .packages
            .iter()
            .filter(|p| p.version != "unknown")
            .map(|p| format!("{}=={}", p.name, p.version))
            .collect();

        if pinned.is_empty() {
            return Err("No pinned versions to restore.".into());
        }

        let py = python_cmd();
        let mut args = vec!["-m", "pip", "install", "--quiet"];
        let pinned_refs: Vec<&str> = pinned.iter().map(|s| s.as_str()).collect();
        args.extend_from_slice(&pinned_refs);

        let status = std::process::Command::new(py)
            .args(&args)
            .env("PYTHONUTF8", "1")
            .status()
            .map_err(|e| format!("pip error: {e}"))?;

        if !status.success() {
            return Err(format!(
                "pip install failed for '{}' locked versions.",
                server
            ));
        }

        Ok(())
    }
}
