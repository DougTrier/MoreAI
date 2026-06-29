// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! ai_webview.rs — AI WebView W1+W2 control surface
//! ==================================================
//! W1: Governed WebView2 browser UI, navigation commands, tab chrome, events.
//! W2: Permission tier enforcer (INV-2), DOM inspection via ExecuteScript,
//!     page state machine, JavaScript execution command.
//!
//! Control path: Tauri WebviewWindowBuilder wraps ICoreWebView2 COM internally.
//! No CDP session is opened during normal operation (INV-4).

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Mutex;
use url::Url;
use uuid::Uuid;

const WEBVIEW_LABEL: &str = "ai-webview-browser";
const WEBVIEW_TAB_LABEL_PREFIX: &str = "ai-webview-browser-tab-";
const COE_DOCK_ELEMENT_ID: &str = "more-ai-coe-webview-dock";
const COE_DOCK_SCRIPT: &str = r#"(function() {
    try {
        if (document.getElementById('more-ai-coe-webview-dock')) return;
        var dock = document.createElement('button');
        dock.id = 'more-ai-coe-webview-dock';
        dock.type = 'button';
        dock.textContent = 'COE';
        dock.title = 'COE bridge active. Approve inspect/action permissions in the More AI WebView dock.';
        dock.setAttribute('aria-label', 'More AI COE WebView bridge status');
        dock.style.cssText = [
            'position:fixed',
            'right:18px',
            'bottom:18px',
            'z-index:2147483647',
            'border:2px solid #f59e0b',
            'border-radius:999px',
            'background:rgba(30,27,75,.96)',
            'color:#fff',
            'font:800 13px system-ui,Segoe UI,sans-serif',
            'letter-spacing:.04em',
            'padding:9px 12px',
            'box-shadow:0 12px 36px rgba(0,0,0,.35)',
            'cursor:help'
        ].join(';');
        dock.addEventListener('click', function() {
            dock.textContent = 'COE: approve in More AI';
            setTimeout(function(){ dock.textContent = 'COE'; }, 2400);
        });
        document.documentElement.appendChild(dock);
    } catch (_) {}
})()"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum ActionTier {
    ReadOnly,
    Interactive,
    FormFill,
    Transactional,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ControlState {
    UserControl,
    AgentQueued,
    AgentExecuting,
    Transferring,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebviewStatus {
    pub tab_id: Option<String>,
    pub current_url: String,
    pub title: String,
    pub is_loading: bool,
    pub is_https: bool,
    pub permission_ceiling: ActionTier,
    pub control_state: ControlState,
    pub browser_window_created: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebviewNavigationEvent {
    pub tab_id: Option<String>,
    pub url: String,
    pub title: String,
    pub is_https: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebviewTitleEvent {
    pub tab_id: Option<String>,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebviewPageLoadedEvent {
    pub tab_id: Option<String>,
    pub url: String,
    pub title: String,
    pub is_https: bool,
}

#[derive(Debug, Clone)]
pub struct AiWebViewState {
    current_url: String,
    title: String,
    is_loading: bool,
    is_https: bool,
    permission_ceiling: ActionTier,
    control_state: ControlState,
    browser_window_created: bool,
}

impl AiWebViewState {
    pub fn new() -> Self {
        Self {
            current_url: String::new(),
            title: "AI WebView Home".to_string(),
            is_loading: false,
            is_https: false,
            permission_ceiling: ActionTier::ReadOnly,
            control_state: ControlState::UserControl,
            browser_window_created: false,
        }
    }

    fn snapshot(&self) -> WebviewStatus {
        self.snapshot_for_tab(None)
    }

    fn snapshot_for_tab(&self, tab_id: Option<String>) -> WebviewStatus {
        WebviewStatus {
            tab_id,
            current_url: self.current_url.clone(),
            title: self.title.clone(),
            is_loading: self.is_loading,
            is_https: self.is_https,
            permission_ceiling: self.permission_ceiling.clone(),
            control_state: self.control_state.clone(),
            browser_window_created: self.browser_window_created,
        }
    }
}

pub type SharedAiWebViewState = Arc<Mutex<AiWebViewState>>;

pub fn new_shared_state() -> SharedAiWebViewState {
    Arc::new(Mutex::new(AiWebViewState::new()))
}

fn normalize_tab_id(tab_id: Option<&str>) -> Option<String> {
    let raw = tab_id?.trim();
    if raw.is_empty() {
        return None;
    }

    let mut sanitized = String::with_capacity(raw.len().min(64));
    for ch in raw.chars().take(64) {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            sanitized.push(ch);
        } else {
            sanitized.push('-');
        }
    }

    if sanitized.is_empty() {
        None
    } else {
        Some(sanitized)
    }
}

fn webview_label_for_tab(tab_id: Option<&str>) -> String {
    normalize_tab_id(tab_id)
        .map(|id| format!("{WEBVIEW_TAB_LABEL_PREFIX}{id}"))
        .unwrap_or_else(|| WEBVIEW_LABEL.to_string())
}

fn hide_inactive_browser_windows(app: &AppHandle, active_label: &str) {
    for (label, window) in app.webview_windows() {
        let is_ai_browser = label == WEBVIEW_LABEL || label.starts_with(WEBVIEW_TAB_LABEL_PREFIX);
        if is_ai_browser && label != active_label {
            let _ = window.hide();
        }
    }
}

fn show_active_browser_window(
    app: &AppHandle,
    label: &str,
    browser: &tauri::WebviewWindow,
) -> Result<(), String> {
    hide_inactive_browser_windows(app, label);
    browser
        .show()
        .map_err(|e| format!("Failed to show AI WebView window: {e}"))?;
    browser
        .set_focus()
        .map_err(|e| format!("Failed to focus AI WebView window: {e}"))?;
    Ok(())
}

pub fn normalize_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a URL or search phrase before navigating.".to_string());
    }

    let candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains('.') && !trimmed.contains(' ') {
        format!("https://{trimmed}")
    } else {
        format!(
            "https://www.bing.com/search?q={}",
            url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect::<String>()
        )
    };

    let parsed =
        Url::parse(&candidate).map_err(|_| "That does not look like a valid URL.".to_string())?;
    validate_url_policy(&parsed)?;
    Ok(parsed)
}

fn validate_url_policy(url: &Url) -> Result<(), String> {
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("AI WebView only allows visible HTTP and HTTPS navigation.".to_string()),
    }

    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let blocked_hosts = ["localhost", "127.0.0.1", "0.0.0.0", "::1"];
    if blocked_hosts.iter().any(|blocked| host == *blocked) || host.ends_with(".localhost") {
        return Err(
            "Internal app and localhost URLs are blocked from AI WebView navigation.".to_string(),
        );
    }

    Ok(())
}

