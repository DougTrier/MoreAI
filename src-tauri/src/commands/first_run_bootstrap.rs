// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

//! first_run_bootstrap.rs - first-run AI readiness coordinator.
//!
//! This command composes the existing Ollama, BitNet/llama.cpp, hardware, and
//! model-registry pieces into one product-level startup check. It scans first,
//! imports usable models, and returns an explicit Starter Pack plan when no
//! usable local AI model is available.

use crate::commands::easy_swarm::{estimate_ram_for_bitnet_tag, ModelRegistry};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use sysinfo::{Disks, System};
use tauri::{AppHandle, Emitter, Manager, State};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapHardwareProfile {
    pub ram_total_mb: u32,
    pub cpu_cores: u32,
    pub disk_free_gb: u32,
    pub has_gpu: bool,
    pub gpu_name: Option<String>,
    pub vram_total_mb: u32,
    pub vram_available_mb: u32,
    pub hardware_note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StarterRecommendation {
    pub runtime: String,
    pub model_name: String,
    pub label: String,
    pub source: String,
    pub size_label: String,
    pub reason: String,
    pub installed: bool,
    pub runnable_now: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StarterPackPlan {
    pub required: bool,
    pub message: String,
    pub ollama: StarterRecommendation,
    pub llama_cpp: StarterRecommendation,
    pub next_action: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct LocalRuntimeInventory {
    pub huggingface_cache_model_count: usize,
    pub more_ai_hf_model_count: usize,
    pub more_ai_managed_model_count: usize,
    pub comfyui_checkpoint_count: usize,
    pub lm_studio_folder_model_count: usize,
    pub lm_studio_live_server_count: usize,
    pub lm_studio_live_model_count: usize,
    pub discovered_image_asset_count: usize,
    pub inventory_state_counts: HashMap<String, usize>,
    pub assets: Vec<LocalInventoryAsset>,
    pub scanned_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalInventoryAsset {
    pub id: String,
    pub source: String,
    pub path: String,
    pub filename: String,
    pub state: String,
    pub runtime_target: String,
    pub capability: String,
    pub reason: String,
    pub next_action: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalOpenAiRuntimeProbe {
    pub label: String,
    pub base_url: String,
    pub pid: Option<u32>,
    pub process_name: Option<String>,
    pub model_count: usize,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FirstRunBootstrapStatus {
    pub completed: bool,
    pub starter_required: bool,
    pub notice: String,
    pub local_model_count: i64,
    pub ollama_detected_count: usize,
    pub ollama_imported_count: usize,
    pub llama_cpp_detected_count: usize,
    pub inventory: LocalRuntimeInventory,
    pub hardware: BootstrapHardwareProfile,
    pub starter_pack: StarterPackPlan,
    pub actions: Vec<String>,
    pub warnings: Vec<String>,
}

#[tauri::command]
pub async fn run_first_run_ai_bootstrap(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<FirstRunBootstrapStatus, String> {
    let pool = &*state.pool;
    let mut actions = Vec::new();
    let mut warnings = Vec::new();

    let hardware = scan_bootstrap_hardware();
    actions.push(format!("Hardware scanned: {}", hardware.hardware_note));
    let mut inventory = scan_local_runtime_inventory(&app);
    let lm_studio_servers = probe_lm_studio_servers().await;
    inventory.lm_studio_live_server_count = lm_studio_servers.len();
    inventory.lm_studio_live_model_count = lm_studio_servers
        .iter()
        .map(|server| server.model_count)
        .sum();
    actions.push(format!(
        "Runtime inventory scanned: {} Hugging Face cache model(s), {} More AI HF model folder(s), {} managed local model file(s), {} ComfyUI checkpoint(s), {} LM Studio folder model(s), {} live LM Studio server(s).",
        inventory.huggingface_cache_model_count,
        inventory.more_ai_hf_model_count,
        inventory.more_ai_managed_model_count,
        inventory.comfyui_checkpoint_count,
        inventory.lm_studio_folder_model_count,
        inventory.lm_studio_live_server_count
    ));
    if let Some(count) = inventory.inventory_state_counts.get("ready_gguf").copied() {
        if count > 0 {
            actions.push(format!(
                "Found {count} external GGUF file(s) in LM Studio, Hugging Face, or local folders. They are compatible with More AI's llama.cpp / BitNet import path, but are not silently copied on first launch."
            ));
        }
    }
    if let Some(count) = inventory.inventory_state_counts.get("ready_chat").copied() {
        if count > 0 {
            actions.push(format!(
                "Found {count} GGUF file(s) already inside the More AI BitNet model folder and ready for local chat."
            ));
        }
    }
    if let Some(count) = inventory.inventory_state_counts.get("unsupported").copied() {
        if count > 0 {
            warnings.push(format!(
                "Found {count} local asset(s) that are not directly runnable by the current local runtimes. They remain inventory-only until a supported runner/import path exists."
            ));
        }
    }
    let mut imported_lm_studio = 0usize;
    for server in &lm_studio_servers {
        for model in &server.models {
            if upsert_lm_studio_model(pool, &server.base_url, model).await? {
                imported_lm_studio += 1;
            }
        }
    }
    if imported_lm_studio > 0 {
        actions.push(format!(
            "Imported {} live LM Studio model(s) into More AI selectors.",
            imported_lm_studio
        ));
        let _ = app.emit("models:updated", ());
    }

    // Re-register and re-route local GGUF files that already exist in the
    // More AI BitNet/llama.cpp folder. This is idempotent.
    crate::commands::bitnet_server::enforce_bitnet_routing(pool).await;

    let llama_cpp_models = crate::commands::bitnet_server::scan_local_bitnet_models();
    let runnable_llama_cpp_models = llama_cpp_models
        .iter()
        .filter(|m| m.get("runnable").and_then(|v| v.as_bool()).unwrap_or(true))
        .collect::<Vec<_>>();
    if !runnable_llama_cpp_models.is_empty() {
        actions.push(format!(
            "Found {} llama.cpp / BitNet local model(s).",
            runnable_llama_cpp_models.len()
        ));
    }

    let llama_cpp_local_names = runnable_llama_cpp_models
        .iter()
        .filter_map(|m| {
            m.get("local_name")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .collect::<std::collections::HashSet<_>>();

    let ollama_models = crate::commands::ollama::list_local_ollama_models()
        .await
        .unwrap_or_default();
    if !ollama_models.is_empty() {
        actions.push(format!(
            "Found {} installed Ollama model(s).",
            ollama_models.len()
        ));
    }

    let mut imported_ollama = 0usize;
    for model in &ollama_models {
        if should_skip_ollama_model(&model.name, &llama_cpp_local_names) {
            continue;
        }
        if upsert_ollama_model(pool, &model.name).await? {
            imported_ollama += 1;
        }
    }
    if imported_ollama > 0 {
        actions.push(format!(
            "Imported {} Ollama model(s) into More AI selectors.",
            imported_ollama
        ));
        let _ = app.emit("models:updated", ());
    }

    let local_model_count = count_usable_local_chat_models(pool).await?;
    if local_model_count == 0 && inventory.discovered_image_asset_count > 0 {
        warnings.push(format!(
            "Found {} local image/model asset(s), but no runnable local chat model yet. More AI will keep those assets in setup/diagnostics until a supported runner is ready.",
            inventory.discovered_image_asset_count
        ));
    }
    let registry = crate::commands::easy_swarm::load_model_registry(&app).ok();
    if registry.is_none() {
        warnings.push(
            "Bundled model registry was not available; using built-in starter defaults."
                .to_string(),
        );
    }

    let starter_pack = build_starter_pack_plan(
        local_model_count == 0,
        &hardware,
        registry.as_ref(),
        &ollama_models,
        &llama_cpp_local_names,
    );

    let starter_required = starter_pack.required;
    let completed = !starter_required;
    let notice = if starter_required {
        starter_pack.message.clone()
    } else if local_model_count > 0 {
        format!(
            "More AI found {} usable local AI model(s) and imported anything new. You are ready to use local AI.",
            local_model_count
        )
    } else {
        "More AI finished the first-run AI check.".to_string()
    };

    if completed {
        let _ = sqlx::query(
            "INSERT INTO app_config (key, value) VALUES ('ai_bootstrap_completed', 'true')
             ON CONFLICT(key) DO UPDATE SET value = 'true'",
        )
        .execute(pool)
        .await;
    }

    let status = FirstRunBootstrapStatus {
        completed,
        starter_required,
        notice,
        local_model_count,
        ollama_detected_count: ollama_models.len(),
        ollama_imported_count: imported_ollama,
        llama_cpp_detected_count: runnable_llama_cpp_models.len(),
        inventory,
        hardware,
        starter_pack,
        actions,
        warnings,
    };

    let _ = app.emit("first_run_bootstrap:status", &status);
    Ok(status)
}

async fn probe_lm_studio_servers() -> Vec<LocalOpenAiRuntimeProbe> {
    let listening = local_listening_ports_by_pid();
    if listening.is_empty() {
        return Vec::new();
    }
    let process_names = process_names_by_pid();
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(900))
        .build()
    {
        Ok(client) => client,
        Err(_) => return Vec::new(),
    };

    let mut probes = Vec::new();
    for (port, pid) in listening {
        let process_name = process_names.get(&pid).cloned();
        if !process_name
            .as_deref()
            .map(is_lm_studio_process_name)
            .unwrap_or(false)
        {
            continue;
        }
        let base_url = format!("http://127.0.0.1:{port}");
        let Ok(resp) = client.get(format!("{base_url}/v1/models")).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.json::<OpenAiModelsResponse>().await else {
            continue;
        };
        let mut models = body
            .data
            .into_iter()
            .filter_map(|entry| {
                let id = entry.id.trim().to_string();
                (!id.is_empty()).then_some(id)
            })
            .collect::<Vec<_>>();
        models.sort();
        models.dedup();
        if models.is_empty() {
            continue;
        }
        probes.push(LocalOpenAiRuntimeProbe {
            label: "LM Studio".to_string(),
            base_url,
            pid: Some(pid),
            process_name,
            model_count: models.len(),
            models,
        });
    }
    probes
}

#[derive(Debug, Deserialize)]
struct OpenAiModelsResponse {
    data: Vec<OpenAiModelEntry>,
}

#[derive(Debug, Deserialize)]
struct OpenAiModelEntry {
    id: String,
}

fn is_lm_studio_process_name(process_name: &str) -> bool {
    let name = process_name.to_lowercase();
    name.contains("lm studio") || name.contains("lmstudio")
}

fn local_listening_ports_by_pid() -> HashMap<u16, u32> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let Ok(out) = std::process::Command::new("netstat")
            .args(["-ano"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return HashMap::new();
        };
        parse_netstat_listening_ports(&String::from_utf8_lossy(&out.stdout))
    }
    #[cfg(not(target_os = "windows"))]
    {
        HashMap::new()
    }
}

fn parse_netstat_listening_ports(output: &str) -> HashMap<u16, u32> {
    let mut ports = HashMap::new();
    for line in output.lines() {
        let parts = line.split_whitespace().collect::<Vec<_>>();
        if parts.len() < 5
            || !parts
                .iter()
                .any(|part| part.eq_ignore_ascii_case("LISTENING"))
        {
            continue;
        }
        let local_addr = parts[1];
        let pid_str = parts.last().copied().unwrap_or_default();
        let Some(port) = parse_localhost_port(local_addr) else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        ports.insert(port, pid);
    }
    ports
}

fn parse_localhost_port(local_addr: &str) -> Option<u16> {
    let addr = local_addr.trim();
    if !(addr.starts_with("127.0.0.1:")
        || addr.starts_with("0.0.0.0:")
        || addr.starts_with("[::1]:")
        || addr.starts_with("[::]:"))
    {
        return None;
    }
    addr.rsplit(':').next()?.parse::<u16>().ok()
}

fn process_names_by_pid() -> HashMap<u32, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let Ok(out) = std::process::Command::new("tasklist")
            .args(["/fo", "csv", "/nh"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return HashMap::new();
        };
        parse_tasklist_process_names(&out.stdout)
    }
    #[cfg(not(target_os = "windows"))]
    {
        HashMap::new()
    }
}

#[cfg(target_os = "windows")]
fn parse_tasklist_process_names(bytes: &[u8]) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(bytes);
    for record in rdr.records().flatten() {
        let Some(name) = record.get(0) else {
            continue;
        };
        let Some(pid) = record.get(1).and_then(|value| value.parse::<u32>().ok()) else {
            continue;
        };
        map.insert(pid, name.to_string());
    }
    map
}

fn scan_local_runtime_inventory(app: &AppHandle) -> LocalRuntimeInventory {
    let mut inventory = LocalRuntimeInventory::default();

    if let Some(home) = dirs::home_dir() {
        let hf_cache = home.join(".cache").join("huggingface").join("hub");
        inventory.huggingface_cache_model_count = count_hf_cache_model_dirs(&hf_cache);
        collect_inventory_assets(&mut inventory, &hf_cache, "huggingface_cache");
        push_scanned_path(&mut inventory, &hf_cache);

        let more_ai_models = home.join(".more_ai").join("models");
        inventory.more_ai_managed_model_count = count_model_weight_files(&more_ai_models);
        collect_inventory_assets(&mut inventory, &more_ai_models, "more_ai_managed");
        push_scanned_path(&mut inventory, &more_ai_models);

        let lm_cache = home.join(".cache").join("lm-studio").join("models");
        inventory.lm_studio_folder_model_count += count_model_weight_files(&lm_cache);
        collect_inventory_assets(&mut inventory, &lm_cache, "lm_studio_folder");
        push_scanned_path(&mut inventory, &lm_cache);

        for path in comfyui_checkpoint_candidates_from_home(&home) {
            inventory.comfyui_checkpoint_count += count_model_weight_files(&path);
            collect_inventory_assets(&mut inventory, &path, "comfyui_checkpoint");
            push_scanned_path(&mut inventory, &path);
        }
    }

    if let Ok(app_data) = app.path().app_data_dir() {
        let more_ai_hf = app_data.join("hf_models");
        inventory.more_ai_hf_model_count = count_child_dirs(&more_ai_hf);
        collect_inventory_assets(&mut inventory, &more_ai_hf, "more_ai_hf");
        push_scanned_path(&mut inventory, &more_ai_hf);

        for folder in ["models", "image_models", "video_models", "music_models"] {
            let path = app_data.join(folder);
            inventory.more_ai_managed_model_count += count_model_weight_files(&path);
            collect_inventory_assets(&mut inventory, &path, "more_ai_managed");
            push_scanned_path(&mut inventory, &path);
        }
    }

    for path in lm_studio_platform_candidates() {
        inventory.lm_studio_folder_model_count += count_model_weight_files(&path);
        collect_inventory_assets(&mut inventory, &path, "lm_studio_folder");
        push_scanned_path(&mut inventory, &path);
    }

    for path in comfyui_platform_candidates() {
        inventory.comfyui_checkpoint_count += count_model_weight_files(&path);
        collect_inventory_assets(&mut inventory, &path, "comfyui_checkpoint");
        push_scanned_path(&mut inventory, &path);
    }

    inventory.discovered_image_asset_count = inventory.more_ai_hf_model_count
        + inventory.comfyui_checkpoint_count
        + count_hf_imageish_cache_dirs();
    inventory.scanned_paths.sort();
    inventory.scanned_paths.dedup();
    inventory.assets.sort_by(|a, b| a.path.cmp(&b.path));
    inventory.assets.dedup_by(|a, b| a.path == b.path);
    inventory.inventory_state_counts.clear();
    for asset in &inventory.assets {
        *inventory
            .inventory_state_counts
            .entry(asset.state.clone())
            .or_insert(0) += 1;
    }
    inventory
}

fn collect_inventory_assets(inventory: &mut LocalRuntimeInventory, root: &Path, source: &str) {
    if !root.exists() {
        return;
    }
    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_depth(6)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
        .take(300)
    {
        if let Some(asset) = classify_inventory_asset(entry.path(), source) {
            inventory.assets.push(asset);
        }
    }
}

fn classify_inventory_asset(path: &Path, source: &str) -> Option<LocalInventoryAsset> {
    let filename = path.file_name()?.to_string_lossy().to_string();
    let lower_name = filename.to_ascii_lowercase();
    let lower_path = path.to_string_lossy().to_ascii_lowercase();
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if lower_name.ends_with(".incomplete") || lower_path.contains(".incomplete") {
        return Some(make_inventory_asset(
            path,
            source,
            "unsupported",
            "unknown",
            "partial_download",
            "Partial Hugging Face download found; More AI will not register incomplete model files.",
            "Resume or re-download the model before importing.",
        ));
    }

    match ext.as_str() {
        "gguf" => {
            if is_inside_more_ai_bitnet_dir(path) {
                Some(make_inventory_asset(
                    path,
                    source,
                    "ready_chat",
                    "llama_cpp_bitnet",
                    "chat",
                    "GGUF is already inside More AI's llama.cpp / BitNet model folder.",
                    "Select the model in Chat, DugBee/COE, IDE, or Swarm.",
                ))
            } else {
                Some(make_inventory_asset(
                    path,
                    source,
                    "ready_gguf",
                    "llama_cpp_bitnet",
                    "chat",
                    "Compatible GGUF found outside More AI's managed model folder.",
                    "Import this GGUF into More AI's BitNet models folder before running it.",
                ))
            }
        }
        "safetensors" | "ckpt" => {
            if looks_like_image_asset(&lower_path) || source == "comfyui_checkpoint" {
                Some(make_inventory_asset(
                    path,
                    source,
                    "ready_image",
                    "comfyui_image_runner",
                    "image",
                    "Image checkpoint found; it can be used when a supported local image runner is configured.",
                    "Start or install the local image runner, then refresh Picture Editor.",
                ))
            } else if looks_like_audio_asset(&lower_path) {
                Some(make_inventory_asset(
                    path,
                    source,
                    "ready_audio",
                    "ace_step_or_voice_runtime",
                    "audio",
                    "Audio or music model asset found; it must be routed through the matching local audio runtime.",
                    "Open Music Studio or Voice tools to attach the compatible runtime.",
                ))
            } else if looks_like_video_asset(&lower_path) {
                Some(make_inventory_asset(
                    path,
                    source,
                    "ready_video",
                    "video_runtime",
                    "video",
                    "Video model asset found; it must be routed through a supported video runner.",
                    "Open Video tools after installing or starting the supported runner.",
                ))
            } else {
                Some(make_inventory_asset(
                    path,
                    source,
                    "needs_runtime",
                    "unknown_local_runner",
                    "unknown",
                    "Model weight found, but More AI cannot prove the correct local runner from the file alone.",
                    "Keep as inventory until a compatible runner or manifest identifies it.",
                ))
            }
        }
        "bin" | "pt" | "pth" | "onnx" => Some(make_inventory_asset(
            path,
            source,
            "inventory_only",
            "unknown_local_runner",
            "unknown",
            "Generic model weight found. More AI will not register it into chat selectors without a verified runner and model manifest.",
            "Use the model catalog or a compatible workspace-specific importer.",
        )),
        _ => None,
    }
}

fn make_inventory_asset(
    path: &Path,
    source: &str,
    state: &str,
    runtime_target: &str,
    capability: &str,
    reason: &str,
    next_action: &str,
) -> LocalInventoryAsset {
    let path_string = path.to_string_lossy().to_string();
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("model-file")
        .to_string();
    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    LocalInventoryAsset {
        id: format!("{}:{}", source, stable_inventory_key(&path_string)),
        source: source.to_string(),
        path: path_string,
        filename,
        state: state.to_string(),
        runtime_target: runtime_target.to_string(),
        capability: capability.to_string(),
        reason: reason.to_string(),
        next_action: next_action.to_string(),
        size_bytes,
    }
}

fn stable_inventory_key(path: &str) -> String {
    let slug = path
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>();
    slug.split('-')
        .filter(|part| !part.is_empty())
        .take(12)
        .collect::<Vec<_>>()
        .join("-")
}

fn is_inside_more_ai_bitnet_dir(path: &Path) -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let bitnet_dir = home.join(".more_ai").join("models").join("bitnet");
    path_starts_with_lossy(path, &bitnet_dir)
}

fn path_starts_with_lossy(path: &Path, root: &Path) -> bool {
    let path_text = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let root_text = root
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    path_text.starts_with(&root_text)
}

fn looks_like_image_asset(lower_path: &str) -> bool {
    [
        "stable-diffusion",
        "sdxl",
        "flux",
        "dreamshaper",
        "controlnet",
        "diffusion",
        "checkpoint",
        "comfyui",
    ]
    .iter()
    .any(|needle| lower_path.contains(needle))
}

fn looks_like_audio_asset(lower_path: &str) -> bool {
    ["ace-step", "music", "audio", "voice", "rvc", "bark", "tts"]
        .iter()
        .any(|needle| lower_path.contains(needle))
}

fn looks_like_video_asset(lower_path: &str) -> bool {
    ["video", "animatediff", "wan", "svd", "motion"]
        .iter()
        .any(|needle| lower_path.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_external_gguf_as_import_ready_not_runnable_chat() {
        let path = PathBuf::from(r"C:\Users\Test\.cache\lm-studio\models\qwen2.5-3b-q4_k_m.gguf");
        let asset = classify_inventory_asset(&path, "lm_studio_folder").expect("gguf asset");

        assert_eq!(asset.state, "ready_gguf");
        assert_eq!(asset.runtime_target, "llama_cpp_bitnet");
        assert_eq!(asset.capability, "chat");
        assert!(asset.next_action.contains("Import this GGUF"));
    }

    #[test]
    fn classifies_image_checkpoint_for_image_runner() {
        let path = PathBuf::from(r"C:\ComfyUI\models\checkpoints\sdxl-base.safetensors");
        let asset = classify_inventory_asset(&path, "comfyui_checkpoint").expect("image asset");

        assert_eq!(asset.state, "ready_image");
        assert_eq!(asset.runtime_target, "comfyui_image_runner");
        assert_eq!(asset.capability, "image");
    }

    #[test]
    fn classifies_partial_huggingface_download_as_unsupported() {
        let path = PathBuf::from(
            r"C:\Users\Test\.cache\huggingface\hub\models--demo\blobs\123.incomplete",
        );
        let asset = classify_inventory_asset(&path, "huggingface_cache").expect("partial asset");

        assert_eq!(asset.state, "unsupported");
        assert_eq!(asset.capability, "partial_download");
    }

    #[test]
    fn classifies_generic_transformer_weight_as_inventory_only() {
        let path =
            PathBuf::from(r"C:\Users\Test\.cache\huggingface\hub\models--demo\pytorch_model.bin");
        let asset = classify_inventory_asset(&path, "huggingface_cache").expect("generic asset");

        assert_eq!(asset.state, "inventory_only");
        assert_eq!(asset.runtime_target, "unknown_local_runner");
    }
}

fn push_scanned_path(inventory: &mut LocalRuntimeInventory, path: &Path) {
    if path.exists() {
        inventory
            .scanned_paths
            .push(path.to_string_lossy().to_string());
    }
}

fn count_child_dirs(path: &Path) -> usize {
    std::fs::read_dir(path)
        .ok()
        .into_iter()
        .flat_map(|entries| entries.filter_map(Result::ok))
        .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .count()
}

fn count_hf_cache_model_dirs(path: &Path) -> usize {
    std::fs::read_dir(path)
        .ok()
        .into_iter()
        .flat_map(|entries| entries.filter_map(Result::ok))
        .filter(|entry| {
            entry.file_type().map(|t| t.is_dir()).unwrap_or(false)
                && entry.file_name().to_string_lossy().starts_with("models--")
        })
        .count()
}

fn count_hf_imageish_cache_dirs() -> usize {
    let Some(home) = dirs::home_dir() else {
        return 0;
    };
    let hf_cache = home.join(".cache").join("huggingface").join("hub");
    std::fs::read_dir(hf_cache)
        .ok()
        .into_iter()
        .flat_map(|entries| entries.filter_map(Result::ok))
        .filter(|entry| {
            if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                return false;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            name.contains("stable-diffusion")
                || name.contains("sdxl")
                || name.contains("flux")
                || name.contains("dreamshaper")
                || name.contains("controlnet")
                || name.contains("diffusion")
        })
        .count()
}

fn count_model_weight_files(path: &Path) -> usize {
    if !path.exists() {
        return 0;
    }
    WalkDir::new(path)
        .follow_links(false)
        .max_depth(6)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
        .filter(|entry| is_model_weight_path(entry.path()))
        .count()
}

fn is_model_weight_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .as_deref(),
        Some("gguf" | "safetensors" | "ckpt" | "bin" | "pt" | "pth" | "onnx")
    )
}

fn comfyui_checkpoint_candidates_from_home(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join("ComfyUI").join("models").join("checkpoints"),
        home.join("Documents")
            .join("ComfyUI")
            .join("models")
            .join("checkpoints"),
        home.join("Desktop")
            .join("ComfyUI")
            .join("models")
            .join("checkpoints"),
    ]
}

fn lm_studio_platform_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(data) = dirs::data_dir() {
        paths.push(data.join("LM Studio").join("models"));
        paths.push(data.join("LMStudio").join("models"));
    }
    if let Some(local) = dirs::data_local_dir() {
        paths.push(local.join("LM Studio").join("models"));
        paths.push(local.join("LMStudio").join("models"));
    }
    paths
}

fn comfyui_platform_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(data) = dirs::data_dir() {
        paths.push(data.join("ComfyUI").join("models").join("checkpoints"));
    }
    if let Some(local) = dirs::data_local_dir() {
        paths.push(local.join("ComfyUI").join("models").join("checkpoints"));
    }
    #[cfg(windows)]
    {
        for drive in 'C'..='Z' {
            paths.push(PathBuf::from(format!(
                "{}:\\ComfyUI\\models\\checkpoints",
                drive
            )));
        }
    }
    paths
}

