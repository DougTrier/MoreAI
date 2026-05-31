// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ParsedTask {
    pub task_id: String,
    pub line_number: usize,
    pub section: Option<String>,
    pub text: String,
    pub is_complete: bool,
    pub line_hash: String,
}

/// Parse task list content from a markdown string.
///
/// task_id is SHA-256(section + NUL + text). When the same (section, text) pair
/// appears more than once, a NUL-separated occurrence index (0-based) is appended
/// so that every task gets a distinct, stable identifier.
/// line_hash is SHA-256(raw line) — kept separate for drift/tamper detection.
pub fn parse_task_list_content(content: &str) -> Vec<ParsedTask> {
    struct Raw {
        line_number: usize,
        section: Option<String>,
        text: String,
        is_complete: bool,
        raw_line: String,
    }

    let mut raws: Vec<Raw> = Vec::new();
    let mut current_section: Option<String> = None;

    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim();

        if trimmed.starts_with('#') {
            current_section = Some(trimmed.trim_start_matches('#').trim().to_string());
            continue;
        }

        let is_task = trimmed.starts_with("- [ ]")
            || trimmed.starts_with("- [x]")
            || trimmed.starts_with("- [X]")
            || trimmed.starts_with("* [ ]")
            || trimmed.starts_with("* [x]")
            || trimmed.starts_with("* [X]");

        if is_task {
            let is_complete = trimmed.contains("[x]") || trimmed.contains("[X]");
            let bracket_idx = trimmed.find(']').unwrap_or(0);
            let text = trimmed[bracket_idx + 1..].trim().to_string();

            raws.push(Raw {
                line_number: idx + 1,
                section: current_section.clone(),
                text,
                is_complete,
                raw_line: line.to_string(),
            });
        }
    }

    // Count occurrences per (section, text) key to detect duplicates.
    let mut totals: HashMap<(Option<String>, String), usize> = HashMap::new();
    for r in &raws {
        *totals
            .entry((r.section.clone(), r.text.clone()))
            .or_insert(0) += 1;
    }

    // Second pass: assign task_id and line_hash.
    let mut seen: HashMap<(Option<String>, String), usize> = HashMap::new();
    let mut tasks = Vec::with_capacity(raws.len());

    for r in raws {
        let key = (r.section.clone(), r.text.clone());
        let total = *totals.get(&key).unwrap_or(&1);
        let occ = *seen.get(&key).unwrap_or(&0);

        let mut id_h = Sha256::new();
        id_h.update(r.section.as_deref().unwrap_or("").as_bytes());
        id_h.update(b"\x00");
        id_h.update(r.text.as_bytes());
        if total > 1 {
            // Occurrence index only added when needed — avoids changing stable IDs
            // for the common case of unique tasks.
            id_h.update(b"\x00");
            id_h.update(occ.to_string().as_bytes());
        }
        let task_id = id_h
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();

        let mut lh = Sha256::new();
        lh.update(r.raw_line.as_bytes());
        let line_hash = lh
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();

        *seen.entry(key).or_insert(0) += 1;

        tasks.push(ParsedTask {
            task_id,
            line_number: r.line_number,
            section: r.section,
            text: r.text,
            is_complete: r.is_complete,
            line_hash,
        });
    }

    tasks
}

pub async fn parse_workspace_task_list_inner() -> Result<Vec<ParsedTask>, String> {
    let task_list_path = crate::antigravity_gate::resolve_task_list_path();
    if !task_list_path.exists() {
        return Ok(Vec::new());
    }

    let content = tokio::fs::read_to_string(&task_list_path)
        .await
        .map_err(|e| format!("Failed to read TASK_LIST.md: {}", e))?;

    Ok(parse_task_list_content(&content))
}

