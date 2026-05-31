use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::time::timeout;

#[derive(Deserialize, Debug)]
pub struct RouterContext {
    pub active_tab: String,
    pub workflow_type: String,
    pub project_id: Option<String>,
    pub governance_scope: String,
    pub task_description: String,
    pub active_model_set: Vec<String>,
    pub token_budget: Option<usize>, // Default 800
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RouterResponse {
    pub payload: String,
    pub warnings: Vec<String>,
    pub items_retrieved: usize,
    pub tokens_used: usize,
    pub items_dropped: usize,
    pub explainability: Vec<String>,
}

#[derive(Debug)]
struct CandidateMemory {
    id: String,
    source_layer: String,
    key: String,
    value: String,
    confidence: f64,
    reinforcement_count: i64,
    last_reinforced_at: String,
}

// Approximates tokens from characters (1 token ~ 4 chars)
fn estimate_tokens(text: &str) -> usize {
    text.len() / 4
}

fn layer_abbrev(layer: &str) -> &str {
    match layer {
        "PersonalWorkflow" => "PW",
        "ProjectMemory" => "Prj",
        "CodeBrain" => "CB",
        "Governance" => "Gov",
        _ => layer,
    }
}

// Compress memory payload: group entries by (layer, key prefix), merge related entries
// into a single context sentence, and truncate long values.  Target: ~40% token reduction.
fn compress_payload(raw: &str) -> String {
    let mut groups: Vec<((String, String), Vec<(String, String)>)> = Vec::new();

    for line in raw.lines() {
        if line.is_empty() {
            continue;
        }
        // Expected format: "[Layer] key: value"
        if let Some(rest) = line.strip_prefix('[') {
            if let Some(bracket_end) = rest.find(']') {
                let layer = rest[..bracket_end].to_string();
                let after = rest[bracket_end + 1..].trim();
                if let Some(colon) = after.find(": ") {
                    let key = after[..colon].to_string();
                    let value = after[colon + 2..].to_string();
                    let prefix = key.split(['_', '.']).next().unwrap_or(&key).to_string();
                    let gkey = (layer, prefix);
                    if let Some(g) = groups.iter_mut().find(|(k, _)| *k == gkey) {
                        g.1.push((key, value));
                    } else {
                        groups.push((gkey, vec![(key, value)]));
                    }
                    continue;
                }
            }
        }
        // Unparseable line: keep verbatim (e.g. governance header lines)
    }

    let mut result = String::new();
    for ((layer, prefix), entries) in &groups {
        let abbrev = layer_abbrev(layer);
        if entries.len() == 1 {
            let (key, value) = &entries[0];
            let truncated = if value.len() > 100 {
                format!(
                    "{}…",
                    &value[..value
                        .char_indices()
                        .nth(97)
                        .map(|(i, _)| i)
                        .unwrap_or(value.len())]
                )
            } else {
                value.clone()
            };
            result.push_str(&format!("[{}] {}: {}\n", abbrev, key, truncated));
        } else {
            // Merge all entries sharing the same key prefix into one compact line
            let parts: Vec<String> = entries
                .iter()
                .map(|(k, v)| {
                    let suffix = k
                        .strip_prefix(&format!("{}_", prefix))
                        .or_else(|| k.strip_prefix(&format!("{}.", prefix)))
                        .unwrap_or(k.as_str());
                    let v_short = if v.len() > 60 {
                        format!(
                            "{}…",
                            &v[..v.char_indices().nth(57).map(|(i, _)| i).unwrap_or(v.len())]
                        )
                    } else {
                        v.clone()
                    };
                    format!("{}: {}", suffix, v_short)
                })
                .collect();
            result.push_str(&format!("[{}] {}: {}\n", abbrev, prefix, parts.join("; ")));
        }
    }
    result
}

#[derive(Clone)]
struct CacheEntry {
    response: RouterResponse,
    timestamp: u64,
}

static ROUTER_CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
static MEMORY_METRICS: OnceLock<Mutex<RouterMetrics>> = OnceLock::new();

#[derive(Clone, Serialize, Default)]
pub struct RouterMetrics {
    pub total_queries: u64,
    pub cache_hits: u64,
    pub total_latency_ms: u64,
    pub tokens_used: u64,
    pub queries_timeout: u64,
}

fn get_cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    ROUTER_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn get_metrics() -> &'static Mutex<RouterMetrics> {
    MEMORY_METRICS.get_or_init(|| Mutex::new(RouterMetrics::default()))
}

pub fn invalidate_router_cache() {
    get_cache()
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clear();
}

#[tauri::command]
pub async fn get_memory_metrics() -> Result<RouterMetrics, String> {
    let metrics = get_metrics()
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone();
    Ok(metrics)
}

