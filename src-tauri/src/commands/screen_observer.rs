// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// screen_observer.rs — D9: Screen Awareness — Observe-Only Mode
// ==============================================================
// "The whole point of reading the screen is to remove the barrier between what I seen
//  and what I tell the agent I seen."
//
// What DugBee does in Observe-Only Mode:
//   1. Reads the currently active foreground window title + process name
//   2. Matches against a contextual playbook library
//   3. Returns DugBee guidance appropriate for the current application
//   4. NEVER acts on screen content without explicit user request
//   5. NEVER suggests hard-blocked actions (AD delete, VM power ops, domain changes)
//
// Four observe modes (user escalates manually):
//   observe_only — DugBee can answer "what am I looking at?" — always available
//   suggest      — DugBee offers proactive tips when it recognizes known workflows
//   assisted     — step-by-step guidance when user explicitly asks
//   guided       — proposes specific commands/steps WITH approval gate
//
// Hard-blocked operations (suggest / guided modes — NEVER suggested):
//   - Disable / delete AD accounts or OUs
//   - VM power operations (shutdown, reboot, snapshot delete)
//   - Domain DNS record deletion or modification
//   - GPO creation, linking, or scope changes
//   - Any domain-level infrastructure change
//
// Commands exposed to the frontend:
//   screen_get_context      — read active window, return ScreenContext (playbook guidance)
//   screen_set_mode         — set observe mode (observe_only | suggest | assisted | guided)
//   screen_get_mode         — read current observe mode
//   screen_ask_about        — send the screen context to the brain for contextual Q&A

use serde::{Deserialize, Serialize};
use std::sync::{OnceLock, RwLock};
use tauri::{command, State};
use crate::AppState;

// ---------------------------------------------------------------------------
// Observe mode state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ObserveMode {
    ObserveOnly,
    Suggest,
    Assisted,
    Guided,
}

impl ObserveMode {
    fn from_str(s: &str) -> Self {
        match s {
            "suggest"  => ObserveMode::Suggest,
            "assisted" => ObserveMode::Assisted,
            "guided"   => ObserveMode::Guided,
            _          => ObserveMode::ObserveOnly,
        }
    }

    fn as_str(&self) -> &str {
        match self {
            ObserveMode::ObserveOnly => "observe_only",
            ObserveMode::Suggest     => "suggest",
            ObserveMode::Assisted    => "assisted",
            ObserveMode::Guided      => "guided",
        }
    }
}

static OBSERVE_MODE: OnceLock<RwLock<ObserveMode>> = OnceLock::new();

fn observe_mode_state() -> &'static RwLock<ObserveMode> {
    OBSERVE_MODE.get_or_init(|| RwLock::new(ObserveMode::ObserveOnly))
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveWindow {
    pub process_name: String,
    pub window_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenContext {
    pub active_window: ActiveWindow,
    /// The name DugBee uses for this app (human-readable)
    pub app_name: String,
    /// Which playbook matched (None = unknown app)
    pub playbook_id: Option<String>,
    /// DugBee's context-aware tip for this application
    pub dugbee_tip: String,
    /// Topics DugBee can help with in this app
    pub can_help_with: Vec<String>,
    /// Hard-blocked operations — DugBee will never suggest these
    pub hard_blocked: Vec<String>,
    /// Current observe mode
    pub observe_mode: String,
}

// ---------------------------------------------------------------------------
// Active window detection
// ---------------------------------------------------------------------------

/// Get the foreground window title and process name on Windows.
#[cfg(target_os = "windows")]
pub fn get_active_window() -> ActiveWindow {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::Foundation::CloseHandle;
    use windows::core::PWSTR;

    unsafe {
        let hwnd = GetForegroundWindow();

        // Get window title
        let mut title_buf = [0u16; 512];
        let title_len = GetWindowTextW(hwnd, &mut title_buf) as usize;
        let window_title = String::from_utf16_lossy(&title_buf[..title_len]);

        // Get process name via GetWindowThreadProcessId + OpenProcess + QueryFullProcessImageName
        let mut pid: u32 = 0;
        windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, Some(&mut pid));

        let process_name = if pid > 0 {
            if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                let mut name_buf = [0u16; 512];
                let mut size: u32 = 512;
                let pwstr = PWSTR(name_buf.as_mut_ptr());
                let ok = windows::Win32::System::Threading::QueryFullProcessImageNameW(
                    handle, windows::Win32::System::Threading::PROCESS_NAME_WIN32, pwstr, &mut size
                );
                let _ = CloseHandle(handle);
                if ok.is_ok() {
                    let name_slice = &name_buf[..size as usize];
                    let full = String::from_utf16_lossy(name_slice);
                    // Get just the filename
                    std::path::Path::new(&full)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(&full)
                        .to_lowercase()
                } else {
                    String::new()
                }
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        ActiveWindow { process_name, window_title }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_active_window() -> ActiveWindow {
    // On non-Windows, use a best-effort approach
    let output = std::process::Command::new("xdotool")
        .args(["getactivewindow", "getwindowname"])
        .output();
    let window_title = match output {
        Ok(o) => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        Err(_) => String::new(),
    };
    ActiveWindow {
        process_name: String::new(),
        window_title,
    }
}

// ---------------------------------------------------------------------------
// Contextual playbook library
// ---------------------------------------------------------------------------

struct Playbook {
    /// Internal playbook identifier
    id: &'static str,
    /// Human-readable app name
    app_name: &'static str,
    /// Window title keywords to match (ANY of these = match)
    title_keywords: &'static [&'static str],
    /// Process name keywords to match
    process_keywords: &'static [&'static str],
    /// DugBee's brief contextual tip
    tip: &'static str,
    /// What DugBee can help with in this app
    can_help_with: &'static [&'static str],
    /// Hard-blocked operations for this app context
    hard_blocked: &'static [&'static str],
}

