// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_os.rs — DugBee OS Action Skills
// =======================================
// Handles OS-level DugBee skills:
//   • Launch applications by name (Windows ShellExecute, without cmd/PowerShell wrappers)
//   • Return current time and date
//
// All skills run locally — no internet required.

use chrono::Local;
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::sync::{Mutex, OnceLock};
#[cfg(target_os = "windows")]
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::{ffi::OsStr, os::windows::ffi::OsStrExt};

#[cfg(target_os = "windows")]
use winreg::RegKey;

#[cfg(target_os = "windows")]
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::HWND,
        UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    },
};

// ---------------------------------------------------------------------------
// App launcher
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ResolvedLaunchTarget {
    target: String,
    label: String,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone)]
struct LaunchCandidate {
    name: String,
    target: String,
    source_rank: i32,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone)]
struct LaunchCandidateCache {
    loaded_at: Instant,
    candidates: Vec<LaunchCandidate>,
}

#[cfg(target_os = "windows")]
static LAUNCH_CANDIDATE_CACHE: OnceLock<Mutex<Option<LaunchCandidateCache>>> = OnceLock::new();

#[cfg(target_os = "windows")]
const LAUNCH_CANDIDATE_CACHE_TTL: Duration = Duration::from_secs(300);

#[cfg(target_os = "windows")]
const LAUNCH_CANDIDATE_CACHE_LIMIT: usize = 512;