fn scan_bootstrap_hardware() -> BootstrapHardwareProfile {
    let mut sys = System::new_all();
    sys.refresh_all();
    let ram_total_mb = (sys.total_memory() / 1024 / 1024) as u32;
    let cpu_cores = sys.cpus().len() as u32;
    let disk_free_gb = Disks::new_with_refreshed_list()
        .iter()
        .map(|d| d.available_space() / 1024 / 1024 / 1024)
        .max()
        .unwrap_or(0) as u32;
    let (vram_total_mb, vram_available_mb, has_gpu, gpu_name) =
        crate::commands::hardware_scan::read_gpu_info();

    let hardware_note = if has_gpu {
        format!(
            "{} with {} GB VRAM, {} GB RAM, {} CPU core(s).",
            gpu_name.as_deref().unwrap_or("GPU"),
            vram_total_mb / 1024,
            ram_total_mb / 1024,
            cpu_cores
        )
    } else {
        format!(
            "CPU-only or onboard graphics path, {} GB RAM, {} CPU core(s).",
            ram_total_mb / 1024,
            cpu_cores
        )
    };

    BootstrapHardwareProfile {
        ram_total_mb,
        cpu_cores,
        disk_free_gb,
        has_gpu,
        gpu_name,
        vram_total_mb,
        vram_available_mb,
        hardware_note,
    }
}