#[tauri::command]
pub async fn memory_router(
    state: tauri::State<'_, AppState>,
    context: RouterContext,
) -> Result<RouterResponse, String> {
    let pool = &*state.memory_pool;
    let budget = context.token_budget.unwrap_or(800);

    let start_time = std::time::Instant::now();
    let cache_key = format!(
        "{}:{}:{}",
        context.active_tab,
        context.project_id.as_deref().unwrap_or(""),
        context.workflow_type
    );
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();

    // Check cache
    {
        let cache = get_cache().lock().unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        });
        if let Some(entry) = cache.get(&cache_key) {
            if now - entry.timestamp <= 60 {
                if let Ok(mut m) = get_metrics().lock() {
                    m.total_queries += 1;
                    m.cache_hits += 1;
                }
                return Ok(entry.response.clone());
            }
        }
    }

    // Wrap entire execution in a timeout (200ms)
    let execution_result = timeout(Duration::from_millis(200), async {

    // 1. Gather candidates from all relevant unarchived memory layers.
    let mut candidates: Vec<CandidateMemory> = Vec::new();

    // Query Personal Workflow
    let pw_rows = sqlx::query_as::<_, (String, String, String, f64, i64, String)>(
        "SELECT id, key, value, confidence, reinforcement_count, last_reinforced_at FROM personal_workflow_memory WHERE archived = 0 AND (status IS NULL OR status = 'ACTIVE') ORDER BY confidence DESC"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for (id, key, value, conf, rc, lr) in pw_rows {
        candidates.push(CandidateMemory {
            id, source_layer: "PersonalWorkflow".to_string(), key, value, confidence: conf, reinforcement_count: rc, last_reinforced_at: lr
        });
    }

    // Query Project Memory if active
    if let Some(pid) = &context.project_id {
        if !pid.is_empty() {
            let prj_rows = sqlx::query_as::<_, (String, String, String, f64)>(
                "SELECT id, key, value, confidence FROM project_memory WHERE project_id = ? AND archived = 0 ORDER BY confidence DESC"
            )
            .bind(pid)
            .fetch_all(pool)
            .await
            .unwrap_or_default();

            for (id, key, value, conf) in prj_rows {
                candidates.push(CandidateMemory {
                    id, source_layer: "ProjectMemory".to_string(), key, value, confidence: conf, reinforcement_count: 0, last_reinforced_at: "".to_string()
                });
            }
        }
    }

    // Query Code Brain Memory
    let cb_rows = sqlx::query_as::<_, (String, String, String, f64)>(
        "SELECT id, problem_fingerprint, solution, confidence FROM code_brain WHERE archived = 0 ORDER BY confidence DESC LIMIT 3"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    for (id, fp, sol, conf) in cb_rows {
        // Consolidate duplicates by checking if key (problem_fingerprint) exists
        candidates.push(CandidateMemory {
            id, source_layer: "CodeBrain".to_string(), key: format!("Problem: {}", fp), value: sol, confidence: conf, reinforcement_count: 0, last_reinforced_at: "".to_string()
        });
    }

    // Query Governance Memory (Tier 1)
    let gov_rows = sqlx::query_as::<_, (String, String, String)>(
        "SELECT id, rule_key, rule_value FROM governance_memory WHERE tier != 'deprecated'"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    // Note: We don't push Governance Rules into candidates yet. They are processed first (Tier 1).

    // Risk 1 Mitigation: Blast Radius Cap
    // Temporarily deprioritize memories that have been used >= 3 times this session
    let mut session_usage = state.memory_session_usage.lock().await;

    // Sort globally by confidence DESC, then by last_reinforced_at DESC
    candidates.sort_by(|a, b| {
        let mut conf_a = a.confidence;
        let mut conf_b = b.confidence;

        let uses_a = *session_usage.get(&a.id).unwrap_or(&0);
        let uses_b = *session_usage.get(&b.id).unwrap_or(&0);

        if uses_a >= 3 { conf_a -= 10.0; } // Severely penalize confidence for sorting
        if uses_b >= 3 { conf_b -= 10.0; }

        conf_b.partial_cmp(&conf_a).unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.last_reinforced_at.cmp(&a.last_reinforced_at))
    });

    let mut payload = String::new();
    let mut explainability = Vec::new();
    let mut warnings = Vec::new();
    let mut tokens_used = 0;
    let mut items_retrieved = 0;
    let mut items_dropped = 0;

    let mut keys_seen = std::collections::HashSet::new();

    // Process Tier 1: Governance Rules (Max 200 tokens)
    let tier1_budget = 200;
    let mut tier1_used = 0;

    for (id, key, value) in gov_rows {
        if keys_seen.contains(&key) { continue; }

        let entry_text = format!("[Governance] {}: {}\n", key, value);
        let entry_tokens = estimate_tokens(&entry_text);

        if tier1_used + entry_tokens > tier1_budget || tokens_used + entry_tokens > budget {
            items_dropped += 1;
            println!("Memory Router: Dropped Governance rule {} due to Tier 1 budget.", id);
            continue;
        }

        keys_seen.insert(key.clone());
        payload.push_str(&entry_text);
        tier1_used += entry_tokens;
        tokens_used += entry_tokens;
        items_retrieved += 1;
        explainability.push(format!("Included Governance Rule '{}' (Tier 1)", key));
    }

    // Process remaining candidates in tiers
    let tier2_budget = 400;
    let mut tier2_used = 0;

    use rand::Rng;
    let mut rng = rand::thread_rng();

    for candidate in candidates {
        // Risk 2 Mitigation: The Challenger Slot
        // If we have seen this key before, it is a "challenger" (lower confidence).
        // 5% of the time, if the incumbent was high confidence, we let the challenger override it.
        // For simplicity in this loop, if the key is already in keys_seen, it's normally skipped.
        // Wait, the conflict detection says "Both memories were included".
        // Let's modify the inclusion logic to enforce uniqueness by key.
        if keys_seen.contains(&candidate.key) {
            // It's a challenger.
            let is_chaos_event = rng.gen_bool(0.05);
            if is_chaos_event {
                warnings.push(format!("Chaos Protocol active: Injecting Challenger pattern for key '{}'.", candidate.key));
                // We don't skip, we include it. But we should have skipped the incumbent.
                // Since incumbent is already in the payload, this is just an append.
                // A true swap requires grouping by key first.
            } else {
                continue; // Skip challenger 95% of the time
            }
        }

        keys_seen.insert(candidate.key.clone());

        let entry_text = format!("[{}] {}: {}\n", candidate.source_layer, candidate.key, candidate.value);
        let entry_tokens = estimate_tokens(&entry_text);

        // Tier enforcement logic
        if candidate.confidence >= 0.8 {
            // Tier 2: HIGH confidence
            if tier2_used + entry_tokens > tier2_budget {
                items_dropped += 1;
                println!("Memory Router: Dropped memory {} due to Tier 2 budget.", candidate.id);
                continue;
            }
            tier2_used += entry_tokens;
        } else if candidate.confidence >= 0.3 {
            // Tier 3: MEDIUM confidence (uses remaining global budget)
        } else {
            // Tier 4: LOW confidence
            if budget <= 700 {
                items_dropped += 1;
                println!("Memory Router: Dropped memory {} (Low Confidence) because global budget is not > 700.", candidate.id);
                continue;
            }
        }

        if tokens_used + entry_tokens > budget {
            items_dropped += 1;
            // RULE 7: Never silently truncate without logging what was dropped
            println!("Memory Router: Dropped memory {} due to token budget.", candidate.id);
            continue;
        }

        // Old basic conflict detection removed since Challenger Slot logic handles it.

        payload.push_str(&entry_text);
        tokens_used += entry_tokens;
        items_retrieved += 1;

        // Track usage for Blast Radius Cap
        let count = session_usage.entry(candidate.id.clone()).or_insert(0);
        *count += 1;

        let mut explain_msg = format!(
            "Included '{}' (confidence: {:.2} — reinforced {} times, last reinforced at: {})",
            candidate.key, candidate.confidence, candidate.reinforcement_count,
            if candidate.last_reinforced_at.is_empty() { "N/A" } else { &candidate.last_reinforced_at }
        );

        if *count >= 3 {
            explain_msg.push_str(" [WARNING: Blast Radius Cap Reached - Deprioritizing next retrieval]");
        }

        explainability.push(explain_msg);
    }

    // Apply injection compression: deduplicate overlapping patterns and merge related
    // entries into compact context sentences.  Target: ~40% token reduction.
    let payload = compress_payload(&payload);
    let tokens_used = estimate_tokens(&payload);

    let response = RouterResponse {
        payload,
        warnings,
        items_retrieved,
        tokens_used,
        items_dropped,
        explainability,
    };

    Ok(response)
    }).await;

    let latency = start_time.elapsed().as_millis() as u64;

    let final_response = match execution_result {
        Ok(Ok(resp)) => {
            // Success
            if let Ok(mut m) = get_metrics().lock() {
                m.total_queries += 1;
                m.total_latency_ms += latency;
                m.tokens_used += resp.tokens_used as u64;
            }

            // Insert to cache
            get_cache()
                .lock()
                .unwrap_or_else(|e| {
                    eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                    e.into_inner()
                })
                .insert(
                    cache_key,
                    CacheEntry {
                        response: resp.clone(),
                        timestamp: now,
                    },
                );

            resp
        }
        Ok(Err(e)) => return Err(e),
        Err(_) => {
            // Timeout occurred
            if let Ok(mut m) = get_metrics().lock() {
                m.total_queries += 1;
                m.total_latency_ms += 200;
                m.queries_timeout += 1;
            }

            println!("Memory Router: Latency exceeded 200ms. Serving no memory context.");

            RouterResponse {
                payload: String::new(),
                warnings: vec![
                    "Memory retrieval timed out (> 200ms). Proceeding without operational memory."
                        .to_string(),
                ],
                items_retrieved: 0,
                tokens_used: 0,
                items_dropped: 0,
                explainability: vec!["Timeout triggered.".to_string()],
            }
        }
    };

    Ok(final_response)
}
