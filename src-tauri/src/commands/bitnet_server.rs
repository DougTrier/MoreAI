// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! bitnet_server.rs — BitNet engine lifecycle management
//! ======================================================
//! Downloads, starts, and stops the bitnet.cpp `llama-server` binary.
//! BitNet b1.58 GGUF models use custom ternary quantization that Ollama's
//! llama.cpp fork cannot execute — they require Microsoft's bitnet.cpp engine.
//!
//! INSTALL PATH
//! ------------
//!   Engine: ~/.more_ai/bitnet_engine/llama-server.exe
//!   Models: ~/.more_ai/models/bitnet/<local_name>.gguf  (written by hf_download.rs)
//!
//! PORT / HEALTH
//! -------------
//!   Port : 11435
//!   Health: GET http://localhost:11435/health
//!   Chat  : POST http://localhost:11435/v1/chat/completions  (OpenAI-compatible)
//!
//! EVENTS
//! ------
//!   bitnet:status           { running: bool, model: Option<String> }
//!   bitnet:log              { line: String }
//!   bitnet:install_progress { stage: String, pct: u8 }

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command as TokioCmd;

/// Preferred port for the BitNet engine. If this port is occupied by a foreign
/// process at startup, `start_bitnet_server` will try the next ports in sequence
/// (up to BITNET_PORT + PORT_SEARCH_RANGE − 1) and bind to the first free one.
pub const BITNET_PORT: u16 = 11435; // preferred; will step up to 11444 if occupied
const PORT_SEARCH_RANGE: u16 = 10;
#[cfg(target_os = "windows")]
const SERVER_EXE_NAME: &str = "llama-server.exe";
#[cfg(not(target_os = "windows"))]
const SERVER_EXE_NAME: &str = "llama-server";

const CPP_GPU_PREFERRED_THRESHOLD_B: f32 = 5.0;
const LARGE_CPP_GPU_THRESHOLD_B: f32 = 8.0;
const LARGE_CPP_FILE_FALLBACK_MB: u64 = 5_500;
const LLAMA_CPP_GPU_OFFLOAD_LAYERS: u32 = 999;
const LLAMA_CPP_CHAT_READY_TIMEOUT_SECS: u64 = 180;
const LLAMA_CPP_LOAD_PREFERENCE_KEY: &str = "llama_cpp_load_preference";
const BITNET_ENGINE_ZIP_NAME: &str = "bitnet_engine.zip";
const MAX_ENGINE_ARCHIVE_ENTRIES: usize = 1_000;
const MAX_ENGINE_ENTRY_UNCOMPRESSED_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ENGINE_ARCHIVE_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;

// AUDIT-CRIT-017 fix: replaced std::sync::Mutex statics with lock-free atomics
// and std::sync::RwLock to eliminate the risk of blocking Tokio worker threads.
//
// ENGINE_PID: AtomicU32 — 0 = no engine running, non-zero = OS process ID
// ACTUAL_PORT: AtomicU16 — current bound port; reset to BITNET_PORT on stop
// CURRENT_MODEL: RwLock — guards never cross .await; reads take shared lock only
static ENGINE_PID: AtomicU32 = AtomicU32::new(0);
static USER_STOPPED: AtomicBool = AtomicBool::new(true);
static ACTUAL_PORT: AtomicU16 = AtomicU16::new(BITNET_PORT);
static CURRENT_MODEL: std::sync::OnceLock<std::sync::RwLock<Option<String>>> =
    std::sync::OnceLock::new();
static START_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

fn model_lock() -> &'static std::sync::RwLock<Option<String>> {
    CURRENT_MODEL.get_or_init(|| std::sync::RwLock::new(None))
}

fn start_lock() -> &'static tokio::sync::Mutex<()> {
    START_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

// ── Path helpers ──────────────────────────────────────────────────────────────

fn engine_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".more_ai")
        .join("bitnet_engine")
}

fn server_exe() -> PathBuf {
    engine_dir().join(SERVER_EXE_NAME)
}

fn engine_resource_stamp_file() -> PathBuf {
    engine_dir().join(".more_ai_bitnet_engine_resource_stamp")
}

/// Locates the source directory holding the bundled llama-server binary.
///
/// Lookup order:
///   1. Production path — `{resource_dir}/bitnet_engine/`
///      Populated by Tauri's bundle process from the `--config` injection in
///      `build-release.ps1`. This is where the binary lives after install.
///   2. Dev fallback — `{CARGO_MANIFEST_DIR}/resources/bitnet_engine/`
///      `build-release.ps1` step 5 downloads the engine here.
///      Once the build script has been run once, dev builds detect the
///      engine automatically and the user never sees "Not Installed".
fn bundled_engine_dir(app: &AppHandle) -> Option<PathBuf> {
    // 1. Production / already-bundled path
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("bitnet_engine");
        if p.join(SERVER_EXE_NAME).exists() {
            return Some(p);
        }
    }
    // 2. Dev fallback: check the source resources/ directory at compile-time path
    #[cfg(debug_assertions)]
    {
        let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("bitnet_engine");
        if p.join(SERVER_EXE_NAME).exists() {
            return Some(p);
        }
    }
    None
}

fn bundled_engine_zip_path(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join(BITNET_ENGINE_ZIP_NAME);
        if p.exists() {
            return Some(p);
        }
    }
    #[cfg(debug_assertions)]
    {
        let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(BITNET_ENGINE_ZIP_NAME);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn bundled_engine_available(app: &AppHandle) -> bool {
    bundled_engine_dir(app).is_some() || bundled_engine_zip_path(app).is_some()
}

fn resource_stamp(path: &Path, prefix: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or_default();
    Some(format!("{prefix}:{}:{modified}", meta.len()))
}

fn bundled_engine_stamp(app: &AppHandle) -> Option<String> {
    if let Some(zip_path) = bundled_engine_zip_path(app) {
        return resource_stamp(&zip_path, "zip");
    }
    let dir = bundled_engine_dir(app)?;
    let mut file_count = 0_u64;
    let mut total_bytes = 0_u64;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                file_count += 1;
                total_bytes = total_bytes.saturating_add(meta.len());
            }
        }
    }
    Some(format!("dir:{file_count}:{total_bytes}"))
}

fn extracted_engine_matches_bundle(app: &AppHandle) -> bool {
    if !server_exe().exists() {
        return false;
    }
    let Some(expected) = bundled_engine_stamp(app) else {
        return true;
    };
    std::fs::read_to_string(engine_resource_stamp_file())
        .map(|stored| stored.trim() == expected)
        .unwrap_or(false)
}

/// Copy the bundled BitNet engine resource into the local install directory
/// (`~/.more_ai/bitnet_engine/`). Full offline installers use a compressed
/// `bitnet_engine.zip`; standard builds may still ship the loose resource dir.
fn extract_bundled_engine(app: &AppHandle) -> Result<(), String> {
    if let Some(zip_path) = bundled_engine_zip_path(app) {
        if zip_path.exists() {
            let dest_dir = engine_dir();
            std::fs::create_dir_all(&dest_dir)
                .map_err(|e| format!("Cannot create engine directory: {e}"))?;
            extract_bundled_engine_zip(&zip_path, &dest_dir)?;
            finalize_extracted_engine(app)?;
            return Ok(());
        }
    }

    let src_dir = bundled_engine_dir(app)
        .ok_or_else(|| "No bundled engine found in resources. Run scripts/build-release.ps1 (or scripts/download-bitnet-engine.ps1 for dev) to download the engine binary.".to_string())?;
    if !src_dir.exists() {
        return Err("No bundled engine found in resources.".to_string());
    }

    let dest_dir = engine_dir();
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Cannot create engine directory: {e}"))?;

    for entry in
        std::fs::read_dir(&src_dir).map_err(|e| format!("Cannot read bundled engine: {e}"))?
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let dest = dest_dir.join(entry.file_name());
        std::fs::copy(entry.path(), &dest).map_err(|e| {
            format!(
                "Cannot extract {}: {e}",
                entry.file_name().to_string_lossy()
            )
        })?;
    }

    finalize_extracted_engine(app)
}

