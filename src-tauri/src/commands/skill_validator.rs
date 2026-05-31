// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! skill_validator.rs — Phase 12A: Skill Plan Validator
//! ======================================================
//! Runs 11 deterministic checks against a Skill JSON plan before compilation.
//! All checks are pure logic — no DB, no network. Returns per-check results
//! so the UI can show exactly which checks passed and which failed with reasons.
//!
//! Check list (SKB-V-001 through SKB-V-011):
//!   001 Schema conformance       — required top-level fields present
//!   002 Input declarations       — at least one input declared with name+type
//!   003 Step structure           — every step has id + action
//!   004 Allowlist enforcement    — every action is in ALLOWED_ACTIONS
//!   005 Dependency graph         — depends_on IDs reference existing step IDs
//!   006 Cycle detection          — DFS topological sort finds no cycles
//!   007 Output declarations      — at least one output declared, each `from` refs a valid step
//!   008 Permission manifest      — network + filesystem keys present in permissions
//!   009 Network→LLM sanitization — any step after a network step must pass through sanitize_content
//!   010 Unique step IDs          — no two steps share the same id
//!   011 Reserved name check      — skill name does not collide with system reserved names

use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};

// ─────────────────────────────────────────────
// Allowlist
// ─────────────────────────────────────────────

pub const ALLOWED_ACTIONS: &[&str] = &[
    "generate_text",
    "generate_image",
    "generate_video",
    "generate_audio",
    "generate_voice",
    "transcribe_audio",
    "summarize_text",
    "generate_blog_post",
    "fetch_video_metadata",
    "web_search",
    "extract_vocals",
    "read_file",
    "write_file",
    "sanitize_content",
];

const RESERVED_NAMES: &[&str] = &[
    "system", "core", "executor", "sandbox", "kernel", "admin", "root", "more_ai", "trier_os",
];

const NETWORK_ACTIONS: &[&str] = &["web_search", "fetch_video_metadata"];
const GENERATE_ACTIONS: &[&str] = &[
    "generate_text",
    "generate_image",
    "generate_video",
    "generate_audio",
    "generate_voice",
    "generate_blog_post",
    "summarize_text",
];

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct CheckResult {
    pub check_id: String,
    pub passed: bool,
    pub message: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct ValidationReport {
    pub passed: bool,
    pub checks: Vec<CheckResult>,
    pub error_count: usize,
}

impl ValidationReport {
    fn new(checks: Vec<CheckResult>) -> Self {
        let error_count = checks.iter().filter(|c| !c.passed).count();
        ValidationReport {
            passed: error_count == 0,
            error_count,
            checks,
        }
    }
}

fn ok(id: &str, msg: &str) -> CheckResult {
    CheckResult {
        check_id: id.to_string(),
        passed: true,
        message: msg.to_string(),
    }
}
fn fail(id: &str, msg: &str) -> CheckResult {
    CheckResult {
        check_id: id.to_string(),
        passed: false,
        message: msg.to_string(),
    }
}

// ─────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────

fn step_ids(steps: &[serde_json::Value]) -> HashSet<String> {
    steps
        .iter()
        .filter_map(|s| s["id"].as_str())
        .map(|s| s.to_string())
        .collect()
}

/// Kahn's algorithm topological sort — returns Err if a cycle is found.
fn topo_sort(steps: &[serde_json::Value]) -> Result<Vec<String>, String> {
    let mut in_degree: HashMap<String, usize> = HashMap::new();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();

    for s in steps {
        let id = s["id"].as_str().unwrap_or("").to_string();
        in_degree.entry(id.clone()).or_insert(0);
        adj.entry(id.clone()).or_default();
    }

    for s in steps {
        let id = s["id"].as_str().unwrap_or("").to_string();
        if let Some(deps) = s["depends_on"].as_array() {
            for dep in deps {
                if let Some(dep_id) = dep.as_str() {
                    adj.entry(dep_id.to_string()).or_default().push(id.clone());
                    *in_degree.entry(id.clone()).or_insert(0) += 1;
                }
            }
        }
    }

    let mut queue: VecDeque<String> = in_degree
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(id, _)| id.clone())
        .collect();

    let mut order = vec![];
    while let Some(node) = queue.pop_front() {
        order.push(node.clone());
        for neighbor in adj.get(&node).cloned().unwrap_or_default() {
            let deg = in_degree.entry(neighbor.clone()).or_insert(1);
            *deg -= 1;
            if *deg == 0 {
                queue.push_back(neighbor);
            }
        }
    }

    if order.len() != in_degree.len() {
        Err("cycle detected in step dependency graph".to_string())
    } else {
        Ok(order)
    }
}

// ─────────────────────────────────────────────
// Validator entry point
// ─────────────────────────────────────────────

