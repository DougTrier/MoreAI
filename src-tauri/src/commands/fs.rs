use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILE_SIZE: u64 = 5 * 1024 * 1024; // 5 MB
const MAX_IMAGE_PREVIEW_SIZE: u64 = 25 * 1024 * 1024; // 25 MB
const MAX_WORKSPACE_IMPORT_SIZE: usize = 50 * 1024 * 1024; // 50 MB

/// Filenames that are ALWAYS denied from save/write APIs regardless of caller.
/// Protects governance, database, and key material from being overwritten.
/// AUDIT-CRIT-004: save APIs must not allow overwriting of protected files.
const SAVE_DENY_FILENAMES: &[&str] = &[
    // Governance hash manifest — overwriting defeats tamper detection (AUDIT-CRIT-011)
    "HASHES.json",
    // SQLite databases — overwriting corrupts the app
    "more_ai.db",
    "keys.db",
    "model_scores.db",
    "provenance.db",
    "memory.db",
    // Secrets and key material
    ".env",
    ".env.example",
    ".env.local",
    ".env.production",
    ".env.staging",
    ".env.development",
    ".env.test",
    ".envrc",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "credentials",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
];

/// Guard for all save/write operations.  Blocks writes to:
///   1. Protected filenames (governance hash, DBs, secrets, key material).
///   2. The app's governance directory (~/.more_ai/governance/).
/// Note: workspace-boundary enforcement (enforce_boundary) is separate and applies
/// when a workspace_path is known.  save_text_file / save_binary_file are called
/// from user-driven save dialogs where the target may be anywhere the user chooses —
/// hence only the denylist applies here, not workspace boundary.
fn check_save_denylist(path: &Path) -> Result<(), String> {
    // 1. Filename check
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if SAVE_DENY_FILENAMES
            .iter()
            .any(|d| name.eq_ignore_ascii_case(d))
        {
            return Err(format!(
                "Security violation: write denied — '{}' is a protected filename.",
                name
            ));
        }
    }
    // 2. Governance directory check — block writes inside ~/.more_ai/governance/
    //
    // DS4P-Med-002 fix: canonicalize both sides to defeat Windows 8.3 short names,
    // NTFS junctions, and symlink bypasses (e.g. ".MORE_A~1\governance").
    //
    // Strategy: canonicalize the *parent* of the save target (which must exist for
    // the write to succeed) and re-join the filename.  The governance dir itself is
    // canonicalized when it exists.  If either canonicalization fails we fall back to
    // lexical normalize_path, which handles ".." / "." but not OS-level aliases.
    if let Some(home) = dirs::home_dir() {
        let governance_dir = home.join(".more_ai").join("governance");
        let canon_gov = std::fs::canonicalize(&governance_dir)
            .unwrap_or_else(|_| normalize_path(&governance_dir));
        let canon_path = if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
            std::fs::canonicalize(parent)
                .map(|p| p.join(name))
                .unwrap_or_else(|_| normalize_path(path))
        } else {
            normalize_path(path)
        };
        if canon_path.starts_with(&canon_gov) {
            return Err(
                "Security violation: write denied — cannot write into governance directory."
                    .to_string(),
            );
        }
    }
    Ok(())
}