fn inject_coe_dock(window: &tauri::WebviewWindow) {
    let _dock_id = COE_DOCK_ELEMENT_ID;
    // Injects COE_DOCK_SCRIPT, a static app-owned string; no user or AI input.
    let _ = window.eval(COE_DOCK_SCRIPT);
}

fn emit_navigation(app: &AppHandle, url: &Url, title: impl Into<String>, tab_id: Option<&str>) {
    let title = title.into();
    let _ = app.emit(
        "webview:navigation_committed",
        WebviewNavigationEvent {
            tab_id: normalize_tab_id(tab_id),
            url: url.to_string(),
            title,
            is_https: url.scheme() == "https",
        },
    );
}

/// Ensures the AI WebView browser window exists.
///
/// **Pop-out window contract:**
/// - This is a proper detached OS window — not a tab overlay.
/// - New windows are created with `.visible(false)` and positioned BESIDE the main
///   window (to the right), so they never open on top of the main app.
/// - Existing windows are returned as-is, with NO visibility change.
/// - `webview_navigate` (called when the user triggers a navigation from AI Web) is
///   responsible for calling `.show()` so the window appears when actually needed.
/// - The window is user-managed like any OS window — the user can move, resize, or
///   close it independently from the main app.
pub fn ensure_browser_window(
    app: &AppHandle,
    initial_url: Url,
    tab_id: Option<&str>,
) -> Result<tauri::WebviewWindow, String> {
    let tab_id = normalize_tab_id(tab_id);
    let label = webview_label_for_tab(tab_id.as_deref());

    // Return existing window without touching visibility.
    if let Some(existing) = app.get_webview_window(&label) {
        return Ok(existing);
    }

    // Position the pop-out beside the main window (to the right with a small gap).
    // Convert physical → logical so the builder's coordinate system matches.
    let (pop_x, pop_y) = app
        .get_webview_window("main")
        .and_then(|main| {
            let scale = main.scale_factor().ok()?;
            let pos = main.outer_position().ok()?;
            let size = main.outer_size().ok()?;
            let lx = (pos.x as f64 + size.width as f64 + 12.0) / scale;
            let ly = pos.y as f64 / scale;
            Some((lx, ly))
        })
        .unwrap_or((120.0, 60.0));

    let app_for_nav = app.clone();
    let app_for_new_window = app.clone();
    let app_for_title = app.clone();
    let app_for_load = app.clone();
    let nav_tab_id = tab_id.clone();
    let new_window_tab_id = tab_id.clone();
    let title_tab_id = tab_id.clone();
    let load_tab_id = tab_id.clone();
    let label_for_new_window = label.clone();

    WebviewWindowBuilder::new(app, &label, WebviewUrl::External(initial_url.clone()))
        .title("AI Web — More AI")
        .inner_size(1120.0, 760.0)
        .min_inner_size(900.0, 620.0)
        .resizable(true)
        .position(pop_x, pop_y) // beside the main window, not centered on top of it
        .visible(false) // shown explicitly by webview_navigate
        .on_navigation(move |url| {
            if validate_url_policy(url).is_ok() {
                emit_navigation(&app_for_nav, url, "Loading...", nav_tab_id.as_deref());
                true
            } else {
                let _ = app_for_nav.emit(
                    "webview:navigation_blocked",
                    WebviewNavigationEvent {
                        tab_id: nav_tab_id.clone(),
                        url: url.to_string(),
                        title: "Navigation blocked".to_string(),
                        is_https: url.scheme() == "https",
                    },
                );
                false
            }
        })
        .on_new_window(move |url, _features| {
            if validate_url_policy(&url).is_err() {
                let _ = app_for_new_window.emit(
                    "webview:navigation_blocked",
                    WebviewNavigationEvent {
                        url: url.to_string(),
                        tab_id: new_window_tab_id.clone(),
                        title: "Navigation blocked".to_string(),
                        is_https: url.scheme() == "https",
                    },
                );
                return NewWindowResponse::Deny;
            }

            emit_navigation(
                &app_for_new_window,
                &url,
                "Loading...",
                new_window_tab_id.as_deref(),
            );
            if let Some(browser) = app_for_new_window.get_webview_window(&label_for_new_window) {
                if let Err(err) = browser.navigate(url.clone()) {
                    let _ = app_for_new_window.emit(
                        "webview:navigation_blocked",
                        WebviewNavigationEvent {
                            url: url.to_string(),
                            tab_id: new_window_tab_id.clone(),
                            title: format!("New-window redirect failed: {err}"),
                            is_https: url.scheme() == "https",
                        },
                    );
                }
            } else {
                let _ = app_for_new_window.emit(
                    "webview:navigation_blocked",
                    WebviewNavigationEvent {
                        url: url.to_string(),
                        tab_id: new_window_tab_id.clone(),
                        title: "Browser window missing".to_string(),
                        is_https: url.scheme() == "https",
                    },
                );
            }

            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_window, title| {
            let _ = app_for_title.emit(
                "webview:title_changed",
                WebviewTitleEvent {
                    tab_id: title_tab_id.clone(),
                    title,
                },
            );
        })
        .on_page_load(move |window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let url = window.url().unwrap_or_else(|_| payload.url().clone());
                let title = window
                    .title()
                    .unwrap_or_else(|_| "Untitled page".to_string());
                inject_coe_dock(&window);
                let event = WebviewPageLoadedEvent {
                    tab_id: load_tab_id.clone(),
                    url: url.to_string(),
                    title: title.clone(),
                    is_https: url.scheme() == "https",
                };
                let _ = app_for_load.emit("webview:page_loaded", event);
                emit_navigation(&app_for_load, &url, title, load_tab_id.as_deref());
            }
        })
        .build()
        .map_err(|e| format!("Failed to create AI WebView window: {e}"))
}