#[tauri::command]
pub async fn parse_workspace_task_list(
    session_id: String,
    compliance_block: String,
    state: tauri::State<'_, crate::antigravity_gate::AntigravityState>,
    app_handle: tauri::AppHandle,
) -> Result<Vec<ParsedTask>, String> {
    // GATE: Valid ANTIGRAVITY compliance required
    let workspace_path = match tauri::Manager::path(&app_handle).app_data_dir() {
        Ok(path) => path,
        Err(_) => return Err("Failed to get app data dir".to_string()),
    };

    let content = crate::antigravity_gate::read_antigravity_file(&workspace_path)?;
    let current_hash = crate::antigravity_gate::compute_antigravity_hash(&content);

    // H-003: Peek challenge — do NOT remove before validation.
    // Only consume the nonce after successful validation (consistent with execute_prompt).
    let challenge = {
        let challenges = state.challenges.lock().await;
        challenges
            .get(&session_id)
            .cloned()
            .ok_or("No active challenge found for session")?
    };

    // Will return Err String if missing, malformed, wrong nonce/hash/session, or expired
    crate::antigravity_gate::validate_compliance_response(
        &challenge,
        &compliance_block,
        &current_hash,
        60,
    )?;

    // Consume nonce only after successful validation
    {
        let mut challenges = state.challenges.lock().await;
        challenges.remove(&session_id);
    }

    // GATED EXECUTION: Only runs if validation succeeds
    parse_workspace_task_list_inner().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_id(section: &str, text: &str) -> String {
        let mut h = Sha256::new();
        h.update(section.as_bytes());
        h.update(b"\x00");
        h.update(text.as_bytes());
        h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
    }

    fn make_id_occ(section: &str, text: &str, occ: usize) -> String {
        let mut h = Sha256::new();
        h.update(section.as_bytes());
        h.update(b"\x00");
        h.update(text.as_bytes());
        h.update(b"\x00");
        h.update(occ.to_string().as_bytes());
        h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
    }

    // M-007: Unique task — id is hash(section + NUL + text), no occurrence suffix.
    #[test]
    fn test_unique_task_id_is_section_plus_text() {
        let content = "## Phase 1\n- [ ] Do something\n";
        let tasks = parse_task_list_content(content);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].task_id, make_id("Phase 1", "Do something"));
    }

    // M-007: Duplicate text in the same section must produce distinct IDs via occurrence index.
    #[test]
    fn test_duplicate_text_same_section_gets_distinct_ids() {
        let content = "## Phase 1\n- [ ] Write tests\n- [ ] Write tests\n";
        let tasks = parse_task_list_content(content);
        assert_eq!(tasks.len(), 2);
        assert_ne!(tasks[0].task_id, tasks[1].task_id);
        assert_eq!(tasks[0].task_id, make_id_occ("Phase 1", "Write tests", 0));
        assert_eq!(tasks[1].task_id, make_id_occ("Phase 1", "Write tests", 1));
    }

    // M-007: Same text in different sections must produce distinct IDs (section is part of key).
    #[test]
    fn test_same_text_different_sections_distinct_ids() {
        let content = "## Phase 1\n- [ ] Write tests\n## Phase 2\n- [ ] Write tests\n";
        let tasks = parse_task_list_content(content);
        assert_eq!(tasks.len(), 2);
        assert_ne!(tasks[0].task_id, tasks[1].task_id);
        // Each is unique within its section — no occurrence index appended.
        assert_eq!(tasks[0].task_id, make_id("Phase 1", "Write tests"));
        assert_eq!(tasks[1].task_id, make_id("Phase 2", "Write tests"));
    }

    // M-007: Task with no section header uses empty string for section component.
    #[test]
    fn test_no_section_uses_empty_section_component() {
        let content = "- [ ] No section task\n";
        let tasks = parse_task_list_content(content);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].task_id, make_id("", "No section task"));
    }

    // M-007: line_hash is SHA-256 of the raw line — distinct from task_id, used for drift detection.
    #[test]
    fn test_line_hash_is_raw_line_separate_from_task_id() {
        let content = "- [ ] Some task\n";
        let tasks = parse_task_list_content(content);
        assert_eq!(tasks.len(), 1);
        let expected_line_hash: String = {
            let mut h = Sha256::new();
            h.update("- [ ] Some task".as_bytes());
            h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
        };
        assert_eq!(tasks[0].line_hash, expected_line_hash);
        assert_ne!(tasks[0].line_hash, tasks[0].task_id);
    }
}