fn sanitize_import_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| match ch {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if ch.is_control() => '_',
            _ => ch,
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    if trimmed.is_empty() {
        "dropped-file".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_import_destination(target_dir: &Path, file_name: &str) -> PathBuf {
    let safe = sanitize_import_filename(file_name);
    let safe_path = Path::new(&safe);
    let stem = safe_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dropped-file");
    let ext = safe_path.extension().and_then(|e| e.to_str());
    let mut candidate = target_dir.join(&safe);
    let mut index = 2;
    while candidate.exists() {
        let next_name = match ext {
            Some(ext) if !ext.is_empty() => format!("{stem} ({index}).{ext}"),
            _ => format!("{stem} ({index})"),
        };
        candidate = target_dir.join(next_name);
        index += 1;
    }
    candidate
}

fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

fn build_tree_text(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    out: &mut String,
    count: &mut usize,
) {
    if depth >= max_depth || *count > 200 {
        return;
    }
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    let indent = "  ".repeat(depth + 1);
    let mut entries: Vec<_> = rd.filter_map(|e| e.ok()).collect();
    entries.sort_by(|a, b| {
        let ad = a.metadata().map(|m| m.is_dir()).unwrap_or(false);
        let bd = b.metadata().map(|m| m.is_dir()).unwrap_or(false);
        match (ad, bd) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.file_name().cmp(&b.file_name()),
        }
    });
    for entry in &entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        *count += 1;
        if *count > 200 {
            out.push_str(&format!("{}… (truncated)\n", indent));
            break;
        }
        let is_dir = entry.metadata().map(|m| m.is_dir()).unwrap_or(false);
        if is_dir {
            let name_lc = name.to_lowercase();
            let skip = matches!(
                name_lc.as_str(),
                "node_modules"
                    | "target"
                    | ".git"
                    | "dist"
                    | "__pycache__"
                    | ".next"
                    | "build"
                    | "_archive"
                    | "archive"
                    | ".cache"
                    | "vendor"
                    | "venv"
                    | ".venv"
                    | "test-results"
                    | "playwright-report"
            );
            if skip {
                out.push_str(&format!("{}{}/  [skipped]\n", indent, name));
                continue;
            }
            out.push_str(&format!("{}{}/\n", indent, name));
            build_tree_text(&entry.path(), depth + 1, max_depth, out, count);
        } else {
            out.push_str(&format!("{}{}\n", indent, name));
        }
    }
}

#[derive(Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
}

fn canonicalize_safe(path: &str) -> Result<PathBuf, String> {
    fs::canonicalize(path).map_err(|e| format!("Failed to canonicalize path {}: {}", path, e))
}

fn enforce_boundary(workspace: &str, target: &str) -> Result<PathBuf, String> {
    let workspace_path = canonicalize_safe(workspace)?;
    let target_path = canonicalize_safe(target)?;

    if !target_path.starts_with(&workspace_path) {
        return Err("Security violation: Path is outside the active workspace.".to_string());
    }

    Ok(target_path)
}