#[tauri::command]
pub async fn webview_get_status(
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    Ok(state.lock().await.snapshot())
}

#[tauri::command]
pub async fn webview_navigate(
    app: AppHandle,
    url: String,
    tab_id: Option<String>,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    let parsed = normalize_url(&url)?;
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = ensure_browser_window(&app, parsed.clone(), normalized_tab_id.as_deref())?;
    browser
        .navigate(parsed.clone())
        .map_err(|e| format!("Navigation failed: {e}"))?;
    // Show and focus the window here — webview_navigate is only called when the user
    // is actively on the AI Web tab, so showing is always correct at this point.
    show_active_browser_window(&app, &label, &browser)?;

    let mut guard = state.lock().await;
    guard.current_url = parsed.to_string();
    guard.title = "Loading…".to_string();
    guard.is_loading = true;
    guard.is_https = parsed.scheme() == "https";
    guard.browser_window_created = true;
    Ok(guard.snapshot_for_tab(normalized_tab_id))
}

#[tauri::command]
pub async fn webview_go_back(
    app: AppHandle,
    tab_id: Option<String>,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;
    show_active_browser_window(&app, &label, &browser)?;
    browser
        // Injects a static browser-history command; no user or AI input.
        .eval("history.back();")
        .map_err(|e| format!("Back navigation failed: {e}"))?;
    let mut guard = state.lock().await;
    guard.is_loading = true;
    Ok(guard.snapshot_for_tab(normalized_tab_id))
}

