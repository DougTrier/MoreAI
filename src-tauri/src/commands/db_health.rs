//! Database health diagnostics.
//!
//! This command is deliberately read-mostly: it inspects known SQLite files,
//! reads PRAGMA metadata, and performs only a reversible write transaction probe.
//! It never queries user rows or API key material.

use serde::Serialize;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

#[derive(Debug, Clone)]
struct KnownDatabase {
    id: &'static str,
    file_name: &'static str,
    recovery_name: &'static str,
    role: &'static str,
    fatal_to_startup: bool,
    expected_primary_journal: &'static str,
    expected_recovery_journal: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseHealthReport {
    pub generated_at: String,
    pub app_data_dir: String,
    pub overall_status: String,
    pub key_store_process_state: crate::key_store::KeyStoreHealthStatus,
    pub databases: Vec<DatabaseHealthEntry>,
    pub recovery_files: Vec<DatabaseRecoveryFile>,
    pub startup_log_tail: Vec<String>,
    pub last_startup_db_signal: Option<String>,
    pub recommendations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseHealthEntry {
    pub id: String,
    pub file_name: String,
    pub role: String,
    pub status: String,
    pub fatal_to_startup: bool,
    pub primary_path: String,
    pub active_path: String,
    pub active_recovery: bool,
    pub expected_primary_journal: String,
    pub expected_recovery_journal: String,
    pub primary_file: DatabaseFileState,
    pub wal_file: DatabaseFileState,
    pub shm_file: DatabaseFileState,
    pub recovery_file: DatabaseFileState,
    pub journal_mode: Option<String>,
    pub quick_check: ProbeResult,
    pub write_probe: ProbeResult,
    pub likely_cause: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseFileState {
    pub path: String,
    pub exists: bool,
    pub bytes: Option<u64>,
    pub modified_at: Option<String>,
    pub readonly: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    pub skipped: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRecoveryFile {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRecoveryCleanupPlan {
    pub generated_at: String,
    pub app_data_dir: String,
    pub all_primary_databases_green: bool,
    pub items: Vec<DatabaseRecoveryCleanupItem>,
    pub recommendations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRecoveryCleanupItem {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub modified_at: Option<String>,
    pub classification: String,
    pub recommended_action: String,
    pub reason: String,
}

fn known_databases() -> Vec<KnownDatabase> {
    vec![
        KnownDatabase {
            id: "main",
            file_name: "more_ai.db",
            recovery_name: "more_ai.live-recovery.db",
            role: "Main app state, model catalog, sessions, conductor tables, and SQLx migrations",
            fatal_to_startup: true,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
        KnownDatabase {
            id: "keys",
            file_name: "keys.db",
            recovery_name: "keys.live-recovery.db",
            role: "Isolated API key references and encrypted/vault markers",
            fatal_to_startup: false,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
        KnownDatabase {
            id: "score",
            file_name: "model_scores.db",
            recovery_name: "model_scores.live-recovery.db",
            role: "Model scoring, Colosseum, audit, and run telemetry",
            fatal_to_startup: false,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
        KnownDatabase {
            id: "operational_memory",
            file_name: "operational_memory.db",
            recovery_name: "operational_memory.live-recovery.db",
            role: "DugBee, COE, and operational memory tables",
            fatal_to_startup: false,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
        KnownDatabase {
            id: "provenance",
            file_name: "provenance.db",
            recovery_name: "provenance.live-recovery.db",
            role: "Code block provenance and revision tracking",
            fatal_to_startup: false,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
        KnownDatabase {
            id: "agent_memory",
            file_name: "agent_memory.db",
            recovery_name: "agent_memory.live-recovery.db",
            role: "IDE agent working memory, session summaries, and long-term lessons",
            fatal_to_startup: false,
            expected_primary_journal: "wal",
            expected_recovery_journal: "delete",
        },
    ]
}

fn sqlite_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut raw = db_path.as_os_str().to_os_string();
    raw.push(suffix);
    PathBuf::from(raw)
}

fn system_time_to_iso(time: std::time::SystemTime) -> String {
    let utc: chrono::DateTime<chrono::Utc> = time.into();
    utc.to_rfc3339()
}

fn file_state(path: &Path) -> DatabaseFileState {
    match fs::metadata(path) {
        Ok(metadata) => DatabaseFileState {
            path: path.display().to_string(),
            exists: true,
            bytes: Some(metadata.len()),
            modified_at: metadata.modified().ok().map(system_time_to_iso),
            readonly: Some(metadata.permissions().readonly()),
        },
        Err(_) => DatabaseFileState {
            path: path.display().to_string(),
            exists: false,
            bytes: None,
            modified_at: None,
            readonly: None,
        },
    }
}

async fn read_probe(path: &Path, label: &str) -> (ProbeResult, Option<String>) {
    let pool = match crate::db::open_existing_sqlite_pool_for_diagnostics(path, true, label).await {
        Ok(pool) => pool,
        Err(e) => {
            return (
                ProbeResult {
                    ok: false,
                    skipped: false,
                    detail: e,
                },
                None,
            )
        }
    };

    let journal_result = sqlx::query_scalar::<_, String>("PRAGMA journal_mode")
        .fetch_one(&pool)
        .await;
    let quick_result = sqlx::query_scalar::<_, String>("PRAGMA quick_check")
        .fetch_one(&pool)
        .await;
    pool.close().await;

    let journal_mode = journal_result.ok();
    match quick_result {
        Ok(detail) => (
            ProbeResult {
                ok: detail.eq_ignore_ascii_case("ok"),
                skipped: false,
                detail,
            },
            journal_mode,
        ),
        Err(e) => (
            ProbeResult {
                ok: false,
                skipped: false,
                detail: format!("quick_check failed: {e}"),
            },
            journal_mode,
        ),
    }
}

async fn write_probe(path: &Path, label: &str) -> ProbeResult {
    let pool = match crate::db::open_existing_sqlite_pool_for_diagnostics(path, false, label).await
    {
        Ok(pool) => pool,
        Err(e) => {
            return ProbeResult {
                ok: false,
                skipped: false,
                detail: e,
            }
        }
    };

    let result = crate::db::assert_write_transaction(&pool, label).await;
    pool.close().await;

    match result {
        Ok(()) => ProbeResult {
            ok: true,
            skipped: false,
            detail: "write transaction probe succeeded".to_string(),
        },
        Err(e) => ProbeResult {
            ok: false,
            skipped: false,
            detail: e,
        },
    }
}

fn classify_status(
    active_exists: bool,
    quick_check: &ProbeResult,
    write_probe: &ProbeResult,
    active_recovery: bool,
) -> String {
    if !active_exists {
        return "missing".to_string();
    }
    if quick_check.ok && write_probe.ok && !active_recovery {
        return "ok".to_string();
    }
    if quick_check.ok && write_probe.ok && active_recovery {
        return "recovery_active".to_string();
    }
    if quick_check.ok && !write_probe.ok {
        return "readonly_or_locked".to_string();
    }
    "failed".to_string()
}

fn likely_cause(
    status: &str,
    wal: &DatabaseFileState,
    shm: &DatabaseFileState,
    write_probe: &ProbeResult,
) -> Option<String> {
    let detail = write_probe.detail.to_ascii_lowercase();
    if status == "readonly_or_locked" {
        if detail.contains("disk i/o")
            || detail.contains("3338")
            || detail.contains("access denied")
            || detail.contains("denied")
        {
            return Some(
                "SQLite can read the database but Windows or security software appears to be denying a write path. Check antivirus quarantine, Controlled Folder Access, and allowlist the More AI app-data folder plus MoreAI.exe."
                    .to_string(),
            );
        }
        if detail.contains("locked") || detail.contains("busy") {
            return Some(
                "SQLite reports the database is locked or busy. Close every More AI process and sidecar, then rerun DB health before repairing files."
                    .to_string(),
            );
        }
        if detail.contains("readonly") || wal.exists || shm.exists {
            return Some(
                "Primary DB is readable but not writable; WAL/SHM sidecars, readonly ACLs, or security software may be blocking SQLite writes."
                    .to_string(),
            );
        }
    }
    if status == "recovery_active" {
        return Some(
            "More AI is using a stable live-recovery DB; reconcile or promote it before release packaging."
                .to_string(),
        );
    }
    if status == "missing" {
        return Some("Database file has not been created yet.".to_string());
    }
    None
}

async fn inspect_database(app_data_dir: &Path, spec: &KnownDatabase) -> DatabaseHealthEntry {
    let primary_path = app_data_dir.join(spec.file_name);
    let recovery_path = app_data_dir.join(spec.recovery_name);
    let active_recovery = recovery_path.exists();
    let active_path = if active_recovery {
        recovery_path.clone()
    } else {
        primary_path.clone()
    };
    let active_exists = active_path.exists();

    let primary_file = file_state(&primary_path);
    let wal_file = file_state(&sqlite_sidecar_path(&primary_path, "-wal"));
    let shm_file = file_state(&sqlite_sidecar_path(&primary_path, "-shm"));
    let recovery_file = file_state(&recovery_path);

    let (quick_check, journal_mode) = if active_exists {
        read_probe(&active_path, spec.id).await
    } else {
        (
            ProbeResult {
                ok: false,
                skipped: true,
                detail: "database file does not exist".to_string(),
            },
            None,
        )
    };
    let write_probe = if active_exists {
        write_probe(&active_path, spec.id).await
    } else {
        ProbeResult {
            ok: false,
            skipped: true,
            detail: "database file does not exist".to_string(),
        }
    };
    let status = classify_status(active_exists, &quick_check, &write_probe, active_recovery);
    let likely_cause = likely_cause(&status, &wal_file, &shm_file, &write_probe);

    DatabaseHealthEntry {
        id: spec.id.to_string(),
        file_name: spec.file_name.to_string(),
        role: spec.role.to_string(),
        status,
        fatal_to_startup: spec.fatal_to_startup,
        primary_path: primary_path.display().to_string(),
        active_path: active_path.display().to_string(),
        active_recovery,
        expected_primary_journal: spec.expected_primary_journal.to_string(),
        expected_recovery_journal: spec.expected_recovery_journal.to_string(),
        primary_file,
        wal_file,
        shm_file,
        recovery_file,
        journal_mode,
        quick_check,
        write_probe,
        likely_cause,
    }
}

fn list_recovery_files(app_data_dir: &Path) -> Vec<DatabaseRecoveryFile> {
    let Ok(entries) = fs::read_dir(app_data_dir) else {
        return Vec::new();
    };

    let mut files: Vec<DatabaseRecoveryFile> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name_os: OsString = entry.file_name();
            let name = name_os.to_string_lossy().to_string();
            if !name.contains("recovery") {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            Some(DatabaseRecoveryFile {
                name,
                path: entry.path().display().to_string(),
                bytes: metadata.len(),
                modified_at: metadata.modified().ok().map(system_time_to_iso),
            })
        })
        .collect();
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files
}

fn read_startup_log_tail(app_data_dir: &Path) -> (Vec<String>, Option<String>) {
    let log_path = app_data_dir.join("logs").join("startup.log");
    let Ok(raw) = fs::read_to_string(log_path) else {
        return (Vec::new(), None);
    };
    let lines: Vec<String> = raw.lines().map(|line| line.to_string()).collect();
    let tail_start = lines.len().saturating_sub(80);
    let tail = lines[tail_start..].to_vec();
    let signal = tail.iter().rev().find_map(|line| {
        let lower = line.to_ascii_lowercase();
        let is_db_signal = lower.contains("database")
            || lower.contains("db_")
            || lower.contains("disk i/o")
            || lower.contains("3338")
            || lower.contains("access denied")
            || lower.contains("locked")
            || lower.contains("busy")
            || lower.contains("migration failed")
            || lower.contains("rollback")
            || lower.contains("readonly");
        is_db_signal.then(|| line.clone())
    });
    (tail, signal)
}

fn recommendations_for(
    databases: &[DatabaseHealthEntry],
    recovery_files: &[DatabaseRecoveryFile],
    startup_signal: Option<&String>,
) -> Vec<String> {
    let mut recommendations = Vec::new();

    if databases
        .iter()
        .any(|db| db.status == "readonly_or_locked" || db.status == "failed")
    {
        recommendations.push(
            "Run the DB health report after closing every More AI process to distinguish active locks from filesystem/security blocks."
                .to_string(),
        );
    }

    if databases
        .iter()
        .any(|db| db.id == "keys" && db.status != "ok")
    {
        recommendations.push(
            "Key store is degraded; API/direct providers should be treated as unavailable until keys.db is repaired or re-saved."
                .to_string(),
        );
    }

    if databases.iter().any(|db| db.active_recovery) {
        recommendations.push(
            "At least one live-recovery DB is active; reconcile or promote recovery data before building a release."
                .to_string(),
        );
    }

    if recovery_files
        .iter()
        .any(|file| file.name.contains("startup-recovery") || file.name.contains("live-recovery-"))
    {
        recommendations.push(
            "Timestamped recovery artifacts remain; archive them only after primary DB health is green and a backup exists."
                .to_string(),
        );
    }

    if startup_signal
        .map(|line| {
            let lower = line.to_ascii_lowercase();
            lower.contains("disk i/o")
                || lower.contains("3338")
                || lower.contains("readonly")
                || lower.contains("access denied")
        })
        .unwrap_or(false)
    {
        recommendations.push(
            "Startup log contains disk I/O, access-denied, or readonly symptoms; check antivirus, Controlled Folder Access, and WAL/SHM sidecar permissions."
                .to_string(),
        );
    }

    if databases.iter().any(|db| {
        db.likely_cause
            .as_deref()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .contains("security software")
    }) {
        recommendations.push(
            "If Bitdefender or Windows Security blocked More AI, restore quarantined DB files only after backup, then allowlist MoreAI.exe and the app-data database directory."
                .to_string(),
        );
    }

    recommendations
}

fn cleanup_plan_for(
    app_data_dir: &Path,
    databases: &[DatabaseHealthEntry],
    recovery_files: Vec<DatabaseRecoveryFile>,
) -> DatabaseRecoveryCleanupPlan {
    let specs = known_databases();
    let all_primary_databases_green = databases
        .iter()
        .all(|db| db.status == "ok" && !db.active_recovery);
    let mut items = Vec::new();

    for file in recovery_files {
        let matching_spec = specs
            .iter()
            .find(|spec| spec.recovery_name == file.name.as_str());
        let matching_db = matching_spec.and_then(|spec| {
            databases
                .iter()
                .find(|db| db.file_name == spec.file_name && db.id == spec.id)
        });

        let (classification, recommended_action, reason) = if let Some(db) = matching_db {
            if db.active_recovery {
                (
                    "stable_live_recovery_active",
                    "keep_active_recovery",
                    "This recovery database is the active DB path for the current process state.",
                )
            } else if db.status == "ok" {
                (
                    "stable_live_recovery_idle",
                    "archive_candidate_after_backup",
                    "The primary database is healthy and this stable recovery file is idle; archive only after backup.",
                )
            } else {
                (
                    "stable_live_recovery_needed_for_diagnostics",
                    "keep_for_diagnostics",
                    "The matching primary database is not green, so keep this recovery file for diagnosis.",
                )
            }
        } else if file.name.contains("startup-recovery") || file.name.contains("live-recovery-") {
            if all_primary_databases_green {
                (
                    "timestamped_legacy_recovery",
                    "archive_candidate_after_backup",
                    "This is a legacy timestamped recovery artifact and all primary databases are green.",
                )
            } else {
                (
                    "timestamped_legacy_recovery",
                    "keep_for_diagnostics",
                    "This is a legacy recovery artifact, but at least one primary database is not green.",
                )
            }
        } else {
            (
                "unknown_recovery_artifact",
                "inspect_manually",
                "The file name contains recovery but does not match a known More AI recovery pattern.",
            )
        };

        items.push(DatabaseRecoveryCleanupItem {
            name: file.name,
            path: file.path,
            bytes: file.bytes,
            modified_at: file.modified_at,
            classification: classification.to_string(),
            recommended_action: recommended_action.to_string(),
            reason: reason.to_string(),
        });
    }

    let mut recommendations = vec![
        "This is a dry run only; no database files were deleted, moved, or modified.".to_string(),
        "Archive recovery files only after copying the app-data folder or creating a verified backup.".to_string(),
    ];
    if !all_primary_databases_green {
        recommendations.push(
            "At least one primary database is not green; keep recovery artifacts until DB health is repaired."
                .to_string(),
        );
    }

    DatabaseRecoveryCleanupPlan {
        generated_at: chrono::Utc::now().to_rfc3339(),
        app_data_dir: app_data_dir.display().to_string(),
        all_primary_databases_green,
        items,
        recommendations,
    }
}

fn overall_status(databases: &[DatabaseHealthEntry]) -> String {
    if databases
        .iter()
        .any(|db| db.fatal_to_startup && (db.status == "failed" || db.status == "missing"))
    {
        return "failed".to_string();
    }
    if databases.iter().any(|db| db.status != "ok") {
        return "degraded".to_string();
    }
    "ok".to_string()
}

#[tauri::command]
pub async fn get_database_health_report(app: AppHandle) -> Result<DatabaseHealthReport, String> {
    let app_data_dir = crate::db::resolve_database_app_data_dir(&app)?;

    let mut databases = Vec::new();
    for spec in known_databases() {
        databases.push(inspect_database(&app_data_dir, &spec).await);
    }

    let recovery_files = list_recovery_files(&app_data_dir);
    let (startup_log_tail, last_startup_db_signal) = read_startup_log_tail(&app_data_dir);
    let recommendations =
        recommendations_for(&databases, &recovery_files, last_startup_db_signal.as_ref());
    let overall_status = overall_status(&databases);

    Ok(DatabaseHealthReport {
        generated_at: chrono::Utc::now().to_rfc3339(),
        app_data_dir: app_data_dir.display().to_string(),
        overall_status,
        key_store_process_state: crate::key_store::key_store_health(),
        databases,
        recovery_files,
        startup_log_tail,
        last_startup_db_signal,
        recommendations,
    })
}

#[tauri::command]
pub async fn get_database_recovery_cleanup_plan(
    app: AppHandle,
) -> Result<DatabaseRecoveryCleanupPlan, String> {
    let report = get_database_health_report(app).await?;
    let app_data_dir = PathBuf::from(&report.app_data_dir);
    Ok(cleanup_plan_for(
        &app_data_dir,
        &report.databases,
        report.recovery_files,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_marks_active_recovery_as_degraded_not_green() {
        let ok = ProbeResult {
            ok: true,
            skipped: false,
            detail: "ok".into(),
        };
        assert_eq!(
            classify_status(true, &ok, &ok, true),
            "recovery_active",
            "active recovery DBs must be visible in diagnostics"
        );
    }

    #[test]
    fn known_database_inventory_includes_all_persistent_dbs() {
        let names: Vec<_> = known_databases()
            .into_iter()
            .map(|db| db.file_name)
            .collect();
        for expected in [
            "more_ai.db",
            "keys.db",
            "model_scores.db",
            "operational_memory.db",
            "provenance.db",
            "agent_memory.db",
        ] {
            assert!(
                names.contains(&expected),
                "{expected} missing from DB health inventory"
            );
        }
    }

    #[test]
    fn cleanup_plan_never_deletes_files() {
        let plan = cleanup_plan_for(
            Path::new("C:/example"),
            &[],
            vec![DatabaseRecoveryFile {
                name: "model_scores.live-recovery-20260618.db".to_string(),
                path: "C:/example/model_scores.live-recovery-20260618.db".to_string(),
                bytes: 1,
                modified_at: None,
            }],
        );
        assert_eq!(plan.items.len(), 1);
        assert_ne!(plan.items[0].recommended_action, "delete");
    }

    #[test]
    fn likely_cause_detects_security_denied_disk_io() {
        let missing_sidecar = DatabaseFileState {
            path: "C:/example/more_ai.db-wal".to_string(),
            exists: false,
            bytes: None,
            modified_at: None,
            readonly: None,
        };
        let cause = likely_cause(
            "readonly_or_locked",
            &missing_sidecar,
            &missing_sidecar,
            &ProbeResult {
                ok: false,
                skipped: false,
                detail: "sqlite error: disk I/O error (code: 3338): access denied".to_string(),
            },
        )
        .unwrap_or_default();
        assert!(cause.contains("security software"));
        assert!(cause.contains("allowlist"));
    }

    #[test]
    fn likely_cause_detects_active_locks() {
        let missing_sidecar = DatabaseFileState {
            path: "C:/example/more_ai.db-wal".to_string(),
            exists: false,
            bytes: None,
            modified_at: None,
            readonly: None,
        };
        let cause = likely_cause(
            "readonly_or_locked",
            &missing_sidecar,
            &missing_sidecar,
            &ProbeResult {
                ok: false,
                skipped: false,
                detail: "database is locked or busy".to_string(),
            },
        )
        .unwrap_or_default();
        assert!(cause.contains("locked or busy"));
        assert!(cause.contains("Close every More AI process"));
    }

    #[test]
    fn likely_cause_detects_sidecar_or_readonly_blocks() {
        let wal_sidecar = DatabaseFileState {
            path: "C:/example/more_ai.db-wal".to_string(),
            exists: true,
            bytes: Some(4096),
            modified_at: None,
            readonly: Some(false),
        };
        let missing_shm = DatabaseFileState {
            path: "C:/example/more_ai.db-shm".to_string(),
            exists: false,
            bytes: None,
            modified_at: None,
            readonly: None,
        };
        let cause = likely_cause(
            "readonly_or_locked",
            &wal_sidecar,
            &missing_shm,
            &ProbeResult {
                ok: false,
                skipped: false,
                detail: "attempt to write a readonly database".to_string(),
            },
        )
        .unwrap_or_default();
        assert!(cause.contains("WAL/SHM sidecars"));
        assert!(cause.contains("readonly ACLs"));
    }
}
