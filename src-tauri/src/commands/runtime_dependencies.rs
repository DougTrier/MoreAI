//! Runtime and dependency contract status.
//!
//! This command turns the release dependency manifest into a live report so
//! Settings can say what is ready, what is missing, and what action fixes it.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const FALLBACK_DEPENDENCY_MANIFEST: &str = include_str!("../../resources/dependency_manifest.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct DependencyManifestEntry {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub category: String,
    pub ownership_mode: String,
    pub ownership_label: String,
    pub bundled: bool,
    pub managed: bool,
    pub required_for: Vec<String>,
    pub setup_action: Option<String>,
    pub repair_action: Option<String>,
    pub license_notes: Option<String>,
    pub missing_user_message: String,
}

impl Default for DependencyManifestEntry {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            kind: String::new(),
            category: String::new(),
            ownership_mode: String::new(),
            ownership_label: String::new(),
            bundled: false,
            managed: false,
            required_for: Vec::new(),
            setup_action: None,
            repair_action: None,
            license_notes: None,
            missing_user_message: String::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct DependencyManifest {
    pub version: String,
    pub last_updated: String,
    pub release_goal: String,
    pub dependencies: Vec<DependencyManifestEntry>,
}

impl Default for DependencyManifest {
    fn default() -> Self {
        Self {
            version: "unknown".into(),
            last_updated: String::new(),
            release_goal: String::new(),
            dependencies: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeDependencyStatus {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub category: String,
    pub ownership_mode: String,
    pub ownership_label: String,
    pub status: String,
    pub installed: bool,
    pub bundled: bool,
    pub managed: bool,
    pub running: bool,
    pub detected_path: Option<String>,
    pub installer_path: Option<String>,
    pub port: Option<u16>,
    pub setup_action: Option<String>,
    pub repair_action: Option<String>,
    pub required_for: Vec<String>,
    pub details: String,
    pub missing_user_message: String,
    pub license_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeDependencyReport {
    pub generated_at: String,
    pub manifest_version: String,
    pub manifest_last_updated: String,
    pub manifest_source: String,
    pub summary: String,
    pub installed_count: usize,
    pub missing_count: usize,
    pub warning_count: usize,
    pub dependencies: Vec<RuntimeDependencyStatus>,
}

#[tauri::command]
pub async fn list_runtime_dependency_status(
    app: AppHandle,
) -> Result<RuntimeDependencyReport, String> {
    let (manifest, source) = load_dependency_manifest(&app)?;
    let hardware = super::hardware_scanner::get_hardware_scan(app.clone()).await;
    let mut dependencies = Vec::new();

    for entry in manifest.dependencies {
        dependencies.push(resolve_dependency_status(&app, entry, &hardware).await);
    }

    let installed_count = dependencies.iter().filter(|d| d.installed).count();
    let missing_count = dependencies
        .iter()
        .filter(|d| !d.installed && d.status == "missing")
        .count();
    let warning_count = dependencies
        .iter()
        .filter(|d| d.status == "warning")
        .count();
    let summary = format!(
        "{installed_count} ready, {missing_count} missing, {warning_count} need attention."
    );

    Ok(RuntimeDependencyReport {
        generated_at: chrono::Utc::now().to_rfc3339(),
        manifest_version: manifest.version,
        manifest_last_updated: manifest.last_updated,
        manifest_source: source,
        summary,
        installed_count,
        missing_count,
        warning_count,
        dependencies,
    })
}

async fn resolve_dependency_status(
    app: &AppHandle,
    entry: DependencyManifestEntry,
    hardware: &super::hardware_scanner::HardwareScan,
) -> RuntimeDependencyStatus {
    let mut status = "missing".to_string();
    let mut installed = false;
    let mut running = false;
    let mut detected_path: Option<PathBuf> = None;
    let mut installer_path: Option<PathBuf> = None;
    let mut port = None;
    let mut details = entry.missing_user_message.clone();

    match entry.id.as_str() {
        "ollama_runtime" => {
            detected_path = find_ollama_exe();
            installer_path = find_ollama_installer(app);
            match super::ollama::check_ollama_status().await {
                Ok(value) if value == "running" => {
                    status = "running".into();
                    installed = true;
                    running = true;
                    port = Some(11434);
                    details = "Managed external Ollama is running and can serve local models. More AI controls startup and repair, but Ollama is not bundled in this installer.".into();
                }
                Ok(value) if value == "installed_not_running" => {
                    status = "warning".into();
                    installed = true;
                    details = "Managed external Ollama is installed but not running. Launch it from More AI; the separate Ollama desktop app does not need to be opened.".into();
                }
                _ if detected_path.is_some() => {
                    status = "warning".into();
                    installed = true;
                    details =
                        "Managed external Ollama was found, but the local service is not responding yet. More AI can repair or relaunch it, but it is not a bundled engine."
                            .into();
                }
                _ => {}
            }
        }
        "llama_cpp_bitnet_runtime" => {
            let bitnet = super::bitnet_server::get_bitnet_engine_status(app.clone());
            detected_path = find_bitnet_engine(app);
            installed = bitnet.installed || detected_path.is_some();
            running = bitnet.running;
            port = Some(bitnet.port);
            status = if running {
                "running".into()
            } else if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if running {
                format!(
                    "Bundled More AI llama.cpp / BitNet engine is running on port {}.",
                    bitnet.port
                )
            } else if installed {
                "Bundled More AI llama.cpp / BitNet engine is installed and ready to start when a GGUF model is loaded.".into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "embedded_python" => {
            let zip = find_resource_path(app, "python_env.zip");
            let extracted = app
                .path()
                .app_data_dir()
                .ok()
                .map(|p| {
                    p.join("python_embed").join(if cfg!(windows) {
                        "python.exe"
                    } else {
                        "bin/python"
                    })
                })
                .filter(|p| p.exists());
            detected_path = extracted.or_else(|| zip.clone());
            installed = detected_path.is_some();
            status = if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if let Some(path) = zip {
                format!("Bundled Python archive found at {}.", path.display())
            } else {
                entry.missing_user_message.clone()
            };
        }
        "python_wheels" => {
            let site_packages = app
                .path()
                .app_data_dir()
                .ok()
                .map(|p| p.join("python_embed").join("Lib").join("site-packages"))
                .filter(|p| p.exists());
            let zip = find_resource_path(app, "python_env.zip");
            detected_path = site_packages.or(zip);
            installed = detected_path.is_some();
            status = if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if installed {
                "Reviewed Python wheelhouse is present or bundled in python_env.zip.".into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "dugbee_voice_assets" => {
            running = super::bee_tts::bee_tts_status().await;
            port = Some(super::bee_tts::bee_tts_port());
            detected_path = find_dugbee_voice_asset(app);
            installed = running || detected_path.is_some();
            status = if running {
                "running".into()
            } else if installed {
                "warning".into()
            } else {
                "missing".into()
            };
            details = if running {
                "DugBee Local TTS is healthy and ready for polished speech.".into()
            } else if installed {
                "DugBee voice assets exist, but the local TTS service is still warming or stopped."
                    .into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "ffmpeg_media_tools" => {
            detected_path = find_resource_path(app, "ffmpeg")
                .or_else(|| find_resource_path(app, "ffmpeg.exe"))
                .or_else(find_managed_ffmpeg)
                .or_else(|| {
                    find_path_on_env(if cfg!(windows) {
                        "ffmpeg.exe"
                    } else {
                        "ffmpeg"
                    })
                });
            installed = detected_path.is_some();
            status = if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if installed {
                "FFmpeg/media tooling was found for recording, extraction, and export workflows."
                    .into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "ace_step_music_runtime" => {
            let zip = find_resource_path(app, "python_music_env.zip");
            let extracted = app
                .path()
                .app_data_dir()
                .ok()
                .map(|p| {
                    p.join("python_music_embed").join(if cfg!(windows) {
                        "python.exe"
                    } else {
                        "bin/python"
                    })
                })
                .filter(|p| p.exists());
            detected_path = extracted.or_else(|| zip.clone());
            installed = detected_path.is_some();
            status = if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if let Some(path) = zip {
                format!(
                    "Bundled ACE-Step music runtime archive found at {}.",
                    path.display()
                )
            } else {
                entry.missing_user_message.clone()
            };
        }
        "playwright_browsers" => {
            let bundled_zip = find_resource_path(app, "playwright_browsers.zip");
            let supplemental_dir = app
                .path()
                .app_data_dir()
                .ok()
                .map(|p| p.join("playwright_browsers"))
                .filter(|p| p.exists());
            detected_path = bundled_zip.clone().or(supplemental_dir.clone());
            installed = detected_path.is_some();
            status = if installed {
                "ready".into()
            } else {
                "missing".into()
            };
            details = if bundled_zip.is_some() {
                "Bundled browser automation runtime is available for offline bridge checks.".into()
            } else if supplemental_dir.is_some() {
                "Supplemental browser automation runtime is installed in the More AI app data folder."
                    .into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "webview2_bootstrapper" => {
            installer_path = find_webview2_installer(app);
            installed = true;
            status = if installer_path.is_some() {
                "ready".into()
            } else {
                "warning".into()
            };
            details = if let Some(path) = &installer_path {
                format!(
                    "WebView2 is active and the offline bootstrapper is bundled at {}.",
                    path.display()
                )
            } else {
                "WebView2 is active because More AI is running. Bundle the bootstrapper for clean offline Windows installs.".into()
            };
        }
        "comfyui_image_runner" => {
            running = super::image_editor::image_server_health().await;
            detected_path = find_comfyui_dir().or_else(|| find_resource_path(app, "comfyui"));
            installed = running || detected_path.is_some();
            port = running.then_some(7871);
            status = if running {
                "running".into()
            } else if installed {
                "warning".into()
            } else {
                "missing".into()
            };
            details = if running {
                "More AI image sidecar is running. Local image generation can use supported runners and models.".into()
            } else if detected_path.is_some() {
                "A local image runner folder was found, but More AI has not verified a runnable image service yet.".into()
            } else {
                entry.missing_user_message.clone()
            };
        }
        "gpu_acceleration_guidance" => {
            installed = true;
            status = "ready".into();
            detected_path = find_gpu_tool();
            details = describe_gpu_guidance(hardware, detected_path.as_ref());
        }
        _ => {}
    }

    let ownership_mode = if entry.ownership_mode.trim().is_empty() {
        derive_ownership_mode(&entry)
    } else {
        entry.ownership_mode.clone()
    };
    let ownership_label = if entry.ownership_label.trim().is_empty() {
        ownership_label_for(&ownership_mode)
    } else {
        entry.ownership_label.clone()
    };

    RuntimeDependencyStatus {
        id: entry.id,
        label: entry.label,
        kind: entry.kind,
        category: entry.category,
        ownership_mode,
        ownership_label,
        status,
        installed,
        bundled: entry.bundled,
        managed: entry.managed,
        running,
        detected_path: detected_path.map(|p| p.to_string_lossy().to_string()),
        installer_path: installer_path.map(|p| p.to_string_lossy().to_string()),
        port,
        setup_action: entry.setup_action,
        repair_action: entry.repair_action,
        required_for: entry.required_for,
        details,
        missing_user_message: entry.missing_user_message,
        license_notes: entry.license_notes,
    }
}

fn derive_ownership_mode(entry: &DependencyManifestEntry) -> String {
    match (entry.bundled, entry.managed) {
        (true, true) => "bundled_more_ai".to_string(),
        (true, false) => "host_platform".to_string(),
        (false, true) => "managed_external".to_string(),
        (false, false) => "guided_external".to_string(),
    }
}

fn ownership_label_for(mode: &str) -> String {
    match mode {
        "bundled_more_ai" => "Bundled More AI runtime",
        "managed_external" => "Managed external runtime",
        "guided_external" => "Guided external setup",
        "inventory_only" => "Inventory-only guidance",
        "host_platform" => "Host platform fallback",
        "bundled_or_managed" => "Bundled or managed runtime",
        "bundled_bootstrapper" => "Bundled bootstrapper",
        _ => "Runtime dependency",
    }
    .to_string()
}

fn load_dependency_manifest(app: &AppHandle) -> Result<(DependencyManifest, String), String> {
    if let Ok(app_data) = app.path().app_data_dir() {
        let current = app_data.join("dependency_manifest.current.json");
        if let Some(parsed) = read_manifest_file(&current)? {
            return Ok((parsed, current.to_string_lossy().to_string()));
        }
    }

    if let Some(path) = find_resource_path(app, "dependency_manifest.json") {
        if let Some(parsed) = read_manifest_file(&path)? {
            return Ok((parsed, path.to_string_lossy().to_string()));
        }
    }

    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("dependency_manifest.json");
    if let Some(parsed) = read_manifest_file(&dev)? {
        return Ok((parsed, dev.to_string_lossy().to_string()));
    }

    serde_json::from_str::<DependencyManifest>(FALLBACK_DEPENDENCY_MANIFEST)
        .map(|manifest| {
            (
                manifest,
                "compiled fallback dependency manifest".to_string(),
            )
        })
        .map_err(|e| format!("Cannot parse dependency manifest fallback: {e}"))
}

fn read_manifest_file(path: &Path) -> Result<Option<DependencyManifest>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Cannot read dependency manifest {}: {e}", path.display()))?;
    let manifest = serde_json::from_str::<DependencyManifest>(&raw)
        .map_err(|e| format!("Cannot parse dependency manifest {}: {e}", path.display()))?;
    Ok(Some(manifest))
}

fn find_resource_path(app: &AppHandle, rel: &str) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|p| p.join(rel))
        .filter(|p| p.exists())
        .or_else(|| {
            let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join(rel);
            dev.exists().then_some(dev)
        })
}

fn find_first_existing(paths: Vec<PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|p| p.exists())
}

fn find_path_on_env(file_name: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|p| p.join(file_name))
            .find(|p| p.exists())
    })
}

fn find_ollama_exe() -> Option<PathBuf> {
    find_path_on_env(if cfg!(windows) {
        "ollama.exe"
    } else {
        "ollama"
    })
    .or_else(|| {
        #[cfg(target_os = "windows")]
        {
            let local = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .map(|p| p.join("Programs").join("Ollama").join("ollama.exe"));
            let program_files = std::env::var_os("ProgramFiles")
                .map(PathBuf::from)
                .map(|p| p.join("Ollama").join("ollama.exe"));
            let program_files_x86 = std::env::var_os("ProgramFiles(x86)")
                .map(PathBuf::from)
                .map(|p| p.join("Ollama").join("ollama.exe"));
            return find_first_existing(
                vec![local, program_files, program_files_x86]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>(),
            );
        }
        #[cfg(target_os = "macos")]
        {
            return find_first_existing(vec![
                PathBuf::from("/usr/local/bin/ollama"),
                PathBuf::from("/opt/homebrew/bin/ollama"),
                PathBuf::from("/Applications/Ollama.app"),
            ]);
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            None
        }
    })
}

fn find_ollama_installer(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(app_data) = app.path().app_data_dir() {
        candidates.push(app_data.join("installers").join("OllamaSetup.exe"));
        candidates.push(app_data.join("downloads").join("OllamaSetup.exe"));
    }
    candidates.push(std::env::temp_dir().join("OllamaSetup.exe"));
    find_first_existing(candidates)
}

fn find_bitnet_engine(app: &AppHandle) -> Option<PathBuf> {
    find_resource_path(app, "bitnet_engine").or_else(|| {
        dirs::home_dir()
            .map(|h| h.join(".more_ai").join("bitnet_engine"))
            .filter(|p| p.exists())
    })
}

fn find_managed_ffmpeg() -> Option<PathBuf> {
    dirs::home_dir()
        .map(|h| {
            h.join(".more_ai").join("ffmpeg").join(if cfg!(windows) {
                "ffmpeg.exe"
            } else {
                "ffmpeg"
            })
        })
        .filter(|p| p.exists())
}

fn find_dugbee_voice_asset(app: &AppHandle) -> Option<PathBuf> {
    let manifest_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_root
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or(manifest_root);
    let mut candidates = vec![repo_root.join("bee_server.py")];
    if let Ok(app_data) = app.path().app_data_dir() {
        candidates.push(app_data.join("bee_server.py"));
        candidates.push(app_data.join("voices"));
    }
    find_first_existing(candidates)
}

fn find_webview2_installer(app: &AppHandle) -> Option<PathBuf> {
    find_resource_path(app, "MicrosoftEdgeWebView2RuntimeInstallerX64.exe")
        .or_else(|| find_resource_path(app, "MicrosoftEdgeWebview2Setup.exe"))
}

fn find_comfyui_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("ComfyUI"));
        candidates.push(home.join("Documents").join("ComfyUI"));
        candidates.push(home.join("Desktop").join("ComfyUI"));
        candidates.push(
            home.join("AppData")
                .join("Local")
                .join("Programs")
                .join("ComfyUI"),
        );
    }
    if cfg!(windows) {
        candidates.push(PathBuf::from("C:\\ComfyUI"));
        candidates.push(PathBuf::from("C:\\AI\\ComfyUI"));
    }
    find_first_existing(candidates)
}

fn find_gpu_tool() -> Option<PathBuf> {
    find_path_on_env(if cfg!(windows) {
        "nvidia-smi.exe"
    } else {
        "nvidia-smi"
    })
    .or_else(|| find_path_on_env("rocminfo"))
    .or_else(|| find_path_on_env("clinfo"))
}

fn describe_gpu_guidance(
    hardware: &super::hardware_scanner::HardwareScan,
    detected_tool: Option<&PathBuf>,
) -> String {
    let gpu_label = if hardware.gpus.is_empty() {
        "No dedicated GPU was detected.".to_string()
    } else {
        let names = hardware
            .gpus
            .iter()
            .map(|g| format!("{} ({} MB VRAM)", g.name, g.vram_mb))
            .collect::<Vec<_>>()
            .join(", ");
        format!("Detected GPU hardware: {names}.")
    };
    let tool_label = detected_tool
        .map(|p| format!(" Acceleration diagnostic tool found at {}.", p.display()))
        .unwrap_or_else(|| {
            " No vendor acceleration diagnostic tool was found on PATH; More AI will prefer CPU-safe models or hosted APIs when needed.".to_string()
        });
    format!(
        "{} Tier: {}. Best VRAM: {} MB.{}",
        gpu_label, hardware.capability_tier, hardware.best_vram_mb, tool_label
    )
}