fn extract_bundled_engine_zip(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let archive_file = std::fs::File::open(zip_path)
        .map_err(|e| format!("Cannot open bundled BitNet engine archive: {e}"))?;
    let mut archive = zip::ZipArchive::new(archive_file)
        .map_err(|e| format!("Cannot read bundled BitNet engine archive: {e}"))?;

    if archive.len() > MAX_ENGINE_ARCHIVE_ENTRIES {
        return Err(format!(
            "Bundled BitNet engine archive has too many files: {}",
            archive.len()
        ));
    }

    let mut total_uncompressed = 0u64;
    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Cannot read bundled BitNet engine archive entry {idx}: {e}"))?;
        let entry_size = entry.size();
        if entry_size > MAX_ENGINE_ENTRY_UNCOMPRESSED_BYTES {
            return Err(format!(
                "Bundled BitNet engine archive entry is too large: {}",
                entry.name()
            ));
        }
        total_uncompressed = total_uncompressed
            .checked_add(entry_size)
            .ok_or_else(|| "Bundled BitNet engine archive is too large.".to_string())?;
        if total_uncompressed > MAX_ENGINE_ARCHIVE_UNCOMPRESSED_BYTES {
            return Err(
                "Bundled BitNet engine archive exceeds the release size guard.".to_string(),
            );
        }

        let Some(enclosed_name) = entry.enclosed_name() else {
            return Err(format!(
                "Bundled BitNet engine archive contains an unsafe path: {}",
                entry.name()
            ));
        };
        let out_path = dest_dir.join(enclosed_name);

        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)
                .map_err(|e| format!("Cannot create BitNet engine directory: {e}"))?;
            continue;
        }

        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create BitNet engine directory: {e}"))?;
        }
        let mut out_file = std::fs::File::create(&out_path)
            .map_err(|e| format!("Cannot extract {}: {e}", entry.name()))?;
        let copied = std::io::copy(&mut entry, &mut out_file)
            .map_err(|e| format!("Cannot extract {}: {e}", entry.name()))?;
        if copied > MAX_ENGINE_ENTRY_UNCOMPRESSED_BYTES {
            return Err(format!(
                "Bundled BitNet engine archive entry expanded too large: {}",
                entry.name()
            ));
        }
    }

    Ok(())
}

fn finalize_extracted_engine(app: &AppHandle) -> Result<(), String> {
    if !server_exe().exists() {
        return Err(format!(
            "Bundled BitNet engine extraction did not create {}.",
            SERVER_EXE_NAME
        ));
    }

    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let exe = server_exe();
        if exe.exists() {
            let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
        }
    }

    // Remove Windows SmartScreen "Mark of the Web" zone flag so the exe is
    // not silently blocked when launched by a non-interactive process.
    unblock_windows_exe(&server_exe());

    // If the bundle included a version.json it was already copied above.
    // Otherwise write a "bundled" marker so the update checker has a baseline.
    if !version_file().exists() {
        let _ = write_version_file("bundled");
    }

    if let Some(stamp) = bundled_engine_stamp(app) {
        let _ = std::fs::write(engine_resource_stamp_file(), stamp);
    }

    Ok(())
}

/// Returns the first port in [BITNET_PORT, BITNET_PORT+PORT_SEARCH_RANGE) that
/// has no listener. If all ports in the range are occupied, returns the preferred
/// port (the caller's bind attempt will then surface a clear OS error).
fn find_available_port() -> u16 {
    use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
    for port in BITNET_PORT..BITNET_PORT + PORT_SEARCH_RANGE {
        if TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)).is_ok() {
            return port;
        }
    }
    BITNET_PORT
}

#[derive(Debug, Clone)]
struct LlamaCppLaunchProfile {
    params_b: Option<f32>,
    model_size_mb: u64,
    load_preference: String,
    should_gpu_offload: bool,
    large_model_gpu_recommended: bool,
    has_gpu: bool,
    gpu_name: Option<String>,
    vram_total_mb: u32,
    vram_available_mb: u32,
    engine_has_gpu_backend: bool,
}

fn normalize_llama_cpp_load_preference(raw: Option<&str>) -> String {
    match raw.unwrap_or("auto").trim().to_lowercase().as_str() {
        "gpu" | "vram" | "gpu_vram" => "gpu".to_string(),
        "cpu" | "ram" | "cpu_ram" => "cpu".to_string(),
        "hybrid" | "gpu_ram" | "gpu+ram" => "hybrid".to_string(),
        "low_memory" | "low-memory" | "lowmemory" => "low_memory".to_string(),
        _ => "auto".to_string(),
    }
}

async fn read_llama_cpp_load_preference(app: &AppHandle, override_pref: Option<String>) -> String {
    let override_value = normalize_llama_cpp_load_preference(override_pref.as_deref());
    if override_value != "auto" {
        return override_value;
    }

    let Some(db_state) = app.try_state::<crate::AppState>() else {
        return "auto".to_string();
    };
    let stored =
        sqlx::query_scalar::<_, String>("SELECT value FROM app_config WHERE key = ? LIMIT 1")
            .bind(LLAMA_CPP_LOAD_PREFERENCE_KEY)
            .fetch_optional(&*db_state.pool)
            .await
            .ok()
            .flatten();
    normalize_llama_cpp_load_preference(stored.as_deref())
}

fn estimate_params_b_from_text(text: &str) -> Option<f32> {
    let re = regex::Regex::new(r"(?i)(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*b(?:[^a-z0-9]|$)").ok()?;
    let mut best: Option<f32> = None;
    for cap in re.captures_iter(text) {
        let Some(raw) = cap.get(1).map(|m| m.as_str()) else {
            continue;
        };
        let Ok(value) = raw.parse::<f32>() else {
            continue;
        };
        if !(0.5..=1000.0).contains(&value) {
            continue;
        }
        best = Some(match best {
            Some(current) => current.max(value),
            None => value,
        });
    }
    best
}

fn estimate_params_b(local_name: Option<&str>, model_path: &Path) -> Option<f32> {
    local_name
        .and_then(estimate_params_b_from_text)
        .or_else(|| {
            model_path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(estimate_params_b_from_text)
        })
        .or_else(|| {
            model_path
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(estimate_params_b_from_text)
        })
}

fn model_file_size_mb(model_path: &Path) -> u64 {
    std::fs::metadata(model_path)
        .map(|m| m.len() / 1024 / 1024)
        .unwrap_or(0)
}

fn engine_has_gpu_backend() -> bool {
    let Ok(entries) = std::fs::read_dir(engine_dir()) else {
        return false;
    };

    entries.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        name.contains("cuda")
            || name.contains("cublas")
            || name.contains("cudart")
            || name.contains("vulkan")
            || name.contains("kompute")
            || name.contains("hipblas")
            || name.contains("rocm")
            || name.contains("sycl")
    })
}

fn build_llama_cpp_launch_profile(
    local_name: Option<&str>,
    model_path: &Path,
    load_preference: &str,
) -> LlamaCppLaunchProfile {
    let params_b = estimate_params_b(local_name, model_path);
    let model_size_mb = model_file_size_mb(model_path);
    let gpu_preferred = params_b
        .map(|params| params >= CPP_GPU_PREFERRED_THRESHOLD_B)
        .unwrap_or(model_size_mb >= LARGE_CPP_FILE_FALLBACK_MB);
    let large_model_gpu_recommended = params_b
        .map(|params| params >= LARGE_CPP_GPU_THRESHOLD_B)
        .unwrap_or(model_size_mb >= LARGE_CPP_FILE_FALLBACK_MB);
    let should_gpu_offload =
        match normalize_llama_cpp_load_preference(Some(load_preference)).as_str() {
            "gpu" | "hybrid" => true,
            "cpu" | "low_memory" => false,
            _ => gpu_preferred,
        };
    let (vram_total_mb, vram_available_mb, has_gpu, gpu_name) =
        crate::commands::hardware_scan::read_gpu_info();

    LlamaCppLaunchProfile {
        params_b,
        model_size_mb,
        load_preference: normalize_llama_cpp_load_preference(Some(load_preference)),
        should_gpu_offload,
        large_model_gpu_recommended,
        has_gpu,
        gpu_name,
        vram_total_mb,
        vram_available_mb,
        engine_has_gpu_backend: engine_has_gpu_backend(),
    }
}

fn append_llama_cpp_offload_args(args: &mut Vec<String>, profile: &LlamaCppLaunchProfile) {
    if profile.should_gpu_offload && profile.has_gpu {
        args.push("--n-gpu-layers".to_string());
        args.push(LLAMA_CPP_GPU_OFFLOAD_LAYERS.to_string());
        args.push("--main-gpu".to_string());
        args.push("0".to_string());
    }
}

