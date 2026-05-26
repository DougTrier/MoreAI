// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_os.rs — DugBee OS Action Skills
// =======================================
// Handles OS-level DugBee skills:
//   • Launch applications by name (Windows ShellExecute via cmd /c start)
//   • Return current time and date
//
// All skills run locally — no internet required.

use chrono::Local;

// ---------------------------------------------------------------------------
// App launcher
// ---------------------------------------------------------------------------

/// Maps common app name aliases to Windows executable names or protocol URIs.
/// Returns `None` if no alias is known (caller falls back to raw name).
fn known_exe(name_lower: &str) -> Option<&'static str> {
    Some(match name_lower {
        // System utilities
        "notepad"                                       => "notepad.exe",
        "calculator" | "calc"                           => "calc.exe",
        "paint"                                         => "mspaint.exe",
        "file explorer" | "explorer" | "files"          => "explorer.exe",
        "task manager" | "taskmgr"                      => "taskmgr.exe",
        "control panel"                                 => "control.exe",
        "cmd" | "command prompt"                        => "cmd.exe",
        "powershell"                                    => "powershell.exe",
        "terminal" | "windows terminal"                 => "wt.exe",
        "regedit" | "registry"                          => "regedit.exe",
        "snipping tool" | "snip"                        => "SnippingTool.exe",
        "sticky notes"                                  => "Microsoft.MicrosoftStickyNotes",
        "clock" | "alarms" | "alarm"                    => "ms-clock:",
        "camera"                                        => "microsoft.windows.camera:",
        "photos"                                        => "ms-photos:",

        // Windows Settings (protocol)
        "settings" | "windows settings"                 => "ms-settings:",
        "display settings"                              => "ms-settings:display",
        "sound settings" | "audio settings"             => "ms-settings:sound",
        "microphone settings" | "mic settings"
        | "microphone privacy" | "mic privacy"          => "ms-settings:privacy-microphone",
        "wifi settings" | "wifi" | "network settings"   => "ms-settings:network",
        "bluetooth"                                     => "ms-settings:bluetooth",
        "store" | "microsoft store"                     => "ms-windows-store:",

        // Browsers
        "chrome" | "google chrome"                      => "chrome.exe",
        "firefox" | "mozilla firefox"                   => "firefox.exe",
        "edge" | "microsoft edge"                       => "msedge.exe",
        "brave"                                         => "brave.exe",
        "opera"                                         => "opera.exe",

        // Microsoft Office
        "word" | "microsoft word"                       => "winword.exe",
        "excel" | "microsoft excel"                     => "excel.exe",
        "powerpoint" | "microsoft powerpoint"           => "powerpnt.exe",
        "outlook" | "microsoft outlook"                 => "outlook.exe",
        "teams" | "microsoft teams"                     => "ms-teams:",
        "onenote" | "one note"                          => "onenote.exe",
        "access"                                        => "msaccess.exe",

        // Dev tools
        "vs code" | "visual studio code" | "vscode"     => "code.exe",
        "visual studio"                                 => "devenv.exe",
        "git bash"                                      => "git-bash.exe",
        "winmerge"                                      => "winmerge.exe",

        // Communication / Social
        "discord"                                       => "discord.exe",
        "slack"                                         => "slack.exe",
        "zoom"                                          => "zoom.exe",
        "telegram"                                      => "telegram.exe",
        "signal"                                        => "signal.exe",
        "skype"                                         => "skype.exe",

        // Media / Games
        "spotify"                                       => "spotify.exe",
        "vlc" | "vlc media player"                     => "vlc.exe",
        "steam"                                         => "steam.exe",
        "obs" | "obs studio"                            => "obs64.exe",
        "itunes"                                        => "itunes.exe",
        "windows media player"                          => "wmplayer.exe",

        // Productivity
        "notion"                                        => "notion.exe",
        "obsidian"                                      => "obsidian.exe",
        "1password"                                     => "1password.exe",

        // AI Apps (by common desktop app names)
        "chatgpt" | "open ai" | "openai"                => "ChatGPT.exe",

        _ => return None,
    })
}

/// Launch an application by name. Returns a human-friendly status message
/// that DugBee can speak to the user.
///
/// Lookup order:
///   1. Known alias map → specific exe or protocol URI
///   2. Name ends in .exe → try directly via `start`
///   3. Raw name via `cmd /c start` — Windows searches PATH + registered commands
///   4. If name looks like a URL → open in default browser
///
/// `CREATE_NO_WINDOW` prevents a cmd flash on Windows.
pub fn open_application(app_name: &str) -> Result<String, String> {
    let name_lower = app_name.trim().to_lowercase();

    // URL passthrough
    if name_lower.starts_with("http://") || name_lower.starts_with("https://") {
        return open_uri(&name_lower);
    }

    let target = known_exe(&name_lower)
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            // Trim "app" / "application" suffix that users often say
            let cleaned = name_lower
                .trim_end_matches(" application")
                .trim_end_matches(" app")
                .trim_end_matches(" desktop")
                .trim();
            if cleaned.ends_with(".exe") {
                cleaned.to_string()
            } else {
                format!("{cleaned}.exe")
            }
        });

    launch_via_start(&target, app_name)
}

/// Open a URI (URL or ms-protocol) via Windows `start`.
fn open_uri(uri: &str) -> Result<String, String> {
    launch_via_start(uri, uri)
}

/// Run `cmd /c start "" "{target}"` without a visible console window.
fn launch_via_start(target: &str, display_name: &str) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let status = std::process::Command::new("cmd")
            .args(["/c", "start", "", target])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Cannot launch '{display_name}': {e}"))?;
        if status.success() {
            Ok(format!("Opening {display_name}…"))
        } else {
            Err(format!(
                "Couldn't open {display_name} — it may not be installed, \
                 or I need the exact app name."
            ))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // macOS / Linux: use `open` / `xdg-open`
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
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
