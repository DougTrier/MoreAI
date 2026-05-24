use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILE_SIZE: u64 = 5 * 1024 * 1024; // 5 MB

fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => { out.pop(); }
            std::path::Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

fn build_tree_text(dir: &Path, depth: usize, max_depth: usize, out: &mut String, count: &mut usize) {
    if depth >= max_depth || *count > 200 { return; }
    let rd = match fs::read_dir(dir) { Ok(r) => r, Err(_) => return };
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
        if name.starts_with('.') { continue; }
        *count += 1;
        if *count > 200 { out.push_str(&format!("{}… (truncated)\n", indent)); break; }
        let is_dir = entry.metadata().map(|m| m.is_dir()).unwrap_or(false);
        if is_dir {
            let name_lc = name.to_lowercase();
            let skip = matches!(name_lc.as_str(),
                "node_modules" | "target" | ".git" | "dist" | "__pycache__" |
                ".next" | "build" | "_archive" | "archive" | ".cache" |
                "vendor" | "venv" | ".venv" | "test-results" | "playwright-report"
            );
            if skip { out.push_str(&format!("{}{}/  [skipped]\n", indent, name)); continue; }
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
pub async fn read_dir(workspace_path: String, target_path: String) -> Result<Vec<FileEntry>, String> {
    let safe_target = enforce_boundary(&workspace_path, &target_path)?;

    let mut entries = Vec::new();
    let dir = fs::read_dir(&safe_target).map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in dir {
        let entry = entry.map_err(|e| format!("Directory entry error: {}", e))?;
        let metadata = entry.metadata().map_err(|e| format!("Failed to read metadata: {}", e))?;
        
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
pub async fn read_file_content(workspace_path: String, target_path: String) -> Result<String, String> {
    let safe_target = enforce_boundary(&workspace_path, &target_path)?;

    let metadata = fs::metadata(&safe_target).map_err(|e| format!("Failed to read metadata: {}", e))?;
    if metadata.len() > MAX_FILE_SIZE {
        return Err(format!("File too large ({} bytes). Maximum supported size is 5MB.", metadata.len()));
    }

    let bytes = fs::read(&safe_target).map_err(|e| format!("Failed to read file: {}", e))?;
    
    let content = String::from_utf8(bytes).map_err(|_| "Binary file or unsupported encoding.".to_string())?;

    Ok(content)
}

#[tauri::command]
pub async fn write_file_content(
    workspace_path: String,
    relative_path: String,
    content: String,
) -> Result<(), String> {
    let workspace = fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path: {}", e))?;
    let joined = workspace.join(&relative_path);
    let normalized = normalize_path(&joined);
    if !normalized.starts_with(&workspace) {
        return Err("Security violation: path is outside the active workspace.".to_string());
    }
    if let Some(parent) = normalized.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directories: {}", e))?;
    }
    fs::write(&normalized, content)
        .map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn list_workspace_tree(workspace_path: String) -> Result<String, String> {
    let workspace = fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path: {}", e))?;
    let root_name = workspace.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| workspace_path.clone());
    let mut out = format!("{}/\n", root_name);
    build_tree_text(&workspace, 0, 4, &mut out, &mut 0);
    Ok(out)
}

#[tauri::command]
pub async fn save_text_file(path: String, content: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directories: {}", e))?;
        }
    }
    fs::write(&p, content.as_bytes())
        .map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn save_binary_file(path: String, data_base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("Invalid base64 data: {e}"))?;
    let p = std::path::Path::new(&path);
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directories: {}", e))?;
        }
    }
    fs::write(&p, bytes)
        .map_err(|e| format!("Failed to write file: {}", e))?;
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
pub async fn rename_file(workspace_path: String, from_path: String, new_name: String) -> Result<String, String> {
    let safe_from = enforce_boundary(&workspace_path, &from_path)?;
    let parent = safe_from.parent().ok_or("Cannot rename root")?;
    // Prevent path traversal in new_name
    if new_name.contains('/') || new_name.contains('\\') || new_name == ".." || new_name == "." {
        return Err("Invalid name".to_string());
    }
    let safe_to = parent.join(&new_name);
    let workspace = fs::canonicalize(&workspace_path).map_err(|e| format!("Bad workspace: {}", e))?;
    if !safe_to.starts_with(&workspace) {
        return Err("Security violation".to_string());
    }
    fs::rename(&safe_from, &safe_to).map_err(|e| format!("Rename failed: {}", e))?;
    Ok(safe_to.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn create_dir(workspace_path: String, relative_path: String) -> Result<(), String> {
    let workspace = fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace: {}", e))?;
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

/// Directories that are always skipped when collecting project-wide context.
/// Names are matched case-insensitively (caller lowercases before comparing).
const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", ".git", "dist", "__pycache__", ".next",
    "build", ".svelte-kit", ".nuxt", "vendor", ".venv", "venv",
    "test-results", "playwright-report", ".cache",
    // Archive / prototype dirs — exclude from AI context to prevent stale
    // code / old patch scripts being injected into prompts (OF-001 / OF-016)
    "_archive", "archive",
    // Generated outputs — never source-of-truth for AI context
    "screenshots", "dist-tauri", "gen",
];

/// File extensions considered as text/source files for context injection.
const TEXT_EXTENSIONS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "css", "html", "json", "toml", "yaml",
    "yml", "md", "txt", "py", "sh", "ps1", "sql", "xml", "svg", "csv",
    "lock", "cfg", "ini", "env", "dockerfile", "makefile",
];

fn is_text_file(path: &Path) -> bool {
    let ext = path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase());
    match ext {
        Some(e) => TEXT_EXTENSIONS.contains(&e.as_str()),
        None => {
            // Files with no extension: check common names
            let name = path.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_lowercase())
                .unwrap_or_default();
            matches!(name.as_str(),
                "makefile" | "dockerfile" | "rakefile" | "gemfile" |
                "procfile" | ".gitignore" | ".env" | ".env.example" |
                "cargo.toml" | "cargo.lock"
            )
        }
    }
}