static PLAYBOOKS: &[Playbook] = &[
    Playbook {
        id: "active_directory",
        app_name: "Active Directory Users & Computers",
        title_keywords: &[
            "active directory users and computers",
            "active directory users",
            "AD users",
        ],
        process_keywords: &["dsa.msc", "mmc"],
        tip: "I can guide you through account management, OU structure, group membership, \
              and password resets. I will NOT suggest disabling or deleting accounts — \
              those require your manual action.",
        can_help_with: &[
            "Create user account workflow",
            "Reset a user's password",
            "Add user to a group",
            "Search for a user or computer",
            "Unlock an account",
            "Understand OU hierarchy",
            "Delegation of control",
        ],
        hard_blocked: &[
            "Disable AD account",
            "Delete AD user, group, or OU",
            "Move OU (risky, can break GPO inheritance)",
            "Modify schema",
        ],
    },
    Playbook {
        id: "vsphere",
        app_name: "vSphere Client",
        title_keywords: &[
            "vsphere client",
            "vmware vsphere",
            "vcenter",
        ],
        process_keywords: &["vmwarevsphereclient", "vsphere-client"],
        tip: "I can help you navigate VM management, check host health, browse datastores, \
              and review resource pools. I will NOT suggest VM power operations \
              or snapshot deletions — those are irreversible without your explicit action.",
        can_help_with: &[
            "Check VM resource usage",
            "Browse datastore contents",
            "Review host health alerts",
            "Understand DRS and HA settings",
            "Navigate resource pools",
            "Check VM guest OS info",
            "View event log and tasks",
        ],
        hard_blocked: &[
            "Shutdown or restart a VM",
            "Delete a VM snapshot",
            "Remove a VM from inventory or disk",
            "Modify host networking (vSwitch, portgroup)",
            "Change vCenter permissions",
        ],
    },
    Playbook {
        id: "powershell",
        app_name: "Windows PowerShell",
        title_keywords: &[
            "windows powershell",
            "powershell",
            "pwsh",
        ],
        process_keywords: &["powershell.exe", "pwsh.exe"],
        tip: "I can help with PowerShell syntax, cmdlet discovery, pipeline patterns, \
              error handling, and module usage. Tell me what you're trying to accomplish.",
        can_help_with: &[
            "Find the right cmdlet for a task",
            "Understand error messages",
            "Build pipeline expressions",
            "Format output (Format-Table, Out-GridView)",
            "Manage modules (Import-Module, Get-Module)",
            "Script debugging and troubleshooting",
            "PowerShell remoting patterns",
        ],
        hard_blocked: &[
            "Commands that modify domain-level objects without review",
            "Bulk account disablement or deletion",
            "GPO modification scripts",
        ],
    },
    Playbook {
        id: "dns_manager",
        app_name: "DNS Manager",
        title_keywords: &[
            "dns manager",
            "dnsmgmt",
        ],
        process_keywords: &["dnsmgmt.msc", "mmc"],
        tip: "I can help you navigate DNS zones, check record types, configure forwarders, \
              and troubleshoot resolution failures. I will NOT suggest deleting DNS records.",
        can_help_with: &[
            "Add an A or CNAME record",
            "Check zone transfer settings",
            "Configure forwarders",
            "Understand PTR records and reverse lookup",
            "Debug DNS resolution failures",
            "Check SOA and NS records",
        ],
        hard_blocked: &[
            "Delete DNS zone records",
            "Remove a DNS zone",
            "Disable DNS server service",
        ],
    },
    Playbook {
        id: "gpo",
        app_name: "Group Policy Management",
        title_keywords: &[
            "group policy management",
            "gpmc",
            "group policy",
        ],
        process_keywords: &["gpmc.msc", "mmc"],
        tip: "I can explain GPO structure, scope, WMI filter syntax, and inheritance. \
              I will NOT suggest creating, linking, or modifying GPOs — those changes \
              affect all users in scope and must be your deliberate action.",
        can_help_with: &[
            "Understand GPO inheritance",
            "Explain WMI filter syntax",
            "Check resultant set of policy (RSoP)",
            "Understand GPO scope and filtering",
            "Diagnose GPO application failures",
            "Explain security filtering",
        ],
        hard_blocked: &[
            "Create a new GPO",
            "Link a GPO to an OU or domain",
            "Modify GPO settings",
            "Delete a GPO",
            "Change GPO scope or WMI filters",
        ],
    },
    Playbook {
        id: "word",
        app_name: "Microsoft Word",
        title_keywords: &["microsoft word", "word - "],
        process_keywords: &["winword.exe"],
        tip: "I can help with document drafting, formatting, table of contents, \
              mail merge, and Word macros. I can also draft content for you to paste in.",
        can_help_with: &[
            "Draft document content",
            "Format tables",
            "Set up table of contents",
            "Mail merge setup",
            "Track changes workflow",
            "Header/footer setup",
            "Insert cross-references",
        ],
        hard_blocked: &[],
    },
    Playbook {
        id: "excel",
        app_name: "Microsoft Excel",
        title_keywords: &["microsoft excel", "excel - "],
        process_keywords: &["excel.exe"],
        tip: "I can help with formulas, pivot tables, data validation, VBA macros, \
              and data analysis patterns.",
        can_help_with: &[
            "Complex formula help (INDEX/MATCH, VLOOKUP, XLOOKUP)",
            "Pivot table setup",
            "VBA macro writing",
            "Data validation rules",
            "Conditional formatting",
            "Power Query patterns",
        ],
        hard_blocked: &[],
    },
];