fn emit_llama_cpp_launch_profile(
    app: &AppHandle,
    local_name: Option<&str>,
    model_path: &Path,
    profile: &LlamaCppLaunchProfile,
) {
    let model_size = if let Some(params) = profile.params_b {
        format!("{params:.1}B")
    } else if profile.model_size_mb > 0 {
        format!("{} MB GGUF", profile.model_size_mb)
    } else {
        "unknown size".to_string()
    };
    let gpu_requested = profile.should_gpu_offload && profile.has_gpu;
    let offload_layers = if gpu_requested {
        LLAMA_CPP_GPU_OFFLOAD_LAYERS
    } else {
        0
    };
    let load_lane =
        if profile.load_preference == "hybrid" && gpu_requested && profile.engine_has_gpu_backend {
            "hybrid"
        } else if gpu_requested && profile.engine_has_gpu_backend {
            "gpu"
        } else {
            "cpu"
        };
    let warning = if profile.large_model_gpu_recommended && !profile.should_gpu_offload {
        Some("Large llama.cpp model is set to CPU/RAM by user preference. Performance will be much slower than GPU/VRAM offload.")
    } else if profile.should_gpu_offload && !profile.has_gpu {
        Some("Large llama.cpp model requested, but no discrete GPU was detected. This will run on CPU/RAM and may be slow.")
    } else if gpu_requested && !profile.engine_has_gpu_backend {
        Some("GPU offload was requested, but the installed llama.cpp engine does not expose a GPU backend. This may still run on CPU.")
    } else if profile.should_gpu_offload {
        None
    } else {
        Some("Small llama.cpp model selected. Auto mode keeps it on CPU/RAM to preserve GPU headroom.")
    };
    let model_stem = model_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("local-llama-cpp")
        .to_string();

    let _ = app.emit(
        "bitnet:launch_profile",
        serde_json::json!({
            "runtime": "llama.cpp",
            "load_preference": profile.load_preference,
            "load_lane": load_lane,
            "gpu_requested": gpu_requested,
            "offload_layers": offload_layers,
            "large_model_gpu_recommended": profile.large_model_gpu_recommended,
            "params_b": profile.params_b,
            "model_size_mb": profile.model_size_mb,
            "model_name": local_name,
            "model_stem": model_stem,
            "model_path": model_path.to_string_lossy(),
            "gpu_name": profile.gpu_name,
            "vram_total_mb": profile.vram_total_mb,
            "vram_available_mb": profile.vram_available_mb,
            "engine_has_gpu_backend": profile.engine_has_gpu_backend,
            "warning": warning,
        }),
    );

    if profile.large_model_gpu_recommended && !profile.should_gpu_offload {
        emit_log(
            app,
            format!(
                "[BitNet] Large llama.cpp model detected ({model_size}), but the load preference is CPU/RAM. Expect slow token speed; switch load preference to Auto, GPU, or Hybrid to use VRAM."
            ),
        );
    } else if profile.should_gpu_offload && profile.has_gpu {
        emit_log(
            app,
            format!(
                "[BitNet] Large llama.cpp model detected ({model_size}). Requesting GPU/VRAM offload with --n-gpu-layers {LLAMA_CPP_GPU_OFFLOAD_LAYERS} on {} ({} MB total VRAM, {} MB free).",
                profile.gpu_name.as_deref().unwrap_or("GPU"),
                profile.vram_total_mb,
                profile.vram_available_mb
            ),
        );
        if !profile.engine_has_gpu_backend {
            emit_log(
                app,
                "[BitNet] Current llama.cpp engine does not expose CUDA/Vulkan/HIP backend files. Offload flags will be passed, but this engine may still run on CPU until the GPU-enabled engine is installed.",
            );
        }
    } else if profile.should_gpu_offload {
        emit_log(
            app,
            format!(
                "[BitNet] Large llama.cpp model detected ({model_size}), but no discrete GPU was detected. This run will use the CPU path and may be slow."
            ),
        );
    } else {
        emit_log(
            app,
            format!(
                "[BitNet] Small llama.cpp model detected ({model_size}). Keeping it on the CPU/RAM lane so Ollama can keep GPU headroom."
            ),
        );
    }
}

fn asset_name_lower(asset: &serde_json::Value) -> String {
    asset["name"].as_str().unwrap_or("").to_lowercase()
}

fn is_windows_x64_zip(name: &str) -> bool {
    name.ends_with(".zip")
        && name.contains("win")
        && (name.contains("x64") || name.contains("amd64"))
}

fn is_cuda_llama_cpp_asset(name: &str) -> bool {
    name.starts_with("llama-")
        && is_windows_x64_zip(name)
        && (name.contains("cuda")
            || name.contains("cublas")
            || name.contains("cudart")
            || name.contains("cu12"))
        && !name.contains("cudart")
        && !name.contains("hip")
        && !name.contains("rocm")
}

fn is_cuda_runtime_llama_cpp_asset(name: &str) -> bool {
    is_windows_x64_zip(name)
        && !name.starts_with("llama-")
        && (name.contains("cudart") || name.contains("cuda-runtime") || name.contains("cublas"))
}

fn cuda_runtime_marker(name: &str) -> Option<String> {
    let re = regex::Regex::new(r"cuda-\d+(?:\.\d+)?|cu\d+(?:\.\d+)?").ok()?;
    re.find(name).map(|m| m.as_str().to_string())
}

fn is_vulkan_llama_cpp_asset(name: &str) -> bool {
    is_windows_x64_zip(name) && name.contains("vulkan")
}

fn is_cpu_llama_cpp_asset(name: &str) -> bool {
    is_windows_x64_zip(name)
        && (name.contains("cpu") || name.contains("avx2") || name.contains("avx"))
        && !name.contains("cuda")
        && !name.contains("vulkan")
        && !name.contains("hip")
        && !name.contains("rocm")
        && !name.contains("sycl")
        && !name.contains("cudart")
}

/// Returns the port the BitNet engine is currently listening on.
/// Exposed publicly so other modules (dugbee_brain, etc.) can route to it.
pub fn actual_port() -> u16 {
    ACTUAL_PORT.load(Ordering::SeqCst)
}

fn bitnet_base() -> String {
    format!("http://127.0.0.1:{}", actual_port())
}

fn llama_cpp_request_model_name(model_path: &Path) -> String {
    model_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("local-llama-cpp")
        .to_string()
}

fn is_llama_cpp_loading_response(status: reqwest::StatusCode, body: &str) -> bool {
    if status != reqwest::StatusCode::SERVICE_UNAVAILABLE {
        return false;
    }
    let lower = body.to_lowercase();
    lower.contains("loading model") || lower.contains("unavailable_error")
}

async fn wait_for_llama_cpp_chat_ready(
    app: &AppHandle,
    client: &reqwest::Client,
    base: &str,
    port: u16,
    request_model_name: &str,
) -> Result<(), String> {
    let health_url = format!("{base}/health");
    let chat_url = format!("{base}/v1/chat/completions");
    let deadline = Instant::now() + Duration::from_secs(LLAMA_CPP_CHAT_READY_TIMEOUT_SECS);
    let mut last_notice = Instant::now() - Duration::from_secs(30);

    loop {
        if Instant::now() >= deadline {
            return Err(format!(
                "llama.cpp engine is running on port {port}, but the model did not become chat-ready within {LLAMA_CPP_CHAT_READY_TIMEOUT_SECS}s. Check VRAM/RAM pressure or choose a smaller quant."
            ));
        }

        tokio::time::sleep(Duration::from_secs(1)).await;

        let health_ok = client
            .get(&health_url)
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if !health_ok {
            if last_notice.elapsed() >= Duration::from_secs(10) {
                emit_log(
                    app,
                    format!("[BitNet] Waiting for llama.cpp health on port {port}..."),
                );
                last_notice = Instant::now();
            }
            continue;
        }

        let body = serde_json::json!({
            "model": request_model_name,
            "max_tokens": 1,
            "temperature": 0,
            "stream": false,
            "messages": [
                { "role": "user", "content": "Reply OK." }
            ],
        });

        match client.post(&chat_url).json(&body).send().await {
            Ok(resp) => {
                let status = resp.status();
                let text = resp.text().await.unwrap_or_default();
                if status.is_success() {
                    emit_log(app, format!("[BitNet] Engine chat-ready on port {port}."));
                    return Ok(());
                }

                if is_llama_cpp_loading_response(status, &text) {
                    if last_notice.elapsed() >= Duration::from_secs(10) {
                        emit_log(
                            app,
                            format!(
                                "[BitNet] Model is still loading into memory/VRAM on port {port}; waiting..."
                            ),
                        );
                        last_notice = Instant::now();
                    }
                    continue;
                }

                return Err(format!(
                    "llama.cpp readiness probe failed: HTTP {status}: {text}"
                ));
            }
            Err(e) => {
                if last_notice.elapsed() >= Duration::from_secs(10) {
                    emit_log(
                        app,
                        format!("[BitNet] Waiting for llama.cpp chat endpoint on port {port}: {e}"),
                    );
                    last_notice = Instant::now();
                }
            }
        }
    }
}

fn models_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".more_ai")
        .join("models")
        .join("bitnet")
}

fn version_file() -> PathBuf {
    engine_dir().join("version.json")
}

fn backup_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".more_ai")
        .join("bitnet_engine_backup")
}

// ── Version & backup helpers ──────────────────────────────────────────────────

fn read_installed_version() -> Option<String> {
    let text = std::fs::read_to_string(version_file()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v["version"].as_str().map(String::from)
}

fn write_version_file(version: &str) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    let json = serde_json::json!({ "version": version, "installed_at": now });
    std::fs::write(version_file(), json.to_string())
        .map_err(|e| format!("Cannot write version file: {e}"))
}

fn has_backup_binary() -> bool {
    backup_dir().join(SERVER_EXE_NAME).exists()
}