#[tauri::command]
pub async fn read_dir(
    workspace_path: String,
    target_path: String,
) -> Result<Vec<FileEntry>, String> {
    let safe_target = enforce_boundary(&workspace_path, &target_path)?;

    let mut entries = Vec::new();
    let dir = fs::read_dir(&safe_target).map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in dir {
        let entry = entry.map_err(|e| format!("Directory entry error: {}", e))?;
        let metadata = entry
            .metadata()
            .map_err(|e| format!("Failed to read metadata: {}", e))?;

        // Skip hidden files/dirs
        if let Some(name) = entry.file_name().to_str() {
            if name.starts_with('.') {
                continue;
            }
        }

        let is_dir = metadata.is_dir();
        let size = if is_dir { None } else { Some(metadata.len()) };

        entries.push(FileEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }

    // Sort: directories first, then alphabetically
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

#[tauri::command]
pub async fn read_file_content(
    workspace_path: String,
    target_path: String,
) -> Result<String, String> {
    let safe_target = enforce_boundary(&workspace_path, &target_path)?;

    let metadata =
        fs::metadata(&safe_target).map_err(|e| format!("Failed to read metadata: {}", e))?;
    if metadata.len() > MAX_FILE_SIZE {
        return Err(format!(
            "File too large ({} bytes). Maximum supported size is 5MB.",
            metadata.len()
        ));
    }

    let bytes = fs::read(&safe_target).map_err(|e| format!("Failed to read file: {}", e))?;

    let content =
        String::from_utf8(bytes).map_err(|_| "Binary file or unsupported encoding.".to_string())?;

    Ok(content)
}

fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "tif" | "tiff" => Some("image/tiff"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

#[tauri::command]
pub async fn read_workspace_image_data_url(
    workspace_path: String,
    target_path: String,
) -> Result<String, String> {
    let safe_target = enforce_boundary(&workspace_path, &target_path)?;
    let mime = image_mime_for_path(&safe_target)
        .ok_or_else(|| "This file type is not supported by the IDE image preview.".to_string())?;

    let metadata =
        fs::metadata(&safe_target).map_err(|e| format!("Failed to read image metadata: {}", e))?;
    if !metadata.is_file() {
        return Err("Only files can be previewed as images.".to_string());
    }
    if metadata.len() > MAX_IMAGE_PREVIEW_SIZE {
        return Err(format!(
            "Image is too large to preview in the IDE ({} bytes). Maximum supported preview size is 25MB.",
            metadata.len()
        ));
    }

    let bytes = fs::read(&safe_target).map_err(|e| format!("Failed to read image: {}", e))?;
    Ok(format!("data:{};base64,{}", mime, B64.encode(bytes)))
}

/// Read a conductor file that lives outside the active workspace.
/// Conductor files are private to the user and conductor model; sub-agents never see them.
/// This command intentionally bypasses the workspace boundary check.
#[tauri::command]
pub async fn read_conductor_file(target_path: String) -> Result<String, String> {
    let path = resolve_allowed_user_file_path(std::path::Path::new(&target_path), "read", true)?;
    let metadata = fs::metadata(&path).map_err(|e| format!("Cannot read conductor file: {}", e))?;
    if metadata.len() > MAX_FILE_SIZE {
        return Err(format!(
            "Conductor file too large ({} bytes). Maximum 5MB.",
            metadata.len()
        ));
    }
    let bytes = fs::read(&path).map_err(|e| format!("Failed to read conductor file: {}", e))?;
    let content =
        String::from_utf8(bytes).map_err(|_| "Binary file or unsupported encoding.".to_string())?;
    Ok(content)
}

/// Write a conductor file to any path (outside workspace is allowed — conductor files are private).
#[tauri::command]
pub async fn write_conductor_file(target_path: String, content: String) -> Result<(), String> {
    let path = resolve_allowed_user_file_path(std::path::Path::new(&target_path), "write", false)?;
    check_save_denylist(&path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create conductor file dir: {}", e))?;
    }
    fs::write(&path, content).map_err(|e| format!("Cannot write conductor file: {}", e))?;
    Ok(())
}

fn allowed_conductor_delete_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = dirs::home_dir() {
        roots.push(home);
    }
    if let Some(data_dir) = dirs::data_dir() {
        roots.push(data_dir.join("com.trieross.more-ai"));
        roots.push(data_dir.join("more-ai-by-trier-os"));
        roots.push(data_dir.join("More AI by Trier OS"));
    }
    if let Some(dir) = dirs::download_dir() {
        roots.push(dir);
    }
    if let Some(dir) = dirs::document_dir() {
        roots.push(dir);
    }
    if let Some(dir) = dirs::desktop_dir() {
        roots.push(dir);
    }
    if let Some(dir) = dirs::video_dir() {
        roots.push(dir);
    }
    if let Some(dir) = dirs::picture_dir() {
        roots.push(dir);
    }
    roots
        .into_iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .collect()
}

fn contains_parent_component(path: &Path) -> bool {
    path.components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
}

fn resolve_allowed_user_file_path(
    path: &Path,
    operation: &str,
    must_exist: bool,
) -> Result<PathBuf, String> {
    if contains_parent_component(path) {
        return Err(format!(
            "Security violation: conductor file {operation} path contains traversal."
        ));
    }
    if !path.is_absolute() {
        return Err(format!(
            "Security violation: conductor file {operation} path must be absolute."
        ));
    }

    let safe = if must_exist {
        fs::canonicalize(path).map_err(|e| format!("Cannot locate conductor file: {}", e))?
    } else {
        let parent = path
            .parent()
            .ok_or_else(|| "Conductor file path must include a parent directory.".to_string())?;
        let filename = path
            .file_name()
            .ok_or_else(|| "Conductor file path must include a file name.".to_string())?;
        fs::canonicalize(parent)
            .map_err(|e| format!("Cannot locate conductor file parent: {}", e))?
            .join(filename)
    };

    if allowed_conductor_delete_roots()
        .iter()
        .any(|root| safe.starts_with(root))
    {
        Ok(safe)
    } else {
        Err(
            "This Conductor file path is outside More AI's allowed user and app storage locations."
                .to_string(),
        )
    }
}

/// Delete a saved Conductor file after an explicit UI confirmation.
/// Unlike workspace deletes, Conductor files may live outside the active project,
/// so this command is constrained to the same user/app storage roots exposed to
/// the desktop window and never removes directories or protected filenames.
#[tauri::command]
pub async fn delete_conductor_file(target_path: String) -> Result<(), String> {
    let path = std::path::Path::new(&target_path);
    check_save_denylist(path)?;
    let safe =
        fs::canonicalize(path).map_err(|e| format!("Cannot locate conductor file: {}", e))?;
    let meta = fs::metadata(&safe).map_err(|e| format!("Cannot stat conductor file: {}", e))?;
    if !meta.is_file() {
        return Err("Only individual Conductor files can be deleted from this panel.".to_string());
    }
    if !allowed_conductor_delete_roots()
        .iter()
        .any(|root| safe.starts_with(root))
    {
        return Err(
            "This file is outside More AI's allowed user document locations. Remove it from Conductor Files here, then delete it from its original folder if needed."
                .to_string(),
        );
    }
    fs::remove_file(&safe).map_err(|e| format!("Failed to delete conductor file: {}", e))
}

#[tauri::command]
pub async fn write_file_content(
    workspace_path: String,
    relative_path: String,
    content: String,
) -> Result<(), String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace path: {}", e))?;
    let joined = workspace.join(&relative_path);
    let normalized = normalize_path(&joined);
    if !normalized.starts_with(&workspace) {
        return Err("Security violation: path is outside the active workspace.".to_string());
    }
    if let Some(parent) = normalized.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directories: {}", e))?;
    }
    fs::write(&normalized, content).map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn import_workspace_file_base64(
    workspace_path: String,
    relative_path: String,
    data_base64: String,
) -> Result<(), String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace path: {}", e))?;
    let joined = workspace.join(&relative_path);
    let normalized = normalize_path(&joined);
    if !normalized.starts_with(&workspace) {
        return Err("Security violation: path is outside the active workspace.".to_string());
    }
    let bytes = B64
        .decode(data_base64)
        .map_err(|e| format!("Invalid dropped file data: {e}"))?;
    if bytes.len() > MAX_WORKSPACE_IMPORT_SIZE {
        return Err(format!(
            "Import skipped: file is larger than {} MB.",
            MAX_WORKSPACE_IMPORT_SIZE / (1024 * 1024)
        ));
    }
    let destination = if normalized.exists() {
        let parent = normalized
            .parent()
            .ok_or_else(|| "Invalid dropped file target.".to_string())?;
        let file_name = normalized
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("dropped-file");
        unique_import_destination(parent, file_name)
    } else {
        normalized
    };
    if !destination.starts_with(&workspace) {
        return Err(
            "Security violation: imported path is outside the active workspace.".to_string(),
        );
    }
    check_save_denylist(&destination)?;
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directories: {}", e))?;
    }
    fs::write(&destination, bytes).map_err(|e| format!("Failed to import file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn import_workspace_file_from_path(
    workspace_path: String,
    source_path: String,
    target_relative_dir: String,
) -> Result<String, String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace path: {}", e))?;
    let target_dir = normalize_path(&workspace.join(target_relative_dir.trim()));
    if !target_dir.starts_with(&workspace) {
        return Err("Security violation: drop target is outside the active workspace.".to_string());
    }

    let source =
        fs::canonicalize(&source_path).map_err(|e| format!("Cannot read dropped file: {}", e))?;
    let source_meta =
        fs::metadata(&source).map_err(|e| format!("Cannot inspect dropped file: {}", e))?;
    if !source_meta.is_file() {
        return Err("Only individual files can be dropped into the IDE right now.".to_string());
    }
    if source_meta.len() > MAX_WORKSPACE_IMPORT_SIZE as u64 {
        return Err(format!(
            "Import skipped: file is larger than {} MB.",
            MAX_WORKSPACE_IMPORT_SIZE / (1024 * 1024)
        ));
    }

    fs::create_dir_all(&target_dir).map_err(|e| format!("Failed to create drop target: {}", e))?;
    let file_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("dropped-file");
    let destination = unique_import_destination(&target_dir, file_name);
    let normalized_destination = normalize_path(&destination);
    if !normalized_destination.starts_with(&workspace) {
        return Err(
            "Security violation: imported path is outside the active workspace.".to_string(),
        );
    }
    check_save_denylist(&normalized_destination)?;
    fs::copy(&source, &normalized_destination)
        .map_err(|e| format!("Failed to import dropped file: {}", e))?;
    Ok(normalized_destination.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn list_workspace_tree(workspace_path: String) -> Result<String, String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace path: {}", e))?;
    let root_name = workspace
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| workspace_path.clone());
    let mut out = format!("{}/\n", root_name);
    build_tree_text(&workspace, 0, 4, &mut out, &mut 0);
    Ok(out)
}