/// Find the best playbook match for the active window.
fn find_playbook(window: &ActiveWindow) -> Option<&'static Playbook> {
    let title_lower  = window.window_title.to_lowercase();
    let process_lower = window.process_name.to_lowercase();

    // Score each playbook
    let mut best: Option<(&'static Playbook, usize)> = None;
    for pb in PLAYBOOKS {
        let mut score = 0usize;
        for kw in pb.title_keywords {
            if title_lower.contains(&kw.to_lowercase()) {
                score += kw.split_whitespace().count() * 2; // weight title matches higher
            }
        }
        for kw in pb.process_keywords {
            if process_lower.contains(&kw.to_lowercase()) {
                score += 1;
            }
        }
        if score > 0 {
            if best.as_ref().map_or(true, |(_, s)| score > *s) {
                best = Some((pb, score));
            }
        }
    }
    best.map(|(pb, _)| pb)
}

// ---------------------------------------------------------------------------
// Public pool-free helper (for bee.rs voice intents)
// ---------------------------------------------------------------------------

/// Get the current screen context without AppState (used by bee.rs dispatch_skill).
pub fn get_screen_context_quick() -> ScreenContext {
    let window = get_active_window();
    let mode   = observe_mode_state().read().unwrap().as_str().to_string();

    match find_playbook(&window) {
        Some(pb) => ScreenContext {
            active_window: window,
            app_name:      pb.app_name.to_string(),
            playbook_id:   Some(pb.id.to_string()),
            dugbee_tip:    pb.tip.to_string(),
            can_help_with: pb.can_help_with.iter().map(|s| s.to_string()).collect(),
            hard_blocked:  pb.hard_blocked.iter().map(|s| s.to_string()).collect(),
            observe_mode:  mode,
        },
        None => ScreenContext {
            app_name: if window.window_title.is_empty() {
                "Unknown application".to_string()
            } else {
                window.window_title.clone()
            },
            playbook_id:   None,
            dugbee_tip:    "I'm watching this window but I don't have a specific playbook for it yet. \
                            Tell me what you're working on and I'll do my best to help."
                .to_string(),
            can_help_with: vec!["Ask me anything about what you're working on".to_string()],
            hard_blocked:  vec![],
            active_window: window,
            observe_mode:  mode,
        },
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Read the active window and return the matching screen context + playbook guidance.
#[command]
pub fn screen_get_context() -> ScreenContext {
    get_screen_context_quick()
}

/// Set the observe mode.
#[command]
pub fn screen_set_mode(mode: String) -> Result<String, String> {
    let new_mode = ObserveMode::from_str(&mode);
    *observe_mode_state().write().unwrap() = new_mode.clone();
    Ok(new_mode.as_str().to_string())
}

/// Get the current observe mode.
#[command]
pub fn screen_get_mode() -> String {
    observe_mode_state().read().unwrap().as_str().to_string()
}

/// Ask DugBee a question about what's currently on screen.
/// The screen context is automatically prepended to the prompt.
#[command]
pub async fn screen_ask_about(
    question: String,
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let ctx = get_screen_context_quick();

    let full_prompt = format!(
        "The user is currently working in: {}\n\
         Window title: {}\n\
         \n\
         DugBee's contextual knowledge for this app: {}\n\
         \n\
         Hard-blocked operations (NEVER suggest): {}\n\
         \n\
         User's question: {question}",
        ctx.app_name,
        ctx.active_window.window_title,
        ctx.dugbee_tip,
        ctx.hard_blocked.join(", "),
    );

    let brain = crate::commands::dugbee_brain::select_brain_for_input(&full_prompt);
    crate::commands::dugbee_brain::query_brain(&full_prompt, &brain).await
}
