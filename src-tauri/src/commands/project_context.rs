// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! project_context.rs — Phase 27: Developer Context Profile
//! =========================================================
//! Scans local project files and builds a versioned, auditable context
//! snapshot that is injected into the IDE system prompt after user approval.
//!
//! V1 scope: README, ROADMAP, config files, governance/docs .md files.
//! No GitHub auth, no commit history, no AI extraction in V1.
//!
//! FLOW:
//!   scan_project_files   → returns candidate files (no DB write)
//!   save_project_context → user approved; writes versioned record, marks active
//!   get_active_project_context → IDE calls this before building system prompt
//!   list_project_context_versions → panel version history
//!   deactivate_project_context → user disables injection

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::path::Path;
use tauri::State;

// ── Limits ────────────────────────────────────────────────────────────────────

const MAX_FILE_BYTES: usize = 25_000; // 25 KB per file (truncate beyond this)
const MAX_TOTAL_BYTES: usize = 300_000; // 300 KB total — raised for schema + migration awareness
const MAX_FILES: usize = 30; // raised to accommodate migrations

// ── Root-level files scanned in priority order ────────────────────────────────

const SCAN_TARGETS: &[&str] = &[
    "README.md",
    "README.txt",
    "ROADMAP.md",
    "CHANGELOG.md",
    "CHANGES.md",
    "CLAUDE.md",
    "CONTRIBUTING.md",
    "ARCHITECTURE.md",
    "MoreAI Governance.md", // Phase 28A: governance rules + file header standard
    "SCHEMA.md",            // Phase 28A: schema documentation if present
    "package.json",
    "Cargo.toml",
    "tsconfig.json",
    ".cursorrules",
    ".windsurfrules",
    "CLAUDE.local.md",
    // Tauri-specific: command surface and module registry
    "src-tauri/src/commands/mod.rs",
];

// ── Subdirectories to scan for .md files (up to 5 each) ──────────────────────
// Phase 28A: "migrations" added so the AI knows the full DB schema and the
// highest migration number before suggesting new ones.

const SCAN_SUBDIRS: &[&str] = &["docs", "governance", ".github", "migrations"];

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ScannedFile {
    pub relative_path: String,
    pub content: String,
    pub size_bytes: usize,
    pub truncated: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProjectContextRecord {
    pub id: String,
    pub project_path: String,
    pub version: i64,
    pub scan_hash: String,
    pub files: Vec<ScannedFile>,
    pub summary: Option<String>,
    pub is_active: bool,
    pub approved_at: Option<String>,
    pub created_at: String,
}

// ── File scanning ─────────────────────────────────────────────────────────────

fn read_file_limited(path: &Path, root: &Path, total_bytes: &mut usize) -> Option<ScannedFile> {
    let remaining_budget = MAX_TOTAL_BYTES.saturating_sub(*total_bytes);
    if remaining_budget == 0 {
        return None;
    }

    let raw = std::fs::read(path).ok()?;

    // Skip binary files (null byte in first 512 bytes)
    if raw.iter().take(512).any(|&b| b == 0) {
        return None;
    }

    let full_str = String::from_utf8(raw).ok()?;
    let size_bytes = full_str.len();
    let limit = MAX_FILE_BYTES.min(remaining_budget);

    let (content, truncated) = if full_str.len() > limit {
        (
            format!(
                "{}\n… [truncated — showing first {} KB of {} KB total]",
                crate::text_utils::truncate_bytes(&full_str, limit),
                limit / 1024,
                size_bytes / 1024
            ),
            true,
        )
    } else {
        (full_str, false)
    };

    *total_bytes += size_bytes.min(MAX_FILE_BYTES);

    let relative_path = path
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });

    Some(ScannedFile {
        relative_path,
        content,
        size_bytes,
        truncated,
    })
}