/// Maps common app name aliases to Windows executable names or protocol URIs.
/// Returns `None` if no alias is known (caller falls back to raw name).
fn known_exe(name_lower: &str) -> Option<&'static str> {
    Some(match name_lower {
        // System utilities
        "notepad" => "notepad.exe",
        "calculator" | "calc" => "calc.exe",
        "paint" | "ms paint" | "microsoft paint" => "mspaint.exe",
        "file explorer" | "explorer" | "windows explorer" | "files" | "file manager"
        | "my files" | "documents" | "downloads" | "this pc" | "my computer" => "explorer.exe",
        "task manager" | "windows task manager" | "taskmgr" | "process manager" => "taskmgr.exe",
        "control panel" => "control.exe",
        "cmd" | "command prompt" => "cmd.exe",
        "powershell" | "windows powershell" => "powershell.exe",
        "powershell 7" | "pwsh" => "pwsh.exe",
        "terminal" | "windows terminal" => "wt.exe",
        "regedit" | "registry" | "registry editor" => "regedit.exe",
        "device manager" => "devmgmt.msc",
        "services" | "windows services" => "services.msc",
        "event viewer" => "eventvwr.msc",
        "task scheduler"
        | "windows task scheduler"
        | "task schedular"
        | "windows task schedular"
        | "scheduled tasks" => "taskschd.msc",
        "disk management" => "diskmgmt.msc",
        "computer management" => "compmgmt.msc",
        "network connections" | "network adapters" | "adapter settings" => "ncpa.cpl",
        "printers" | "printers and scanners" => "ms-settings:printers",
        "windows security" | "microsoft defender" | "defender" => "ms-settings:windowsdefender",
        "resource monitor" | "resmon" => "resmon.exe",
        "performance monitor" | "perfmon" => "perfmon.exe",
        "system information" => "msinfo32.exe",
        "remote desktop" => "mstsc.exe",
        "snipping tool" | "snip" | "screenshot tool" => "SnippingTool.exe",
        "sticky notes" | "notes" => "Microsoft.MicrosoftStickyNotes",
        "clock" | "alarms" | "alarm" => "ms-clock:",
        "calendar" | "windows calendar" | "microsoft calendar" => "outlookcal:",
        "camera" => "microsoft.windows.camera:",
        "photos" | "microsoft photos" | "windows photos" | "photo viewer" => {
            r"shell:AppsFolder\Microsoft.Windows.Photos_8wekyb3d8bbwe!App"
        }
        "pictures" | "my pictures" | "picture folder" | "pictures folder" | "windows pictures"
        | "gallery" | "windows gallery" | "photo gallery" | "photos gallery" | "gallery folder" => {
            "shell:My Pictures"
        }

        // Windows Settings (protocol)
        "settings" | "windows settings" | "system settings" | "settings app" => "ms-settings:",
        "display settings" => "ms-settings:display",
        "sound settings" | "audio settings" => "ms-settings:sound",
        "microphone settings" | "mic settings" | "microphone privacy" | "mic privacy" => {
            "ms-settings:privacy-microphone"
        }
        "wifi settings" | "wifi" | "network settings" => "ms-settings:network",
        "bluetooth" => "ms-settings:bluetooth",
        "store" | "microsoft store" => "ms-windows-store:",

        // Browsers
        "browser" | "web browser" | "internet" | "default browser" => "https://www.google.com",
        "chrome" | "google chrome" => "chrome.exe",
        "firefox" | "mozilla firefox" => "firefox.exe",
        "edge" | "microsoft edge" => "msedge.exe",
        "brave" => "brave.exe",
        "opera" => "opera.exe",

        // Microsoft Office
        "word" | "microsoft word" | "ms word" | "word processor" => "winword.exe",
        "excel" | "microsoft excel" | "ms excel" | "spreadsheet" | "spreadsheets" => "excel.exe",
        "powerpoint" | "microsoft powerpoint" | "power point" | "slides" | "presentation" => {
            "powerpnt.exe"
        }
        "outlook" | "microsoft outlook" | "email" | "mail" => "outlook.exe",
        "teams" | "microsoft teams" => "ms-teams:",
        "onenote" | "one note" => "onenote.exe",
        "access" => "msaccess.exe",

        // Dev tools
        "vs code" | "visual studio code" | "vscode" | "code editor" => "code.exe",
        "visual studio" => "devenv.exe",
        "cursor" | "cursor ai" | "cursor editor" => "Cursor.exe",
        "git bash" => "git-bash.exe",
        "github desktop" => "GitHubDesktop.exe",
        "docker" | "docker desktop" => "Docker Desktop.exe",
        "winmerge" => "winmerge.exe",
        "blender" => "blender.exe",
        "photoshop" | "adobe photoshop" => "photoshop.exe",
        "illustrator" | "adobe illustrator" => "illustrator.exe",
        "premiere" | "premiere pro" | "adobe premiere" | "adobe premiere pro" => {
            "adobe premiere pro.exe"
        }
        "acrobat" | "adobe acrobat" | "pdf reader" => "acrobat.exe",

        // Communication / Social
        "discord" => "discord.exe",
        "slack" => "slack.exe",
        "zoom" => "zoom.exe",
        "telegram" => "telegram.exe",
        "signal" => "signal.exe",
        "skype" => "skype.exe",

        // Media / Games
        "spotify" => "spotify.exe",
        "vlc" | "vlc media player" => "vlc.exe",
        "steam" => "steam.exe",
        "obs" | "obs studio" => "obs64.exe",
        "itunes" => "itunes.exe",
        "windows media player" => "wmplayer.exe",
        "movies and tv" | "movies & tv" | "movies tv" => "mswindowsvideo:",

        // Productivity
        "notion" => "notion.exe",
        "obsidian" => "obsidian.exe",
        "1password" => "1password.exe",

        // AI Apps (by common desktop app names)
        "chatgpt" | "chat gpt" | "open ai" | "openai" => "ChatGPT.exe",
        "claude" | "claude desktop" => "Claude.exe",
        "gemini" | "google gemini" => "https://gemini.google.com",
        "perplexity" => "https://www.perplexity.ai",
        "clipchamp" | "microsoft clipchamp" | "clickchamp" | "microsoft clickchamp" => {
            "Clipchamp.exe"
        }
        "copilot" | "microsoft copilot" => "https://copilot.microsoft.com",

        _ => return None,
    })
}

fn normalize_app_name(app_name: &str) -> String {
    let mut cleaned = app_name.trim().to_lowercase();
    let leading = ["the ", "a ", "an ", "my "];
    loop {
        let Some(prefix) = leading.iter().find(|prefix| cleaned.starts_with(**prefix)) else {
            break;
        };
        cleaned = cleaned[prefix.len()..].trim_start().to_string();
    }

    let suffixes = [
        " application",
        " program",
        " software",
        " app",
        " desktop application",
        " desktop app",
        " desktop",
    ];
    loop {
        if known_exe(&cleaned).is_some() {
            break;
        }
        let Some(suffix) = suffixes.iter().find(|suffix| cleaned.ends_with(**suffix)) else {
            break;
        };
        let next = cleaned[..cleaned.len() - suffix.len()].trim_end();
        if next.is_empty() {
            break;
        }
        cleaned = next.to_string();
        if known_exe(&cleaned).is_some() {
            break;
        }
    }

    cleaned
}