fn should_skip_ollama_model(
    model_name: &str,
    llama_cpp_local_names: &std::collections::HashSet<String>,
) -> bool {
    let lower = model_name.to_lowercase();
    if lower.contains("bitnet") || lower.contains("trilm") {
        return true;
    }
    let base = model_name.split(':').next().unwrap_or(model_name);
    llama_cpp_local_names.contains(base)
}

async fn upsert_ollama_model(pool: &sqlx::SqlitePool, model_name: &str) -> Result<bool, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let endpoint = "http://127.0.0.1:11434/v1";
    let display = model_display_name(model_name);

    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM models
         WHERE provider_type = 'ollama'
           AND model_name = ?
           AND COALESCE(user_deleted, 0) = 0
         LIMIT 1",
    )
    .bind(model_name)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to check model registry: {e}"))?;

    if let Some(id) = existing {
        sqlx::query(
            "UPDATE models
             SET endpoint_url = ?,
                 source_class = 'local_llm',
                 enabled = 1,
                 supports_streaming = 1,
                 availability_status = 'available',
                 auth_status = 'valid',
                 runtime_source = 'ollama',
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(endpoint)
        .bind(now)
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to refresh Ollama model registration: {e}"))?;
        return Ok(false);
    }

    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cert_fingerprint, cost_tier,
            shareable, max_context_tokens, availability_status, auth_status,
            runtime_source, discovered_at, created_at, updated_at)
         VALUES
           (?, ?, 'ollama', ?, 'local_llm', '', ?, 1, 1, NULL, 'free',
            0, NULL, 'available', 'valid', 'ollama', ?, ?, ?)",
    )
    .bind(id)
    .bind(display)
    .bind(endpoint)
    .bind(model_name)
    .bind(&now)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to import Ollama model: {e}"))?;

    Ok(true)
}

