/// Shared utilities for Python sidecar server lifecycle management.
/// All Python server modules should use these helpers to reduce duplication.
/// CAT-8-001
use std::time::Duration;

/// Find a usable Python executable: system python3/python/py, then bundled embed.
pub fn find_python() -> Option<String> {
    for cmd in ["python3", "python", "py"] {
        if std::process::Command::new(cmd)
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Some(cmd.to_string());
        }
    }
    // CAT-14-003: Check the same embedded python path that music.rs downloads to.
    // music.rs writes to app_data_dir/python_embed; fall back to home/.more_ai/python_embed too.
    let data_dir = dirs::data_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let candidates = [
        dirs::home_dir().map(|h| h.join(".more_ai").join("python_embed").join("python.exe")),
        Some(
            data_dir
                .join("more.ai")
                .join("python_embed")
                .join("python.exe"),
        ),
    ];
    for maybe in candidates.iter().flatten() {
        if maybe.exists() {
            return Some(maybe.to_string_lossy().to_string());
        }
    }
    None
}

/// Probe the health endpoint at `http://127.0.0.1:{port}/` with a 2-second timeout.
pub async fn server_alive(port: u16) -> bool {
    let Ok(c) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    c.get(format!("http://127.0.0.1:{port}/"))
        .send()
        .await
        .is_ok()
}

/// Write `contents` to `dir/filename` only when the file is absent or its size differs.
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
    let needs_write = match tokio::fs::metadata(&path).await {
        Ok(m) => m.len() != contents.len() as u64,
        Err(_) => true,
    };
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
    let needs_write = std::fs::metadata(&path)
        .map(|m| m.len() != contents.len() as u64)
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