fn resolve_launch_target(app_name: &str) -> String {
    let cleaned = normalize_app_name(app_name);
    if matches!(
        cleaned.as_str(),
        "pictures"
            | "my pictures"
            | "picture folder"
            | "pictures folder"
            | "windows pictures"
            | "gallery"
            | "windows gallery"
            | "photo gallery"
            | "photos gallery"
            | "gallery folder"
    ) {
        return pictures_folder_target().unwrap_or_else(|| "shell:My Pictures".to_string());
    }

    known_exe(&cleaned)
        .map(str::to_string)
        .unwrap_or_else(|| cleaned)
}

fn pictures_folder_target() -> Option<String> {
    let mut candidates = Vec::new();
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(&user_profile).join("Pictures"));
    }
    for env_name in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Ok(one_drive) = std::env::var(env_name) {
            candidates.push(PathBuf::from(one_drive).join("Pictures"));
        }
    }

    candidates
        .into_iter()
        .find(|path| path.exists())
        .map(|path| path.to_string_lossy().into_owned())
}

fn installed_lookup_target(app_name: &str, resolved_target: &str) -> String {
    if existing_path_string(resolved_target).is_some() {
        return resolved_target.to_string();
    }

    let cleaned = normalize_app_name(app_name);
    match cleaned.as_str() {
        "gallery" | "windows gallery" | "photo gallery" | "photos gallery" | "gallery folder" => {
            "pictures".to_string()
        }
        _ if looks_like_uri(resolved_target) => cleaned,
        _ => resolved_target.to_string(),
    }
}

fn looks_like_uri(target: &str) -> bool {
    let lower = target.to_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ms-")
        || lower.starts_with("microsoft.")
        || lower.starts_with("shell:")
        || lower == "outlookcal:"
        || lower == "outlookmail:"
        || lower.contains("://")
}

fn blocked_system_tool_reason(target: &str) -> Option<&'static str> {
    let lower = Path::new(target.trim())
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_else(|| target.trim())
        .to_lowercase();
    match lower.as_str() {
        "cmd.exe" | "powershell.exe" | "pwsh.exe" | "wt.exe" => {
            Some("Opening command shells through DugBee is disabled for antivirus and enterprise EDR safety.")
        }
        "regedit.exe" => {
            Some("Opening Registry Editor through DugBee is disabled for antivirus and enterprise EDR safety.")
        }
        "devmgmt.msc" | "services.msc" | "eventvwr.msc" | "taskschd.msc"
        | "compmgmt.msc" | "diskmgmt.msc" => {
            Some("Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.")
        }
        "mstsc.exe" => {
            Some("Opening Remote Desktop through DugBee is disabled for antivirus and enterprise EDR safety.")
        }
        _ => None,
    }
}

fn is_safe_direct_launch_target(target: &str) -> bool {
    let lower = target.to_lowercase();

    // Allow known-safe protocol/shell URIs and .cpl control-panel applets
    if looks_like_uri(&lower) || lower.ends_with(".cpl") {
        return true;
    }

    // Explicitly whitelisted executables (covers the fallback from known_exe()).
    // Raw .exe paths that happen to exist on disk are NOT automatically safe — require
    // them to be in this list to prevent DugBee from launching arbitrary binaries.
    if lower.ends_with(".exe") || lower.ends_with(".msc") {
        return matches!(
            lower.as_str(),
            "notepad.exe"
                | "calc.exe"
                | "mspaint.exe"
                | "explorer.exe"
                | "taskmgr.exe"
                | "control.exe"
                | "resmon.exe"
                | "perfmon.exe"
                | "msinfo32.exe"
                | "snippingtool.exe"
                | "devmgmt.msc"
                | "services.msc"
                | "eventvwr.msc"
                | "taskschd.msc"
                | "diskmgmt.msc"
                | "compmgmt.msc"
        );
    }

    // Non-exe existing paths (document files opened via ShellExecute association) are allowed
    existing_path_string(target).is_some()
}