/// Copy the current engine dir to the backup dir (overwrites any prior backup).
/// No-op if the engine binary doesn't exist yet (nothing to back up).
fn backup_current_engine() -> Result<(), String> {
    let src = engine_dir();
    if !src.join(SERVER_EXE_NAME).exists() {
        return Ok(());
    }
    let dst = backup_dir();
    if dst.exists() {
        std::fs::remove_dir_all(&dst).map_err(|e| format!("Cannot clear old backup: {e}"))?;
    }
    std::fs::create_dir_all(&dst).map_err(|e| format!("Cannot create backup dir: {e}"))?;
    for entry in std::fs::read_dir(&src).map_err(|e| format!("Cannot read engine dir: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let dst_path = dst.join(entry.file_name());
        std::fs::copy(entry.path(), &dst_path).map_err(|e| {
            format!(
                "Backup failed for {}: {e}",
                entry.file_name().to_string_lossy()
            )
        })?;
    }
    Ok(())
}

// ── Event helpers ─────────────────────────────────────────────────────────────

fn emit_status(app: &AppHandle, running: bool, model: Option<String>) {
    let _ = app.emit(
        "bitnet:status",
        serde_json::json!({
            "running": running,
            "model":   model,
        }),
    );
}

fn emit_log(app: &AppHandle, line: impl Into<String>) {
    let _ = app.emit("bitnet:log", serde_json::json!({ "line": line.into() }));
}

// ── Status ────────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct BitNetEngineStatus {
    pub installed: bool,
    pub running: bool,
    pub model_path: Option<String>,
    pub port: u16,
    pub version: Option<String>,
    pub has_backup: bool,
}

#[tauri::command]
pub fn get_bitnet_engine_status(app: AppHandle) -> BitNetEngineStatus {
    let installed = server_exe().exists() || bundled_engine_available(&app);
    let running = ENGINE_PID.load(Ordering::SeqCst) != 0;
    BitNetEngineStatus {
        installed,
        running,
        model_path: model_lock()
            .read()
            .unwrap_or_else(|e| {
                tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
                e.into_inner()
            })
            .clone(),
        port: if running { actual_port() } else { BITNET_PORT },
        version: read_installed_version(),
        has_backup: has_backup_binary(),
    }
}

/// Ensure the BitNet engine binary is available in the local install directory.
///
/// Priority order (no download happens in production — bundle covers it):
///   1. Already extracted → `~/.more_ai/bitnet_engine/llama-server.exe` exists → done
///   2. Bundled in app resources → extract to local path → done
///   3. Dev / no bundle → return Err (UI shows "Install Engine" fallback)
///
/// Called automatically on app startup and on BitNet panel mount.
/// The Tauri command variant is also callable from the frontend.
pub async fn ensure_engine_available(app: &AppHandle) -> Result<(), String> {
    if server_exe().exists() && extracted_engine_matches_bundle(app) {
        return Ok(());
    }
    if bundled_engine_available(app) {
        emit_log(app, "[BitNet] Extracting bundled engine on first launch…");
        extract_bundled_engine(app)?;
        emit_log(app, "[BitNet] Engine ready.");
        let _ = app.emit(
            "bitnet:install_progress",
            serde_json::json!({ "stage": "Engine ready", "pct": 100u8 }),
        );
        return Ok(());
    }
    Err("Engine not bundled — dev mode: use 'Install Engine' to download it.".to_string())
}

#[tauri::command]
pub async fn ensure_bitnet_engine(app: AppHandle) -> Result<(), String> {
    ensure_engine_available(&app).await
}

/// List GGUF files already downloaded to the BitNet models directory.
#[tauri::command]
pub fn list_bitnet_model_files() -> Vec<String> {
    let dir = models_dir();
    match std::fs::read_dir(&dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("gguf"))
            .filter_map(|p| p.to_str().map(String::from))
            .collect(),
        Err(_) => vec![],
    }
}

/// Scan the local BitNet models directory and return every GGUF as a browser
/// model entry. This surfaces models downloaded outside the app (manually
/// placed in the directory or downloaded via terminal/browser).
fn gguf_size_label(size_bytes: u64) -> String {
    let size_mb = size_bytes as f64 / (1024.0 * 1024.0);
    if size_mb >= 1024.0 {
        format!("{:.1} GB", size_mb / 1024.0)
    } else {
        format!("{:.0} MB", size_mb)
    }
}

fn gguf_source_label(source: &str) -> &'static str {
    match source {
        "lmstudio" => "LM Studio",
        "huggingface_cache" => "HuggingFace cache",
        "more_ai" => "More AI GGUF",
        "local" => "BitNet folder",
        _ => "local disk",
    }
}

fn canonical_path_key(path: &std::path::Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_lowercase()
}

fn bitnet_scan_entry(
    path: &std::path::Path,
    source: &str,
    runnable: bool,
) -> Option<serde_json::Value> {
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("gguf"))
        .unwrap_or(false)
    {
        return None;
    }

    let stem = path.file_stem().and_then(|s| s.to_str())?.to_string();
    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let size_mb = size_bytes / (1024 * 1024);
    let source_label = gguf_source_label(source);
    let description = if runnable {
        format!("Installed BitNet GGUF - {}", path.display())
    } else {
        format!(
            "Found in {source_label} - import this GGUF into More AI's BitNet models folder before starting the engine. {}",
            path.display()
        )
    };
    let id_prefix = if runnable { "local" } else { source };

    Some(serde_json::json!({
        "id":          format!("{}:{}", id_prefix, path.to_string_lossy()),
        "tag":         if runnable { format!("local:{stem}") } else { format!("found:{stem}") },
        "local_name":  stem,
        "label":       stem,
        "description": description,
        "size_label":  gguf_size_label(size_bytes),
        "ram_mb":      (size_mb / 2) as i64,
        "source":      if runnable { "local" } else { source },
        "source_label": source_label,
        "path":        path.to_string_lossy().to_string(),
        "runnable":    runnable,
        "installed":   runnable
    }))
}

#[tauri::command]
pub fn scan_local_bitnet_models() -> Vec<serde_json::Value> {
    let mut results = scan_local_bitnet_models_managed_only();
    let managed_names = results
        .iter()
        .filter_map(|m| {
            m.get("local_name")
                .and_then(|v| v.as_str())
                .map(|s| s.to_lowercase())
        })
        .collect::<std::collections::HashSet<_>>();
    let mut seen_external_paths = std::collections::HashSet::new();

    for file in crate::commands::gguf_manager::scan_known_gguf_locations() {
        let path = std::path::PathBuf::from(&file.path);
        let key = canonical_path_key(&path);
        if seen_external_paths.contains(&key) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if managed_names.contains(&stem.to_lowercase()) {
            continue;
        }
        if let Some(value) = bitnet_scan_entry(&path, &file.source, false) {
            seen_external_paths.insert(key);
            results.push(value);
        }
    }

    results.sort_by(|a, b| {
        let a_runnable = a.get("runnable").and_then(|v| v.as_bool()).unwrap_or(true);
        let b_runnable = b.get("runnable").and_then(|v| v.as_bool()).unwrap_or(true);
        b_runnable.cmp(&a_runnable).then_with(|| {
            let a_name = a.get("local_name").and_then(|v| v.as_str()).unwrap_or("");
            let b_name = b.get("local_name").and_then(|v| v.as_str()).unwrap_or("");
            a_name.to_lowercase().cmp(&b_name.to_lowercase())
        })
    });

    results
}

fn scan_local_bitnet_models_managed_only() -> Vec<serde_json::Value> {
    let dir = models_dir();
    let mut results = Vec::new();
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return results,
    };
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("gguf") {
            continue;
        }
        let stem = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) => s.to_string(),
            None => continue,
        };
        let size_mb = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) / (1024 * 1024);
        let size_label = if size_mb >= 1000 {
            format!("{:.1}B", size_mb as f64 / 1000.0)
        } else {
            format!("{}MB", size_mb)
        };
        results.push(serde_json::json!({
            "id":          format!("local_{}", stem),
            "tag":         format!("local:{}", stem),
            "local_name":  stem,
            "label":       stem,
            "description": format!("Local GGUF — {}", path.display()),
            "size_label":  size_label,
            "ram_mb":      (size_mb / 2) as i64,
            "source":      "local"
        }));
    }
    results
}

/// Import an external GGUF file into the BitNet models directory by copying
/// it and registering it in the models DB. Returns the local_name used.
#[tauri::command]
pub async fn import_gguf_file(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
    file_path: String,
    local_name: Option<String>,
) -> Result<String, String> {
    let src = std::path::PathBuf::from(&file_path);
    if !src.exists() {
        return Err(format!("File not found: {file_path}"));
    }
    if src.extension().and_then(|e| e.to_str()) != Some("gguf") {
        return Err("Only .gguf files can be imported.".to_string());
    }
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("imported_model")
        .to_string();
    let name = local_name.unwrap_or_else(|| stem.clone());
    let dest_dir = models_dir();
    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("Cannot create models dir: {e}"))?;
    let dest = dest_dir.join(format!("{}.gguf", name));
    if src.canonicalize().ok() != dest.canonicalize().ok() {
        std::fs::copy(&src, &dest).map_err(|e| {
            format!(
                "Cannot copy GGUF ({} MB): {e}",
                std::fs::metadata(&src)
                    .map(|m| m.len() / (1024 * 1024))
                    .unwrap_or(0)
            )
        })?;
    }
    let now = chrono::Utc::now().to_rfc3339();
    let endpoint = "http://127.0.0.1:11435/v1".to_string();
    let display = name.replace(['-', '_'], " ");
    let updated = sqlx::query!(
        "UPDATE models SET endpoint_url = ?, provider_type = 'llama_cpp', updated_at = ?
         WHERE model_name = ?",
        endpoint,
        now,
        name
    )
    .execute(&*state.pool)
    .await
    .map(|r| r.rows_affected())
    .unwrap_or(0);
    if updated == 0 {
        let new_id = uuid::Uuid::new_v4().to_string();
        let _ = sqlx::query!(
            "INSERT OR IGNORE INTO models
               (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                model_name, enabled, supports_streaming, cert_fingerprint,
                cost_tier, shareable, max_context_tokens, created_at, updated_at)
             VALUES (?, ?, 'llama_cpp', ?, 'local_llm', '', ?, 1, 1, NULL, 'free', 0, NULL, ?, ?)",
            new_id,
            display,
            endpoint,
            name,
            now,
            now
        )
        .execute(&*state.pool)
        .await;
    }
    let _ = app.emit("models:updated", ());
    Ok(name)
}

