// browser_cli.rs — Phase 7: Browser Intelligence Infrastructure
//
// Sub-phases:
//   7.1  Browser Extension Bridge   — auth token, roster entry, connected/disconnected
//   7.2  Governance Profiles        — per-domain permission tiers + default profiles
//   7.3  Browser Skills             — seeded into agent_skill_definitions on startup
//   7.4  Browser Session Memory     — structured page-visit log, queryable by agents
//   7.5  Browser Action Replay      — record + save + replay + simulate playbooks
//   7.6  Multi-Browser Mesh         — @browser/chrome etc. in cli_mesh_agents
//   7.7  Live Context Streaming     — extension pushes structured page context
//   7.9  Local LLM Browser Proxy    — OpenAI-compat proxy config on port 7878

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

// ─── Data types ──────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct BrowserGovernanceProfile {
    pub id: String,
    pub domain_pattern: String,
    pub mode: String,
    pub permission_ceiling: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct BrowserVisit {
    pub id: String,
    pub domain: String,
    pub url: String,
    pub title: String,
    pub page_type: String,
    pub content_summary: String,
    pub content_json: String,
    pub governance_mode: String,
    pub session_id: String,
    pub visited_at: String,
}

#[derive(Serialize)]
pub struct BrowserPlaybook {
    pub id: String,
    pub name: String,
    pub description: String,
    pub steps_json: String,
    pub domain: String,
    pub step_count: i64,
    pub last_run_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct BrowserSkillEntry {
    pub id: String,
    pub label: String,
    pub description: String,
    pub boundary_type: String,
    pub icon: String,
}

#[derive(Deserialize)]
pub struct PageContextPayload {
    pub url: String,
    pub title: String,
    pub page_type: String,
    pub content_summary: String,
    pub content_json: String,
    pub domain: String,
    pub session_id: String,
}

#[derive(Serialize)]
pub struct BrowserProxyStatus {
    pub enabled: bool,
    pub port: u16,
    pub target_model_id: String,
}

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Internal helpers (pool-level, no State) ─────────────────────────────────

/// Look up the governance profile for a URL — takes &SqlitePool directly.
async fn check_url_governance_raw(pool: &SqlitePool, url: &str) -> BrowserGovernanceProfile {
    let domain = url
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("")
        .to_string();

    let profiles = sqlx::query!(
        "SELECT id, domain_pattern, mode, permission_ceiling, note, created_at
         FROM browser_governance_profiles"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for row in &profiles {
        let pat = &row.domain_pattern;
        let matches = if pat.starts_with("*.") {
            domain.ends_with(&pat[2..])
        } else if pat.ends_with('*') {
            domain.starts_with(pat.trim_end_matches('*'))
        } else {
            domain == pat.as_str()
        };

        if matches {
            return BrowserGovernanceProfile {
                id: row.id.clone().unwrap_or_default(),
                domain_pattern: row.domain_pattern.clone(),
                mode: row.mode.clone(),
                permission_ceiling: row.permission_ceiling.clone(),
                note: row.note.clone(),
                created_at: row.created_at.clone(),
            };
        }
    }

    BrowserGovernanceProfile {
        id: "default".into(),
        domain_pattern: "*".into(),
        mode: "listen".into(),
        permission_ceiling: "read_only".into(),
        note: "Default safe mode — no matching profile".into(),
        created_at: now_utc(),
    }
}

/// Record a page visit — shared by browser_record_visit and browser_push_page_context.
async fn record_visit_raw(
    pool: &SqlitePool,
    payload: PageContextPayload,
) -> Result<String, String> {
    let gov = check_url_governance_raw(pool, &payload.url).await;

    if !matches!(gov.mode.as_str(), "cooperative" | "approval" | "governed") {
        return Err(format!(
            "Domain '{}' is in '{}' mode — visits not recorded",
            payload.domain, gov.mode
        ));
    }

    let id = Uuid::new_v4().to_string();
    let visited_at = now_utc();

    sqlx::query!(
        "INSERT INTO browser_session_memory
             (id, domain, url, title, page_type, content_summary, content_json,
              governance_mode, session_id, visited_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        payload.domain,
        payload.url,
        payload.title,
        payload.page_type,
        payload.content_summary,
        payload.content_json,
        gov.mode,
        payload.session_id,
        visited_at
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(id)
}

/// Retrieve a playbook by name — shared by browser_playbook_get and replay.
async fn get_playbook_raw(pool: &SqlitePool, name: &str) -> Result<BrowserPlaybook, String> {
    let r = sqlx::query!(
        "SELECT id, name, description, steps_json, domain, step_count, last_run_at, created_at
         FROM browser_playbooks WHERE name = ?",
        name
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Playbook not found: '{name}'"))?;

    Ok(BrowserPlaybook {
        id: r.id.unwrap_or_default(),
        name: r.name,
        description: r.description,
        steps_json: r.steps_json,
        domain: r.domain,
        step_count: r.step_count,
        last_run_at: r.last_run_at,
        created_at: r.created_at,
    })
}

// ─── Startup initialisation ───────────────────────────────────────────────────

pub async fn seed_browser_skills(pool: &SqlitePool) {
    let skills = [
        (
            "browser.navigate",
            "Browser: Navigate",
            "Navigate to a URL in the governed browser",
            "external",
            "🌐",
        ),
        (
            "browser.extract",
            "Browser: Extract",
            "Extract structured content from the current page",
            "external",
            "📋",
        ),
        (
            "browser.extract_table",
            "Browser: Extract Table",
            "Pull all tables from a page as JSON",
            "external",
            "📊",
        ),
        (
            "browser.compare",
            "Browser: Compare Pages",
            "Diff two pages or two states of one page",
            "external",
            "🔀",
        ),
        (
            "browser.fill_form",
            "Browser: Fill Form",
            "Fill form fields (approval required)",
            "external",
            "📝",
        ),
        (
            "browser.capture",
            "Browser: Capture",
            "Screenshot + metadata of the current page",
            "external",
            "📸",
        ),
        (
            "browser.monitor",
            "Browser: Monitor URL",
            "Watch a URL for changes, emit event on diff",
            "external",
            "👁",
        ),
        (
            "browser.watch_dom",
            "Browser: Watch DOM",
            "Watch a CSS selector for mutations",
            "external",
            "🔍",
        ),
        (
            "browser.wait_for",
            "Browser: Wait For",
            "Wait until a condition is met, then continue",
            "external",
            "⏳",
        ),
        (
            "browser.knowledge_extract",
            "Browser: Knowledge Extract",
            "Convert page content into a knowledge base entry",
            "external",
            "🧠",
        ),
    ];
    for (id, label, desc, boundary, icon) in &skills {
        let _ = sqlx::query!(
            "INSERT OR IGNORE INTO agent_skill_definitions
                 (id, category, label, description, boundary_type, icon)
             VALUES (?, 'browser', ?, ?, ?, ?)",
            id,
            label,
            desc,
            boundary,
            icon
        )
        .execute(pool)
        .await;
    }
}

pub async fn seed_browser_mesh_nodes(pool: &SqlitePool) {
    let nodes = [
        (
            "@browser/chrome",
            "Chrome Browser",
            "browser",
            "cooperative",
        ),
        ("@browser/edge", "Edge Browser", "browser", "cooperative"),
        ("@browser/firefox", "Firefox Browser", "browser", "listen"),
        ("@browser/brave", "Brave Browser", "browser", "listen"),
        (
            "@browser/webview2",
            "WebView2 (embedded)",
            "internal",
            "governed",
        ),
    ];
    for (agent_id, label, transport, mode) in &nodes {
        let id = format!(
            "mesh-{}",
            agent_id.trim_start_matches('@').replace('/', "-")
        );
        let caps = serde_json::json!([
            "navigate",
            "extract",
            "capture",
            "fill_form",
            "monitor",
            "watch_dom",
            "knowledge_extract"
        ])
        .to_string();
        // Column names from migration 0242: agent_label, announced_at (not label/created_at)
        let _ = sqlx::query!(
            r#"INSERT INTO cli_mesh_agents
                   (id, agent_id, agent_label, transport, capabilities_json,
                    trust_domain, mode, online, announced_at)
               VALUES (?, ?, ?, ?, ?, 'external', ?, 0, datetime('now'))
               ON CONFLICT(agent_id) DO NOTHING"#,
            id,
            agent_id,
            label,
            transport,
            caps,
            mode
        )
        .execute(pool)
        .await;
    }
}

pub async fn init_browser_cli(pool: &SqlitePool) {
    seed_browser_skills(pool).await;
    seed_browser_mesh_nodes(pool).await;
}

// ─── Phase 7.1 — Browser Extension Bridge ────────────────────────────────────

#[tauri::command]
pub async fn browser_get_auth_token(state: State<'_, AppState>) -> Result<String, String> {
    let pool = &*state.pool;
    if let Some(row) =
        sqlx::query!("SELECT value FROM app_config WHERE key = 'browser_ext_auth_token'")
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
    {
        return Ok(row.value);
    }
    let token = format!("bext-{}", Uuid::new_v4());
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES ('browser_ext_auth_token', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        token
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(token)
}

#[tauri::command]
pub async fn browser_rotate_auth_token(state: State<'_, AppState>) -> Result<String, String> {
    let pool = &*state.pool;
    let token = format!("bext-{}", Uuid::new_v4());
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES ('browser_ext_auth_token', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        token
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(token)
}

#[tauri::command]
pub async fn browser_extension_connected(
    state: State<'_, AppState>,
    browser_type: String,
    tab_count: Option<i64>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let agent_id = format!("@browser/{browser_type}");
    let latency: i64 = 0;
    sqlx::query!(
        "UPDATE cli_mesh_agents SET online = 1, latency_ms = ?, last_seen_at = datetime('now') WHERE agent_id = ?",
        latency, agent_id
    ).execute(pool).await.map_err(|e| format!("DB error: {e}"))?;

    let app_name = format!("browser-{browser_type}");
    let detail = tab_count.map(|t| format!("{t} tabs")).unwrap_or_default();
    let _ = sqlx::query!(
        "UPDATE cli_integrations SET detected = 1, last_seen_at = datetime('now'), config_json = ? WHERE app_name = ?",
        detail, app_name
    ).execute(pool).await;
    Ok(())
}

#[tauri::command]
pub async fn browser_extension_disconnected(
    state: State<'_, AppState>,
    browser_type: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let agent_id = format!("@browser/{browser_type}");
    sqlx::query!(
        "UPDATE cli_mesh_agents SET online = 0 WHERE agent_id = ?",
        agent_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

// ─── Phase 7.2 — Governance Profiles ─────────────────────────────────────────

#[tauri::command]
pub async fn browser_get_governance_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<BrowserGovernanceProfile>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, domain_pattern, mode, permission_ceiling, note, created_at
         FROM browser_governance_profiles ORDER BY domain_pattern"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| BrowserGovernanceProfile {
            id: r.id.unwrap_or_default(),
            domain_pattern: r.domain_pattern,
            mode: r.mode,
            permission_ceiling: r.permission_ceiling,
            note: r.note,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn browser_set_governance_profile(
    state: State<'_, AppState>,
    domain_pattern: String,
    mode: String,
    permission_ceiling: Option<String>,
    note: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let valid_modes = ["listen", "read_only", "cooperative", "approval", "governed"];
    if !valid_modes.contains(&mode.as_str()) {
        return Err(format!(
            "Invalid mode '{mode}'. Must be one of: {}",
            valid_modes.join(", ")
        ));
    }
    let id = format!(
        "bgp-{}",
        domain_pattern
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '-')
            .collect::<String>()
            .to_lowercase()
    );
    let ceiling = permission_ceiling.unwrap_or_else(|| "read_only".into());
    let note_str = note.unwrap_or_default();
    let created_at = now_utc();

    sqlx::query!(
        "INSERT INTO browser_governance_profiles
             (id, domain_pattern, mode, permission_ceiling, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(domain_pattern) DO UPDATE SET
             mode = excluded.mode, permission_ceiling = excluded.permission_ceiling,
             note = excluded.note",
        id,
        domain_pattern,
        mode,
        ceiling,
        note_str,
        created_at
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(id)
}

#[tauri::command]
pub async fn browser_delete_governance_profile(
    state: State<'_, AppState>,
    domain_pattern: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "DELETE FROM browser_governance_profiles WHERE domain_pattern = ?",
        domain_pattern
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn browser_check_url_governance(
    state: State<'_, AppState>,
    url: String,
) -> Result<BrowserGovernanceProfile, String> {
    Ok(check_url_governance_raw(&*state.pool, &url).await)
}

// ─── Phase 7.3 — Browser Skills ──────────────────────────────────────────────

#[tauri::command]
pub async fn browser_get_skills(
    state: State<'_, AppState>,
) -> Result<Vec<BrowserSkillEntry>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, label, description, boundary_type, icon
         FROM agent_skill_definitions WHERE category = 'browser' ORDER BY id"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| BrowserSkillEntry {
            id: r.id.unwrap_or_default(),
            label: r.label,
            description: r.description,
            boundary_type: r.boundary_type,
            icon: r.icon,
        })
        .collect())
}

// ─── Phase 7.4 — Browser Session Memory ──────────────────────────────────────

#[tauri::command]
pub async fn browser_record_visit(
    state: State<'_, AppState>,
    payload: PageContextPayload,
) -> Result<String, String> {
    record_visit_raw(&*state.pool, payload).await
}

#[tauri::command]
pub async fn browser_get_recent_context(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<BrowserVisit>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(10).min(100);
    let rows = sqlx::query!(
        "SELECT id, domain, url, title, page_type, content_summary, content_json,
                governance_mode, session_id, visited_at
         FROM browser_session_memory ORDER BY visited_at DESC LIMIT ?",
        lim
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| BrowserVisit {
            id: r.id.unwrap_or_default(),
            domain: r.domain,
            url: r.url,
            title: r.title,
            page_type: r.page_type,
            content_summary: r.content_summary,
            content_json: r.content_json,
            governance_mode: r.governance_mode,
            session_id: r.session_id,
            visited_at: r.visited_at,
        })
        .collect())
}

#[tauri::command]
pub async fn browser_get_research_trail(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<BrowserVisit>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, domain, url, title, page_type, content_summary, content_json,
                governance_mode, session_id, visited_at
         FROM browser_session_memory WHERE session_id = ? ORDER BY visited_at ASC",
        session_id
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| BrowserVisit {
            id: r.id.unwrap_or_default(),
            domain: r.domain,
            url: r.url,
            title: r.title,
            page_type: r.page_type,
            content_summary: r.content_summary,
            content_json: r.content_json,
            governance_mode: r.governance_mode,
            session_id: r.session_id,
            visited_at: r.visited_at,
        })
        .collect())
}

#[tauri::command]
pub async fn browser_clear_domain_history(
    state: State<'_, AppState>,
    domain: String,
) -> Result<u64, String> {
    let pool = &*state.pool;
    let result = sqlx::query!(
        "DELETE FROM browser_session_memory WHERE domain = ?",
        domain
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(result.rows_affected())
}

// ─── Phase 7.5 — Browser Action Replay ───────────────────────────────────────

#[tauri::command]
pub async fn browser_playbook_save(
    state: State<'_, AppState>,
    name: String,
    description: Option<String>,
    steps_json: String,
    domain: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let steps: Vec<serde_json::Value> =
        serde_json::from_str(&steps_json).map_err(|e| format!("Invalid steps JSON: {e}"))?;
    let id = Uuid::new_v4().to_string();
    let desc = description.unwrap_or_default();
    let dom = domain.unwrap_or_default();
    let step_count = steps.len() as i64;
    let created_at = now_utc();

    sqlx::query!(
        "INSERT INTO browser_playbooks (id, name, description, steps_json, domain, step_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET description = excluded.description,
             steps_json = excluded.steps_json, domain = excluded.domain,
             step_count = excluded.step_count",
        id, name, desc, steps_json, dom, step_count, created_at
    ).execute(pool).await.map_err(|e| format!("DB error: {e}"))?;
    Ok(id)
}

#[tauri::command]
pub async fn browser_playbook_list(
    state: State<'_, AppState>,
) -> Result<Vec<BrowserPlaybook>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query!(
        "SELECT id, name, description, steps_json, domain, step_count, last_run_at, created_at
         FROM browser_playbooks ORDER BY created_at DESC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| BrowserPlaybook {
            id: r.id.unwrap_or_default(),
            name: r.name,
            description: r.description,
            steps_json: r.steps_json,
            domain: r.domain,
            step_count: r.step_count,
            last_run_at: r.last_run_at,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn browser_playbook_get(
    state: State<'_, AppState>,
    name: String,
) -> Result<BrowserPlaybook, String> {
    get_playbook_raw(&*state.pool, &name).await
}

#[tauri::command]
pub async fn browser_playbook_delete(
    state: State<'_, AppState>,
    name: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!("DELETE FROM browser_playbooks WHERE name = ?", name)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn browser_playbook_start_replay(
    state: State<'_, AppState>,
    name: String,
    dry_run: Option<bool>,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;
    let playbook = get_playbook_raw(pool, &name).await?;

    if dry_run.unwrap_or(false) {
        let steps: Vec<serde_json::Value> =
            serde_json::from_str(&playbook.steps_json).unwrap_or_default();
        return Ok(serde_json::json!({
            "mode": "simulate", "name": name,
            "step_count": playbook.step_count, "steps": steps,
            "note": "Dry run — no actions executed"
        }));
    }

    let now = now_utc();
    sqlx::query!(
        "UPDATE browser_playbooks SET last_run_at = ? WHERE name = ?",
        now,
        name
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(serde_json::json!({
        "mode": "replay", "name": name, "step_count": playbook.step_count,
        "steps": serde_json::from_str::<Vec<serde_json::Value>>(&playbook.steps_json).unwrap_or_default()
    }))
}

// ─── Phase 7.6 — Multi-Browser Mesh ──────────────────────────────────────────

#[tauri::command]
pub async fn browser_mesh_set_online(
    state: State<'_, AppState>,
    browser_type: String,
    online: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let agent_id = format!("@browser/{browser_type}");
    let online_i: i64 = if online { 1 } else { 0 };
    sqlx::query!(
        "UPDATE cli_mesh_agents SET online = ?, last_seen_at = datetime('now') WHERE agent_id = ?",
        online_i,
        agent_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn browser_mesh_list(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    // agent_label is the column name in migration 0242 (not 'label').
    let rows = sqlx::query!(
        "SELECT agent_id, agent_label, online, last_seen_at, mode
         FROM cli_mesh_agents
         WHERE trust_domain = 'external' AND agent_id LIKE '@browser/%'
         ORDER BY agent_id"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "agent_id": r.agent_id, "label": r.agent_label,
                "online": r.online == 1, "last_seen_at": r.last_seen_at, "mode": r.mode,
            })
        })
        .collect())
}

// ─── Phase 7.7 — Live Context Streaming ──────────────────────────────────────

#[tauri::command]
pub async fn browser_push_page_context(
    state: State<'_, AppState>,
    payload: PageContextPayload,
) -> Result<String, String> {
    record_visit_raw(&*state.pool, payload).await
}

/// Get the most recent page context, optionally filtered by page_type or domain.
/// Uses sqlx::query_as with a named FromRow struct so all match arms unify.
#[tauri::command]
pub async fn browser_get_latest_context(
    state: State<'_, AppState>,
    page_type: Option<String>,
    domain: Option<String>,
) -> Result<Option<BrowserVisit>, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct VisitRow {
        id: Option<String>,
        domain: String,
        url: String,
        title: String,
        page_type: String,
        content_summary: String,
        content_json: String,
        governance_mode: String,
        session_id: String,
        visited_at: String,
    }

    let sel = "SELECT id, domain, url, title, page_type, content_summary, content_json, \
               governance_mode, session_id, visited_at FROM browser_session_memory";

    // Build query dynamically so all arms return the same QueryAs<_, VisitRow, _> type.
    let row: Option<VisitRow> = match (page_type, domain) {
        (Some(pt), _) => sqlx::query_as::<_, VisitRow>(&format!(
            "{sel} WHERE page_type = ? ORDER BY visited_at DESC LIMIT 1"
        ))
        .bind(pt)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?,

        (None, Some(dom)) => sqlx::query_as::<_, VisitRow>(&format!(
            "{sel} WHERE domain = ? ORDER BY visited_at DESC LIMIT 1"
        ))
        .bind(dom)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?,

        (None, None) => {
            sqlx::query_as::<_, VisitRow>(&format!("{sel} ORDER BY visited_at DESC LIMIT 1"))
                .fetch_optional(pool)
                .await
                .map_err(|e| format!("DB error: {e}"))?
        }
    };

    Ok(row.map(|r| BrowserVisit {
        id: r.id.unwrap_or_default(),
        domain: r.domain,
        url: r.url,
        title: r.title,
        page_type: r.page_type,
        content_summary: r.content_summary,
        content_json: r.content_json,
        governance_mode: r.governance_mode,
        session_id: r.session_id,
        visited_at: r.visited_at,
    }))
}

// ─── Phase 7.9 — Local LLM Browser Proxy ─────────────────────────────────────

#[tauri::command]
pub async fn browser_proxy_enable(
    state: State<'_, AppState>,
    target_model_id: String,
) -> Result<BrowserProxyStatus, String> {
    let pool = &*state.pool;
    let config = serde_json::json!({"enabled":true,"port":7878,"target_model_id":target_model_id})
        .to_string();
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES ('browser_proxy_config', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        config
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(BrowserProxyStatus {
        enabled: true,
        port: 7878,
        target_model_id,
    })
}

#[tauri::command]
pub async fn browser_proxy_disable(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES ('browser_proxy_config', '{\"enabled\":false}')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn browser_proxy_status(
    state: State<'_, AppState>,
) -> Result<BrowserProxyStatus, String> {
    let pool = &*state.pool;
    let row = sqlx::query!("SELECT value FROM app_config WHERE key = 'browser_proxy_config'")
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    if let Some(r) = row {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&r.value) {
            return Ok(BrowserProxyStatus {
                enabled: v["enabled"].as_bool().unwrap_or(false),
                port: v["port"].as_u64().unwrap_or(7878) as u16,
                target_model_id: v["target_model_id"].as_str().unwrap_or("").to_string(),
            });
        }
    }
    Ok(BrowserProxyStatus {
        enabled: false,
        port: 7878,
        target_model_id: String::new(),
    })
}