fn normalize_match_text(input: &str) -> String {
    normalize_app_name(input)
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_exe_suffix(input: &str) -> &str {
    input
        .strip_suffix(".exe")
        .or_else(|| input.strip_suffix(".EXE"))
        .unwrap_or(input)
}

fn candidate_score(query: &str, candidate_name: &str, source_rank: i32) -> i32 {
    let query_norm = normalize_match_text(query);
    let candidate_norm = normalize_match_text(strip_exe_suffix(candidate_name));
    if query_norm.is_empty() || candidate_norm.is_empty() {
        return 0;
    }

    let query_compact = query_norm.replace(' ', "");
    let candidate_compact = candidate_norm.replace(' ', "");
    let query_words: Vec<&str> = query_norm.split_whitespace().collect();
    let candidate_words: Vec<&str> = candidate_norm.split_whitespace().collect();

    let mut score = source_rank;
    if query_norm == candidate_norm || query_compact == candidate_compact {
        score += 120;
    } else if candidate_words.iter().any(|word| *word == query_norm) {
        score += 105;
    } else if candidate_compact.contains(&query_compact) && query_compact.len() >= 3 {
        score += 82;
    } else {
        let overlap = query_words
            .iter()
            .filter(|query_word| candidate_words.iter().any(|word| word == *query_word))
            .count();
        if overlap == query_words.len() {
            score += 70 + (overlap as i32 * 8);
        } else if overlap > 0 && query_compact.len() >= 4 {
            score += 25 + (overlap as i32 * 8);
        }
    }

    // Prefer the human-facing app over unhelpful helper/uninstaller shortcuts.
    let candidate_lower = candidate_norm.to_lowercase();
    if candidate_lower.contains("uninstall")
        || candidate_lower.contains("updater")
        || candidate_lower.contains("update helper")
        || candidate_lower.contains("crash handler")
    {
        score -= 45;
    }

    score
}

fn path_display_name(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .or_else(|| path.file_name().and_then(|s| s.to_str()))
        .unwrap_or("application")
        .to_string()
}

fn clean_registry_path(raw: &str) -> String {
    let mut value = raw.trim().trim_matches('"').to_string();
    if let Some((path, _suffix)) = value.rsplit_once("\",") {
        value = path.trim_matches('"').to_string();
    } else if let Some((path, suffix)) = value.rsplit_once(',') {
        if suffix
            .trim()
            .chars()
            .all(|c| c.is_ascii_digit() || c == '-')
        {
            value = path.trim_matches('"').to_string();
        }
    }
    value
}

fn existing_path_string(raw: &str) -> Option<String> {
    let cleaned = clean_registry_path(raw);
    if cleaned.is_empty() {
        return None;
    }
    let path = Path::new(&cleaned);
    if path.exists() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    }
}

fn maybe_resolved_path(target: &str) -> Option<ResolvedLaunchTarget> {
    existing_path_string(target).map(|path| ResolvedLaunchTarget {
        label: path_display_name(Path::new(&path)),
        target: path,
    })
}

#[cfg(target_os = "windows")]
fn app_paths_candidates() -> Vec<LaunchCandidate> {
    let registry_paths = [
        (
            winreg::enums::HKEY_CURRENT_USER,
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths",
        ),
        (
            winreg::enums::HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths",
        ),
        (
            winreg::enums::HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths",
        ),
    ];
    let mut candidates = Vec::new();

    for (hive, path) in registry_paths {
        let root = RegKey::predef(hive);
        let Ok(app_paths_key) = root.open_subkey(path) else {
            continue;
        };
        for subkey_name in app_paths_key.enum_keys().flatten() {
            let Ok(subkey) = app_paths_key.open_subkey(&subkey_name) else {
                continue;
            };
            let default_value: Option<String> = subkey.get_value("").ok();
            let path_value: Option<String> = subkey.get_value("Path").ok();
            let target = default_value
                .as_deref()
                .and_then(existing_path_string)
                .or_else(|| {
                    path_value.as_ref().and_then(|dir| {
                        let candidate = Path::new(dir).join(&subkey_name);
                        if candidate.exists() {
                            Some(candidate.to_string_lossy().into_owned())
                        } else {
                            None
                        }
                    })
                });

            if let Some(target) = target {
                let path = Path::new(&target);
                let path_name = path_display_name(path);
                let path_target = path.to_string_lossy().into_owned();
                candidates.push(LaunchCandidate {
                    name: path_name,
                    target,
                    source_rank: 35,
                });
                candidates.push(LaunchCandidate {
                    name: strip_exe_suffix(&subkey_name).to_string(),
                    target: path_target,
                    source_rank: 35,
                });
            }
        }
    }

    candidates
}