// ── Engine download ───────────────────────────────────────────────────────────

/// Shared download-and-install logic used by both fresh install and update commands.
/// Returns the GitHub release tag (version string) on success.
/// If `backup_first` is true, the existing engine dir is backed up before downloading.
async fn do_download_engine(app: &AppHandle, backup_first: bool) -> Result<String, String> {
    let emit_progress = |stage: &str, pct: u8| {
        let _ = app.emit(
            "bitnet:install_progress",
            serde_json::json!({ "stage": stage, "pct": pct }),
        );
    };

    emit_progress("Checking for latest BitNet release…", 0);
    emit_log(app, "[BitNet] Querying GitHub for latest release…");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .user_agent("MoreAI/1.0 (BitNet engine installer)")
        .build()
        .map_err(|e| e.to_string())?;

    // ── 1. Fetch release metadata ─────────────────────────────────────────────
    let release: serde_json::Value = client
        .get("https://api.github.com/repos/ggerganov/llama.cpp/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Cannot reach GitHub: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Cannot parse release JSON: {e}"))?;

    let tag_name = release["tag_name"]
        .as_str()
        .unwrap_or("unknown")
        .to_string();

    let assets = release["assets"].as_array()
        .ok_or_else(|| "No assets found in the latest BitNet release. The project may not yet publish pre-built Windows binaries. Please build from source: https://github.com/ggerganov/llama.cpp".to_string())?;

    if assets.is_empty() {
        return Err(
            "No release assets found. BitNet may not yet publish pre-built binaries. \
             Please build from source: https://github.com/ggerganov/llama.cpp"
                .to_string(),
        );
    }

    // ── 2. Find a suitable Windows llama.cpp zip asset ───────────────────────
    // Prefer a GPU backend when this machine can use one; fall back to the
    // portable CPU assets so CPU-only users still get a working local runtime.
    let (_, _, has_gpu, gpu_name) = crate::commands::hardware_scan::read_gpu_info();
    let gpu_name_lower = gpu_name.as_deref().unwrap_or("").to_lowercase();
    let prefer_cuda = has_gpu && gpu_name_lower.contains("nvidia");
    let prefer_vulkan = has_gpu && !prefer_cuda;

    let gpu_asset = if prefer_cuda {
        assets
            .iter()
            .find(|a| is_cuda_llama_cpp_asset(&asset_name_lower(a)))
    } else if prefer_vulkan {
        assets
            .iter()
            .find(|a| is_vulkan_llama_cpp_asset(&asset_name_lower(a)))
    } else {
        None
    };

    let win_asset = gpu_asset
        .or_else(|| {
            assets.iter().find(|a| {
                let name = asset_name_lower(a);
                is_windows_x64_zip(&name) && name.contains("cpu")
            })
        })
        .or_else(|| {
            assets.iter().find(|a| {
                let name = asset_name_lower(a);
                is_windows_x64_zip(&name) && name.contains("avx2")
            })
        })
        .or_else(|| {
            assets.iter().find(|a| {
                let name = asset_name_lower(a);
                is_cpu_llama_cpp_asset(&name)
            })
        })
        .or_else(|| {
            assets.iter().find(|a| {
                let name = asset_name_lower(a);
                is_windows_x64_zip(&name)
                    && !name.contains("cuda")
                    && !name.contains("vulkan")
                    && !name.contains("hip")
                    && !name.contains("rocm")
                    && !name.contains("sycl")
            })
        });

    let asset = win_asset.ok_or_else(|| {
        let names: Vec<&str> = assets.iter().filter_map(|a| a["name"].as_str()).collect();
        format!(
            "No Windows llama.cpp binary found in the latest release. Available assets: {}.",
            names.join(", ")
        )
    })?;

    let dl_url = asset["browser_download_url"].as_str().unwrap_or("");
    let dl_name = asset["name"].as_str().unwrap_or("engine.zip");

    if dl_url.is_empty() {
        return Err("Empty download URL in release asset".to_string());
    }

    let dl_name_lower = dl_name.to_lowercase();
    if is_cuda_llama_cpp_asset(&dl_name_lower) {
        emit_log(
            app,
            format!(
                "[BitNet] NVIDIA GPU detected ({}). Installing CUDA-enabled llama.cpp engine.",
                gpu_name.as_deref().unwrap_or("GPU")
            ),
        );
    } else if is_vulkan_llama_cpp_asset(&dl_name_lower) {
        emit_log(
            app,
            format!(
                "[BitNet] GPU detected ({}). Installing Vulkan-enabled llama.cpp engine.",
                gpu_name.as_deref().unwrap_or("GPU")
            ),
        );
    } else {
        emit_log(app, "[BitNet] Installing CPU-safe llama.cpp engine.");
    }

    // ── 2b. Backup current engine before overwriting (update flow) ────────────
    if backup_first {
        emit_progress("Backing up current engine…", 3);
        emit_log(app, "[BitNet] Backing up current engine…");
        backup_current_engine()?;
        emit_log(app, "[BitNet] Backup complete.");
    }

    emit_progress(&format!("Downloading {dl_name}…"), 5);
    emit_log(
        app,
        format!("[BitNet] Downloading {dl_name} ({tag_name}) from {dl_url}"),
    );

    // ── 3. Download the zip ───────────────────────────────────────────────────
    let mut resp = client
        .get(dl_url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {} downloading {dl_name}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let tmp_zip = std::env::temp_dir().join(format!("bitnet_engine_{}.zip", std::process::id()));

    {
        let mut file = tokio::fs::File::create(&tmp_zip)
            .await
            .map_err(|e| format!("Cannot write temp file: {e}"))?;
        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 5;

        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Download error: {e}"))?
        {
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Write error: {e}"))?;
            downloaded += chunk.len() as u64;
            if total > 0 {
                let pct = (5 + (downloaded as f64 / total as f64 * 80.0) as u8).min(85);
                if pct != last_pct {
                    last_pct = pct;
                    emit_progress(&format!("Downloading {dl_name}… {pct}%"), pct);
                }
            }
        }
        file.flush().await.ok();
    }

    // ── 4. Extract relevant files ─────────────────────────────────────────────
    emit_progress("Extracting engine binary…", 87);
    emit_log(app, "[BitNet] Extracting…");

    let install_dir = engine_dir();
    std::fs::create_dir_all(&install_dir).map_err(|e| format!("Cannot create install dir: {e}"))?;

    let zip_data = std::fs::read(&tmp_zip).map_err(|e| format!("Cannot read zip: {e}"))?;
    let _ = std::fs::remove_file(&tmp_zip);

    let cursor = std::io::Cursor::new(zip_data);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Cannot open zip archive: {e}"))?;

    let mut found_server = false;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Zip entry error: {e}"))?;
        let raw_name = entry.name().to_string();
        let lower = raw_name.to_lowercase();

        // Only match the main inference server — NOT llama-rpc-server.exe which
        // has an entirely different CLI and would overwrite the real binary.
        let is_server =
            (lower == "llama-server.exe" || lower == "server.exe" || lower == "llama-server")
                && !lower.contains("rpc");
        let is_dll = lower.ends_with(".dll");
        let is_ggml = lower.contains("ggml")
            && (lower.ends_with(".dll") || lower.ends_with(".so") || lower.ends_with(".dylib"));

        if !is_server && !is_dll && !is_ggml {
            continue;
        }

        let file_name = std::path::Path::new(&raw_name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&raw_name)
            .to_string();

        let dest = if is_server {
            #[cfg(target_os = "windows")]
            let name = "llama-server.exe".to_string();
            #[cfg(not(target_os = "windows"))]
            let name = "llama-server".to_string();
            install_dir.join(name)
        } else {
            install_dir.join(&file_name)
        };

        let mut out =
            std::fs::File::create(&dest).map_err(|e| format!("Cannot write {file_name}: {e}"))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|e| format!("Cannot extract {file_name}: {e}"))?;

        if is_server {
            found_server = true;
        }
        emit_log(app, format!("[BitNet] Extracted {file_name}"));
    }

    if !found_server {
        let _ = std::fs::remove_dir_all(&install_dir);
        return Err("Could not find a server binary in the downloaded zip. \
             The release format may have changed — please build from source: \
             https://github.com/ggerganov/llama.cpp"
            .to_string());
    }

    if is_cuda_llama_cpp_asset(&dl_name_lower) {
        let marker = cuda_runtime_marker(&dl_name_lower);
        let runtime_downloads: Vec<(String, String)> = assets
            .iter()
            .filter_map(|a| {
                let name = asset_name_lower(a);
                if !is_cuda_runtime_llama_cpp_asset(&name) {
                    return None;
                }
                if let Some(marker) = marker.as_deref() {
                    if !name.contains(marker) {
                        return None;
                    }
                }
                let url = a["browser_download_url"].as_str().unwrap_or("");
                if url.is_empty() {
                    return None;
                }
                Some((
                    a["name"].as_str().unwrap_or("cuda-runtime.zip").to_string(),
                    url.to_string(),
                ))
            })
            .collect();

        for (runtime_name, runtime_url) in runtime_downloads {
            emit_progress(&format!("Downloading CUDA runtime {runtime_name}…"), 88);
            emit_log(
                app,
                format!("[BitNet] Downloading CUDA runtime {runtime_name}"),
            );

            let mut resp = client
                .get(&runtime_url)
                .send()
                .await
                .map_err(|e| format!("CUDA runtime download failed: {e}"))?;

            if !resp.status().is_success() {
                return Err(format!(
                    "HTTP {} downloading CUDA runtime {runtime_name}",
                    resp.status()
                ));
            }

            let runtime_zip = std::env::temp_dir().join(format!(
                "bitnet_cuda_runtime_{}_{}.zip",
                std::process::id(),
                runtime_name.replace(['\\', '/', ':'], "_")
            ));
            {
                let mut file = tokio::fs::File::create(&runtime_zip)
                    .await
                    .map_err(|e| format!("Cannot write CUDA runtime temp file: {e}"))?;
                while let Some(chunk) = resp
                    .chunk()
                    .await
                    .map_err(|e| format!("CUDA runtime download error: {e}"))?
                {
                    file.write_all(&chunk)
                        .await
                        .map_err(|e| format!("CUDA runtime write error: {e}"))?;
                }
                file.flush().await.ok();
            }

            let runtime_zip_data = std::fs::read(&runtime_zip)
                .map_err(|e| format!("Cannot read CUDA runtime zip: {e}"))?;
            let _ = std::fs::remove_file(&runtime_zip);
            let cursor = std::io::Cursor::new(runtime_zip_data);
            let mut runtime_archive = zip::ZipArchive::new(cursor)
                .map_err(|e| format!("Cannot open CUDA runtime zip archive: {e}"))?;

            for i in 0..runtime_archive.len() {
                let mut entry = runtime_archive
                    .by_index(i)
                    .map_err(|e| format!("CUDA runtime zip entry error: {e}"))?;
                let raw_name = entry.name().to_string();
                let lower = raw_name.to_lowercase();
                if !lower.ends_with(".dll") {
                    continue;
                }
                let file_name = std::path::Path::new(&raw_name)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&raw_name)
                    .to_string();
                let dest = install_dir.join(&file_name);
                let mut out = std::fs::File::create(&dest)
                    .map_err(|e| format!("Cannot write CUDA runtime {file_name}: {e}"))?;
                std::io::copy(&mut entry, &mut out)
                    .map_err(|e| format!("Cannot extract CUDA runtime {file_name}: {e}"))?;
                emit_log(app, format!("[BitNet] Extracted CUDA runtime {file_name}"));
            }
        }
    }

    // ── 5. Set execute permission on Unix ─────────────────────────────────────
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let exe = server_exe();
        if exe.exists() {
            let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
        }
    }

    // ── 6. Unblock exe + write version file ──────────────────────────────────
    unblock_windows_exe(&server_exe());
    let _ = write_version_file(&tag_name);

    emit_progress("BitNet engine installed", 100);
    emit_log(
        app,
        format!("[BitNet] Engine {tag_name} installed successfully."),
    );
    Ok(tag_name)
}