async fn upsert_lm_studio_model(
    pool: &sqlx::SqlitePool,
    base_url: &str,
    model_name: &str,
) -> Result<bool, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let display = model_display_name(model_name);

    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM models
         WHERE provider_type = 'lm_studio'
           AND endpoint_url = ?
           AND model_name = ?
           AND COALESCE(user_deleted, 0) = 0
         LIMIT 1",
    )
    .bind(base_url)
    .bind(model_name)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to check LM Studio model registry: {e}"))?;

    if let Some(id) = existing {
        sqlx::query(
            "UPDATE models
             SET source_class = 'local_llm',
                 enabled = 1,
                 supports_streaming = 1,
                 availability_status = 'available',
                 auth_status = 'valid',
                 runtime_source = 'lm_studio',
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(now)
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to refresh LM Studio model registration: {e}"))?;
        return Ok(false);
    }

    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO models
           (id, display_name, provider_type, endpoint_url, source_class, api_key_ref,
            model_name, enabled, supports_streaming, cert_fingerprint, cost_tier,
            shareable, max_context_tokens, availability_status, auth_status,
            runtime_source, discovered_at, created_at, updated_at)
         VALUES
           (?, ?, 'lm_studio', ?, 'local_llm', '', ?, 1, 1, NULL, 'free',
            0, NULL, 'available', 'valid', 'lm_studio', ?, ?, ?)",
    )
    .bind(id)
    .bind(display)
    .bind(base_url)
    .bind(model_name)
    .bind(&now)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to import LM Studio model: {e}"))?;

    Ok(true)
}