#[cfg(target_os = "windows")]
fn uninstall_registry_candidates() -> Vec<LaunchCandidate> {
    let uninstall_paths = [
        (
            winreg::enums::HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            winreg::enums::HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            winreg::enums::HKEY_CURRENT_USER,
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
    ];
    let mut candidates = Vec::new();

    for (hive, path) in uninstall_paths {
        let root = RegKey::predef(hive);
        let Ok(uninstall_key) = root.open_subkey(path) else {
            continue;
        };

        for subkey_name in uninstall_key.enum_keys().flatten() {
            let Ok(subkey) = uninstall_key.open_subkey(&subkey_name) else {
                continue;
            };
            let name: String = match subkey.get_value("DisplayName") {
                Ok(v) => v,
                Err(_) => continue,
            };
            let is_system: u32 = subkey.get_value("SystemComponent").unwrap_or(0);
            if is_system != 0
                || name.starts_with("Security Update")
                || name.starts_with("Update for")
                || name.starts_with("Hotfix")
            {
                continue;
            }

            let icon: Option<String> = subkey.get_value("DisplayIcon").ok();
            let install_location: Option<String> = subkey.get_value("InstallLocation").ok();
            let target = icon.as_deref().and_then(existing_path_string).or_else(|| {
                install_location.as_ref().and_then(|location| {
                    let loc = Path::new(location.trim_end_matches(['\\', '/']));
                    if !loc.exists() {
                        return None;
                    }
                    find_probable_exe_in_dir(loc, &name, None, 2)
                })
            });

            if let Some(target) = target {
                candidates.push(LaunchCandidate {
                    name,
                    target,
                    source_rank: 16,
                });
            }
        }
    }

    candidates
}

#[cfg(target_os = "windows")]
fn start_menu_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(program_data) = std::env::var("PROGRAMDATA") {
        roots.push(PathBuf::from(program_data).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        roots.push(PathBuf::from(app_data).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        roots.push(PathBuf::from(&user_profile).join("Desktop"));
    }
    if let Ok(public_profile) = std::env::var("PUBLIC") {
        roots.push(PathBuf::from(public_profile).join("Desktop"));
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(local_app_data).join(r"Microsoft\WindowsApps"));
    }
    roots
}

#[cfg(target_os = "windows")]
fn is_launchable_file(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|ext| {
            let ext = ext.to_ascii_lowercase();
            matches!(ext.as_str(), "lnk" | "appref-ms" | "exe" | "bat" | "cmd")
        })
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn collect_launchable_files(root: &Path, depth: usize, out: &mut Vec<LaunchCandidate>) {
    if depth == 0 || !root.exists() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_launchable_files(&path, depth - 1, out);
            continue;
        }
        if !is_launchable_file(&path) {
            continue;
        }
        out.push(LaunchCandidate {
            name: path_display_name(&path),
            target: path.to_string_lossy().into_owned(),
            source_rank: 28,
        });
    }
}

#[cfg(target_os = "windows")]
fn start_menu_candidates() -> Vec<LaunchCandidate> {
    let mut candidates = Vec::new();
    for root in start_menu_roots() {
        collect_launchable_files(&root, 5, &mut candidates);
    }
    candidates
}

#[cfg(target_os = "windows")]
fn cached_registry_launch_candidates() -> Vec<LaunchCandidate> {
    let cache = LAUNCH_CANDIDATE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.loaded_at.elapsed() < LAUNCH_CANDIDATE_CACHE_TTL {
                return cached.candidates.clone();
            }
        }

        let mut candidates = Vec::new();
        candidates.extend(app_paths_candidates());
        candidates.extend(start_menu_candidates());
        candidates.extend(uninstall_registry_candidates());
        candidates.truncate(LAUNCH_CANDIDATE_CACHE_LIMIT);
        *guard = Some(LaunchCandidateCache {
            loaded_at: Instant::now(),
            candidates: candidates.clone(),
        });
        return candidates;
    }

    Vec::new()
}