fn do_scan(project_path: &str) -> Result<Vec<ScannedFile>, String> {
    let root = Path::new(project_path);
    if !root.is_dir() {
        return Err(format!("Not a directory: {project_path}"));
    }

    let mut files: Vec<ScannedFile> = Vec::new();
    let mut total_bytes = 0usize;

    // Pass 1: root-level named targets
    for &name in SCAN_TARGETS {
        if files.len() >= MAX_FILES || total_bytes >= MAX_TOTAL_BYTES {
            break;
        }
        let path = root.join(name);
        if path.exists() {
            if let Some(f) = read_file_limited(&path, root, &mut total_bytes) {
                files.push(f);
            }
        }
    }

    // Pass 2: subdirectory files — .md for most dirs, .sql also for migrations/
    for &dir_name in SCAN_SUBDIRS {
        if files.len() >= MAX_FILES || total_bytes >= MAX_TOTAL_BYTES {
            break;
        }
        let dir = root.join(dir_name);
        if !dir.is_dir() {
            continue;
        }

        let is_migrations = dir_name == "migrations";

        let mut dir_files: Vec<_> = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                if !p.is_file() {
                    return false;
                }
                match p.extension().and_then(|e| e.to_str()) {
                    Some("md") => true,
                    Some("sql") => is_migrations,
                    _ => false,
                }
            })
            .collect();
        dir_files.sort();

        // For migrations, take the last 10 (most recent) instead of first 5
        let take_count = if is_migrations { 10 } else { 5 };
        let slice = if is_migrations {
            let start = dir_files.len().saturating_sub(take_count);
            &dir_files[start..]
        } else {
            &dir_files[..dir_files.len().min(take_count)]
        };

        for path in slice {
            if files.len() >= MAX_FILES || total_bytes >= MAX_TOTAL_BYTES {
                break;
            }
            if let Some(f) = read_file_limited(path, root, &mut total_bytes) {
                files.push(f);
            }
        }
    }

    Ok(files)
}

