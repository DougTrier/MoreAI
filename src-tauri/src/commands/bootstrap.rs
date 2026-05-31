// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/bootstrap.rs — Phase 28C: Bootstrap Skill
//! ====================================================
//! Generates a complete More AI module scaffold — migration, Rust command stub,
//! and TypeScript component stub — following exact codebase conventions.
//! Every generated file MUST go through the Apply File approval gate in the IDE.
//! Nothing is written to disk here; only a plan is returned for user review.

use super::project_context::get_migration_state;
use crate::AppState;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct GeneratedFile {
    pub path: String,
    pub content: String,
    pub description: String,
}

#[derive(Serialize)]
pub struct BootstrapPlan {
    pub module_name: String,
    pub next_migration_prefix: String,
    pub files: Vec<GeneratedFile>,
    pub mod_rs_addition: String,
    pub lib_rs_addition: String,
    pub instructions: String,
}

fn pascal_case(s: &str) -> String {
    s.split('_')
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                None => String::new(),
                Some(f) => f.to_uppercase().to_string() + c.as_str(),
            }
        })
        .collect()
}

#[tauri::command]
pub async fn bootstrap_module(
    state: State<'_, AppState>,
    module_name: String,
    description: String,
    project_path: String,
) -> Result<BootstrapPlan, String> {
    let _ = state; // pool available if needed for future validation

    // Sanitize module_name to snake_case identifier
    let name = module_name
        .trim()
        .to_lowercase()
        .replace([' ', '-'], "_")
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_')
        .collect::<String>();

    if name.is_empty() {
        return Err("module_name must not be empty".to_string());
    }

    let pascal = pascal_case(&name);

    // 28B: Detect next migration number from live project state
    let mig_state = get_migration_state(project_path.clone()).await?;
    let prefix = mig_state.next_prefix.clone();
    let mig_num = mig_state.next_number;

    // ── Generate migration SQL ─────────────────────────────────────────────────
    let migration_content = format!(
        r#"-- Phase ?? — {pascal}
-- {description}

CREATE TABLE IF NOT EXISTS {name}s (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active',
    data        TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_{name}s_status ON {name}s(status);
"#
    );

    // ── Generate Rust command stub ─────────────────────────────────────────────
    let command_content = format!(
        r#"// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/{name}.rs — Phase ??: {pascal}
//! {dashes}
//! {description}

use crate::AppState;
use serde::{{Deserialize, Serialize}};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
pub struct {pascal}Record {{
    pub id: String,
    pub name: String,
    pub status: String,
    pub data: Option<String>,
    pub created_at: String,
    pub updated_at: Option<String>,
}}

#[tauri::command]
pub async fn create_{name}(
    state: State<'_, AppState>,
    name: String,
    data: Option<String>,
) -> Result<String, String> {{
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO {name}s (id, name, data) VALUES (?,?,?)"
    )
    .bind(&id).bind(&name).bind(&data)
    .execute(pool).await.map_err(|e| e.to_string())?;
    Ok(id)
}}

#[tauri::command]
pub async fn list_{name}s(
    state: State<'_, AppState>,
) -> Result<Vec<{pascal}Record>, String> {{
    let pool = &*state.pool;
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, name, status, data, created_at, updated_at FROM {name}s ORDER BY created_at DESC"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(|r| {pascal}Record {{
        id: r.try_get("id").unwrap_or_default(),
        name: r.try_get("name").unwrap_or_default(),
        status: r.try_get("status").unwrap_or_default(),
        data: r.try_get("data").ok().flatten(),
        created_at: r.try_get("created_at").unwrap_or_default(),
        updated_at: r.try_get("updated_at").ok().flatten(),
    }}).collect())
}}