/// AUDIT-CRIT-004: Save APIs now enforce SAVE_DENY_FILENAMES and governance-dir block
/// before any write. Users save via dialog-selected paths (not agent-supplied paths),
/// so workspace-boundary enforcement is not applicable here — denylist is the gate.
#[tauri::command]
pub async fn save_text_file(path: String, content: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    // AUDIT-CRIT-004: Block writes to protected filenames and governance dir.
    check_save_denylist(p)?;
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directories: {}", e))?;
        }
    }
    fs::write(&p, content.as_bytes()).map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn save_binary_file(path: String, data_base64: String) -> Result<(), String> {
    let bytes = B64
        .decode(data_base64)
        .map_err(|e| format!("Invalid base64 data: {e}"))?;
    let p = std::path::Path::new(&path);
    // AUDIT-CRIT-004: Block writes to protected filenames and governance dir.
    check_save_denylist(p)?;
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directories: {}", e))?;
        }
    }
    fs::write(&p, bytes).map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_file(workspace_path: String, target_path: String) -> Result<(), String> {
    let safe = enforce_boundary(&workspace_path, &target_path)?;
    let meta = fs::metadata(&safe).map_err(|e| format!("Cannot stat path: {}", e))?;
    if meta.is_dir() {
        fs::remove_dir_all(&safe).map_err(|e| format!("Failed to delete directory: {}", e))
    } else {
        fs::remove_file(&safe).map_err(|e| format!("Failed to delete file: {}", e))
    }
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to reveal in explorer: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(opener)
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to reveal in explorer: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn rename_file(
    workspace_path: String,
    from_path: String,
    new_name: String,
) -> Result<String, String> {
    let safe_from = enforce_boundary(&workspace_path, &from_path)?;
    let parent = safe_from.parent().ok_or("Cannot rename root")?;
    // Prevent path traversal in new_name
    if new_name.contains('/') || new_name.contains('\\') || new_name == ".." || new_name == "." {
        return Err("Invalid name".to_string());
    }
    let safe_to = parent.join(&new_name);
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Bad workspace: {}", e))?;
    if !safe_to.starts_with(&workspace) {
        return Err("Security violation".to_string());
    }
    fs::rename(&safe_from, &safe_to).map_err(|e| format!("Rename failed: {}", e))?;
    Ok(safe_to.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn create_dir(workspace_path: String, relative_path: String) -> Result<(), String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace: {}", e))?;
    let joined = workspace.join(&relative_path);
    let normalized = normalize_path(&joined);
    if !normalized.starts_with(&workspace) {
        return Err("Security violation".to_string());
    }
    fs::create_dir_all(&normalized).map_err(|e| format!("Failed to create directory: {}", e))
}

// ── Context Scope Controls (Phase 2 — ROADMAP) ──

/// A lightweight context entry returned by `collect_workspace_context`.
/// Contains file metadata and content, ready for injection into AI prompts.
#[derive(Serialize)]
pub struct ContextFileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub content: String,
}

/// Maximum total context payload (50 MB) — prevents memory exhaustion when
/// "Entire Project" scope is selected on large repos.
const MAX_TOTAL_CONTEXT: u64 = 50 * 1024 * 1024;

/// AUDIT-HIGH-029: Hard file-count ceiling for workspace context collection.
/// 200 files is enough for any meaningful codebase slice; beyond this the
/// AI model can't use the context anyway (token window is exhausted first).
const MAX_WORKSPACE_FILES: usize = 200;

/// AUDIT-HIGH-029: Wall-clock time budget for the entire recursive scan.
/// If a single locked or slow file stalls fs::read(), we still bail after 30s.
const MAX_WORKSPACE_SCAN_SECS: u64 = 30;

/// Directories that are always skipped when collecting project-wide context.
/// Names are matched case-insensitively (caller lowercases before comparing).
const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    "dist",
    "__pycache__",
    ".next",
    "build",
    ".svelte-kit",
    ".nuxt",
    "vendor",
    ".venv",
    "venv",
    "test-results",
    "playwright-report",
    ".cache",
    // Archive / prototype dirs — exclude from AI context to prevent stale
    // code / old patch scripts being injected into prompts (OF-001 / OF-016)
    "_archive",
    "archive",
    // Generated outputs — never source-of-truth for AI context
    "screenshots",
    "dist-tauri",
    "gen",
];