async fn count_usable_local_chat_models(pool: &sqlx::SqlitePool) -> Result<i64, String> {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*)
         FROM models
         WHERE enabled = 1
           AND COALESCE(user_deleted, 0) = 0
           AND source_class = 'local_llm'
           AND provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'vllm', 'bitnet', 'bridge')
           AND LOWER(model_name) NOT LIKE '%spokesperson%'
           AND LOWER(model_name) NOT LIKE '%tts%'
           AND LOWER(model_name) NOT LIKE '%embed%'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Failed to count local AI models: {e}"))
}

fn build_starter_pack_plan(
    required: bool,
    hardware: &BootstrapHardwareProfile,
    registry: Option<&ModelRegistry>,
    ollama_models: &[crate::commands::ollama::OllamaLocalModel],
    llama_cpp_local_names: &std::collections::HashSet<String>,
) -> StarterPackPlan {
    let ollama = choose_ollama_starter(hardware, ollama_models);
    let llama_cpp = choose_llama_cpp_starter(hardware, registry, llama_cpp_local_names);
    let message = if required {
        "More AI is a multi-agent AI app, but we do not ship large AI models inside the installer. During setup we did not find any usable local models on this computer, so More AI should download a light starter model for Ollama and a CPU-safe llama.cpp / BitNet model so you have a working base. You can skip or cancel, but a local model or API key will be needed later for the best experience.".to_string()
    } else {
        "More AI found usable local AI models, so Starter Pack downloads are not required."
            .to_string()
    };
    let next_action = if required {
        "Open Settings > Local LLM and approve the Starter Pack downloads.".to_string()
    } else {
        "No Starter Pack action required.".to_string()
    };

    StarterPackPlan {
        required,
        message,
        ollama,
        llama_cpp,
        next_action,
    }
}

