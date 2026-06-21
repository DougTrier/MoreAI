// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_skills.rs — Agent Skill Permissions & Approval System
//! ============================================================
//! Every agent action maps to a named skill. Skills have a boundary type:
//!   internal   = operates inside the project working directory
//!   external   = touches remote systems, web, APIs, or paths outside project
//!   destructive = irreversible even if local (delete, publish, migrate)
//!
//! Security invariant (enforced here, not in UI):
//!   Any file/path operation whose resolved path lies outside the project
//!   working directory is hard-capped to "ask" — no setting can override it.
//!
//! Approval modes: auto_approve | ask | blocked
//! Resolution order: agent override → global default → boundary fallback
//!
//! Uses runtime sqlx::query() (not compile-time query!) because these tables
//! are created by migrations that run at app startup.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    AutoApprove,
    Ask,
    Blocked,
}

impl ApprovalMode {
    fn from_str(s: &str) -> Self {
        match s {
            "auto_approve" => Self::AutoApprove,
            "blocked" => Self::Blocked,
            _ => Self::Ask,
        }
    }
    fn as_str(&self) -> &'static str {
        match self {
            Self::AutoApprove => "auto_approve",
            Self::Ask => "ask",
            Self::Blocked => "blocked",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum BoundaryType {
    Internal,
    External,
    Destructive,
}

impl BoundaryType {
    fn from_str(s: &str) -> Self {
        match s {
            "external" => Self::External,
            "destructive" => Self::Destructive,
            _ => Self::Internal,
        }
    }
    fn default_mode(&self) -> ApprovalMode {
        match self {
            Self::Internal => ApprovalMode::AutoApprove,
            Self::External | Self::Destructive => ApprovalMode::Ask,
        }
    }
    fn is_hard_ask(&self) -> bool {
        matches!(self, Self::External | Self::Destructive)
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SkillDefinition {
    pub id: String,
    pub category: String,
    pub label: String,
    pub description: String,
    pub boundary_type: String,
    pub icon: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SkillWithPermission {
    pub skill: SkillDefinition,
    pub approval_mode: String,
    pub is_global_default: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PermissionCheckResult {
    pub skill_id: String,
    pub effective_mode: String,
    pub reason: String,
    pub boundary_enforced: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ApprovalLogEntry {
    pub id: String,
    pub agent_id: String,
    pub skill_id: String,
    pub context_json: String,
    pub decision: String,
    pub auto_approve_saved: bool,
    pub created_at: String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Skill catalog — source of truth, seeded into DB at startup
// ─────────────────────────────────────────────────────────────────────────────

struct SkillSeed {
    id: &'static str,
    category: &'static str,
    label: &'static str,
    description: &'static str,
    boundary_type: &'static str,
    icon: &'static str,
}

const SKILL_CATALOG: &[SkillSeed] = &[
    // ── File System (Internal) ───────────────────────────────────────────────
    SkillSeed {
        id: "read_file",
        category: "file_system",
        label: "Read File",
        description: "Read the content of any file inside the project directory.",
        boundary_type: "internal",
        icon: "📄",
    },
    SkillSeed {
        id: "write_file",
        category: "file_system",
        label: "Write File",
        description: "Write or edit a file inside the project directory.",
        boundary_type: "internal",
        icon: "✏️",
    },
    SkillSeed {
        id: "create_file",
        category: "file_system",
        label: "Create File",
        description: "Create a new file or directory inside the project.",
        boundary_type: "internal",
        icon: "📝",
    },
    SkillSeed {
        id: "delete_file",
        category: "file_system",
        label: "Delete File",
        description: "Permanently delete a file or directory inside the project.",
        boundary_type: "destructive",
        icon: "🗑️",
    },
    SkillSeed {
        id: "rename_file",
        category: "file_system",
        label: "Rename / Move File",
        description: "Rename or move a file within the project directory.",
        boundary_type: "internal",
        icon: "✂️",
    },
    SkillSeed {
        id: "list_directory",
        category: "file_system",
        label: "List Directory",
        description: "List files and folders in a project directory.",
        boundary_type: "internal",
        icon: "📁",
    },
    SkillSeed {
        id: "search_files",
        category: "file_system",
        label: "Search Files (Glob)",
        description: "Find files by name pattern within the project.",
        boundary_type: "internal",
        icon: "🔍",
    },
    SkillSeed {
        id: "grep_content",
        category: "file_system",
        label: "Search Content (Grep)",
        description: "Search file contents with regex within the project.",
        boundary_type: "internal",
        icon: "🔎",
    },
    SkillSeed {
        id: "read_file_external",
        category: "file_system",
        label: "Read External File",
        description: "Read a file outside the project working directory.",
        boundary_type: "external",
        icon: "📂",
    },
    SkillSeed {
        id: "write_file_external",
        category: "file_system",
        label: "Write External File",
        description: "Write a file outside the project working directory.",
        boundary_type: "external",
        icon: "💾",
    },
    SkillSeed {
        id: "delete_file_external",
        category: "file_system",
        label: "Delete External File",
        description: "Delete a file outside the project working directory.",
        boundary_type: "external",
        icon: "⚠️",
    },
    // ── Terminal / Build (Internal) ──────────────────────────────────────────
    SkillSeed {
        id: "run_terminal",
        category: "terminal",
        label: "Run Terminal Command",
        description: "Execute a shell command in the project CWD.",
        boundary_type: "internal",
        icon: "💻",
    },
    SkillSeed {
        id: "cargo_check",
        category: "terminal",
        label: "cargo check",
        description: "Run Rust type-checking (no binary produced).",
        boundary_type: "internal",
        icon: "🦀",
    },
    SkillSeed {
        id: "cargo_build",
        category: "terminal",
        label: "cargo build",
        description: "Compile the Rust project.",
        boundary_type: "internal",
        icon: "🔨",
    },
    SkillSeed {
        id: "cargo_test",
        category: "terminal",
        label: "cargo test",
        description: "Run the Rust test suite.",
        boundary_type: "internal",
        icon: "🧪",
    },
    SkillSeed {
        id: "cargo_clippy",
        category: "terminal",
        label: "cargo clippy",
        description: "Run Rust linter.",
        boundary_type: "internal",
        icon: "📎",
    },
    SkillSeed {
        id: "cargo_fix",
        category: "terminal",
        label: "cargo fix",
        description: "Auto-fix Rust warnings.",
        boundary_type: "internal",
        icon: "🔧",
    },
    SkillSeed {
        id: "npm_install",
        category: "terminal",
        label: "npm install",
        description: "Install Node.js dependencies.",
        boundary_type: "internal",
        icon: "📦",
    },
    SkillSeed {
        id: "npm_run_script",
        category: "terminal",
        label: "npm run <script>",
        description: "Run an npm script from package.json.",
        boundary_type: "internal",
        icon: "▶️",
    },
    SkillSeed {
        id: "npx_tsc",
        category: "terminal",
        label: "npx tsc --noEmit",
        description: "Run TypeScript type checker.",
        boundary_type: "internal",
        icon: "🟦",
    },
    SkillSeed {
        id: "run_linter",
        category: "terminal",
        label: "Run Linter",
        description: "Run the project linter (ESLint, clippy, etc.).",
        boundary_type: "internal",
        icon: "🧹",
    },
    SkillSeed {
        id: "run_formatter",
        category: "terminal",
        label: "Run Formatter",
        description: "Auto-format code (Prettier, rustfmt, etc.).",
        boundary_type: "internal",
        icon: "🎨",
    },
    SkillSeed {
        id: "run_tests",
        category: "terminal",
        label: "Run Test Suite",
        description: "Execute the full test suite.",
        boundary_type: "internal",
        icon: "✅",
    },
    SkillSeed {
        id: "run_specific_test",
        category: "terminal",
        label: "Run Specific Test",
        description: "Run a single test or test file.",
        boundary_type: "internal",
        icon: "🎯",
    },
    SkillSeed {
        id: "run_dev_server",
        category: "terminal",
        label: "Start Dev Server",
        description: "Launch the local development server.",
        boundary_type: "internal",
        icon: "🚀",
    },
    SkillSeed {
        id: "kill_process",
        category: "terminal",
        label: "Kill Process",
        description: "Stop a running local process by name or PID.",
        boundary_type: "internal",
        icon: "🛑",
    },
    SkillSeed {
        id: "pip_install",
        category: "terminal",
        label: "pip install",
        description: "Install Python packages.",
        boundary_type: "internal",
        icon: "🐍",
    },
    // ── Code Intelligence / LSP (Internal) ──────────────────────────────────
    SkillSeed {
        id: "view_diagnostics",
        category: "code_intel",
        label: "View Diagnostics",
        description: "Get LSP errors and warnings for the current project.",
        boundary_type: "internal",
        icon: "🩺",
    },
    SkillSeed {
        id: "find_references",
        category: "code_intel",
        label: "Find References",
        description: "Find all usages of a symbol across the project.",
        boundary_type: "internal",
        icon: "🔗",
    },
    SkillSeed {
        id: "go_to_definition",
        category: "code_intel",
        label: "Go to Definition",
        description: "Jump to the definition of a symbol.",
        boundary_type: "internal",
        icon: "📍",
    },
    SkillSeed {
        id: "rename_symbol",
        category: "code_intel",
        label: "Rename Symbol",
        description: "Rename a symbol across the entire project (refactor).",
        boundary_type: "internal",
        icon: "🏷️",
    },
    SkillSeed {
        id: "get_hover_info",
        category: "code_intel",
        label: "Get Hover Info",
        description: "Get documentation and type info for a symbol.",
        boundary_type: "internal",
        icon: "💬",
    },
    SkillSeed {
        id: "code_actions",
        category: "code_intel",
        label: "Apply Code Action",
        description: "Apply a quick-fix or refactoring code action.",
        boundary_type: "internal",
        icon: "⚡",
    },
    SkillSeed {
        id: "format_document",
        category: "code_intel",
        label: "Format Document",
        description: "Format a specific document via LSP.",
        boundary_type: "internal",
        icon: "📐",
    },
    SkillSeed {
        id: "inlay_hints",
        category: "code_intel",
        label: "Show Inlay Hints",
        description: "Display inlay type hints from the language server.",
        boundary_type: "internal",
        icon: "🏷",
    },
    // ── Git Local (Internal) ─────────────────────────────────────────────────
    SkillSeed {
        id: "git_status",
        category: "git_local",
        label: "git status",
        description: "Show current git working tree status.",
        boundary_type: "internal",
        icon: "📊",
    },
    SkillSeed {
        id: "git_diff",
        category: "git_local",
        label: "git diff",
        description: "Show uncommitted diffs.",
        boundary_type: "internal",
        icon: "🔀",
    },
    SkillSeed {
        id: "git_log",
        category: "git_local",
        label: "git log",
        description: "View commit history.",
        boundary_type: "internal",
        icon: "📜",
    },
    SkillSeed {
        id: "git_add",
        category: "git_local",
        label: "git add",
        description: "Stage files for commit.",
        boundary_type: "internal",
        icon: "➕",
    },
    SkillSeed {
        id: "git_commit",
        category: "git_local",
        label: "git commit",
        description: "Commit staged changes locally.",
        boundary_type: "internal",
        icon: "💾",
    },
    SkillSeed {
        id: "git_stash",
        category: "git_local",
        label: "git stash",
        description: "Stash or pop uncommitted changes.",
        boundary_type: "internal",
        icon: "📦",
    },
    SkillSeed {
        id: "git_branch_create",
        category: "git_local",
        label: "Create Branch",
        description: "Create a new local git branch.",
        boundary_type: "internal",
        icon: "🌿",
    },
    SkillSeed {
        id: "git_checkout",
        category: "git_local",
        label: "git checkout",
        description: "Switch branches or restore files.",
        boundary_type: "internal",
        icon: "🔄",
    },
    SkillSeed {
        id: "git_merge_local",
        category: "git_local",
        label: "git merge (local)",
        description: "Merge a local branch into the current branch.",
        boundary_type: "destructive",
        icon: "🔀",
    },
    SkillSeed {
        id: "git_reset",
        category: "git_local",
        label: "git reset",
        description: "Unstage or reset commits locally.",
        boundary_type: "destructive",
        icon: "⏪",
    },
    // ── Git Remote (External) ────────────────────────────────────────────────
    SkillSeed {
        id: "git_push",
        category: "git_remote",
        label: "git push",
        description: "Push commits to a remote repository.",
        boundary_type: "external",
        icon: "⬆️",
    },
    SkillSeed {
        id: "git_pull",
        category: "git_remote",
        label: "git pull",
        description: "Pull changes from a remote repository.",
        boundary_type: "external",
        icon: "⬇️",
    },
    SkillSeed {
        id: "git_fetch",
        category: "git_remote",
        label: "git fetch",
        description: "Fetch remote branch metadata.",
        boundary_type: "external",
        icon: "🔄",
    },
    SkillSeed {
        id: "git_push_force",
        category: "git_remote",
        label: "git push --force",
        description: "Force-push to a remote branch (destructive).",
        boundary_type: "external",
        icon: "🔴",
    },
    // ── GitHub / PR (External) ───────────────────────────────────────────────
    SkillSeed {
        id: "create_pr",
        category: "github",
        label: "Create Pull Request",
        description: "Open a new pull request on GitHub.",
        boundary_type: "external",
        icon: "🔃",
    },
    SkillSeed {
        id: "merge_pr",
        category: "github",
        label: "Merge Pull Request",
        description: "Merge an open pull request.",
        boundary_type: "external",
        icon: "✅",
    },
    SkillSeed {
        id: "close_pr",
        category: "github",
        label: "Close Pull Request",
        description: "Close a pull request without merging.",
        boundary_type: "external",
        icon: "❌",
    },
    SkillSeed {
        id: "create_issue",
        category: "github",
        label: "Create Issue",
        description: "Open a new GitHub issue.",
        boundary_type: "external",
        icon: "🐛",
    },
    SkillSeed {
        id: "comment_on_pr",
        category: "github",
        label: "Comment on PR/Issue",
        description: "Post a comment on a pull request or issue.",
        boundary_type: "external",
        icon: "💬",
    },
    SkillSeed {
        id: "approve_pr",
        category: "github",
        label: "Approve Pull Request",
        description: "Submit a PR review approval.",
        boundary_type: "external",
        icon: "👍",
    },
    SkillSeed {
        id: "gh_api_read",
        category: "github",
        label: "GitHub API (read)",
        description: "Read data from the GitHub API (repos, issues, actions).",
        boundary_type: "external",
        icon: "📡",
    },
    SkillSeed {
        id: "gh_release",
        category: "github",
        label: "Create GitHub Release",
        description: "Publish a new GitHub release with assets.",
        boundary_type: "external",
        icon: "🏷️",
    },
    // ── Web / HTTP (External) ────────────────────────────────────────────────
    SkillSeed {
        id: "web_search",
        category: "web",
        label: "Web Search",
        description: "Search the internet for information.",
        boundary_type: "external",
        icon: "🌐",
    },
    SkillSeed {
        id: "web_fetch",
        category: "web",
        label: "Fetch URL",
        description: "Retrieve the content of a web URL.",
        boundary_type: "external",
        icon: "🔗",
    },
    SkillSeed {
        id: "download_file",
        category: "web",
        label: "Download File",
        description: "Download a file from the internet to the project.",
        boundary_type: "external",
        icon: "⬇️",
    },
    SkillSeed {
        id: "call_api",
        category: "web",
        label: "Call External API",
        description: "Make an HTTP request to an external REST or GraphQL API.",
        boundary_type: "external",
        icon: "📡",
    },
    SkillSeed {
        id: "call_model_api",
        category: "web",
        label: "Call AI Model API",
        description: "Send a request to an external AI model (OpenAI, Anthropic, etc.).",
        boundary_type: "external",
        icon: "🤖",
    },
    SkillSeed {
        id: "call_mcp_tool",
        category: "web",
        label: "Use MCP Tool Server",
        description: "Invoke a tool from a connected MCP server.",
        boundary_type: "external",
        icon: "🔌",
    },
    // ── Database (Internal) ──────────────────────────────────────────────────
    SkillSeed {
        id: "query_local_db",
        category: "database",
        label: "Query Local DB",
        description: "Run a read query against the app's SQLite databases.",
        boundary_type: "internal",
        icon: "🗃️",
    },
    SkillSeed {
        id: "run_migration",
        category: "database",
        label: "Run DB Migration",
        description: "Apply a new SQL migration to the app database.",
        boundary_type: "destructive",
        icon: "🔄",
    },
    SkillSeed {
        id: "query_external_db",
        category: "database",
        label: "Query External DB",
        description: "Connect to and query an external database.",
        boundary_type: "external",
        icon: "🌐",
    },
    // ── Publishing / Deploy (External) ───────────────────────────────────────
    SkillSeed {
        id: "npm_publish",
        category: "publishing",
        label: "npm publish",
        description: "Publish a package to npm.",
        boundary_type: "external",
        icon: "📤",
    },
    SkillSeed {
        id: "cargo_publish",
        category: "publishing",
        label: "cargo publish",
        description: "Publish a crate to crates.io.",
        boundary_type: "external",
        icon: "📤",
    },
    SkillSeed {
        id: "deploy_app",
        category: "publishing",
        label: "Deploy Application",
        description: "Deploy the application to a hosting platform.",
        boundary_type: "external",
        icon: "🚀",
    },
    SkillSeed {
        id: "send_notification",
        category: "publishing",
        label: "Send Notification",
        description: "Send a message to Slack, email, or another external channel.",
        boundary_type: "external",
        icon: "📣",
    },
    // ── AI / Swarm ────────────────────────────────────────────────────────────
    SkillSeed {
        id: "use_local_model",
        category: "ai",
        label: "Use Local Model",
        description: "Run inference with an Ollama/local model inside the app.",
        boundary_type: "internal",
        icon: "🧠",
    },
    SkillSeed {
        id: "spawn_swarm",
        category: "ai",
        label: "Spawn Agent Swarm",
        description: "Launch a multi-agent swarm run.",
        boundary_type: "internal",
        icon: "🐝",
    },
    SkillSeed {
        id: "use_api_model",
        category: "ai",
        label: "Use API Model",
        description: "Call a cloud-hosted AI model via API key.",
        boundary_type: "external",
        icon: "☁️",
    },
    SkillSeed {
        id: "generate_code",
        category: "ai",
        label: "Generate Code",
        description: "Ask a model to generate or complete code.",
        boundary_type: "internal",
        icon: "💡",
    },
    SkillSeed {
        id: "review_code",
        category: "ai",
        label: "Review Code",
        description: "Ask a model to review and critique code.",
        boundary_type: "internal",
        icon: "👁️",
    },
];

// ─────────────────────────────────────────────────────────────────────────────
// Seed — called from lib.rs at startup, idempotent
// ─────────────────────────────────────────────────────────────────────────────

const DUGBEE_ASSISTANT_SKILL_CATALOG: &[SkillSeed] = &[
    SkillSeed {
        id: "dugbee_explain_current_screen",
        category: "dugbee_workspace",
        label: "Explain Current Screen",
        description: "Explain the active More AI page, controls, and likely next step.",
        boundary_type: "internal",
        icon: "INFO",
    },
    SkillSeed {
        id: "dugbee_list_surface_actions",
        category: "dugbee_workspace",
        label: "List Surface Actions",
        description: "List available actions, tools, models, and controls for the current workspace.",
        boundary_type: "internal",
        icon: "LIST",
    },
    SkillSeed {
        id: "dugbee_explain_control_state",
        category: "dugbee_workspace",
        label: "Explain Control State",
        description: "Explain what a button or control does and why it may be disabled.",
        boundary_type: "internal",
        icon: "WHY",
    },
    SkillSeed {
        id: "dugbee_open_relevant_settings",
        category: "dugbee_workspace",
        label: "Open Relevant Settings",
        description: "Navigate to the safest matching More AI settings section for the user's task.",
        boundary_type: "internal",
        icon: "SET",
    },
    SkillSeed {
        id: "dugbee_navigate_workspace",
        category: "dugbee_navigation",
        label: "Navigate More AI Workspace",
        description: "Navigate to Chat, Build, Create, Platform, Colosseum, Manual, or other More AI workspaces.",
        boundary_type: "internal",
        icon: "NAV",
    },
    SkillSeed {
        id: "dugbee_launch_windows_tool",
        category: "dugbee_os",
        label: "Launch Windows Tool",
        description: "Open a Windows administration tool such as Task Manager, Services, Registry Editor, or Settings.",
        boundary_type: "external",
        icon: "WIN",
    },
    SkillSeed {
        id: "dugbee_launch_desktop_app",
        category: "dugbee_os",
        label: "Launch Desktop App",
        description: "Open an installed desktop application such as Edge, Word, Excel, VS Code, Notepad, or Paint.",
        boundary_type: "external",
        icon: "APP",
    },
    SkillSeed {
        id: "dugbee_scan_installed_apps",
        category: "dugbee_os",
        label: "Scan Installed Apps",
        description: "Read registered installed applications so DugBee can resolve natural language app names.",
        boundary_type: "external",
        icon: "SCAN",
    },
    SkillSeed {
        id: "dugbee_set_timer",
        category: "dugbee_productivity",
        label: "Set Timer",
        description: "Create a local timer for a short duration.",
        boundary_type: "internal",
        icon: "TIME",
    },
    SkillSeed {
        id: "dugbee_set_reminder",
        category: "dugbee_productivity",
        label: "Set Reminder",
        description: "Create a local reminder tied to a time, model run, or workflow completion.",
        boundary_type: "internal",
        icon: "REM",
    },
    SkillSeed {
        id: "dugbee_create_note",
        category: "dugbee_productivity",
        label: "Create Note",
        description: "Create a local note from dictated or typed text.",
        boundary_type: "internal",
        icon: "NOTE",
    },
    SkillSeed {
        id: "dugbee_create_task",
        category: "dugbee_productivity",
        label: "Create Task",
        description: "Create a local task or checklist item.",
        boundary_type: "internal",
        icon: "TASK",
    },
    SkillSeed {
        id: "dugbee_weather",
        category: "dugbee_information",
        label: "Weather and Alerts",
        description: "Fetch weather, forecasts, radar summaries, and local weather alerts.",
        boundary_type: "external",
        icon: "WX",
    },
    SkillSeed {
        id: "dugbee_news",
        category: "dugbee_information",
        label: "News Summary",
        description: "Fetch local, national, world, or breaking news summaries.",
        boundary_type: "external",
        icon: "NEWS",
    },
    SkillSeed {
        id: "dugbee_sports",
        category: "dugbee_information",
        label: "Sports Scores",
        description: "Fetch sports scores, standings, and schedules.",
        boundary_type: "external",
        icon: "BALL",
    },
    SkillSeed {
        id: "dugbee_market_summary",
        category: "dugbee_information",
        label: "Market Summary",
        description: "Fetch market, ticker, or crypto summary information.",
        boundary_type: "external",
        icon: "MKT",
    },
    SkillSeed {
        id: "dugbee_model_status",
        category: "dugbee_models",
        label: "Model Status",
        description: "Explain the active DugBee brain, speaking model, available models, and model source.",
        boundary_type: "internal",
        icon: "MODEL",
    },
    SkillSeed {
        id: "dugbee_model_recommendation",
        category: "dugbee_models",
        label: "Model Recommendation",
        description: "Recommend the cheapest, strongest, local, API, coding, or long-context model from the catalog.",
        boundary_type: "internal",
        icon: "PICK",
    },
    SkillSeed {
        id: "dugbee_cost_savings_summary",
        category: "dugbee_models",
        label: "Cost Savings Summary",
        description: "Explain current savings, API usage, and local-vs-cloud cost impact.",
        boundary_type: "internal",
        icon: "COST",
    },
    SkillSeed {
        id: "dugbee_start_debate",
        category: "dugbee_collaboration",
        label: "Start Model Debate",
        description: "Start a governed debate or comparison between selected models.",
        boundary_type: "internal",
        icon: "DEB",
    },
    SkillSeed {
        id: "dugbee_create_research_team",
        category: "dugbee_collaboration",
        label: "Create Research Team",
        description: "Create a focused model team for research, review, or second-opinion workflows.",
        boundary_type: "internal",
        icon: "TEAM",
    },
    SkillSeed {
        id: "dugbee_compare_model_answers",
        category: "dugbee_collaboration",
        label: "Compare Model Answers",
        description: "Compare or synthesize answers from multiple selected models.",
        boundary_type: "internal",
        icon: "CMP",
    },
];

pub async fn seed_skill_catalog(pool: &sqlx::SqlitePool) -> Result<(), sqlx::Error> {
    for s in SKILL_CATALOG
        .iter()
        .chain(DUGBEE_ASSISTANT_SKILL_CATALOG.iter())
    {
        sqlx::query(
            r#"INSERT INTO agent_skill_definitions (id, category, label, description, boundary_type, icon)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                   category = excluded.category,
                   label = excluded.label,
                   description = excluded.description,
                   boundary_type = excluded.boundary_type,
                   icon = excluded.icon"#,
        )
        .bind(s.id)
        .bind(s.category)
        .bind(s.label)
        .bind(s.description)
        .bind(s.boundary_type)
        .bind(s.icon)
        .execute(pool)
        .await?;

        let default_mode = BoundaryType::from_str(s.boundary_type).default_mode();
        sqlx::query(
            r#"INSERT OR IGNORE INTO agent_skill_defaults (skill_id, approval_mode)
               VALUES (?, ?)"#,
        )
        .bind(s.id)
        .bind(default_mode.as_str())
        .execute(pool)
        .await?;
    }
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

fn path_is_external(path: &str, working_dir: &str) -> bool {
    if path.is_empty() || working_dir.is_empty() {
        return false;
    }
    let norm_path = path.replace('\\', "/").to_lowercase();
    let norm_cwd = working_dir.replace('\\', "/").to_lowercase();
    let norm_cwd = norm_cwd.trim_end_matches('/');
    !norm_path.starts_with(&format!("{}/", norm_cwd)) && norm_path != norm_cwd
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_skills_with_permissions(
    agent_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<SkillWithPermission>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, category, label, description, boundary_type, icon FROM agent_skill_definitions ORDER BY category, id"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut results = Vec::new();
    for row in rows {
        let skill_id: String = row.try_get("id").unwrap_or_default();
        let boundary_type: String = row.try_get("boundary_type").unwrap_or_default();

        let override_mode: Option<String> = if !agent_id.is_empty() {
            sqlx::query(
                "SELECT approval_mode FROM agent_skill_overrides WHERE agent_id = ? AND skill_id = ?",
            )
            .bind(&agent_id)
            .bind(&skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .map(|r: sqlx::sqlite::SqliteRow| r.try_get::<String, _>("approval_mode").unwrap_or_default())
        } else {
            None
        };

        let (approval_mode, is_global_default) = if let Some(m) = override_mode {
            (m, false)
        } else {
            let global =
                sqlx::query("SELECT approval_mode FROM agent_skill_defaults WHERE skill_id = ?")
                    .bind(&skill_id)
                    .fetch_optional(pool)
                    .await
                    .map_err(|e| e.to_string())?
                    .map(|r: sqlx::sqlite::SqliteRow| {
                        r.try_get::<String, _>("approval_mode").unwrap_or_default()
                    })
                    .unwrap_or_else(|| {
                        BoundaryType::from_str(&boundary_type)
                            .default_mode()
                            .as_str()
                            .to_string()
                    });
            (global, true)
        };

        results.push(SkillWithPermission {
            skill: SkillDefinition {
                id: skill_id,
                category: row.try_get("category").unwrap_or_default(),
                label: row.try_get("label").unwrap_or_default(),
                description: row.try_get("description").unwrap_or_default(),
                boundary_type,
                icon: row.try_get("icon").unwrap_or_default(),
            },
            approval_mode,
            is_global_default,
        });
    }

    Ok(results)
}

#[tauri::command]
pub async fn update_skill_default(
    skill_id: String,
    approval_mode: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    let boundary: Option<String> =
        sqlx::query("SELECT boundary_type FROM agent_skill_definitions WHERE id = ?")
            .bind(&skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .map(|r: sqlx::sqlite::SqliteRow| {
                r.try_get::<String, _>("boundary_type").unwrap_or_default()
            });

    let bt = BoundaryType::from_str(boundary.as_deref().unwrap_or("internal"));
    let mode = ApprovalMode::from_str(&approval_mode);
    let final_mode = if bt.is_hard_ask() && mode == ApprovalMode::AutoApprove {
        ApprovalMode::Ask
    } else {
        mode
    };

    sqlx::query(
        r#"INSERT INTO agent_skill_defaults (skill_id, approval_mode, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(skill_id) DO UPDATE SET
               approval_mode = excluded.approval_mode,
               updated_at = excluded.updated_at"#,
    )
    .bind(&skill_id)
    .bind(final_mode.as_str())
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn update_agent_skill_override(
    agent_id: String,
    skill_id: String,
    approval_mode: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let mode = ApprovalMode::from_str(&approval_mode).as_str().to_string();

    sqlx::query(
        r#"INSERT INTO agent_skill_overrides (id, agent_id, skill_id, approval_mode, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(agent_id, skill_id) DO UPDATE SET
               approval_mode = excluded.approval_mode,
               updated_at = excluded.updated_at"#,
    )
    .bind(&id)
    .bind(&agent_id)
    .bind(&skill_id)
    .bind(&mode)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn remove_agent_skill_override(
    agent_id: String,
    skill_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query("DELETE FROM agent_skill_overrides WHERE agent_id = ? AND skill_id = ?")
        .bind(&agent_id)
        .bind(&skill_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Check whether a skill is allowed, enforcing the boundary security rule.
/// If context_path resolves outside working_dir, mode is hard-capped to "ask".
#[tauri::command]
pub async fn check_skill_permission(
    agent_id: String,
    skill_id: String,
    context_path: Option<String>,
    working_dir: Option<String>,
    state: State<'_, AppState>,
) -> Result<PermissionCheckResult, String> {
    let pool = &*state.pool;

    let boundary_str: String =
        sqlx::query("SELECT boundary_type FROM agent_skill_definitions WHERE id = ?")
            .bind(&skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .map(|r: sqlx::sqlite::SqliteRow| {
                r.try_get::<String, _>("boundary_type").unwrap_or_default()
            })
            .unwrap_or_else(|| "internal".to_string());

    let boundary = BoundaryType::from_str(&boundary_str);

    let override_mode: Option<String> = sqlx::query(
        "SELECT approval_mode FROM agent_skill_overrides WHERE agent_id = ? AND skill_id = ?",
    )
    .bind(&agent_id)
    .bind(&skill_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .map(|r: sqlx::sqlite::SqliteRow| r.try_get::<String, _>("approval_mode").unwrap_or_default());

    let configured_mode = if let Some(m) = override_mode {
        ApprovalMode::from_str(&m)
    } else {
        let global: Option<String> =
            sqlx::query("SELECT approval_mode FROM agent_skill_defaults WHERE skill_id = ?")
                .bind(&skill_id)
                .fetch_optional(pool)
                .await
                .map_err(|e| e.to_string())?
                .map(|r: sqlx::sqlite::SqliteRow| {
                    r.try_get::<String, _>("approval_mode").unwrap_or_default()
                });

        global
            .map(|m| ApprovalMode::from_str(&m))
            .unwrap_or_else(|| boundary.default_mode())
    };

    // Security boundary enforcement
    let boundary_enforced = match (&context_path, &working_dir) {
        (Some(path), Some(cwd)) => path_is_external(path, cwd),
        _ => boundary.is_hard_ask(),
    };

    let effective = if boundary_enforced && configured_mode == ApprovalMode::AutoApprove {
        ApprovalMode::Ask
    } else {
        configured_mode
    };

    let reason = if boundary_enforced && effective == ApprovalMode::Ask {
        "Path or resource is outside the project working directory — approval required".to_string()
    } else {
        match &effective {
            ApprovalMode::AutoApprove => "Auto-approved by user settings".to_string(),
            ApprovalMode::Ask => format!("{} skills always require approval", boundary_str),
            ApprovalMode::Blocked => "Skill is blocked for this agent".to_string(),
        }
    };

    Ok(PermissionCheckResult {
        skill_id,
        effective_mode: effective.as_str().to_string(),
        reason,
        boundary_enforced,
    })
}

/// Record approval/denial. If save_as_auto_approve is true, saves an agent override
/// (only for internal skills; external + path-outside-project is always ignored).
#[tauri::command]
pub async fn record_skill_approval(
    agent_id: String,
    skill_id: String,
    context_json: String,
    decision: String,
    save_as_auto_approve: bool,
    working_dir: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let auto_flag = save_as_auto_approve as i64;

    sqlx::query(
        r#"INSERT INTO agent_skill_approval_log
               (id, agent_id, skill_id, context_json, decision, auto_approve_saved, created_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'))"#,
    )
    .bind(&id)
    .bind(&agent_id)
    .bind(&skill_id)
    .bind(&context_json)
    .bind(&decision)
    .bind(auto_flag)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    if save_as_auto_approve && decision == "approved" {
        let boundary_str: Option<String> =
            sqlx::query("SELECT boundary_type FROM agent_skill_definitions WHERE id = ?")
                .bind(&skill_id)
                .fetch_optional(pool)
                .await
                .map_err(|e| e.to_string())?
                .map(|r: sqlx::sqlite::SqliteRow| {
                    r.try_get::<String, _>("boundary_type").unwrap_or_default()
                });

        let bt = BoundaryType::from_str(boundary_str.as_deref().unwrap_or("internal"));

        if !bt.is_hard_ask() {
            let context: serde_json::Value =
                serde_json::from_str(&context_json).unwrap_or_default();
            let path = context
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let cwd = working_dir.unwrap_or_default();

            if !path_is_external(&path, &cwd) {
                let override_id = Uuid::new_v4().to_string();
                sqlx::query(
                    r#"INSERT INTO agent_skill_overrides (id, agent_id, skill_id, approval_mode, updated_at)
                       VALUES (?, ?, ?, 'auto_approve', datetime('now'))
                       ON CONFLICT(agent_id, skill_id) DO UPDATE SET
                           approval_mode = 'auto_approve',
                           updated_at = datetime('now')"#,
                )
                .bind(&override_id)
                .bind(&agent_id)
                .bind(&skill_id)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn get_skill_approval_log(
    agent_id: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<ApprovalLogEntry>, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(50);

    let rows = sqlx::query(
        r#"SELECT id, agent_id, skill_id, context_json, decision, auto_approve_saved, created_at
           FROM agent_skill_approval_log
           WHERE agent_id = ?
           ORDER BY created_at DESC
           LIMIT ?"#,
    )
    .bind(&agent_id)
    .bind(n)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ApprovalLogEntry {
            id: r.try_get("id").unwrap_or_default(),
            agent_id: r.try_get("agent_id").unwrap_or_default(),
            skill_id: r.try_get("skill_id").unwrap_or_default(),
            context_json: r.try_get("context_json").unwrap_or_default(),
            decision: r.try_get("decision").unwrap_or_default(),
            auto_approve_saved: r.try_get::<i64, _>("auto_approve_saved").unwrap_or(0) != 0,
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

#[tauri::command]
pub async fn reset_skill_defaults(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    let rows = sqlx::query("SELECT id, boundary_type FROM agent_skill_definitions")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    for row in rows {
        let skill_id: String = row.try_get("id").unwrap_or_default();
        let boundary_type: String = row.try_get("boundary_type").unwrap_or_default();
        let mode = BoundaryType::from_str(&boundary_type)
            .default_mode()
            .as_str()
            .to_string();

        sqlx::query(
            r#"INSERT INTO agent_skill_defaults (skill_id, approval_mode, updated_at)
               VALUES (?, ?, datetime('now'))
               ON CONFLICT(skill_id) DO UPDATE SET
                   approval_mode = excluded.approval_mode,
                   updated_at = excluded.updated_at"#,
        )
        .bind(&skill_id)
        .bind(&mode)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}
