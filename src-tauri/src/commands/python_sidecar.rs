/// Shared utilities for Python sidecar server lifecycle management.
/// All Python server modules should use these helpers to reduce duplication.
/// CAT-8-001
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Manager;

const MAX_ARCHIVE_ENTRIES: usize = 100_000;
const MAX_ENTRY_UNCOMPRESSED_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;

fn extraction_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

// ── Bundled Python extraction (Task 7.2) ─────────────────────────────────────

/// Locate python_env.zip in the Tauri resource directory.
/// In production, Tauri copies it there. In dev, fall back to the compile-time
/// src-tauri/resources/ directory via CARGO_MANIFEST_DIR.
fn find_python_env_zip_named(app: &tauri::AppHandle, zip_name: &str) -> Option<PathBuf> {
    // 1. Production / installed path
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join(zip_name);
        if p.exists() {
            return Some(p);
        }
    }
    // 2. Dev fallback: source tree resources directory
    #[cfg(debug_assertions)]
    {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(zip_name);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file =
        std::fs::File::open(path).map_err(|e| format!("Cannot open python_env.zip: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("Cannot hash python_env.zip: {e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn extracted_matches(dest_dir: &Path, zip_sha256: &str) -> bool {
    dest_dir.join("python.exe").exists()
        && std::fs::read_to_string(dest_dir.join(".python_env_sha256"))
            .map(|stored| stored.trim() == zip_sha256)
            .unwrap_or(false)
}

fn extract_archive(zip_path: &Path, dest_dir: &Path, zip_sha256: &str) -> Result<(), String> {
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Cannot create python_embed staging dir: {e}"))?;

    let file =
        std::fs::File::open(zip_path).map_err(|e| format!("Cannot open python_env.zip: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Cannot read python_env.zip: {e}"))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "python_env.zip contains too many entries: {} > {MAX_ARCHIVE_ENTRIES}",
            archive.len()
        ));
    }

    let mut total_uncompressed = 0_u64;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Zip read error: {e}"))?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| format!("Zip-slip rejected: {}", entry.name()))?
            .to_path_buf();
        if entry.size() > MAX_ENTRY_UNCOMPRESSED_BYTES {
            return Err(format!("Zip entry is too large: {}", entry.name()));
        }
        total_uncompressed = total_uncompressed
            .checked_add(entry.size())
            .ok_or_else(|| "python_env.zip expanded size overflowed".to_string())?;
        if total_uncompressed > MAX_ARCHIVE_UNCOMPRESSED_BYTES {
            return Err("python_env.zip expands beyond the configured limit".to_string());
        }

        let out_path = dest_dir.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)
                .map_err(|e| format!("Cannot create dir {}: {e}", out_path.display()))?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create parent dir: {e}"))?;
        }
        let mut out_file = std::fs::File::create(&out_path)
            .map_err(|e| format!("Cannot create {}: {e}", out_path.display()))?;
        let copied = std::io::copy(&mut entry, &mut out_file)
            .map_err(|e| format!("Cannot write {}: {e}", out_path.display()))?;
        if copied != entry.size() {
            return Err(format!("Incomplete extraction for {}", entry.name()));
        }
    }
    std::fs::write(dest_dir.join(".python_env_sha256"), zip_sha256)
        .map_err(|e| format!("Cannot write extraction marker: {e}"))
}

/// Extract python_env.zip transactionally with content-identity and expansion checks.
fn extract_python_env(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let _guard = extraction_lock()
        .lock()
        .map_err(|_| "Bundled Python extraction lock is poisoned".to_string())?;
    let zip_sha256 = file_sha256(zip_path)?;
    if extracted_matches(dest_dir, &zip_sha256) {
        return Ok(());
    }

    let parent = dest_dir
        .parent()
        .ok_or_else(|| "python_embed destination has no parent".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create app data dir: {e}"))?;
    let suffix = uuid::Uuid::new_v4();
    let staging = parent.join(format!("python_embed.extracting-{suffix}"));
    let backup = parent.join(format!("python_embed.backup-{suffix}"));

    if let Err(error) = extract_archive(zip_path, &staging, &zip_sha256) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }

    if dest_dir.exists() {
        std::fs::rename(dest_dir, &backup)
            .map_err(|e| format!("Cannot stage existing python_embed directory: {e}"))?;
    }
    if let Err(error) = std::fs::rename(&staging, dest_dir) {
        if backup.exists() {
            let _ = std::fs::rename(&backup, dest_dir);
        }
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!(
            "Cannot activate extracted python_embed directory: {error}"
        ));
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(())
}