#[cfg(target_os = "windows")]
fn find_probable_exe_in_dir(
    dir: &Path,
    app_name: &str,
    preferred_exe: Option<&str>,
    depth: usize,
) -> Option<String> {
    if depth == 0 || !dir.exists() {
        return None;
    }

    let mut best: Option<(i32, PathBuf)> = None;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return None;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(nested) =
                find_probable_exe_in_dir(&path, app_name, preferred_exe, depth - 1)
            {
                let nested_path = PathBuf::from(nested);
                let name = path_display_name(&nested_path);
                let score = candidate_score(app_name, &name, 0);
                if best
                    .as_ref()
                    .map(|(best_score, _)| score > *best_score)
                    .unwrap_or(true)
                {
                    best = Some((score, nested_path));
                }
            }
            continue;
        }
        let is_exe = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("exe"))
            .unwrap_or(false);
        if !is_exe {
            continue;
        }
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let score = if preferred_exe
            .map(|exe| file_name.eq_ignore_ascii_case(exe))
            .unwrap_or(false)
        {
            125
        } else {
            candidate_score(app_name, file_name, 0)
        };
        if score >= 45
            && best
                .as_ref()
                .map(|(best_score, _)| score > *best_score)
                .unwrap_or(true)
        {
            best = Some((score, path));
        }
    }

    best.map(|(_, path)| path.to_string_lossy().into_owned())
}

#[cfg(target_os = "windows")]
fn installed_app_candidates(spoken_name: &str, requested_target: &str) -> Vec<LaunchCandidate> {
    let mut candidates = cached_registry_launch_candidates();

    let preferred_exe = requested_target
        .rsplit(['\\', '/'])
        .next()
        .filter(|part| part.to_ascii_lowercase().ends_with(".exe"));
    for base in [
        std::env::var("ProgramFiles").ok(),
        std::env::var("ProgramFiles(x86)").ok(),
        std::env::var("LOCALAPPDATA").ok(),
    ]
    .into_iter()
    .flatten()
    {
        let base_path = Path::new(&base);
        if let Some(path) = find_probable_exe_in_dir(base_path, spoken_name, preferred_exe, 3) {
            candidates.push(LaunchCandidate {
                name: path_display_name(Path::new(&path)),
                target: path,
                source_rank: 10,
            });
        }
    }

    candidates
}

#[cfg(target_os = "windows")]
fn resolve_installed_launch_target(
    spoken_name: &str,
    requested_target: &str,
) -> Option<ResolvedLaunchTarget> {
    if looks_like_uri(requested_target) {
        return None;
    }
    if let Some(existing) = maybe_resolved_path(requested_target) {
        return Some(existing);
    }

    let query = normalize_match_text(spoken_name);
    let target_query = normalize_match_text(requested_target);
    if query.len() < 2 && target_query.len() < 2 {
        return None;
    }

    let mut best: Option<(i32, LaunchCandidate)> = None;
    for candidate in installed_app_candidates(spoken_name, requested_target) {
        let by_spoken = candidate_score(&query, &candidate.name, candidate.source_rank);
        let by_target = candidate_score(&target_query, &candidate.name, candidate.source_rank + 8);
        let by_path = Path::new(&candidate.target)
            .file_name()
            .and_then(|s| s.to_str())
            .map(|name| candidate_score(&target_query, name, candidate.source_rank + 12))
            .unwrap_or(0);
        let score = by_spoken.max(by_target).max(by_path);
        if score >= 72
            && best
                .as_ref()
                .map(|(best_score, _)| score > *best_score)
                .unwrap_or(true)
        {
            best = Some((score, candidate));
        }
    }

    best.map(|(_, candidate)| ResolvedLaunchTarget {
        target: candidate.target,
        label: candidate.name,
    })
}

#[cfg(not(target_os = "windows"))]
fn resolve_installed_launch_target(
    _spoken_name: &str,
    requested_target: &str,
) -> Option<ResolvedLaunchTarget> {
    maybe_resolved_path(requested_target)
}