#[tauri::command]
pub async fn webview_go_forward(
    app: AppHandle,
    tab_id: Option<String>,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;
    show_active_browser_window(&app, &label, &browser)?;
    browser
        // Injects a static browser-history command; no user or AI input.
        .eval("history.forward();")
        .map_err(|e| format!("Forward navigation failed: {e}"))?;
    let mut guard = state.lock().await;
    guard.is_loading = true;
    Ok(guard.snapshot_for_tab(normalized_tab_id))
}

#[tauri::command]
pub async fn webview_reload(
    app: AppHandle,
    tab_id: Option<String>,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;
    show_active_browser_window(&app, &label, &browser)?;
    browser
        .reload()
        .map_err(|e| format!("Reload failed: {e}"))?;
    let mut guard = state.lock().await;
    guard.is_loading = true;
    Ok(guard.snapshot_for_tab(normalized_tab_id))
}

/// Programmatically hide the AI WebView pop-out window.
/// The window is preserved in memory (URL / history intact) and can be
/// re-shown via `webview_show_browser`.  No-op if the window was never opened.
///
/// Always returns Ok — callers must not rely on errors to detect visibility state.
#[tauri::command]
pub async fn webview_hide_browser(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    if tab_id.as_deref().is_none() {
        for (label, window) in app.webview_windows() {
            if label == WEBVIEW_LABEL || label.starts_with(WEBVIEW_TAB_LABEL_PREFIX) {
                let _ = window.hide();
            }
        }
        return Ok(());
    }

    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.hide(); // ignore error — window may already be hidden
    }
    Ok(())
}

/// Programmatically show and focus the AI WebView pop-out window.
/// No-op if the window was never opened.
#[tauri::command]
pub async fn webview_show_browser(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let Some(w) = app.get_webview_window(&label) else {
        return Err("AI WebView is not open yet.".to_string());
    };
    show_active_browser_window(&app, &label, &w)?;
    Ok(())
}

// ═════════════════════════════════════════════════════════════════════════════
// W2 — Permission Tier Enforcer + DOM Inspection + Page State Machine
// ═════════════════════════════════════════════════════════════════════════════

// ── W2.2 — Permission Tier Enforcer ──────────────────────────────────────────

/// Every agent action type and the tier it requires. Tier ordering:
///   ReadOnly < Interactive < FormFill < Transactional
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AgentActionKind {
    // ReadOnly
    ExtractText,
    ExtractTable,
    Screenshot,
    ReadPage,
    WaitForElement,
    FindElements,
    GetPageText,
    GetInteractiveElements,
    ExecuteScript,
    // Interactive
    Navigate,
    Click,
    DoubleClick,
    Scroll,
    ScrollToElement,
    // FormFill
    TypeField,
    ClearAndType,
    SelectOption,
    // Transactional
    SubmitForm,
    ClickConfirm,
}

impl AgentActionKind {
    pub fn tier(&self) -> ActionTier {
        match self {
            Self::ExtractText
            | Self::ExtractTable
            | Self::Screenshot
            | Self::ReadPage
            | Self::WaitForElement
            | Self::FindElements
            | Self::GetPageText
            | Self::GetInteractiveElements
            | Self::ExecuteScript => ActionTier::ReadOnly,

            Self::Navigate
            | Self::Click
            | Self::DoubleClick
            | Self::Scroll
            | Self::ScrollToElement => ActionTier::Interactive,

            Self::TypeField | Self::ClearAndType | Self::SelectOption => ActionTier::FormFill,

            Self::SubmitForm | Self::ClickConfirm => ActionTier::Transactional,
        }
    }