/// Download the pre-built bitnet.cpp `llama-server` binary from the latest
/// GitHub release and install it to `~/.more_ai/bitnet_engine/`.
/// Emits `bitnet:install_progress { stage, pct }` events throughout.
#[tauri::command]
pub async fn download_bitnet_engine(
    app: AppHandle,
    confirmed_external_download: Option<bool>,
) -> Result<(), String> {
    if confirmed_external_download != Some(true) {
        return Err("Downloading the BitNet engine contacts the latest llama.cpp GitHub release. Confirm the external download before continuing.".to_string());
    }
    do_download_engine(&app, false).await.map(|_| ())
}

/// Update the BitNet engine to the latest GitHub release.
/// Backs up the current engine before downloading so rollback is available.
/// Emits `bitnet:install_progress { stage, pct }` events throughout.
#[tauri::command]
pub async fn update_bitnet_engine(
    app: AppHandle,
    confirmed_external_download: Option<bool>,
) -> Result<(), String> {
    if confirmed_external_download != Some(true) {
        return Err("Updating the BitNet engine contacts the latest llama.cpp GitHub release. Confirm the external download before continuing.".to_string());
    }
    do_download_engine(&app, true).await.map(|_| ())
}

/// Check whether a newer BitNet engine release is available on GitHub.
/// Returns the latest release tag if it differs from the installed version,
/// or `None` if already up-to-date or the check cannot be completed.
#[tauri::command]
pub async fn check_bitnet_engine_update() -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("MoreAI/1.0 (BitNet update checker)")
        .build()
        .map_err(|e| e.to_string())?;

    let release: serde_json::Value = client
        .get("https://api.github.com/repos/ggerganov/llama.cpp/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Cannot reach GitHub: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Cannot parse release: {e}"))?;

    let latest = release["tag_name"].as_str().unwrap_or("").to_string();
    if latest.is_empty() {
        return Ok(None);
    }

    let installed = read_installed_version().unwrap_or_default();
    if !installed.is_empty() && installed != "bundled" && installed == latest {
        Ok(None)
    } else {
        Ok(Some(latest))
    }
}