/// Launch an application by name. Returns a human-friendly status message
/// that DugBee can speak to the user.
///
/// Lookup order:
///   1. Known alias map → specific exe or protocol URI
///   2. Installed app resolver → Start Menu, App Paths, uninstall display names
///   3. Safe direct targets only → built-in tools, protocols, existing paths
///
/// `CREATE_NO_WINDOW` prevents a cmd flash on Windows.
pub fn open_application(app_name: &str) -> Result<String, String> {
    let trimmed = app_name.trim();
    let name_lower = trimmed.to_lowercase();

    // URL passthrough
    if name_lower.starts_with("http://") || name_lower.starts_with("https://") {
        return open_uri(&name_lower);
    }

    let target = resolve_launch_target(trimmed);
    let installed_target = installed_lookup_target(trimmed, &target);
    if let Some(reason) = blocked_system_tool_reason(&target)
        .or_else(|| blocked_system_tool_reason(&installed_target))
    {
        return Err(format!(
            "{reason} Open {trimmed} yourself from Windows if you really need it."
        ));
    }
    let resolved = resolve_installed_launch_target(trimmed, &installed_target).or_else(|| {
        is_safe_direct_launch_target(&target).then(|| ResolvedLaunchTarget {
            target,
            label: trimmed.to_string(),
        })
    });

    match resolved {
        Some(resolved) => launch_resolved_target(&resolved.target, &resolved.label),
        None => Err(format!(
            "I couldn't find an installed application called {trimmed}. Try the common name, like Chrome, Word, Excel, Photoshop, GitHub Desktop, or open Platform > Ext. Apps to scan installed apps."
        )),
    }
}

/// Open a URI (URL or ms-protocol) through the platform launcher.
fn open_uri(uri: &str) -> Result<String, String> {
    launch_resolved_target(uri, uri)
}

