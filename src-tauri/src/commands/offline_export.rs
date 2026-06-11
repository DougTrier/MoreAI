//! Offline installer export planning and manifest generation.
//!
//! The normal installer stays application-sized. This command creates a large
//! offline export folder only when the user explicitly asks for it. The folder
//! contains `offline_manifest.json` and, when requested, the selected local
//! payloads that are needed by a future one-file offline installer builder.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use walkdir::WalkDir;

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct OfflineExportRequest {
    pub output_dir: Option<String>,
    pub include_runtimes: Vec<String>,
    pub model_ids: Vec<String>,
    pub include_all_local_models: bool,
    pub include_core_dependencies: bool,
    pub include_hf_assets: bool,
    pub copy_payloads: bool,
}

impl Default for OfflineExportRequest {
    fn default() -> Self {
        Self {
            output_dir: None,
            include_runtimes: Vec::new(),
            model_ids: Vec::new(),
            include_all_local_models: true,
            include_core_dependencies: true,
            include_hf_assets: true,
            copy_payloads: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineExportItem {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub version: Option<String>,
    pub source_path: Option<String>,
    pub dest_path: Option<String>,
    pub license: Option<String>,
    pub size_bytes: u64,
    pub included: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineExportModelItem {
    pub id: String,
    pub display_name: String,
    pub provider: String,
    pub runtime: String,
    pub source: String,
    pub model_name: String,
    pub source_path: Option<String>,
    pub dest_path: Option<String>,
    pub capabilities: Vec<String>,
    pub input_modalities: Vec<String>,
    pub output_modalities: Vec<String>,
    pub size_bytes: u64,
    pub license: Option<String>,
    pub included: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineIntegrityFile {
    pub path: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineIntegrity {
    pub algorithm: String,
    pub files: Vec<OfflineIntegrityFile>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineManifest {
    pub created_at: String,
    pub more_ai_version: String,
    pub platform: String,
    pub runtimes: Vec<OfflineExportItem>,
    pub models: Vec<OfflineExportModelItem>,
    pub dependencies: Vec<OfflineExportItem>,
    pub total_size_bytes: u64,
    pub license_notes: Vec<String>,
    pub integrity: OfflineIntegrity,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineExportPlan {
    pub output_dir: String,
    pub manifest_path: String,
    pub estimated_size_bytes: u64,
    pub runtimes: Vec<OfflineExportItem>,
    pub models: Vec<OfflineExportModelItem>,
    pub dependencies: Vec<OfflineExportItem>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OfflineExportResult {
    pub output_dir: String,
    pub manifest_path: String,
    pub total_size_bytes: u64,
    pub copied_files: usize,
    pub manifest: OfflineManifest,
}

#[derive(Debug, Deserialize)]
struct OllamaLayer {
    digest: Option<String>,
    size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct OllamaConfig {
    digest: Option<String>,
    size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct OllamaManifestFile {
    config: Option<OllamaConfig>,
    layers: Option<Vec<OllamaLayer>>,
}

#[tauri::command]
pub async fn estimate_offline_export(
    app: AppHandle,
    state: State<'_, AppState>,
    request: OfflineExportRequest,
) -> Result<OfflineExportPlan, String> {
    build_export_plan(&app, &state, &request).await
}

#[tauri::command]
pub async fn export_offline_installer(
    app: AppHandle,
    state: State<'_, AppState>,
    mut request: OfflineExportRequest,
) -> Result<OfflineExportResult, String> {
    request.copy_payloads = true;
    let plan = build_export_plan(&app, &state, &request).await?;
    let output_dir = PathBuf::from(&plan.output_dir);
    let manifest_path = PathBuf::from(&plan.manifest_path);

    fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Cannot create offline export folder: {e}"))?;

    let mut integrity_files = Vec::new();
    let mut copied_files = 0usize;

    for item in plan.runtimes.iter().chain(plan.dependencies.iter()) {
        if !item.included {
            continue;
        }
        let Some(source) = item.source_path.as_deref() else {
            continue;
        };
        let Some(dest) = item.dest_path.as_deref() else {
            continue;
        };
        copied_files += copy_payload_path(
            Path::new(source),
            &output_dir.join(dest),
            &output_dir,
            &mut integrity_files,
        )?;
    }

    for model in &plan.models {
        if !model.included {
            continue;
        }
        copied_files += copy_model_payload(model, &output_dir, &mut integrity_files)?;
    }

    let total_size_bytes = plan
        .runtimes
        .iter()
        .chain(plan.dependencies.iter())
        .filter(|i| i.included)
        .map(|i| i.size_bytes)
        .chain(
            plan.models
                .iter()
                .filter(|m| m.included)
                .map(|m| m.size_bytes),
        )
        .sum();

    let mut license_notes: BTreeSet<String> = BTreeSet::new();
    for item in plan.runtimes.iter().chain(plan.dependencies.iter()) {
        if let Some(license) = item.license.as_ref().filter(|_| item.included) {
            license_notes.insert(format!("{}: {}", item.label, license));
        }
    }
    for model in &plan.models {
        if let Some(license) = model.license.as_ref().filter(|_| model.included) {
            license_notes.insert(format!("{}: {}", model.display_name, license));
        }
    }

    let manifest = OfflineManifest {
        created_at: chrono::Utc::now().to_rfc3339(),
        more_ai_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: platform_label(),
        runtimes: plan.runtimes,
        models: plan.models,
        dependencies: plan.dependencies,
        total_size_bytes,
        license_notes: license_notes.into_iter().collect(),
        integrity: OfflineIntegrity {
            algorithm: "sha256".to_string(),
            files: integrity_files,
        },
    };

    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Cannot serialize offline manifest: {e}"))?;
    fs::write(&manifest_path, manifest_json)
        .map_err(|e| format!("Cannot write offline manifest: {e}"))?;

    fs::write(
        output_dir.join("README_OFFLINE_EXPORT.txt"),
        "This folder is a More AI offline export payload. It contains offline_manifest.json, selected local model weights, and selected runtime assets. The normal online installer remains separate; a release build can consume this folder to produce one large offline installer.\n",
    )
    .map_err(|e| format!("Cannot write offline export README: {e}"))?;

    Ok(OfflineExportResult {
        output_dir: output_dir.to_string_lossy().to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        total_size_bytes,
        copied_files,
        manifest,
    })
}

async fn build_export_plan(
    app: &AppHandle,
    state: &State<'_, AppState>,
    request: &OfflineExportRequest,
) -> Result<OfflineExportPlan, String> {
    let output_dir = resolve_output_dir(app, request)?;
    let manifest_path = output_dir.join("offline_manifest.json");
    let runtimes = runtime_items(app, request);
    let dependencies = if request.include_core_dependencies {
        dependency_items(app)
    } else {
        Vec::new()
    };
    let models = model_items(app, state, request).await?;

    let estimated_size_bytes = runtimes
        .iter()
        .chain(dependencies.iter())
        .filter(|i| i.included)
        .map(|i| i.size_bytes)
        .chain(models.iter().filter(|m| m.included).map(|m| m.size_bytes))
        .sum();

    let mut warnings = Vec::new();
    if !models.iter().any(|m| m.included) {
        warnings.push(
            "No local model payloads were found for this export. The installer can still include runtimes, but offline AI features need at least one local model.".to_string(),
        );
    }
    if runtimes
        .iter()
        .chain(dependencies.iter())
        .any(|i| !i.included)
    {
        warnings.push(
            "Some optional runtime assets were not found on this machine. They are listed in the manifest plan with a repair reason instead of being silently skipped.".to_string(),
        );
    }
    if request.copy_payloads {
        warnings.push(
            "Offline exports can be very large because model weights are copied into the payload folder.".to_string(),
        );
    }

    Ok(OfflineExportPlan {
        output_dir: output_dir.to_string_lossy().to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        estimated_size_bytes,
        runtimes,
        models,
        dependencies,
        warnings,
    })
}

fn resolve_output_dir(app: &AppHandle, request: &OfflineExportRequest) -> Result<PathBuf, String> {
    if let Some(path) = request.output_dir.as_ref().filter(|p| !p.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }

    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {e}"))?
        .join("offline_exports");
    Ok(base.join(format!(
        "more-ai-offline-{}",
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    )))
}

fn runtime_items(app: &AppHandle, request: &OfflineExportRequest) -> Vec<OfflineExportItem> {
    let requested = requested_runtime_set(request);
    let mut out = Vec::new();

    push_if_requested(
        &mut out,
        &requested,
        "ollama",
        "Ollama Runtime",
        "chat_runtime",
        find_ollama_exe(),
        Some("Ollama license; verify redistribution terms for the selected release.".to_string()),
        "Ollama runtime was not found. More AI can still export other local runtimes and hosted/API setup metadata.",
    );

    push_if_requested(
        &mut out,
        &requested,
        "bitnet_engine",
        "llama.cpp / BitNet Runtime",
        "chat_runtime",
        find_bitnet_engine(app),
        Some("llama.cpp MIT license plus any bundled binary release terms.".to_string()),
        "BitNet runtime was not found in app resources or the user runtime folder.",
    );

    push_if_requested(
        &mut out,
        &requested,
        "comfyui",
        "ComfyUI Image Runner",
        "image_runtime",
        find_comfyui_dir(),
        Some("ComfyUI GPL-3.0 license; bundled nodes may carry additional licenses.".to_string()),
        "ComfyUI was not found in common install folders. Local image models may still be listed as unavailable until the runner is installed.",
    );

    out
}

fn dependency_items(app: &AppHandle) -> Vec<OfflineExportItem> {
    let mut out = Vec::new();
    let manifest_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_root
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or(manifest_root.clone());

    push_dependency(
        &mut out,
        "more_ai_app",
        "More AI Desktop Application",
        "application",
        std::env::current_exe().ok(),
        Some("More AI application license.".to_string()),
        "Current executable could not be resolved.",
    );
    push_dependency(
        &mut out,
        "database_migrations",
        "Database Migrations",
        "database",
        Some(manifest_root.join("migrations")),
        Some("More AI application license.".to_string()),
        "Migration folder was not found.",
    );
    push_dependency(
        &mut out,
        "embedded_python",
        "Embedded Python Runtime And Wheelhouse",
        "python_runtime",
        find_resource_path(app, "python_env.zip"),
        Some("Python PSF license plus wheelhouse package licenses.".to_string()),
        "python_env.zip was not found. Run the release build script before creating a complete offline installer.",
    );
    push_dependency(
        &mut out,
        "dugbee_voice_assets",
        "DugBee Voice Assets",
        "voice_runtime",
        find_first_existing(vec![
            repo_root.join("bee_server.py"),
            app.path()
                .app_data_dir()
                .ok()
                .map(|p| p.join("bee_server.py"))
                .unwrap_or_else(|| PathBuf::from("bee_server.py")),
        ]),
        Some("Voice engine and model licenses vary by selected voice asset.".to_string()),
        "DugBee voice script/assets were not found.",
    );
    push_dependency(
        &mut out,
        "playwright_browsers",
        "Browser Automation Runtime",
        "browser_runtime",
        find_resource_path(app, "playwright_browsers.zip"),
        Some("Playwright and bundled browser licenses.".to_string()),
        "playwright_browsers.zip was not found. Browser automation will need setup guidance on an offline machine.",
    );
    push_dependency(
        &mut out,
        "ffmpeg_media_tools",
        "FFmpeg And Media Tools",
        "media_runtime",
        find_resource_path(app, "ffmpeg").or_else(|| find_path_on_env("ffmpeg.exe")),
        Some("FFmpeg LGPL/GPL depending on build configuration.".to_string()),
        "FFmpeg was not found in bundled resources or PATH.",
    );
    push_dependency(
        &mut out,
        "webview2_bootstrapper",
        "WebView2 Bootstrapper",
        "webview_runtime",
        find_resource_path(app, "MicrosoftEdgeWebView2RuntimeInstallerX64.exe")
            .or_else(|| find_resource_path(app, "MicrosoftEdgeWebview2Setup.exe")),
        Some("Microsoft Edge WebView2 Runtime license.".to_string()),
        "WebView2 bootstrapper was not found in bundled resources.",
    );

    out
}

fn push_if_requested(
    out: &mut Vec<OfflineExportItem>,
    requested: &HashSet<String>,
    id: &str,
    label: &str,
    kind: &str,
    source: Option<PathBuf>,
    license: Option<String>,
    missing_reason: &str,
) {
    if !requested.is_empty() && !requested.contains(id) {
        return;
    }
    push_item(
        out,
        id,
        label,
        kind,
        source,
        license,
        missing_reason,
        "payload/runtimes",
    );
}

fn push_dependency(
    out: &mut Vec<OfflineExportItem>,
    id: &str,
    label: &str,
    kind: &str,
    source: Option<PathBuf>,
    license: Option<String>,
    missing_reason: &str,
) {
    push_item(
        out,
        id,
        label,
        kind,
        source,
        license,
        missing_reason,
        "payload/dependencies",
    );
}

fn push_item(
    out: &mut Vec<OfflineExportItem>,
    id: &str,
    label: &str,
    kind: &str,
    source: Option<PathBuf>,
    license: Option<String>,
    missing_reason: &str,
    dest_root: &str,
) {
    let source = source.filter(|p| p.exists());
    let size_bytes = source.as_ref().map(|p| path_size_bytes(p)).unwrap_or(0);
    let dest_path = source
        .as_ref()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(|name| format!("{dest_root}/{id}/{name}"));
    out.push(OfflineExportItem {
        id: id.to_string(),
        label: label.to_string(),
        kind: kind.to_string(),
        version: None,
        source_path: source.as_ref().map(|p| p.to_string_lossy().to_string()),
        dest_path,
        license,
        size_bytes,
        included: source.is_some(),
        reason: if source.is_some() {
            None
        } else {
            Some(missing_reason.to_string())
        },
    });
}

async fn model_items(
    app: &AppHandle,
    state: &State<'_, AppState>,
    request: &OfflineExportRequest,
) -> Result<Vec<OfflineExportModelItem>, String> {
    let selected: HashSet<String> = request.model_ids.iter().cloned().collect();
    let ollama_sizes = super::ollama::list_local_ollama_models()
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|m| (m.name, m.size_bytes))
        .collect::<HashMap<_, _>>();
    let ollama_root = PathBuf::from(super::ollama::get_ollama_models_path());

    let rows = sqlx::query(
        "SELECT id, display_name, provider_type, endpoint_url, source_class, model_name,
                max_context_tokens, supports_vision
         FROM models
         WHERE enabled = 1
           AND (
                provider_type IN ('ollama', 'llama_cpp', 'lm_studio', 'local')
                OR source_class LIKE 'local%'
                OR endpoint_url LIKE 'http://127.%'
                OR endpoint_url LIKE 'http://localhost%'
           )
         ORDER BY provider_type ASC, display_name ASC",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to list local models for offline export: {e}"))?;

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for row in rows {
        let id: String = row.get("id");
        if !request.include_all_local_models && !selected.contains(&id) {
            continue;
        }
        if !selected.is_empty() && !selected.contains(&id) && !request.include_all_local_models {
            continue;
        }

        let display_name: String = row.get("display_name");
        let provider: String = row.get("provider_type");
        let source_class: String = row.get("source_class");
        let model_name: String = row.get("model_name");
        let supports_vision: i64 = row.get("supports_vision");
        let key = format!("{}::{}", provider, model_name);
        if !seen.insert(key) {
            continue;
        }

        let (source_path, size_bytes, included, reason, dest_path) = resolve_model_payload(
            &provider,
            &source_class,
            &model_name,
            &ollama_root,
            &ollama_sizes,
        );
        let (capabilities, input_modalities, output_modalities) =
            model_modalities(&source_class, supports_vision != 0);

        out.push(OfflineExportModelItem {
            id,
            display_name,
            provider: provider.clone(),
            runtime: runtime_for_provider(&provider),
            source: source_class,
            model_name,
            source_path,
            dest_path,
            capabilities,
            input_modalities,
            output_modalities,
            size_bytes,
            license: Some("Model license is source-specific. Verify the upstream model card before redistribution.".to_string()),
            included,
            reason,
        });
    }

    if request.include_all_local_models {
        add_unregistered_bitnet_models(&mut out, &mut seen);
        if request.include_hf_assets {
            add_hf_asset_folders(app, &mut out, &mut seen);
        }
    }

    out.sort_by(|a, b| a.display_name.cmp(&b.display_name));
    Ok(out)
}

fn resolve_model_payload(
    provider: &str,
    source_class: &str,
    model_name: &str,
    ollama_root: &Path,
    ollama_sizes: &HashMap<String, u64>,
) -> (Option<String>, u64, bool, Option<String>, Option<String>) {
    if provider == "ollama" {
        let manifest = ollama_manifest_path(ollama_root, model_name);
        let exists = manifest.exists();
        let size = ollama_sizes
            .get(model_name)
            .cloned()
            .unwrap_or_else(|| ollama_manifest_payload_size(ollama_root, &manifest));
        return (
            exists.then(|| manifest.to_string_lossy().to_string()),
            size,
            exists,
            (!exists).then(|| {
                "Ollama manifest was not found. Start Ollama or rescan the configured Ollama model folder before exporting.".to_string()
            }),
            Some(format!(
                "payload/models/ollama/{}",
                sanitize_path_segment(model_name)
            )),
        );
    }

    if provider == "llama_cpp" || source_class.contains("local") {
        if let Some(path) = find_gguf_model(model_name) {
            let size = path_size_bytes(&path);
            return (
                Some(path.to_string_lossy().to_string()),
                size,
                true,
                None,
                Some(format!(
                    "payload/models/llama_cpp/{}",
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("model.gguf")
                )),
            );
        }
    }

    (
        None,
        0,
        false,
        Some("No local payload path could be resolved for this model. It is listed for audit, but it will not be copied into the offline export.".to_string()),
        None,
    )
}

fn add_unregistered_bitnet_models(
    out: &mut Vec<OfflineExportModelItem>,
    seen: &mut HashSet<String>,
) {
    let dir = bitnet_models_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("gguf") {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("local-gguf");
        let key = format!("llama_cpp::{stem}");
        if !seen.insert(key) {
            continue;
        }
        out.push(OfflineExportModelItem {
            id: format!("local-gguf:{}", stem),
            display_name: format!("Local GGUF - {}", stem),
            provider: "llama_cpp".to_string(),
            runtime: "llama_cpp".to_string(),
            source: "local_folder".to_string(),
            model_name: stem.to_string(),
            source_path: Some(path.to_string_lossy().to_string()),
            dest_path: Some(format!(
                "payload/models/llama_cpp/{}",
                path.file_name().and_then(|n| n.to_str()).unwrap_or("model.gguf")
            )),
            capabilities: vec!["chat".to_string(), "local_llm".to_string()],
            input_modalities: vec!["text".to_string()],
            output_modalities: vec!["text".to_string()],
            size_bytes: path_size_bytes(&path),
            license: Some("Model license is source-specific. Verify the upstream model card before redistribution.".to_string()),
            included: true,
            reason: None,
        });
    }
}

fn add_hf_asset_folders(
    app: &AppHandle,
    out: &mut Vec<OfflineExportModelItem>,
    seen: &mut HashSet<String>,
) {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return;
    };
    let hf_root = data_dir.join("hf_models");
    let Ok(entries) = fs::read_dir(&hf_root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let folder = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("hf_model");
        let key = format!("hf::{folder}");
        if !seen.insert(key) {
            continue;
        }
        out.push(OfflineExportModelItem {
            id: format!("hf-cache:{folder}"),
            display_name: format!("Hugging Face Cache - {}", folder.replace("__", "/")),
            provider: "huggingface".to_string(),
            runtime: "diffusers_or_local_runner".to_string(),
            source: "huggingface_cache".to_string(),
            model_name: folder.replace("__", "/"),
            source_path: Some(path.to_string_lossy().to_string()),
            dest_path: Some(format!("payload/models/huggingface/{folder}")),
            capabilities: vec!["image_generation".to_string(), "local_asset".to_string()],
            input_modalities: vec!["text".to_string()],
            output_modalities: vec!["image".to_string()],
            size_bytes: path_size_bytes(&path),
            license: Some("Model license is source-specific. Verify the upstream model card before redistribution.".to_string()),
            included: true,
            reason: None,
        });
    }
}

fn copy_model_payload(
    model: &OfflineExportModelItem,
    output_dir: &Path,
    integrity_files: &mut Vec<OfflineIntegrityFile>,
) -> Result<usize, String> {
    if model.runtime == "ollama" {
        let Some(source) = model.source_path.as_ref() else {
            return Ok(0);
        };
        let manifest = PathBuf::from(source);
        let models_root = PathBuf::from(super::ollama::get_ollama_models_path());
        return copy_ollama_model_payload(&models_root, &manifest, output_dir, integrity_files);
    }

    let Some(source) = model.source_path.as_ref() else {
        return Ok(0);
    };
    let Some(dest) = model.dest_path.as_ref() else {
        return Ok(0);
    };
    copy_payload_path(
        Path::new(source),
        &output_dir.join(dest),
        output_dir,
        integrity_files,
    )
}

fn copy_ollama_model_payload(
    models_root: &Path,
    manifest_path: &Path,
    output_dir: &Path,
    integrity_files: &mut Vec<OfflineIntegrityFile>,
) -> Result<usize, String> {
    let mut copied = 0usize;
    let manifest_rel = manifest_path
        .strip_prefix(models_root)
        .unwrap_or(manifest_path);
    copied += copy_payload_path(
        manifest_path,
        &output_dir.join("payload/models/ollama").join(manifest_rel),
        output_dir,
        integrity_files,
    )?;

    let raw = fs::read_to_string(manifest_path).map_err(|e| {
        format!(
            "Cannot read Ollama manifest {}: {e}",
            manifest_path.display()
        )
    })?;
    let parsed: OllamaManifestFile = serde_json::from_str(&raw).map_err(|e| {
        format!(
            "Cannot parse Ollama manifest {}: {e}",
            manifest_path.display()
        )
    })?;

    let digests = parsed
        .config
        .into_iter()
        .filter_map(|c| c.digest)
        .chain(
            parsed
                .layers
                .unwrap_or_default()
                .into_iter()
                .filter_map(|l| l.digest),
        )
        .collect::<Vec<_>>();

    for digest in digests {
        let blob_name = digest.replace(':', "-");
        let blob = models_root.join("blobs").join(blob_name);
        if !blob.exists() {
            continue;
        }
        let blob_rel = blob.strip_prefix(models_root).unwrap_or(&blob);
        copied += copy_payload_path(
            &blob,
            &output_dir.join("payload/models/ollama").join(blob_rel),
            output_dir,
            integrity_files,
        )?;
    }

    Ok(copied)
}

fn copy_payload_path(
    source: &Path,
    dest: &Path,
    export_root: &Path,
    integrity_files: &mut Vec<OfflineIntegrityFile>,
) -> Result<usize, String> {
    if source.is_file() {
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
        fs::copy(source, dest).map_err(|e| {
            format!(
                "Cannot copy {} to {}: {e}",
                source.display(),
                dest.display()
            )
        })?;
        let (size_bytes, sha256) = hash_file(dest)?;
        integrity_files.push(OfflineIntegrityFile {
            path: relative_export_path(export_root, dest),
            size_bytes,
            sha256,
        });
        return Ok(1);
    }

    if source.is_dir() {
        let mut copied = 0usize;
        for entry in WalkDir::new(source).into_iter().filter_map(Result::ok) {
            if !entry.file_type().is_file() {
                continue;
            }
            let rel = entry.path().strip_prefix(source).unwrap_or(entry.path());
            copied +=
                copy_payload_path(entry.path(), &dest.join(rel), export_root, integrity_files)?;
        }
        return Ok(copied);
    }

    Ok(0)
}

fn hash_file(path: &Path) -> Result<(u64, String), String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        hasher.update(&buf[..read]);
    }
    Ok((total, hex::encode(hasher.finalize())))
}

fn requested_runtime_set(request: &OfflineExportRequest) -> HashSet<String> {
    request
        .include_runtimes
        .iter()
        .map(|r| r.trim().to_lowercase())
        .filter(|r| !r.is_empty())
        .collect()
}

fn runtime_for_provider(provider: &str) -> String {
    match provider {
        "ollama" => "ollama".to_string(),
        "llama_cpp" => "llama_cpp".to_string(),
        "lm_studio" => "lm_studio".to_string(),
        other => other.to_string(),
    }
}

fn model_modalities(
    source_class: &str,
    supports_vision: bool,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    if source_class.contains("image") {
        return (
            vec!["image_generation".to_string()],
            vec!["text".to_string(), "image".to_string()],
            vec!["image".to_string()],
        );
    }
    if source_class.contains("video") {
        return (
            vec!["video_generation".to_string()],
            vec!["text".to_string(), "image".to_string()],
            vec!["video".to_string()],
        );
    }
    if source_class.contains("audio") || source_class.contains("music") {
        return (
            vec!["music_generation".to_string()],
            vec!["text".to_string(), "audio".to_string()],
            vec!["audio".to_string()],
        );
    }

    let mut input = vec!["text".to_string()];
    if supports_vision {
        input.push("image".to_string());
    }
    (
        vec!["chat".to_string(), "reasoning".to_string()],
        input,
        vec!["text".to_string()],
    )
}

fn platform_label() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn path_size_bytes(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    if path.is_dir() {
        return WalkDir::new(path)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file())
            .filter_map(|e| e.metadata().ok().map(|m| m.len()))
            .sum();
    }
    0
}

fn relative_export_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn sanitize_path_segment(value: &str) -> String {
    value
        .replace('\\', "_")
        .replace('/', "_")
        .replace(':', "_")
        .replace('*', "_")
        .replace('?', "_")
        .replace('"', "_")
        .replace('<', "_")
        .replace('>', "_")
        .replace('|', "_")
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
            return find_first_existing(
                vec![local, program_files]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>(),
            );
        }
        #[cfg(target_os = "macos")]
        {
            return find_first_existing(vec![
                PathBuf::from("/usr/local/bin/ollama"),
                PathBuf::from("/Applications/Ollama.app"),
            ]);
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            None
        }
    })
}

fn find_bitnet_engine(app: &AppHandle) -> Option<PathBuf> {
    find_resource_path(app, "bitnet_engine").or_else(|| {
        dirs::home_dir()
            .map(|h| h.join(".more_ai").join("bitnet_engine"))
            .filter(|p| p.exists())
    })
}

fn find_comfyui_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("ComfyUI"));
        candidates.push(home.join("Documents").join("ComfyUI"));
        candidates.push(home.join("Desktop").join("ComfyUI"));
    }
    candidates.push(PathBuf::from("C:\\ComfyUI"));
    find_first_existing(candidates)
}