/// Restore the BitNet engine to the previous version backed up before the
/// last update. Returns an error if no backup exists.
#[tauri::command]
pub fn rollback_bitnet_engine(app: AppHandle) -> Result<(), String> {
    let bak = backup_dir();
    if !bak.join(SERVER_EXE_NAME).exists() {
        return Err(
            "No backup available to restore. Run an update first to create a backup.".to_string(),
        );
    }

    // Stop the engine if it is running
    let pid = ENGINE_PID.load(Ordering::SeqCst);
    if pid != 0 {
        kill_pid(pid);
        ENGINE_PID.store(0, Ordering::SeqCst);
        *model_lock().write().unwrap_or_else(|e| {
            tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        ACTUAL_PORT.store(BITNET_PORT, Ordering::SeqCst);
        emit_status(&app, false, None);
        emit_log(&app, "[BitNet] Stopped engine before rollback.");
    }

    let dst = engine_dir();
    if dst.exists() {
        std::fs::remove_dir_all(&dst).map_err(|e| format!("Cannot remove current engine: {e}"))?;
    }
    std::fs::create_dir_all(&dst).map_err(|e| format!("Cannot create engine dir: {e}"))?;

    for entry in std::fs::read_dir(&bak).map_err(|e| format!("Cannot read backup: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let dst_path = dst.join(entry.file_name());
        std::fs::copy(entry.path(), &dst_path).map_err(|e| {
            format!(
                "Rollback failed for {}: {e}",
                entry.file_name().to_string_lossy()
            )
        })?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let exe = server_exe();
        if exe.exists() {
            let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
        }
    }

    let restored_ver = std::fs::read_to_string(bak.join("version.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v["version"].as_str().map(String::from))
        .unwrap_or_else(|| "previous version".to_string());

    emit_log(
        &app,
        format!("[BitNet] Rollback complete — restored {restored_ver}."),
    );
    Ok(())
}

// ── Server start/stop ─────────────────────────────────────────────────────────

/// Start the BitNet llama-server with an optional model override.
/// `local_name` — the model's local name (e.g. "bitnet-b1.58-2b"); the GGUF
/// file is expected at `~/.more_ai/models/bitnet/<local_name>.gguf`.
/// If omitted, the first GGUF found in the models directory is used.
#[tauri::command]
pub async fn start_bitnet_server(
    app: AppHandle,
    local_name: Option<String>,
    ctx_size: Option<u32>,
    load_preference: Option<String>,
) -> Result<(), String> {
    USER_STOPPED.store(false, Ordering::Relaxed);
    let _start_guard = start_lock().lock().await;

    // Auto-extract from bundled resources if the local binary is missing or
    // the packaged engine changed since the last extraction.
    if !server_exe().exists() || !extracted_engine_matches_bundle(&app) {
        // ── Auto-heal: engine landed in models/bitnet/ instead of bitnet_engine/ ──
        // This happens when a previous download step put everything in one dir.
        // Silently relocate the binary + all non-GGUF files to the correct path.
        let misplaced_exe = models_dir().join(SERVER_EXE_NAME);
        if misplaced_exe.exists() {
            emit_log(
                &app,
                "[BitNet] Engine found in wrong directory — relocating to bitnet_engine/…",
            );
            let dest_dir = engine_dir();
            if let Err(e) = std::fs::create_dir_all(&dest_dir) {
                emit_log(&app, format!("[BitNet] Cannot create engine dir: {e}"));
            } else {
                let mut moved = 0u32;
                if let Ok(entries) = std::fs::read_dir(models_dir()) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
                        // Move engine files (exe/dll/json) — leave GGUF models in place
                        if ext != "gguf" {
                            let dest = dest_dir.join(entry.file_name());
                            if let Err(e) = std::fs::rename(&path, &dest) {
                                // rename fails across drives — fall back to copy+delete
                                if let Ok(_) = std::fs::copy(&path, &dest) {
                                    let _ = std::fs::remove_file(&path);
                                    moved += 1;
                                } else {
                                    emit_log(
                                        &app,
                                        format!(
                                            "[BitNet] Could not move {}: {e}",
                                            entry.file_name().to_string_lossy()
                                        ),
                                    );
                                }
                            } else {
                                moved += 1;
                            }
                        }
                    }
                }
                emit_log(
                    &app,
                    format!("[BitNet] Relocated {moved} engine file(s) to bitnet_engine/."),
                );
                // Remove the NTFS Mark-of-the-Web zone flag so Windows doesn't block it
                unblock_windows_exe(&server_exe());
            }
        }

        if !server_exe().exists() || !extracted_engine_matches_bundle(&app) {
            if bundled_engine_available(&app) {
                emit_log(&app, "[BitNet] Extracting bundled engine on first use…");
                extract_bundled_engine(&app)
                    .map_err(|e| format!("Failed to extract bundled engine: {e}"))?;
                emit_log(&app, "[BitNet] Engine extracted.");
            } else {
                return Err(
                    "BitNet engine not found. In a production build it is bundled automatically. \
                     In dev mode, use the 'Install Engine' button to download it."
                        .to_string(),
                );
            }
        }
    }
    let exe = server_exe();

    // Resolve GGUF path
    let model = match local_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(name) => {
            let base_name = name.split(':').next().unwrap_or(name);
            let exact = models_dir().join(format!("{}.gguf", name));
            let without_tag = models_dir().join(format!("{}.gguf", base_name));
            if exact.exists() {
                exact
            } else if without_tag.exists() {
                without_tag
            } else {
                return Err(format!(
                    "GGUF model file not found for '{name}'. Expected {}",
                    without_tag.display()
                ));
            }
        }
        None => find_first_gguf().ok_or_else(|| {
            "No BitNet GGUF model found. Download a model first using the browser above."
                .to_string()
        })?,
    };

    let model_str = model.to_string_lossy().into_owned();
    let request_model_name = llama_cpp_request_model_name(&model);

    if ENGINE_PID.load(Ordering::SeqCst) != 0 {
        let current_model = model_lock()
            .read()
            .unwrap_or_else(|e| {
                tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
                e.into_inner()
            })
            .clone();
        if current_model.as_deref() == Some(model_str.as_str()) {
            emit_log(
                &app,
                "[BitNet] Engine is already running with the requested model; verifying chat readiness.",
            );
            let ready_client = reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .map_err(|e| e.to_string())?;
            let port = actual_port();
            let base = format!("http://127.0.0.1:{port}");
            wait_for_llama_cpp_chat_ready(&app, &ready_client, &base, port, &request_model_name)
                .await?;
            emit_status(&app, true, Some(model_str));
            return Ok(());
        }
        let pid = ENGINE_PID.load(Ordering::SeqCst);
        emit_log(
            &app,
            format!("[BitNet] Switching engine model - stopping PID {pid}."),
        );
        kill_pid(pid);
        ENGINE_PID.store(0, Ordering::SeqCst);
        ACTUAL_PORT.store(BITNET_PORT, Ordering::SeqCst);
        *model_lock().write().unwrap_or_else(|e| {
            tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }

    *model_lock().write().unwrap_or_else(|e| {
        tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(model_str.clone());

    // Pick the first available port in [11435, 11444] to avoid conflicts with
    // any foreign process that happens to be on our preferred port.
    let port = find_available_port();
    ACTUAL_PORT.store(port, Ordering::SeqCst);

    if port != BITNET_PORT {
        emit_log(
            &app,
            format!("[BitNet] Port {BITNET_PORT} occupied — using port {port} instead"),
        );
    }
    emit_log(
        &app,
        format!("[BitNet] Starting engine — model: {model_str}"),
    );
    emit_log(&app, format!("[BitNet] Port: {port}"));

    let resolved_ctx = ctx_size.unwrap_or(8192).clamp(512, 65536);
    let ctx_str = resolved_ctx.to_string();
    let resolved_load_preference =
        read_llama_cpp_load_preference(&app, load_preference.clone()).await;
    let launch_profile =
        build_llama_cpp_launch_profile(local_name.as_deref(), &model, &resolved_load_preference);
    emit_llama_cpp_launch_profile(&app, local_name.as_deref(), &model, &launch_profile);

    let mut args = vec![
        "--model".to_string(),
        model_str.clone(),
        "--port".to_string(),
        port.to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--ctx-size".to_string(),
        ctx_str,
        // Do NOT force --chat-template: each GGUF embeds its own template
        // and llama-server detects it automatically. Forcing "chatml" breaks
        // models that use a different template (Phi-3.5, Llama 3.x, etc.)
    ];
    append_llama_cpp_offload_args(&mut args, &launch_profile);

    let mut cmd = TokioCmd::new(&exe);
    crate::commands::process_utils::hide_window_tokio(&mut cmd);
    let mut child = cmd
        .args(&args)
        .current_dir(engine_dir())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch BitNet engine: {e}"))?;

    let pid = child.id().unwrap_or(0);
    ENGINE_PID.store(pid, Ordering::SeqCst);
    emit_log(
        &app,
        format!("[BitNet] Launched PID {pid} — waiting for health…"),
    );

    // Stream stderr
    if let Some(stderr) = child.stderr.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }

    // Stream stdout
    if let Some(stdout) = child.stdout.take() {
        let app2 = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit_log(&app2, line);
            }
        });
    }

    // Watch for unexpected exit
    let app_exit = app.clone();
    tokio::spawn(async move {
        let status = child.wait().await;
        match status {
            Ok(s) => emit_log(&app_exit, format!("[BitNet] Engine exited (code: {s})")),
            Err(e) => emit_log(&app_exit, format!("[BitNet] Engine wait error: {e}")),
        }
        if ENGINE_PID
            .compare_exchange(pid, 0, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            *model_lock().write().unwrap_or_else(|e| {
                tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
                e.into_inner()
            }) = None;
            ACTUAL_PORT.store(BITNET_PORT, Ordering::SeqCst);
            emit_status(&app_exit, false, None);
        } else {
            emit_log(
                &app_exit,
                format!(
                    "[BitNet] Ignored exit from old PID {pid}; a newer engine process is active."
                ),
            );
        }
    });

    // Chat-readiness poll. `/health` can become true while llama.cpp is still
    // loading a large GGUF into RAM/VRAM; wait until the chat endpoint accepts
    // a tiny request so the real user prompt does not receive a false 503.
    let health_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let base = bitnet_base();
    wait_for_llama_cpp_chat_ready(&app, &health_client, &base, port, &request_model_name).await?;
    emit_log(&app, format!("[BitNet] Engine ready on port {port}."));

    // Update any registered BitNet models in the DB so chat routes to this
    // engine instead of Ollama. Broad match covers both fresh registrations
    // (llama_cpp) and Ollama-imported models (model_name contains "bitnet" and
    // endpoint previously pointed at Ollama).
    let endpoint = format!("http://127.0.0.1:{port}/v1");
    let local_stem = request_model_name.clone();
    let tagged = format!("{}:latest", local_stem);
    let now_ts = chrono::Utc::now().to_rfc3339();
    if let Some(db_state) = app.try_state::<crate::AppState>() {
        let _ = sqlx::query!(
            "UPDATE models
             SET endpoint_url = ?, provider_type = 'llama_cpp', updated_at = ?
             WHERE model_name = ? OR model_name = ?
                OR model_name LIKE '%bitnet%'",
            endpoint,
            now_ts,
            local_stem,
            tagged
        )
        .execute(&*db_state.pool)
        .await;
        let _ = app.emit("models:updated", ());
        emit_log(&app, format!("[BitNet] Chat routing updated → {endpoint}"));
    }

    emit_status(&app, true, Some(model_str));
    Ok(())
}

#[tauri::command]
/// Called from the window-close handler — kills the engine PID without needing AppHandle.
pub fn kill_bitnet_on_exit() {
    let pid = ENGINE_PID.load(Ordering::SeqCst);
    if pid != 0 {
        kill_pid(pid);
        ENGINE_PID.store(0, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn stop_bitnet_server(app: AppHandle) -> Result<(), String> {
    USER_STOPPED.store(true, Ordering::Relaxed);
    emit_log(&app, "[BitNet] Stopping engine…");

    let pid = ENGINE_PID.load(Ordering::SeqCst);
    if pid != 0 {
        kill_pid(pid);
        ENGINE_PID.store(0, Ordering::SeqCst);
        *model_lock().write().unwrap_or_else(|e| {
            tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
            e.into_inner()
        }) = None;
        ACTUAL_PORT.store(BITNET_PORT, Ordering::SeqCst);
    }

    emit_log(&app, "[BitNet] Engine stopped.");
    emit_status(&app, false, None);
    Ok(())
}

/// Background watchdog — polls /health every 30s.
/// If the engine crashes and the user didn't explicitly stop it, auto-restarts
/// with the same model and port it was last running on.
pub fn start_bitnet_watchdog(app: AppHandle) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .expect("valid reqwest client config");

        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;

            if USER_STOPPED.load(Ordering::Relaxed) {
                continue;
            }
            if ENGINE_PID.load(Ordering::SeqCst) == 0 {
                continue;
            }

            let port = actual_port();
            let ok = client
                .get(&format!("http://127.0.0.1:{port}/health"))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);

            if !ok {
                emit_log(
                    &app,
                    "[BitNet Watchdog] Engine unresponsive — auto-recovering…",
                );
                let _ = app.emit("bitnet:recovering", ());
                ENGINE_PID.store(0, Ordering::SeqCst);
                let model = model_lock()
                    .read()
                    .unwrap_or_else(|e| {
                        tracing::error!(target: "bitnet_server", "Mutex poisoned at {}:{}", file!(), line!());
                        e.into_inner()
                    })
                    .clone();
                let local_name = model.and_then(|p| {
                    std::path::Path::new(&p)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .map(String::from)
                });
                let _ = start_bitnet_server(app.clone(), local_name, None, None).await;
            }
        }
    });
}