/// File extensions considered as text/source files for context injection.
/// NOTE: "env" is intentionally NOT in this list — .env files contain secrets
/// and must never appear in AI context (AUDIT-HIGH-005).
const TEXT_EXTENSIONS: &[&str] = &[
    "rs",
    "ts",
    "tsx",
    "js",
    "jsx",
    "css",
    "html",
    "json",
    "toml",
    "yaml",
    "yml",
    "md",
    "txt",
    "py",
    "sh",
    "ps1",
    "sql",
    "xml",
    "svg",
    "csv",
    "lock",
    "cfg",
    "ini",
    "dockerfile",
    "makefile",
];

/// Filenames that are ALWAYS denied from AI context, regardless of extension or
/// hidden-file status.  Secrets, governance hashes, key material, credentials.
/// AUDIT-HIGH-005: deny secrets from context ingestion.
const CONTEXT_DENY_FILENAMES: &[&str] = &[
    ".env",
    ".env.example",
    ".env.local",
    ".env.production",
    ".env.staging",
    ".env.development",
    ".env.test",
    ".envrc",
    "HASHES.json",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".aws",
    "credentials",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
];

fn is_text_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase());
    match ext {
        Some(e) => TEXT_EXTENSIONS.contains(&e.as_str()),
        None => {
            // Files with no extension: check common names
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_lowercase())
                .unwrap_or_default();
            matches!(
                name.as_str(),
                "makefile"
                    | "dockerfile"
                    | "rakefile"
                    | "gemfile"
                    | "procfile"
                    | ".gitignore"
                    | "cargo.toml"
                    | "cargo.lock"
            )
        }
    }
}