fn choose_ollama_starter(
    hardware: &BootstrapHardwareProfile,
    installed: &[crate::commands::ollama::OllamaLocalModel],
) -> StarterRecommendation {
    let (model_name, label, size_label, reason) =
        if hardware.ram_total_mb >= 24 * 1024 || hardware.vram_total_mb >= 8 * 1024 {
            (
                "llama3.1:8b",
                "Llama 3.1 8B",
                "~4.7 GB",
                "Best happy-medium local chat starter for machines with enough memory.",
            )
        } else if hardware.ram_total_mb >= 12 * 1024 {
            (
                "llama3.2:3b",
                "Llama 3.2 3B",
                "~2.0 GB",
                "Good small local chat starter that still feels useful.",
            )
        } else {
            (
                "gemma2:2b",
                "Gemma 2 2B",
                "~1.6 GB",
                "Small CPU-friendly starter for low-memory systems.",
            )
        };

    StarterRecommendation {
        runtime: "ollama".to_string(),
        model_name: model_name.to_string(),
        label: label.to_string(),
        source: "Ollama library".to_string(),
        size_label: size_label.to_string(),
        reason: reason.to_string(),
        installed: installed.iter().any(|m| m.name == model_name),
        runnable_now: installed.iter().any(|m| m.name == model_name),
    }
}