/// Return the bundled python.exe, extracting python_env.zip on first use.
/// Preferred over system Python for all sidecars (Task 7.2 runtime wiring).
fn get_bundled_python_env_sync(
    app: &tauri::AppHandle,
    zip_name: &str,
    app_data_dir_name: &str,
    build_hint: &str,
) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {e}"))?;
    let embed_dir = data.join(app_data_dir_name);
    let py_exe = embed_dir.join("python.exe");

    if let Some(zip) = find_python_env_zip_named(app, zip_name) {
        extract_python_env(&zip, &embed_dir)?;
    } else if !py_exe.exists() {
        return Err(format!(
            "{zip_name} not found in app resources. Run scripts/build-release.ps1 {build_hint} to produce the release bundle."
        ));
    }

    if py_exe.exists() {
        Ok(py_exe)
    } else {
        Err(format!(
            "{zip_name} extracted but python.exe not found inside it."
        ))
    }
}

pub fn get_bundled_python_sync(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    get_bundled_python_env_sync(app, "python_env.zip", "python_embed", "")
}

pub async fn get_bundled_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || get_bundled_python_sync(&app))
        .await
        .map_err(|e| format!("Extraction task panicked: {e}"))?
}

pub fn get_music_python_sync(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    get_bundled_python_env_sync(
        app,
        "python_music_env.zip",
        "python_music_embed",
        "after resolving the music wheelhouse",
    )
}

pub async fn get_music_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || get_music_python_sync(&app))
        .await
        .map_err(|e| format!("Music Python extraction task panicked: {e}"))?
}

#[cfg(debug_assertions)]
fn find_system_python() -> Option<PathBuf> {
    for cmd in ["python3", "python", "py"] {
        let mut py_probe = std::process::Command::new(cmd);
        crate::commands::process_utils::hide_window(&mut py_probe);
        if py_probe
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(PathBuf::from(cmd));
        }
    }
    None
}

pub fn get_preferred_python_sync(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    match get_bundled_python_sync(app) {
        Ok(python) => Ok(python),
        Err(bundle_error) => {
            #[cfg(debug_assertions)]
            if let Some(python) = find_system_python() {
                return Ok(python);
            }
            Err(bundle_error)
        }
    }
}

pub async fn get_preferred_python(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    match get_bundled_python(app).await {
        Ok(python) => Ok(python),
        Err(bundle_error) => {
            #[cfg(debug_assertions)]
            if let Some(python) = find_system_python() {
                return Ok(python);
            }
            Err(bundle_error)
        }
    }
}

pub async fn require_python_imports(
    py: &Path,
    feature_name: &str,
    imports: &[&str],
) -> Result<(), String> {
    if imports.is_empty() {
        return Ok(());
    }
    let imports_json = serde_json::to_string(imports)
        .map_err(|e| format!("Cannot encode required Python imports: {e}"))?;
    let mut py_cmd = tokio::process::Command::new(py);
    crate::commands::process_utils::hide_window_tokio(&mut py_cmd);
    let output = py_cmd
        .args([
            "-c",
            r#"
import importlib
import json
import os
import sys

missing = []
for module_name in json.loads(os.environ["MORE_AI_REQUIRED_IMPORTS"]):
    try:
        importlib.import_module(module_name)
    except Exception as exc:
        missing.append(f"{module_name}: {type(exc).__name__}: {exc}")

if missing:
    print("\n".join(missing), file=sys.stderr)
    sys.exit(1)
"#,
        ])
        .env("MORE_AI_REQUIRED_IMPORTS", imports_json)
        .env("PYTHONUTF8", "1")
        .output()
        .await
        .map_err(|e| format!("Cannot probe packaged Python imports for {feature_name}: {e}"))?;

    if output.status.success() {
        return Ok(());
    }

    let mut details = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if details.is_empty() {
        details = String::from_utf8_lossy(&output.stdout).trim().to_string();
    }
    if details.is_empty() {
        details = "unknown import failure".to_string();
    }

    Err(format!(
        "{feature_name} is not available because the packaged Python runtime is missing required imports: {details}. Runtime pip install is disabled for offline-first operation. Rebuild the appropriate python_env.zip/python_*_env.zip with scripts/python-release."
    ))
}