fn collect_files_recursive(
    dir: &Path,
    workspace: &Path,
    entries: &mut Vec<ContextFileEntry>,
    total_size: &mut u64,
    file_count: &mut usize,
) {
    if *file_count > 500 || *total_size > MAX_TOTAL_CONTEXT { return; }
    let rd = match fs::read_dir(dir) { Ok(r) => r, Err(_) => return };
    let mut items: Vec<_> = rd.filter_map(|e| e.ok()).collect();
    items.sort_by_key(|e| e.file_name());

    for entry in &items {
        if *file_count > 500 || *total_size > MAX_TOTAL_CONTEXT { break; }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files/dirs
        if name.starts_with('.') && name != ".env" && name != ".env.example" { continue; }

        let meta = match entry.metadata() { Ok(m) => m, Err(_) => continue };

        if meta.is_dir() {
            let lower = name.to_lowercase();
            if SKIP_DIRS.iter().any(|s| *s == lower) { continue; }
            collect_files_recursive(&path, workspace, entries, total_size, file_count);
        } else if meta.is_file() && is_text_file(&path) && meta.len() <= MAX_FILE_SIZE {
            // Read the file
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
/// Skips binary files, build directories, and enforces size limits.
/// Returns a vector of context entries with file names, paths, sizes, and content.
#[tauri::command]
pub async fn collect_workspace_context(
    workspace_path: String,
) -> Result<Vec<ContextFileEntry>, String> {
    let workspace = fs::canonicalize(&workspace_path)
        .map_err(|e| format!("Invalid workspace path: {}", e))?;

    let mut entries = Vec::new();
    let mut total_size: u64 = 0;
    let mut file_count: usize = 0;

    collect_files_recursive(&workspace, &workspace, &mut entries, &mut total_size, &mut file_count);

    Ok(entries)
}