fn compute_hash(files: &[ScannedFile]) -> String {
    let mut hasher = Sha256::new();
    for f in files {
        hasher.update(f.relative_path.as_bytes());
        hasher.update(f.content.as_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

// ── DB helpers ────────────────────────────────────────────────────────────────

fn row_to_record(row: &sqlx::sqlite::SqliteRow) -> Result<ProjectContextRecord, String> {
    let id: String = row.try_get("id").map_err(|e| e.to_string())?;
    let project_path: String = row.try_get("project_path").map_err(|e| e.to_string())?;
    let version: i64 = row.try_get("version").map_err(|e| e.to_string())?;
    let scan_hash: String = row.try_get("scan_hash").map_err(|e| e.to_string())?;
    let files_json: String = row.try_get("files_json").map_err(|e| e.to_string())?;
    let summary: Option<String> = row.try_get("summary").map_err(|e| e.to_string())?;
    let is_active: i64 = row.try_get("is_active").map_err(|e| e.to_string())?;
    let approved_at: Option<String> = row.try_get("approved_at").map_err(|e| e.to_string())?;
    let created_at: String = row.try_get("created_at").map_err(|e| e.to_string())?;

    let files: Vec<ScannedFile> = serde_json::from_str(&files_json)
        .map_err(|e| format!("Failed to parse files_json: {e}"))?;

    Ok(ProjectContextRecord {
        id,
        project_path,
        version,
        scan_hash,
        files,
        summary,
        is_active: is_active != 0,
        approved_at,
        created_at,
    })
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Scan local project files — returns candidates without writing to DB.
/// The frontend shows these for user review before approving injection.
#[tauri::command]
pub async fn scan_project_files(project_path: String) -> Result<Vec<ScannedFile>, String> {
    tokio::task::spawn_blocking(move || do_scan(&project_path))
        .await
        .map_err(|e| format!("Scan task failed: {e}"))?
}

/// Save user-approved context to DB and mark it active.
/// Deactivates all previous versions for this project path.
#[tauri::command]
pub async fn save_project_context(
    project_path: String,
    files: Vec<ScannedFile>,
    summary: Option<String>,
    state: State<'_, AppState>,
) -> Result<ProjectContextRecord, String> {
    let pool = state.pool.clone();
    let scan_hash = compute_hash(&files);
    let files_json =
        serde_json::to_string(&files).map_err(|e| format!("Serialization failed: {e}"))?;
    let now = chrono::Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();

    // Determine next version number for this path
    let next_version: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COALESCE(MAX(version), 0) + 1 FROM project_contexts WHERE project_path = ?",
    )
    .bind(&project_path)
    .fetch_one(&pool)
    .await
    .unwrap_or(1);

    // Deactivate all previous versions for this path
    sqlx::query("UPDATE project_contexts SET is_active = 0 WHERE project_path = ?")
        .bind(&project_path)
        .execute(&pool)
        .await
        .map_err(|e| format!("Failed to deactivate old contexts: {e}"))?;

    // Insert new active record
    sqlx::query(
        "INSERT INTO project_contexts
         (id, project_path, version, scan_hash, files_json, summary, is_active, approved_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .bind(&id)
    .bind(&project_path)
    .bind(next_version)
    .bind(&scan_hash)
    .bind(&files_json)
    .bind(&summary)
    .bind(&now)
    .bind(&now)
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to save project context: {e}"))?;

    Ok(ProjectContextRecord {
        id,
        project_path,
        version: next_version,
        scan_hash,
        files,
        summary,
        is_active: true,
        approved_at: Some(now.clone()),
        created_at: now,
    })
}

/// Returns the active project context for a given path, or null if none.
/// Called by the IDE before building the system prompt.
#[tauri::command]
pub async fn get_active_project_context(
    project_path: String,
    state: State<'_, AppState>,
) -> Result<Option<ProjectContextRecord>, String> {
    let pool = state.pool.clone();

    let row = sqlx::query(
        "SELECT * FROM project_contexts WHERE project_path = ? AND is_active = 1 LIMIT 1",
    )
    .bind(&project_path)
    .fetch_optional(&pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    match row {
        None => Ok(None),
        Some(r) => Ok(Some(row_to_record(&r)?)),
    }
}

/// Returns all saved versions for a project path (newest first).
#[tauri::command]
pub async fn list_project_context_versions(
    project_path: String,
    state: State<'_, AppState>,
) -> Result<Vec<ProjectContextRecord>, String> {
    let pool = state.pool.clone();

    let rows =
        sqlx::query("SELECT * FROM project_contexts WHERE project_path = ? ORDER BY version DESC")
            .bind(&project_path)
            .fetch_all(&pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?;

    rows.iter().map(row_to_record).collect()
}

/// Deactivates all context versions for a project path (disables injection).
#[tauri::command]
pub async fn deactivate_project_context(
    project_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = state.pool.clone();

    sqlx::query("UPDATE project_contexts SET is_active = 0 WHERE project_path = ?")
        .bind(&project_path)
        .execute(&pool)
        .await
        .map_err(|e| format!("Failed to deactivate: {e}"))?;

    Ok(())
}

// ── 28B: Migration State ──────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct MigrationState {
    pub latest_number: u32,
    pub latest_prefix: String,
    pub latest_name: String,
    pub next_number: u32,
    pub next_prefix: String,
    pub all_files: Vec<String>,
}

/// Scans the project's migrations directory and returns the current state:
/// highest migration number, next suggested prefix, and full file list.
/// Injected into the IDE system prompt so the AI never proposes a conflicting number.
#[tauri::command]
pub async fn get_migration_state(project_path: String) -> Result<MigrationState, String> {
    tokio::task::spawn_blocking(move || {
        let mig_dir = std::path::Path::new(&project_path)
            .join("src-tauri")
            .join("migrations");
        if !mig_dir.is_dir() {
            // Try alternative path (migrations at root)
            let alt = std::path::Path::new(&project_path).join("migrations");
            if !alt.is_dir() {
                return Err(format!("migrations/ not found under {project_path}"));
            }
        }
        let dir = if std::path::Path::new(&project_path)
            .join("src-tauri")
            .join("migrations")
            .is_dir()
        {
            std::path::Path::new(&project_path)
                .join("src-tauri")
                .join("migrations")
        } else {
            std::path::Path::new(&project_path).join("migrations")
        };

        let mut files: Vec<String> = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".sql"))
            .collect();
        files.sort();

        let latest = files.last().cloned().unwrap_or_default();
        let latest_number = latest
            .split('_')
            .next()
            .and_then(|p| p.parse::<u32>().ok())
            .unwrap_or(0);

        let next_number = latest_number + 1;
        let next_prefix = format!("{:04}", next_number);
        let latest_prefix = format!("{:04}", latest_number);

        Ok(MigrationState {
            latest_number,
            latest_prefix,
            latest_name: latest,
            next_number,
            next_prefix,
            all_files: files,
        })
    })
    .await
    .map_err(|e| format!("Task failed: {e}"))?
}

/// Activates a specific version by ID (rollback support).
#[tauri::command]
pub async fn activate_project_context_version(
    id: String,
    project_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = state.pool.clone();

    // Deactivate all, then activate the chosen version
    sqlx::query("UPDATE project_contexts SET is_active = 0 WHERE project_path = ?")
        .bind(&project_path)
        .execute(&pool)
        .await
        .map_err(|e| format!("Deactivate failed: {e}"))?;

    sqlx::query("UPDATE project_contexts SET is_active = 1 WHERE id = ?")
        .bind(&id)
        .execute(&pool)
        .await
        .map_err(|e| format!("Activate failed: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod live_timing_tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::Instant;

    fn write_text(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create test parent directory");
        }
        fs::write(path, contents).expect("write test file");
    }

    fn repo_root() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("src-tauri has repo parent")
            .to_path_buf()
    }

    #[test]
    fn live_project_context_scan_timing_actual_filesystem_profile() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let profile = manifest_dir
            .join("target")
            .join("project-context-live-profile");
        let _ = fs::remove_dir_all(&profile);
        fs::create_dir_all(&profile).expect("create live project context profile");

        write_text(
            &profile.join("README.md"),
            "# Live Project Context Timing\n\nThis profile is scanned from real files.",
        );
        write_text(
            &profile.join("package.json"),
            r#"{"scripts":{"build":"vite build"},"dependencies":{"@vitejs/plugin-react":"latest"}}"#,
        );
        write_text(
            &profile.join("docs").join("IDE.md"),
            "# IDE Notes\n\nProject context should pick up docs.",
        );
        write_text(
            &profile.join("governance").join("GATES.md"),
            "# Gates\n\nKeep generated files honest.",
        );
        for n in 1..=12 {
            write_text(
                &profile
                    .join("migrations")
                    .join(format!("{n:04}_live_context_profile.sql")),
                "CREATE TABLE IF NOT EXISTS smoke (id TEXT PRIMARY KEY);",
            );
        }
        fs::write(profile.join("binary.bin"), [0, 159, 146, 150]).expect("write binary test file");

        let started = Instant::now();
        let files =
            do_scan(&profile.to_string_lossy()).expect("scan actual filesystem profile succeeds");
        let elapsed_ms = started.elapsed().as_millis();

        assert!(
            elapsed_ms < 15_000,
            "Project Context scan took {elapsed_ms}ms"
        );
        assert!(
            files.iter().any(|f| f.relative_path == "README.md"),
            "README.md should be scanned"
        );
        assert!(
            files.iter().any(|f| f.relative_path == "package.json"),
            "package.json should be scanned"
        );
        assert!(
            files.iter().any(|f| f.relative_path == "docs/IDE.md"),
            "docs markdown should be scanned"
        );
        assert!(
            files
                .iter()
                .any(|f| f.relative_path.ends_with("live_context_profile.sql")),
            "recent SQL migrations should be scanned"
        );
        assert!(
            files.iter().all(|f| f.relative_path != "binary.bin"),
            "binary files should be skipped"
        );

        let evidence_dir = repo_root()
            .join("test-results")
            .join("project-context-live-timing");
        fs::create_dir_all(&evidence_dir).expect("create evidence directory");
        let evidence_path = evidence_dir.join("project-context-live-timing.json");
        let evidence = json!({
            "profilePath": profile.to_string_lossy(),
            "elapsedMs": elapsed_ms,
            "fileCount": files.len(),
            "totalBytes": files.iter().map(|f| f.size_bytes).sum::<usize>(),
            "files": files.iter().map(|f| f.relative_path.clone()).collect::<Vec<_>>(),
            "thresholdMs": 15000,
            "passed": true
        });
        fs::write(
            &evidence_path,
            serde_json::to_string_pretty(&evidence).expect("serialize timing evidence"),
        )
        .expect("write timing evidence");

        let _ = fs::remove_dir_all(&profile);
    }
}