/// Probe an authenticated health endpoint and verify the expected service identity.
async fn server_alive_at(url: &str, expected_service: &str) -> bool {
    let Ok(client) = auth_client(Duration::from_secs(2)) else {
        return false;
    };
    let Ok(response) = client.get(url).send().await else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    let Ok(payload) = response.json::<serde_json::Value>().await else {
        return false;
    };
    payload.get("status").and_then(|value| value.as_str()) == Some("ok")
        && payload.get("service").and_then(|value| value.as_str()) == Some(expected_service)
}

pub async fn server_alive(port: u16, expected_service: &str) -> bool {
    server_alive_at(&format!("http://127.0.0.1:{port}/"), expected_service).await
}

/// Write `contents` to `dir/filename` only when the file is absent or its bytes differ.
/// CAT-5-004: Skips the write on rapid restart to avoid file-in-use errors on Windows.
pub async fn write_script_if_changed(
    dir: &std::path::Path,
    filename: &str,
    contents: &[u8],
) -> Result<std::path::PathBuf, String> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| e.to_string())?;
    let path = dir.join(filename);
    let needs_write = tokio::fs::read(&path)
        .await
        .map(|existing| existing != contents)
        .unwrap_or(true);
    if needs_write {
        tokio::fs::write(&path, contents)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Synchronous variant for callers that are not async (e.g. embedding_sidecar.rs).
pub fn write_script_if_changed_sync(
    dir: &std::path::Path,
    filename: &str,
    contents: &[u8],
) -> Result<std::path::PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join(filename);
    let needs_write = std::fs::read(&path)
        .map(|existing| existing != contents)
        .unwrap_or(true);
    if needs_write {
        std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Build a reqwest client pre-loaded with the per-session auth token header.
pub fn auth_client(timeout: Duration) -> Result<reqwest::Client, String> {
    let token = crate::server_auth::get_session_token();
    reqwest::Client::builder()
        .timeout(timeout)
        .no_proxy()
        .default_headers({
            let mut h = reqwest::header::HeaderMap::new();
            h.insert(
                reqwest::header::HeaderName::from_static("x-more-ai-token"),
                reqwest::header::HeaderValue::from_str(token)
                    .unwrap_or_else(|_| reqwest::header::HeaderValue::from_static("")),
            );
            h
        })
        .build()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;
    use std::path::PathBuf;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn extraction_fixture_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("more-ai-{label}-{}", uuid::Uuid::new_v4()))
    }

    fn write_fixture_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).expect("create fixture zip");
        let mut archive = zip::ZipWriter::new(file);
        for (name, contents) in entries {
            archive
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .expect("start fixture entry");
            archive.write_all(contents).expect("write fixture entry");
        }
        archive.finish().expect("finish fixture zip");
    }

    async fn serve_once(status: &str, body: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
        let address = listener.local_addr().expect("address");
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.expect("accept");
            let mut request = [0_u8; 2048];
            let _ = stream.read(&mut request).await;
            stream.write_all(response.as_bytes()).await.expect("write");
        });
        format!("http://{address}/")
    }

    #[tokio::test]
    async fn health_probe_rejects_unrelated_unauthorized_and_wrong_service_responses() {
        let unrelated = serve_once("200 OK", r#"{"status":"ok"}"#).await;
        assert!(!server_alive_at(&unrelated, "fixture_sidecar").await);

        let unauthorized = serve_once(
            "401 Unauthorized",
            r#"{"status":"ok","service":"fixture_sidecar"}"#,
        )
        .await;
        assert!(!server_alive_at(&unauthorized, "fixture_sidecar").await);

        let wrong = serve_once("200 OK", r#"{"status":"ok","service":"different_sidecar"}"#).await;
        assert!(!server_alive_at(&wrong, "fixture_sidecar").await);
    }

    #[tokio::test]
    async fn health_probe_accepts_expected_authenticated_sidecar_identity() {
        let expected = serve_once("200 OK", r#"{"status":"ok","service":"fixture_sidecar"}"#).await;

        assert!(server_alive_at(&expected, "fixture_sidecar").await);
    }

    #[test]
    fn extraction_refreshes_same_length_archive_content() {
        let dir = extraction_fixture_dir("python-refresh");
        std::fs::create_dir_all(&dir).expect("create fixture root");
        let zip = dir.join("python_env.zip");
        let embed = dir.join("python_embed");

        write_fixture_zip(&zip, &[("python.exe", b"alpha")]);
        extract_python_env(&zip, &embed).expect("extract initial fixture");
        assert_eq!(std::fs::read(embed.join("python.exe")).unwrap(), b"alpha");

        write_fixture_zip(&zip, &[("python.exe", b"bravo")]);
        extract_python_env(&zip, &embed).expect("refresh fixture");
        assert_eq!(std::fs::read(embed.join("python.exe")).unwrap(), b"bravo");

        std::fs::remove_dir_all(&dir).expect("remove fixture root");
    }

    #[test]
    fn extraction_rejects_parent_traversal() {
        let dir = extraction_fixture_dir("python-zipslip");
        std::fs::create_dir_all(&dir).expect("create fixture root");
        let zip = dir.join("python_env.zip");
        let embed = dir.join("python_embed");

        write_fixture_zip(&zip, &[("../outside.txt", b"rejected")]);
        assert!(extract_python_env(&zip, &embed).is_err());
        assert!(!dir.join("outside.txt").exists());

        std::fs::remove_dir_all(&dir).expect("remove fixture root");
    }

    #[tokio::test]
    async fn async_extraction_refreshes_same_length_content() {
        let dir = extraction_fixture_dir("async-script-refresh");
        let path = write_script_if_changed(&dir, "fixture.py", b"alpha")
            .await
            .expect("write initial fixture");

        write_script_if_changed(&dir, "fixture.py", b"bravo")
            .await
            .expect("refresh same-length fixture");

        assert_eq!(
            tokio::fs::read(&path).await.expect("read fixture"),
            b"bravo"
        );
        std::fs::remove_dir_all(&dir).expect("remove fixture directory");
    }

    #[test]
    fn sync_extraction_refreshes_same_length_content() {
        let dir = extraction_fixture_dir("sync-script-refresh");
        let path =
            write_script_if_changed_sync(&dir, "fixture.py", b"alpha").expect("write fixture");

        write_script_if_changed_sync(&dir, "fixture.py", b"bravo")
            .expect("refresh same-length fixture");

        assert_eq!(std::fs::read(&path).expect("read fixture"), b"bravo");
        std::fs::remove_dir_all(&dir).expect("remove fixture directory");
    }

    #[test]
    fn unchanged_sync_extraction_skips_rewrite_on_rapid_restart() {
        let dir = extraction_fixture_dir("sync-script-restart");
        let path =
            write_script_if_changed_sync(&dir, "fixture.py", b"alpha").expect("write fixture");
        let mut permissions = std::fs::metadata(&path)
            .expect("fixture metadata")
            .permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).expect("make fixture read-only");

        write_script_if_changed_sync(&dir, "fixture.py", b"alpha")
            .expect("unchanged fixture must not be rewritten");

        let mut permissions = std::fs::metadata(&path)
            .expect("fixture metadata")
            .permissions();
        permissions.set_readonly(false);
        std::fs::set_permissions(&path, permissions).expect("restore fixture permissions");
        std::fs::remove_dir_all(&dir).expect("remove fixture directory");
    }
}