#[tauri::command]
pub async fn delete_{name}(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {{
    let pool = &*state.pool;
    sqlx::query("DELETE FROM {name}s WHERE id=?")
        .bind(&id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}}
"#,
        pascal = pascal,
        name = name,
        description = description,
        dashes = "=".repeat(pascal.len() + 17),
    );

    // ── Generate TypeScript component ─────────────────────────────────────────
    let component_content = format!(
        r#"// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import {{ useState, useEffect }} from 'react';
import {{ invoke }} from '@tauri-apps/api/core';

interface {pascal}Record {{
  id: string;
  name: string;
  status: string;
  data: string | null;
  created_at: string;
  updated_at: string | null;
}}

export default function {pascal}Workspace() {{
  const [records, setRecords] = useState<{pascal}Record[]>([]);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function fetchRecords() {{
    try {{
      const r = await invoke<{pascal}Record[]>('list_{name}s');
      setRecords(r);
    }} catch (e) {{ setErr(String(e)); }}
  }}

  useEffect(() => {{ fetchRecords(); }}, []);

  async function handleCreate() {{
    if (!name.trim()) return;
    setLoading(true);
    try {{
      await invoke('create_{name}', {{ name: name.trim(), data: null }});
      setName('');
      await fetchRecords();
    }} catch (e) {{ setErr(String(e)); }}
    finally {{ setLoading(false); }}
  }}

  async function handleDelete(id: string) {{
    try {{
      await invoke('delete_{name}', {{ id }});
      await fetchRecords();
    }} catch (e) {{ setErr(String(e)); }}
  }}

  return (
    <div style={{{{ padding: 20, color: '#e2e8f0', fontFamily: 'Inter, sans-serif' }}}}>
      <h2 style={{{{ marginBottom: 16 }}}}>{pascal}</h2>
      <p style={{{{ color: '#64748b', marginBottom: 20 }}}}>{description}</p>

      <div style={{{{ display: 'flex', gap: 8, marginBottom: 20 }}}}>
        <input
          style={{{{ flex: 1, background: '#161b27', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '7px 10px' }}}}
          placeholder="Name…"
          value={{name}}
          onChange={{e => setName(e.target.value)}}
        />
        <button
          style={{{{ padding: '7px 18px', background: '#5b6ef5', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer' }}}}
          onClick={{handleCreate}}
          disabled={{loading}}
        >
          {{loading ? 'Creating…' : '+ Create'}}
        </button>
      </div>

      {{err && <p style={{{{ color: '#f87171', marginBottom: 12 }}}}>{{err}}</p>}}

      <table style={{{{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}}}>
        <thead>
          <tr>
            {{['Name', 'Status', 'Created', ''].map(h => (
              <th key={{h}} style={{{{ textAlign: 'left', color: '#64748b', padding: '6px 8px', borderBottom: '1px solid #1e293b' }}}}>{{h}}</th>
            ))}}
          </tr>
        </thead>
        <tbody>
          {{records.map(r => (
            <tr key={{r.id}}>
              <td style={{{{ padding: '7px 8px', borderBottom: '1px solid #1a2133' }}}}>{{r.name}}</td>
              <td style={{{{ padding: '7px 8px', borderBottom: '1px solid #1a2133', color: '#94a3b8' }}}}>{{r.status}}</td>
              <td style={{{{ padding: '7px 8px', borderBottom: '1px solid #1a2133', color: '#475569', fontSize: '0.72rem' }}}}>{{new Date(r.created_at).toLocaleString()}}</td>
              <td style={{{{ padding: '7px 8px', borderBottom: '1px solid #1a2133' }}}}>
                <button
                  style={{{{ background: 'transparent', border: '1px solid #7f1d1d', borderRadius: 4, color: '#f87171', padding: '2px 8px', cursor: 'pointer', fontSize: '0.75rem' }}}}
                  onClick={{() => handleDelete(r.id)}}
                >
                  Delete
                </button>
              </td>
            </tr>
          ))}}
        </tbody>
      </table>
    </div>
  );
}}
"#,
        pascal = pascal,
        name = name,
        description = description,
    );

    let migration_path = format!("src-tauri/migrations/{prefix}_{name}.sql");
    let command_path = format!("src-tauri/src/commands/{name}.rs");
    let component_path = format!("src/components/{pascal}Workspace.tsx");

    Ok(BootstrapPlan {
        module_name: name.clone(),
        next_migration_prefix: prefix.clone(),
        files: vec![
            GeneratedFile {
                path: migration_path,
                content: migration_content,
                description: format!("Migration {mig_num} — creates {name}s table"),
            },
            GeneratedFile {
                path: command_path,
                content: command_content,
                description: format!("Rust commands: create_{name}, list_{name}s, delete_{name}"),
            },
            GeneratedFile {
                path: component_path,
                content: component_content,
                description: format!("React workspace component for {pascal}"),
            },
        ],
        mod_rs_addition: format!("pub mod {name};"),
        lib_rs_addition: format!(
            "commands::{name}::create_{name},\n            commands::{name}::list_{name}s,\n            commands::{name}::delete_{name},"
        ),
        instructions: format!(
            "Review each generated file below. Click 'Apply File' in the IDE to write it to disk. \
After applying all three:\n\
1. Add `pub mod {name};` to src-tauri/src/commands/mod.rs\n\
2. Add the three commands to the invoke_handler in src-tauri/src/lib.rs\n\
3. Run `cargo check` to verify\n\
4. Add the new tab to App.tsx if you want a navigation entry"
        ),
    })
}