/// Launch an executable, URI, or registered document target without shell wrappers.
fn launch_resolved_target(target: &str, display_name: &str) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let operation = wide_null("open");
        let file = wide_null(target);
        let result = unsafe {
            ShellExecuteW(
                HWND::default(),
                PCWSTR(operation.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result.0 as isize) > 32 {
            Ok(format!("Opening {display_name}…"))
        } else {
            Err(format!(
                "Couldn't open {display_name} — it may not be installed, \
                 or Windows did not expose it to the app launcher."
            ))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // macOS / Linux: use `open` / `xdg-open`
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let status = std::process::Command::new(opener)
            .arg(target)
            .status()
            .map_err(|e| format!("Cannot launch '{display_name}': {e}"))?;
        if status.success() {
            Ok(format!("Opening {display_name}…"))
        } else {
            Err(format!("Couldn't open {display_name}."))
        }
    }
}

#[cfg(target_os = "windows")]
fn wide_null(value: &str) -> Vec<u16> {
    OsStr::new(value).encode_wide().chain(Some(0)).collect()
}

// ---------------------------------------------------------------------------
// Settings page shortcut
// ---------------------------------------------------------------------------

/// Open any `ms-settings:` URI or Windows settings page directly.
/// Callers pass the full URI, e.g. `"ms-settings:privacy-microphone"`.
pub fn open_settings_page(uri: &str) -> Result<(), String> {
    open_uri(uri).map(|_| ())
}

// ---------------------------------------------------------------------------
// Time / Date
// ---------------------------------------------------------------------------

/// Return the current local time as a spoken-friendly string.
/// e.g. "It's 3:45 PM."
pub fn get_current_time() -> String {
    let now = Local::now();
    format!("It's {}.", now.format("%-I:%M %p"))
}

/// Return the current local date as a spoken-friendly string.
/// e.g. "Today is Monday, May 25, 2026."
pub fn get_current_date() -> String {
    let now = Local::now();
    format!("Today is {}.", now.format("%A, %B %-d, %Y"))
}

/// Return the current year as a string.
pub fn get_current_year() -> String {
    format!("It's {}.", Local::now().format("%Y"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launcher_resolves_common_spoken_app_aliases() {
        assert_eq!(resolve_launch_target("the Word app"), "winword.exe");
        assert_eq!(resolve_launch_target("my files"), "explorer.exe");
        assert_eq!(resolve_launch_target("Cursor AI"), "Cursor.exe");
        assert_eq!(resolve_launch_target("chrome"), "chrome.exe");
        assert_eq!(resolve_launch_target("GitHub Desktop"), "GitHubDesktop.exe");
        assert_eq!(resolve_launch_target("windows task manager"), "taskmgr.exe");
        assert_eq!(
            resolve_launch_target("windows task schedular"),
            "taskschd.msc"
        );
        assert_eq!(resolve_launch_target("resource monitor"), "resmon.exe");
        let registry_target = resolve_launch_target("registry editor");
        assert_eq!(registry_target, "regedit.exe");
        assert!(blocked_system_tool_reason(&registry_target).is_some());
        assert_eq!(resolve_launch_target("microsoft edge"), "msedge.exe");
        assert_eq!(
            resolve_launch_target("microsoft clipchamp"),
            "Clipchamp.exe"
        );
        assert_eq!(
            resolve_launch_target("microsoft clickchamp"),
            "Clipchamp.exe"
        );
        assert_eq!(resolve_launch_target("windows calendar"), "outlookcal:");
        assert_eq!(resolve_launch_target("calendar"), "outlookcal:");
        assert_eq!(
            resolve_launch_target("photos"),
            r"shell:AppsFolder\Microsoft.Windows.Photos_8wekyb3d8bbwe!App"
        );
        assert_eq!(
            resolve_launch_target("microsoft photos"),
            r"shell:AppsFolder\Microsoft.Windows.Photos_8wekyb3d8bbwe!App"
        );
        let pictures_target = resolve_launch_target("pictures");
        assert!(pictures_target == "shell:My Pictures" || pictures_target.ends_with("\\Pictures"));
        let gallery_target = resolve_launch_target("gallery");
        assert!(gallery_target == "shell:My Pictures" || gallery_target.ends_with("\\Pictures"));
        assert_eq!(
            installed_lookup_target("gallery", "shell:My Pictures"),
            "pictures"
        );
        assert!(is_safe_direct_launch_target("outlookcal:"));
        assert!(is_safe_direct_launch_target(
            r"shell:AppsFolder\Microsoft.Windows.Photos_8wekyb3d8bbwe!App"
        ));
        assert!(is_safe_direct_launch_target("shell:My Pictures"));
        assert!(blocked_system_tool_reason("cmd.exe").is_some());
        assert!(blocked_system_tool_reason(r"C:\Windows\System32\regedit.exe").is_some());
        assert!(!is_safe_direct_launch_target("cmd.exe"));
        assert_eq!(resolve_launch_target("settings"), "ms-settings:");
        assert_eq!(
            resolve_launch_target("default browser"),
            "https://www.google.com"
        );
    }

    #[test]
    fn launcher_strips_common_fill_words_before_alias_lookup() {
        assert_eq!(
            normalize_app_name("the Microsoft Word application"),
            "microsoft word"
        );
        assert_eq!(normalize_app_name("a calculator app"), "calculator");
        assert_eq!(normalize_app_name("my Chrome desktop app"), "chrome");
        assert_eq!(normalize_app_name("GitHub Desktop app"), "github desktop");
    }

    #[test]
    fn launcher_leaves_unknown_names_for_windows_resolution() {
        assert_eq!(
            resolve_launch_target("Some Custom Tool"),
            "some custom tool"
        );
        assert!(!is_safe_direct_launch_target("some custom tool"));
        assert!(is_safe_direct_launch_target("notepad.exe"));
    }

    #[test]
    fn launcher_scores_general_names_against_human_app_names() {
        assert!(candidate_score("chrome", "Google Chrome", 0) >= 100);
        assert!(candidate_score("photoshop", "Adobe Photoshop 2026", 0) >= 80);
        assert!(candidate_score("github desktop", "GitHub Desktop", 0) >= 100);
        assert!(
            candidate_score("chrome", "Chrome Updater", 0)
                < candidate_score("chrome", "Google Chrome", 0)
        );
    }

    #[test]
    fn launcher_cleans_registry_icon_paths() {
        assert_eq!(
            clean_registry_path(r#""C:\Program Files\Google\Chrome\Application\chrome.exe",0"#),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        );
        assert_eq!(
            clean_registry_path(r"C:\Program Files\App\app.exe,-1"),
            r"C:\Program Files\App\app.exe"
        );
    }
}