fn bitnet_models_dir() -> PathBuf {
    dirs::home_dir()
        .map(|h| h.join(".more_ai").join("models").join("bitnet"))
        .unwrap_or_else(|| PathBuf::from(".more_ai/models/bitnet"))
}

fn find_gguf_model(model_name: &str) -> Option<PathBuf> {
    let dir = bitnet_models_dir();
    let exact = dir.join(format!("{model_name}.gguf"));
    if exact.exists() {
        return Some(exact);
    }
    let stem = model_name
        .split(':')
        .next()
        .unwrap_or(model_name)
        .trim_end_matches(".gguf");
    let exact_stem = dir.join(format!("{stem}.gguf"));
    if exact_stem.exists() {
        return Some(exact_stem);
    }
    fs::read_dir(dir).ok().and_then(|entries| {
        entries.flatten().map(|e| e.path()).find(|p| {
            p.extension().and_then(|s| s.to_str()) == Some("gguf")
                && p.file_stem()
                    .and_then(|s| s.to_str())
                    .map(|s| s.eq_ignore_ascii_case(stem))
                    .unwrap_or(false)
        })
    })
}

fn ollama_manifest_path(models_root: &Path, model_name: &str) -> PathBuf {
    let (repo, tag) = model_name
        .split_once(':')
        .map(|(repo, tag)| (repo, tag))
        .unwrap_or((model_name, "latest"));
    let mut path = models_root.join("manifests").join("registry.ollama.ai");
    if repo.contains('/') {
        for part in repo.split('/').filter(|p| !p.is_empty()) {
            path = path.join(part);
        }
    } else {
        path = path.join("library").join(repo);
    }
    path.join(tag)
}

fn ollama_manifest_payload_size(models_root: &Path, manifest_path: &Path) -> u64 {
    let Ok(raw) = fs::read_to_string(manifest_path) else {
        return 0;
    };
    let Ok(parsed) = serde_json::from_str::<OllamaManifestFile>(&raw) else {
        return 0;
    };
    let manifest_size = path_size_bytes(manifest_path);
    let config_size = parsed.config.as_ref().and_then(|c| c.size).unwrap_or(0);
    let layer_size: u64 = parsed
        .layers
        .unwrap_or_default()
        .iter()
        .map(|l| {
            l.size
                .or_else(|| {
                    l.digest.as_ref().map(|digest| {
                        let blob = models_root.join("blobs").join(digest.replace(':', "-"));
                        path_size_bytes(&blob)
                    })
                })
                .unwrap_or(0)
        })
        .sum();
    manifest_size + config_size + layer_size
}