/// Enforce correct routing for every GGUF in the local BitNet models directory.
/// Called on startup. Any model file that physically exists in
/// `~/.more_ai/models/bitnet/` MUST route through llama.cpp (port 11435).
/// Also runs a broad keyword sweep to catch Ollama-registered bitnet/trilm entries
/// that were created before this enforcement existed (e.g., via `ollama create`).
/// Also re-creates any DB entries that were accidentally wiped (e.g., by clearing API keys).
pub async fn enforce_bitnet_routing(pool: &sqlx::SqlitePool) {
    let dir = models_dir();
    let endpoint = "http://127.0.0.1:11435/v1";
    let now = chrono::Utc::now().to_rfc3339();

    // These model names will be hard-deleted at the end of this function — never re-register them.
    const NEVER_REGISTER: &[&str] = &[
        "bitnet-b1.58-2b",
        "bitnet-b1.58-2b:latest",
        "trilm-3b:latest",
    ];

    // Re-create DB entries for any GGUF on disk that has no matching model record.
    // This repairs the case where the user's models table was wiped (e.g., "Clear All" in Settings).
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut registered = 0u64;
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("gguf") {
                continue;
            }
            let stem = match path.file_stem().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            if NEVER_REGISTER.contains(&stem.as_str()) {
                continue;
            }
            let new_id = uuid::Uuid::new_v4().to_string();
            let display = stem.replace(['-', '_'], " ");
            let res = sqlx::query!(
                "INSERT INTO models
                   (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
                    model_name, enabled, supports_streaming, cert_fingerprint,
                    cost_tier, shareable, max_context_tokens, created_at, updated_at)
                 SELECT ?, ?, 'llama_cpp', ?, 'local_llm', '', ?, 1, 1, NULL, 'free', 0, NULL, ?, ?
                 WHERE NOT EXISTS (SELECT 1 FROM models WHERE model_name = ?)",
                new_id,
                display,
                endpoint,
                stem,
                now,
                now,
                stem
            )
            .execute(pool)
            .await;
            if let Ok(r) = res {
                registered += r.rows_affected();
            }
        }
        if registered > 0 {
            tracing::info!(target: "bitnet_server", "BitNet repair: registered {registered} missing llama.cpp model(s) from disk");
        }
    }

    // Fix models whose GGUF exists on disk but whose DB entry still points elsewhere.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("gguf") {
                continue;
            }
            let stem = match path.file_stem().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            let tagged = format!("{}:latest", stem);
            let _ = sqlx::query!(
                "UPDATE models
                 SET provider_type = 'llama_cpp', endpoint_url = ?, updated_at = ?
                 WHERE (model_name = ? OR model_name = ?) AND provider_type != 'llama_cpp'",
                endpoint,
                now,
                stem,
                tagged
            )
            .execute(pool)
            .await;
        }
    }

    // Broad sweep: any model with 'bitnet' or 'trilm' in its name that is still
    // routed to Ollama gets corrected (covers models added before the fix).
    let fixed = sqlx::query!(
        "UPDATE models
         SET provider_type = 'llama_cpp', endpoint_url = ?, updated_at = ?
         WHERE (model_name LIKE '%bitnet%' OR model_name LIKE '%trilm%')
           AND provider_type = 'ollama'",
        endpoint,
        now
    )
    .execute(pool)
    .await
    .map(|r| r.rows_affected())
    .unwrap_or(0);

    if fixed > 0 {
        tracing::info!(target: "bitnet_server", "BitNet routing enforcement: corrected {fixed} misrouted model(s) → llama_cpp");
    }

    // Hard-delete entries that must never appear in the model list:
    //   - bitnet-b1.58-2b / :latest — incompatible I2_S (type-36) format, no working binary
    //   - trilm-3b:latest — :latest suffix duplicate created by `ollama create`; the
    //     canonical trilm-3b entry is kept; this variant keeps reappearing via Ollama sync
    let deleted = sqlx::query!(
        "DELETE FROM models WHERE model_name IN (
            'bitnet-b1.58-2b', 'bitnet-b1.58-2b:latest',
            'trilm-3b:latest'
         )"
    )
    .execute(pool)
    .await
    .map(|r| r.rows_affected())
    .unwrap_or(0);

    if deleted > 0 {
        tracing::info!(target: "bitnet_server",
            "BitNet routing enforcement: purged {deleted} stale/incompatible entr{}",
            if deleted == 1 { "y" } else { "ies" }
        );
    }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn find_first_gguf() -> Option<PathBuf> {
    // Primary: ~/.more_ai/models/bitnet/
    let from_models = std::fs::read_dir(models_dir()).ok().and_then(|rd| {
        rd.filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|s| s.to_str()) == Some("gguf"))
    });
    if from_models.is_some() {
        return from_models;
    }

    // Fallback: ~/.more_ai/bitnet_engine/ (in case models were placed there)
    std::fs::read_dir(engine_dir()).ok().and_then(|rd| {
        rd.filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|s| s.to_str()) == Some("gguf"))
    })
}

/// Remove the NTFS Zone.Identifier alternate data stream that Windows
/// SmartScreen attaches to downloaded executables. Without this, spawning
/// the exe from a non-interactive process may be silently blocked.
/// No-op on non-Windows targets.
fn unblock_windows_exe(path: &std::path::Path) {
    #[cfg(target_os = "windows")]
    {
        // Zone.Identifier is an NTFS ADS appended as "path:Zone.Identifier"
        let zone = format!("{}:Zone.Identifier", path.display());
        let _ = std::fs::remove_file(&zone);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
}

fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("taskkill");
        crate::commands::process_utils::hide_window(&mut cmd);
        let _ = cmd.args(["/F", "/PID", &pid.to_string()]).output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .output();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_model_size_from_common_gguf_names() {
        assert_eq!(estimate_params_b_from_text("Qwen3.5 9B Q5 K M"), Some(9.0));
        assert_eq!(
            estimate_params_b_from_text("Meta-Llama-3-8B-Instruct-Q4_K_M"),
            Some(8.0)
        );
        assert_eq!(
            estimate_params_b_from_text("qwen2.5-coder:14b-instruct-q6_K"),
            Some(14.0)
        );
    }

    #[test]
    fn classifies_llama_cpp_gpu_and_cpu_assets() {
        assert!(is_cuda_llama_cpp_asset(
            "llama-b999-bin-win-cuda-cu12.4-x64.zip"
        ));
        assert!(!is_cuda_llama_cpp_asset(
            "cudart-llama-bin-win-cuda-12.4-x64.zip"
        ));
        assert!(is_cuda_runtime_llama_cpp_asset(
            "cudart-llama-bin-win-cuda-12.4-x64.zip"
        ));
        assert_eq!(
            cuda_runtime_marker("llama-b999-bin-win-cuda-12.4-x64.zip"),
            Some("cuda-12.4".to_string())
        );
        assert!(is_vulkan_llama_cpp_asset(
            "llama-b999-bin-win-vulkan-x64.zip"
        ));
        assert!(is_cpu_llama_cpp_asset("llama-b999-bin-win-cpu-x64.zip"));
        assert!(!is_cpu_llama_cpp_asset(
            "llama-b999-bin-win-cuda-cu12.4-x64.zip"
        ));
    }
}