    pub fn tier_rank(tier: &ActionTier) -> u8 {
        match tier {
            ActionTier::ReadOnly => 0,
            ActionTier::Interactive => 1,
            ActionTier::FormFill => 2,
            ActionTier::Transactional => 3,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TierCheckResult {
    pub allowed: bool,
    pub action_tier: ActionTier,
    pub ceiling_tier: ActionTier,
    pub reason: String,
}

/// INV-2: Enforce that the action's required tier does not exceed the current
/// domain ceiling. Called before every agent action dispatch.
#[tauri::command]
pub async fn webview_check_tier(
    action_kind: String,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<TierCheckResult, String> {
    let kind: AgentActionKind =
        serde_json::from_value(serde_json::Value::String(action_kind.clone()))
            .map_err(|_| format!("Unknown action kind: {action_kind}"))?;

    let guard = state.lock().await;
    let ceiling = guard.permission_ceiling.clone();
    let action_tier = kind.tier();

    let allowed = AgentActionKind::tier_rank(&action_tier) <= AgentActionKind::tier_rank(&ceiling);

    let reason = if allowed {
        format!(
            "Action tier {:?} is within ceiling {:?}",
            action_tier, ceiling
        )
    } else {
        format!(
            "Action requires {:?} tier but domain ceiling is {:?}. User approval needed to raise ceiling.",
            action_tier, ceiling
        )
    };

    Ok(TierCheckResult {
        allowed,
        action_tier,
        ceiling_tier: ceiling,
        reason,
    })
}

/// Raise the permission ceiling for the current domain.
/// This is the user-controlled gate — only the user can call this.
#[tauri::command]
pub async fn webview_set_permission_ceiling(
    tier: String,
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<WebviewStatus, String> {
    let new_tier: ActionTier =
        serde_json::from_value(serde_json::Value::String(tier)).map_err(|_| {
            "Invalid tier value. Use: read_only | interactive | form_fill | transactional"
                .to_string()
        })?;

    let mut guard = state.lock().await;
    guard.permission_ceiling = new_tier;
    Ok(guard.snapshot())
}

// ── Eval Callback Bridge ─────────────────────────────────────────────────────
// WebviewWindow::eval() returns Result<()> — no JS return value.
// To get a value back, injected JS calls invoke('webview_js_result', ...)
// which unblocks the waiting oneshot channel in eval_get_result().

pub struct EvalCallbackState {
    pub pending:
        tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<String>>>,
}
impl EvalCallbackState {
    pub fn new() -> Self {
        Self {
            pending: tokio::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}
pub fn new_eval_callback_state() -> EvalCallbackState {
    EvalCallbackState::new()
}

/// Called by injected JavaScript to deliver a result back to waiting Rust code.
#[tauri::command]
pub async fn webview_js_result(
    app: AppHandle,
    callback_id: String,
    result: String,
) -> Result<(), String> {
    let state = app.state::<EvalCallbackState>();
    if let Some(tx) = state.pending.lock().await.remove(&callback_id) {
        let _ = tx.send(result);
    }
    Ok(())
}

/// Execute `js_expr` (a JS expression) in the AI WebView and return its string result.
pub async fn eval_get_result(
    app: &AppHandle,
    browser: &tauri::WebviewWindow,
    js_expr: &str,
) -> Result<String, String> {
    let cid = Uuid::new_v4().simple().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    app.state::<EvalCallbackState>()
        .pending
        .lock()
        .await
        .insert(cid.clone(), tx);

    let wrapped = format!(
        "(function(){{ \
            var __r; \
            try{{ __r = ({expr}); }} \
            catch(e){{ __r = JSON.stringify({{__error: e.message}}); }} \
            window.__TAURI_INTERNALS__.invoke('webview_js_result', \
                {{callbackId: '{cid}', result: (__r != null ? String(__r) : '')}}\
            ).catch(function(){{}}); \
        }})()",
        expr = js_expr,
        cid = cid
    );

    // Injects a callback wrapper around js_expr. Callers pass static app-owned extraction scripts,
    // JSON-escaped selector expressions, or developer-mode user script input gated below.
    if let Err(e) = browser.eval(&wrapped) {
        app.state::<EvalCallbackState>()
            .pending
            .lock()
            .await
            .remove(&cid);
        return Err(format!("Eval failed: {e}"));
    }

    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(_)) => Err("Eval callback channel closed".to_string()),
        Err(_) => {
            app.state::<EvalCallbackState>()
                .pending
                .lock()
                .await
                .remove(&cid);
            Err("JS evaluation timed out after 10s".to_string())
        }
    }
}

// ── W2.3 — DOM Inspection Commands (ReadOnly tier, no approval needed) ───────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElementInfo {
    pub tag: String,
    pub text: String,
    pub selector: String,
    pub role: String,
    pub label: String,
    pub rect: ElementRect,
    pub attributes: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElementRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageTextResult {
    pub url: String,
    pub title: String,
    pub text: String,
    pub word_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InteractiveElementsResult {
    pub buttons: Vec<ElementInfo>,
    pub inputs: Vec<ElementInfo>,
    pub links: Vec<ElementInfo>,
    pub selects: Vec<ElementInfo>,
}

/// Find elements matching a CSS selector. ReadOnly — no approval needed.
#[tauri::command]
pub async fn webview_find_elements(
    app: AppHandle,
    selector: String,
    tab_id: Option<String>,
) -> Result<Vec<ElementInfo>, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;

    let selector_json = serde_json::to_string(&selector).unwrap_or_default();
    let js = format!(
        "(function(){{ \
            function isSensitive(el){{ \
                var type=(el.getAttribute('type')||'').toLowerCase(); \
                var name=(el.getAttribute('name')||'').toLowerCase(); \
                var id=(el.id||'').toLowerCase(); \
                var autocomplete=(el.getAttribute('autocomplete')||'').toLowerCase(); \
                var joined=[type,name,id,autocomplete].join(' '); \
                return el.hidden || el.getAttribute('aria-hidden')==='true' || type==='hidden' || /password|passcode|card|cc-|credit|payment|billing|token|secret|ssn|social-security|cvv|cvc|pin|otp|mfa/.test(joined); \
            }} \
            function isHidden(el){{ \
                var style=window.getComputedStyle(el); \
                return el.hidden || el.getAttribute('aria-hidden')==='true' || style.display==='none' || style.visibility==='hidden' || style.opacity==='0'; \
            }} \
            var els=document.querySelectorAll({s}); \
            return JSON.stringify(Array.from(els).filter(function(el){{return !isSensitive(el) && !isHidden(el);}}).slice(0,50).map(function(el){{ \
                var r=el.getBoundingClientRect(); \
                if(!r.width || !r.height) return null; \
                return {{tag:el.tagName.toLowerCase(), \
                    text:(el.textContent||'').trim().slice(0,200), \
                    selector:el.id?'#'+el.id:el.className?'.'+el.className.split(' ')[0]:el.tagName.toLowerCase(), \
                    role:el.getAttribute('role')||'', \
                    label:el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('name')||'', \
                    rect:{{x:r.x,y:r.y,width:r.width,height:r.height}}, \
                    attributes:{{id:el.id||null,class:el.className||null,href:el.href||null,type:el.type||null,name:el.name||null}} \
                }}; \
            }}).filter(Boolean)); \
        }})()",
        s = selector_json
    );

    let result = eval_get_result(&app, &browser, &js).await?;
    let trimmed = result
        .trim_matches('"')
        .replace("\\\"", "\"")
        .replace("\\n", "");
    serde_json::from_str::<Vec<ElementInfo>>(&trimmed)
        .or_else(|_| serde_json::from_str::<Vec<ElementInfo>>(&result))
        .map_err(|e| format!("Could not parse element results: {e}"))
}

/// Get all visible text content from the page, stripped of scripts and styles.
#[tauri::command]
pub async fn webview_get_page_text(
    app: AppHandle,
    tab_id: Option<String>,
) -> Result<PageTextResult, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;

    let js = r#"(function() {
        function isSensitive(el) {
            if (!el || !el.matches) return false;
            if (el.matches('script,style,noscript,template,input,textarea,select,option,[contenteditable="true"]')) return true;
            const type = (el.getAttribute('type') || '').toLowerCase();
            const name = (el.getAttribute('name') || '').toLowerCase();
            const id = (el.id || '').toLowerCase();
            const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
            const joined = [type, name, id, autocomplete].join(' ');
            return /password|passcode|card|cc-|credit|payment|billing|token|secret|ssn|social-security|cvv|cvc|pin|otp|mfa/.test(joined);
        }
        function isHidden(el) {
            if (!el) return false;
            if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
            const style = window.getComputedStyle(el);
            return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
        }
        function blocked(node) {
            for (let el = node.parentElement; el; el = el.parentElement) {
                if (isSensitive(el) || isHidden(el)) return true;
            }
            return false;
        }
        const parts = [];
        const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
        while (walker.nextNode() && parts.join(' ').length < 50000) {
            const node = walker.currentNode;
            const value = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
            if (!value || blocked(node)) continue;
            parts.push(value);
        }
        const text = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 50000);
        const wordCount = text.split(/\s+/).filter(w => w.length > 0).length;
        return JSON.stringify({ url: window.location.href, title: document.title, text, wordCount });
    })()"#;

    let result = eval_get_result(&app, &browser, js).await?;
    let trimmed = result
        .trim_matches('"')
        .replace("\\\"", "\"")
        .replace("\\n", " ");

    #[derive(Deserialize)]
    struct RawResult {
        url: String,
        title: String,
        text: String,
        #[serde(rename = "wordCount")]
        word_count: usize,
    }
    let raw: RawResult = serde_json::from_str(&trimmed)
        .or_else(|_| serde_json::from_str(&result))
        .map_err(|e| format!("Could not parse page text: {e}"))?;

    Ok(PageTextResult {
        url: raw.url,
        title: raw.title,
        text: raw.text,
        word_count: raw.word_count,
    })
}

// ── Agent-callable helpers (used by agent_tools.rs execute_tool) ─────────────

/// Navigate the AI WebView to a URL and return a status string for the agent.
/// Opens the browser window if not already open.
pub async fn agent_webview_navigate(app: &AppHandle, url: &str) -> Result<String, String> {
    let parsed = normalize_url(url)?;
    let browser = ensure_browser_window(app, parsed.clone(), None)?;
    browser
        .navigate(parsed.clone())
        .map_err(|e| format!("Navigation failed: {e}"))?;
    let _ = browser.show();
    let _ = browser.set_focus();
    // Update shared state
    let state = app.state::<SharedAiWebViewState>();
    let mut guard = state.lock().await;
    guard.current_url = parsed.to_string();
    guard.title = "Loading…".to_string();
    guard.is_loading = true;
    guard.is_https = parsed.scheme() == "https";
    guard.browser_window_created = true;
    Ok(format!(
        "✅ Navigating to {url}. The browser window is now open — page is loading. \
         Call webview_get_content after a moment to read the page."
    ))
}

/// Get the full text content of the currently open AI WebView page.
/// Returns URL, title, word count, and stripped text content.
pub async fn agent_webview_get_content(app: &AppHandle) -> Result<String, String> {
    let browser = app.get_webview_window(WEBVIEW_LABEL).ok_or_else(|| {
        "AI WebView is not open. Call webview_navigate first to open a page.".to_string()
    })?;

    let js = r#"(function() {
        function isSensitive(el) {
            if (!el || !el.matches) return false;
            if (el.matches('script,style,noscript,template,input,textarea,select,option,[contenteditable="true"]')) return true;
            const type = (el.getAttribute('type') || '').toLowerCase();
            const name = (el.getAttribute('name') || '').toLowerCase();
            const id = (el.id || '').toLowerCase();
            const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
            const joined = [type, name, id, autocomplete].join(' ');
            return /password|passcode|card|cc-|credit|payment|billing|token|secret|ssn|social-security|cvv|cvc|pin|otp|mfa/.test(joined);
        }
        function isHidden(el) {
            if (!el) return false;
            if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
            const style = window.getComputedStyle(el);
            return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
        }
        function blocked(node) {
            for (let el = node.parentElement; el; el = el.parentElement) {
                if (isSensitive(el) || isHidden(el)) return true;
            }
            return false;
        }
        const parts = [];
        const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
        while (walker.nextNode() && parts.join(' ').length < 50000) {
            const node = walker.currentNode;
            const value = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
            if (!value || blocked(node)) continue;
            parts.push(value);
        }
        const text = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 50000);
        const wordCount = text.split(/\s+/).filter(function(w) { return w.length > 0; }).length;
        return JSON.stringify({ url: window.location.href, title: document.title, text: text, wordCount: wordCount });
    })()"#;

    let result = eval_get_result(app, &browser, js).await?;
    let trimmed = result
        .trim_matches('"')
        .replace("\\\"", "\"")
        .replace("\\n", " ");

    #[derive(serde::Deserialize)]
    struct RawResult {
        url: String,
        title: String,
        text: String,
        #[serde(rename = "wordCount")]
        word_count: usize,
    }

    let raw: RawResult = serde_json::from_str(&trimmed)
        .or_else(|_| serde_json::from_str(&result))
        .map_err(|e| format!("Could not parse page text: {e}"))?;

    Ok(format!(
        "URL: {url}\nTitle: {title}\nWord count: {wc}\n\n{text}",
        url = raw.url,
        title = raw.title,
        wc = raw.word_count,
        text = raw.text,
    ))
}