/// AUDIT-HIGH-029: `deadline` is checked at every file/dir iteration to enforce
/// a wall-clock time budget. A stalled `fs::read()` on a locked file will be
/// bypassed on the NEXT iteration after the deadline passes — not mid-read.
/// This is intentional: we can't cancel a blocking `fs::read()` mid-flight
/// from sync code, but we stop accumulating NEW files after the budget expires.
fn collect_files_recursive(
    dir: &Path,
    workspace: &Path,
    entries: &mut Vec<ContextFileEntry>,
    total_size: &mut u64,
    file_count: &mut usize,
    deadline: std::time::Instant,
) {
    if *file_count >= MAX_WORKSPACE_FILES
        || *total_size > MAX_TOTAL_CONTEXT
        || deadline.elapsed().as_secs() >= MAX_WORKSPACE_SCAN_SECS
    {
        return;
    }
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut items: Vec<_> = rd.filter_map(|e| e.ok()).collect();
    items.sort_by_key(|e| e.file_name());

    for entry in &items {
        // Check all limits at every iteration — time budget prevents hung file reads
        // from blocking indefinitely (AUDIT-HIGH-029).
        if *file_count >= MAX_WORKSPACE_FILES
            || *total_size > MAX_TOTAL_CONTEXT
            || deadline.elapsed().as_secs() >= MAX_WORKSPACE_SCAN_SECS
        {
            break;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        // AUDIT-HIGH-005: Skip ALL hidden files/dirs (dotfiles).
        // .env, .env.example, and similar secrets were previously carved out — that was wrong.
        // All dotfiles are now denied from AI context. Additional sensitive filenames
        // (e.g. HASHES.json, key files) are denied by CONTEXT_DENY_FILENAMES.
        if name.starts_with('.') {
            continue;
        }

        // AUDIT-HIGH-005: Deny sensitive filenames by explicit blocklist.
        if CONTEXT_DENY_FILENAMES
            .iter()
            .any(|d| name.eq_ignore_ascii_case(d))
        {
            continue;
        }

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        if meta.is_dir() {
            let lower = name.to_lowercase();
            if SKIP_DIRS.iter().any(|s| *s == lower) {
                continue;
            }
            collect_files_recursive(&path, workspace, entries, total_size, file_count, deadline);
        } else if meta.is_file() && is_text_file(&path) && meta.len() <= MAX_FILE_SIZE {
            // Read the file — this is blocking I/O; the deadline check above ensures we
            // don't start new reads after the time budget expires (AUDIT-HIGH-029).
            let content = match fs::read(&path) {
                Ok(bytes) => match String::from_utf8(bytes) {
                    Ok(s) => s,
                    Err(_) => continue, // skip non-UTF8 files
                },
                Err(_) => continue,
            };
            *total_size += meta.len();
            *file_count += 1;
            entries.push(ContextFileEntry {
                name,
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                content,
            });
        }
    }
}

/// Collects all text/source files in the workspace for "Entire Project" context scope.
/// Skips binary files, build directories, and enforces size + count + time-budget limits.
/// Returns a vector of context entries with file names, paths, sizes, and content.
///
/// AUDIT-HIGH-029 fixes applied:
/// - Hard 200-file ceiling (down from 500) — models can't use more anyway.
/// - 30-second wall-clock deadline — prevents a stalled `fs::read()` from hanging
///   the IDE agent indefinitely. A truncation sentinel entry is appended when any
///   limit is reached so the caller/model knows the context is incomplete.
/// - Entire blocking scan runs in `spawn_blocking` — prevents blocking the Tokio
///   worker thread during recursive directory I/O.
#[tauri::command]
pub async fn collect_workspace_context(
    workspace_path: String,
) -> Result<Vec<ContextFileEntry>, String> {
    let workspace =
        fs::canonicalize(&workspace_path).map_err(|e| format!("Invalid workspace path: {}", e))?;

    // AUDIT-HIGH-029: Run all blocking directory + file I/O on a dedicated OS thread.
    let entries = tokio::task::spawn_blocking(move || {
        let deadline =
            std::time::Instant::now() + std::time::Duration::from_secs(MAX_WORKSPACE_SCAN_SECS);
        let mut entries: Vec<ContextFileEntry> = Vec::new();
        let mut total_size: u64 = 0;
        let mut file_count: usize = 0;

        collect_files_recursive(
            &workspace,
            &workspace,
            &mut entries,
            &mut total_size,
            &mut file_count,
            deadline,
        );

        // Append a sentinel entry when any limit fires so the AI model sees the truncation.
        let timed_out = deadline.elapsed().as_secs() >= MAX_WORKSPACE_SCAN_SECS;
        let count_capped = file_count >= MAX_WORKSPACE_FILES;
        let size_capped = total_size > MAX_TOTAL_CONTEXT;
        if timed_out || count_capped || size_capped {
            let reason = if timed_out {
                "time budget (30s) exceeded"
            } else if count_capped {
                "200-file limit reached"
            } else {
                "50 MB size limit reached"
            };
            entries.push(ContextFileEntry {
                name: "[CONTEXT-TRUNCATED]".to_string(),
                path: String::new(),
                size: 0,
                content: format!(
                    "[Workspace context was truncated: {}. \
                     {} files / {} bytes collected. \
                     Remaining files were omitted to prevent IDE agent hang.]",
                    reason, file_count, total_size
                ),
            });
        }

        entries
    })
    .await
    .map_err(|e| format!("workspace scan task panicked: {e}"))?;

    Ok(entries)
}