fn choose_llama_cpp_starter(
    hardware: &BootstrapHardwareProfile,
    registry: Option<&ModelRegistry>,
    installed_local_names: &std::collections::HashSet<String>,
) -> StarterRecommendation {
    let default_tag = "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF";
    let default_local = "llama-3.2-3b-instruct";
    let default_label = "Llama 3.2 3B Instruct - Q4_K_M";
    let default_size = "~2.0 GB";

    if let Some(registry) = registry {
        if let Some(intent) = registry.intents.get("general") {
            let usable_ram = (hardware.ram_total_mb as u64).saturating_sub(4096);
            for tag in &intent.bitnet_candidates {
                let ram = estimate_ram_for_bitnet_tag(registry, tag).unwrap_or(u64::MAX);
                if ram <= usable_ram {
                    if let Some(entry) = registry.bitnet_models.iter().find(|m| &m.tag == tag) {
                        return StarterRecommendation {
                            runtime: "llama_cpp".to_string(),
                            model_name: entry.local_name.clone(),
                            label: entry.label.clone(),
                            source: entry.tag.clone(),
                            size_label: entry.size_label.clone(),
                            reason: "CPU-safe llama.cpp / BitNet starter selected from the bundled More AI registry.".to_string(),
                            installed: installed_local_names.contains(&entry.local_name),
                            runnable_now: installed_local_names.contains(&entry.local_name),
                        };
                    }
                }
            }
        }
    }

    StarterRecommendation {
        runtime: "llama_cpp".to_string(),
        model_name: default_local.to_string(),
        label: default_label.to_string(),
        source: default_tag.to_string(),
        size_label: default_size.to_string(),
        reason: "Fallback CPU-safe starter when the bundled registry cannot be read.".to_string(),
        installed: installed_local_names.contains(default_local),
        runnable_now: installed_local_names.contains(default_local),
    }
}

fn model_display_name(model_name: &str) -> String {
    let base = model_name.split(':').next().unwrap_or(model_name);
    let tag = model_name.split(':').nth(1).unwrap_or("");
    let mut display = base
        .replace(['-', '_'], " ")
        .split_whitespace()
        .map(title_word)
        .collect::<Vec<_>>()
        .join(" ");
    if !tag.is_empty() && tag != "latest" {
        display.push(' ');
        display.push_str(tag);
    }
    display
}

fn title_word(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().to_string() + chars.as_str(),
        None => String::new(),
    }
}