/// Get current WebView URL and title without reading full content (lightweight status).
pub fn agent_webview_get_url(app: &AppHandle) -> String {
    match app.get_webview_window(WEBVIEW_LABEL) {
        None => String::from("AI WebView is not open."),
        Some(w) => {
            let url = w
                .url()
                .map(|u| u.to_string())
                .unwrap_or_else(|_| "unknown".to_string());
            let title = w.title().unwrap_or_else(|_| "Untitled".to_string());
            format!("URL: {url}\nTitle: {title}")
        }
    }
}

/// Take a screenshot of the current WebView2 viewport. ReadOnly.
#[tauri::command]
pub async fn webview_screenshot(_app: AppHandle) -> Result<String, String> {
    // ICoreWebView2::CapturePreview is not yet integrated. Return unavailable rather
    // than Ok with a note field that callers may silently ignore.
    Err(
        "unavailable: visual capture requires ICoreWebView2::CapturePreview — \
         not yet implemented. No screenshot was taken."
            .to_string(),
    )
}

/// Return all interactive elements visible in the viewport.
#[tauri::command]
pub async fn webview_get_interactive_elements(
    app: AppHandle,
    tab_id: Option<String>,
) -> Result<String, String> {
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;

    let js = r#"(function() {
        function isSensitive(el) {
            const type = (el.getAttribute('type') || '').toLowerCase();
            const name = (el.getAttribute('name') || '').toLowerCase();
            const id = (el.id || '').toLowerCase();
            const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
            const ariaHidden = el.getAttribute('aria-hidden') === 'true';
            const hidden = el.hidden || type === 'hidden';
            const joined = [type, name, id, autocomplete].join(' ');
            return hidden || ariaHidden || /password|passcode|card|cc-|credit|payment|billing|token|secret|ssn|social-security|cvv|cvc|pin|otp|mfa/.test(joined);
        }
        function mapEl(el) {
            if (isSensitive(el)) return null;
            const r = el.getBoundingClientRect();
            const inViewport = r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
            if (!inViewport || r.width === 0 || r.height === 0) return null;
            return {
                tag: el.tagName.toLowerCase(),
                text: (el.matches('input, textarea, select') ? '' : (el.textContent || '')).trim().slice(0, 100),
                role: el.getAttribute('role') || '',
                label: el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '',
                type: el.type || null,
                href: el.href || null,
                rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
            };
        }
        const result = {
            buttons: Array.from(document.querySelectorAll('button, [role="button"]')).map(mapEl).filter(Boolean).slice(0, 30),
            inputs: Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea, [contenteditable="true"]')).map(mapEl).filter(Boolean).slice(0, 20),
            links: Array.from(document.querySelectorAll('a[href]')).map(mapEl).filter(Boolean).slice(0, 30),
            selects: Array.from(document.querySelectorAll('select')).map(mapEl).filter(Boolean).slice(0, 10)
        };
        return JSON.stringify(result);
    })()"#;

    eval_get_result(&app, &browser, js).await
}