pub fn validate_skill_json(skill_json: &serde_json::Value) -> ValidationReport {
    let mut checks = vec![];

    // ── SKB-V-001: Schema conformance ──
    let skill = match skill_json.get("skill") {
        Some(s) => s,
        None => {
            checks.push(fail("SKB-V-001", "missing top-level 'skill' key"));
            return ValidationReport::new(checks);
        }
    };
    let has_name = skill
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let has_steps = skill
        .get("steps")
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    let has_outputs = skill.get("outputs").and_then(|v| v.as_array()).is_some();
    let has_perms = skill.get("permissions").is_some();

    if has_name && has_steps && has_outputs && has_perms {
        checks.push(ok(
            "SKB-V-001",
            "schema conformance: name, steps, outputs, permissions present",
        ));
    } else {
        let missing: Vec<_> = [
            (!has_name, "name"),
            (!has_steps, "steps"),
            (!has_outputs, "outputs"),
            (!has_perms, "permissions"),
        ]
        .iter()
        .filter(|(m, _)| *m)
        .map(|(_, n)| *n)
        .collect();
        checks.push(fail(
            "SKB-V-001",
            &format!("missing required fields: {}", missing.join(", ")),
        ));
    }

    let steps = skill["steps"].as_array().cloned().unwrap_or_default();
    let outputs = skill["outputs"].as_array().cloned().unwrap_or_default();

    // ── SKB-V-002: Input declarations ──
    let inputs = skill["inputs"].as_array().cloned().unwrap_or_default();
    let valid_inputs = inputs
        .iter()
        .filter(|i| {
            i["name"].as_str().map(|s| !s.is_empty()).unwrap_or(false)
                && i["type"].as_str().is_some()
        })
        .count();
    if valid_inputs > 0 || inputs.is_empty() {
        // 0 inputs is allowed (some skills take no user inputs)
        checks.push(ok(
            "SKB-V-002",
            &format!("{valid_inputs} valid input declaration(s)"),
        ));
    } else {
        checks.push(fail(
            "SKB-V-002",
            "inputs declared but missing name or type fields",
        ));
    }

    // ── SKB-V-003: Step structure ──
    let malformed: Vec<_> = steps
        .iter()
        .filter(|s| {
            s["id"].as_str().map(|v| v.is_empty()).unwrap_or(true)
                || s["action"].as_str().map(|v| v.is_empty()).unwrap_or(true)
        })
        .collect();
    if malformed.is_empty() {
        checks.push(ok("SKB-V-003", "all steps have id and action"));
    } else {
        checks.push(fail(
            "SKB-V-003",
            &format!("{} step(s) missing id or action", malformed.len()),
        ));
    }

    // ── SKB-V-004: Allowlist enforcement ──
    let disallowed: Vec<_> = steps
        .iter()
        .filter_map(|s| s["action"].as_str())
        .filter(|a| !ALLOWED_ACTIONS.contains(a))
        .collect();
    if disallowed.is_empty() {
        checks.push(ok("SKB-V-004", "all actions are on the approved allowlist"));
    } else {
        checks.push(fail(
            "SKB-V-004",
            &format!("disallowed action(s): {}", disallowed.join(", ")),
        ));
    }

    // ── SKB-V-005: Dependency graph integrity ──
    let ids = step_ids(&steps);
    let bad_deps: Vec<_> = steps
        .iter()
        .flat_map(|s| {
            s["depends_on"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|d| d.as_str().map(|s| s.to_string()))
                .filter(|d| !ids.contains(d))
                .collect::<Vec<_>>()
        })
        .collect();
    if bad_deps.is_empty() {
        checks.push(ok(
            "SKB-V-005",
            "all depends_on references resolve to valid step IDs",
        ));
    } else {
        checks.push(fail(
            "SKB-V-005",
            &format!("unresolved depends_on: {}", bad_deps.join(", ")),
        ));
    }

    // ── SKB-V-006: Cycle detection ──
    match topo_sort(&steps) {
        Ok(_) => checks.push(ok("SKB-V-006", "dependency graph is acyclic")),
        Err(e) => checks.push(fail("SKB-V-006", &format!("cycle detected: {e}"))),
    }

    // ── SKB-V-007: Output declarations ──
    let output_step_refs: Vec<_> = outputs.iter().filter_map(|o| o["from"].as_str()).collect();
    let bad_output_refs: Vec<_> = output_step_refs
        .iter()
        .filter(|r| !ids.contains(**r))
        .collect();
    if outputs.is_empty() {
        checks.push(fail("SKB-V-007", "at least one output must be declared"));
    } else if !bad_output_refs.is_empty() {
        checks.push(fail(
            "SKB-V-007",
            &format!("output 'from' refs invalid step IDs: {:?}", bad_output_refs),
        ));
    } else {
        checks.push(ok(
            "SKB-V-007",
            &format!("{} output(s) declared, all refs valid", outputs.len()),
        ));
    }

    // ── SKB-V-008: Permission manifest ──
    let perms = &skill["permissions"];
    let has_network_key = perms.get("network").is_some();
    let has_fs_key = perms.get("filesystem").is_some();
    if has_network_key && has_fs_key {
        checks.push(ok(
            "SKB-V-008",
            "network and filesystem permissions declared",
        ));
    } else {
        let missing: Vec<_> = [(!has_network_key, "network"), (!has_fs_key, "filesystem")]
            .iter()
            .filter(|(m, _)| *m)
            .map(|(_, n)| *n)
            .collect();
        checks.push(fail(
            "SKB-V-008",
            &format!("permission manifest missing: {}", missing.join(", ")),
        ));
    }

    // ── SKB-V-009: Network→LLM sanitization ──
    // Build a map of step_id → action for reachability check
    let step_action: HashMap<_, _> = steps
        .iter()
        .filter_map(|s| {
            let id = s["id"].as_str()?.to_string();
            let act = s["action"].as_str()?.to_string();
            Some((id, act))
        })
        .collect();

    // For each generate_* step, check if any transitive dependency is a network step
    // without a sanitize_content step in between
    let mut sanitization_violations: Vec<String> = vec![];

    // Build reverse dep map: step_id → list of step_ids that depend on it
    let mut deps_of: HashMap<String, Vec<String>> = HashMap::new();
    for s in &steps {
        let id = s["id"].as_str().unwrap_or("").to_string();
        if let Some(deps) = s["depends_on"].as_array() {
            for dep in deps {
                if let Some(dep_id) = dep.as_str() {
                    deps_of
                        .entry(dep_id.to_string())
                        .or_default()
                        .push(id.clone());
                }
            }
        }
    }

    // For each generate step, walk ancestors looking for a network step with no sanitize in path
    for s in &steps {
        let id = s["id"].as_str().unwrap_or("");
        let action = s["action"].as_str().unwrap_or("");
        if !GENERATE_ACTIONS.contains(&action) {
            continue;
        }

        // BFS backward through depends_on
        let mut visited = HashSet::new();
        let mut queue: VecDeque<String> = s["depends_on"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter_map(|d| d.as_str().map(|s| s.to_string()))
            .collect();

        let mut has_network_ancestor = false;
        let mut sanitize_between = false;

        while let Some(anc_id) = queue.pop_front() {
            if visited.contains(&anc_id) {
                continue;
            }
            visited.insert(anc_id.clone());

            let anc_action = step_action.get(&anc_id).map(|s| s.as_str()).unwrap_or("");
            if anc_action == "sanitize_content" {
                sanitize_between = true;
                continue; // don't traverse past sanitize
            }
            if NETWORK_ACTIONS.contains(&anc_action) {
                has_network_ancestor = true;
            }

            // Push this ancestor's own deps
            if let Some(s) = steps.iter().find(|s| s["id"].as_str() == Some(&anc_id)) {
                if let Some(deps) = s["depends_on"].as_array() {
                    for d in deps {
                        if let Some(d_id) = d.as_str() {
                            queue.push_back(d_id.to_string());
                        }
                    }
                }
            }
        }

        if has_network_ancestor && !sanitize_between {
            sanitization_violations.push(id.to_string());
        }
    }

    if sanitization_violations.is_empty() {
        checks.push(ok(
            "SKB-V-009",
            "all network→generate paths include sanitize_content",
        ));
    } else {
        checks.push(fail("SKB-V-009", &format!(
            "steps {} receive unsanitized network data — add sanitize_content between network and generate steps",
            sanitization_violations.join(", ")
        )));
    }

    // ── SKB-V-010: Unique step IDs ──
    let mut seen_ids = HashSet::new();
    let duplicates: Vec<_> = steps
        .iter()
        .filter_map(|s| s["id"].as_str())
        .filter(|id| !seen_ids.insert(*id))
        .collect();
    if duplicates.is_empty() {
        checks.push(ok("SKB-V-010", "all step IDs are unique"));
    } else {
        checks.push(fail(
            "SKB-V-010",
            &format!("duplicate step IDs: {}", duplicates.join(", ")),
        ));
    }

    // ── SKB-V-011: Reserved name check ──
    let name = skill["name"].as_str().unwrap_or("").to_lowercase();
    if RESERVED_NAMES
        .iter()
        .any(|r| name == *r || name.starts_with(r))
    {
        checks.push(fail(
            "SKB-V-011",
            &format!("skill name '{}' collides with a reserved system name", name),
        ));
    } else {
        checks.push(ok("SKB-V-011", "skill name is not reserved"));
    }

    ValidationReport::new(checks)
}

// ─────────────────────────────────────────────
// Tauri command
// ─────────────────────────────────────────────

#[tauri::command]
pub fn validate_skill_plan(skill_json: String) -> Result<ValidationReport, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(&skill_json).map_err(|e| format!("Invalid JSON: {e}"))?;
    Ok(validate_skill_json(&parsed))
}