/// Execute arbitrary JavaScript and return the result. Requires developer mode.
/// Tier: ReadOnly (reading only) — writing JS is the agent's responsibility to classify.
#[tauri::command]
pub async fn webview_execute_script(
    app: AppHandle,
    script: String,
    developer_mode: bool,
    tab_id: Option<String>,
) -> Result<String, String> {
    if !developer_mode {
        return Err("webview_execute_script requires developer_mode=true. This prevents agents from injecting arbitrary scripts without user awareness.".to_string());
    }
    let normalized_tab_id = normalize_tab_id(tab_id.as_deref());
    let label = webview_label_for_tab(normalized_tab_id.as_deref());
    let browser = app
        .get_webview_window(&label)
        .ok_or_else(|| "AI WebView is not open yet.".to_string())?;
    // script is user/developer supplied and not sanitized; developer_mode=true is the explicit allowlist gate.
    eval_get_result(&app, &browser, &script).await
}

// ── W2.5 — Page State Machine ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PageState {
    Idle,
    Navigating,
    Loading,
    Interactive,
    Complete,
    Error,
}

#[derive(Debug, Clone, Serialize)]
pub struct PageStateEvent {
    pub state: PageState,
    pub url: String,
    pub reason: Option<String>,
}

/// Get the current page state based on the internal loading flag.
#[tauri::command]
pub async fn webview_get_page_state(
    state: tauri::State<'_, SharedAiWebViewState>,
) -> Result<PageState, String> {
    let guard = state.lock().await;
    if guard.current_url.is_empty() {
        Ok(PageState::Idle)
    } else if guard.is_loading {
        Ok(PageState::Loading)
    } else {
        Ok(PageState::Complete)
    }
}
