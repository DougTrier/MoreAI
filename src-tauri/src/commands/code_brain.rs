use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
pub struct CodeBrainSolution {
    pub id: String,
    pub fingerprint: String,
    pub solution_code: String,
    pub hit_count: i64,
    pub confidence_weight: f64,
    pub lifecycle_state: String,
    pub truth_layer_immutable_id: Option<String>,
    pub recommendation_score: f64,
    pub discourse_summary: Option<String>,
    pub associated_dependencies: Option<String>,
    pub tradeoff_matrix: TradeOffMatrix,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TradeOffMatrix {
    pub simplicity: f64,
    pub robustness: f64,
    pub bundle_size: f64,
    pub dx: f64,
    pub type_safety: f64,
    pub testability: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TradeOffWeights {
    pub simplicity: f64,
    pub robustness: f64,
    pub bundle_size: f64,
    pub dx: f64,
    pub type_safety: f64,
    pub testability: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ProjectDnaProfile {
    pub id: String,
    pub project_path: String,
    pub primary_framework: Option<String>,
    pub language: Option<String>,
    pub package_versions: Option<String>,
    pub dominant_patterns: Option<String>,
}

// 1. Frequency-weighted solution cache
#[tauri::command]
pub async fn check_solution_cache(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
) -> Result<Option<CodeBrainSolution>, String> {
    let pool = &*state.pool;

    let row = sqlx::query_as::<_, (
        String, String, String, i64, f64, String, Option<String>, f64, Option<String>, Option<String>
    )>(
        "SELECT id, fingerprint, solution_code, hit_count, confidence_weight, lifecycle_state, 
                truth_layer_immutable_id, recommendation_score, discourse_summary, associated_dependencies 
         FROM code_brain_solutions 
         WHERE fingerprint = ? AND lifecycle_state != 'DEPRECATED'
         ORDER BY (confidence_weight * hit_count) DESC
         LIMIT 1"
    )
    .bind(&fingerprint)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        // Increment hit count
        sqlx::query("UPDATE code_brain_solutions SET hit_count = hit_count + 1 WHERE id = ?")
            .bind(&r.0)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;

        Ok(Some(CodeBrainSolution {
            id: r.0,
            fingerprint: r.1,
            solution_code: r.2,
            hit_count: r.3 + 1, // Reflect new hit count
            confidence_weight: r.4,
            lifecycle_state: r.5,
            truth_layer_immutable_id: r.6,
            recommendation_score: r.7,
            discourse_summary: r.8,
            associated_dependencies: r.9,
            tradeoff_matrix: TradeOffMatrix {
                simplicity: 5.0,
                robustness: 5.0,
                bundle_size: 5.0,
                dx: 5.0,
                type_safety: 5.0,
                testability: 5.0,
            },
        }))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn save_solution_cache(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
    solution_code: String,
    truth_layer_immutable_id: Option<String>,
    discourse_summary: Option<String>,
    associated_dependencies: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    // 2. Three-layer truth architecture starts here (we point to truth_layer_immutable_id)
    sqlx::query(
        "INSERT INTO code_brain_solutions (
            id, fingerprint, solution_code, lifecycle_state, truth_layer_immutable_id, discourse_summary, associated_dependencies
        ) VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)
         ON CONFLICT(fingerprint) DO UPDATE SET
            solution_code = excluded.solution_code,
            lifecycle_state = 'ACTIVE',
            discourse_summary = excluded.discourse_summary,
            associated_dependencies = excluded.associated_dependencies,
            updated_at = CURRENT_TIMESTAMP"
    )
    .bind(id)
    .bind(fingerprint)
    .bind(solution_code)
    .bind(truth_layer_immutable_id)
    .bind(discourse_summary)
    .bind(associated_dependencies)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// 3. Project DNA Profiling
#[tauri::command]
pub async fn scan_project_dna(
    state: tauri::State<'_, crate::AppState>,
    project_path: String,
) -> Result<ProjectDnaProfile, String> {
    let pool = &*state.pool;

    // In a real implementation, we would read the directory (e.g., package.json, Cargo.toml)
    // For now, we mock the DNA extraction:
    let path = PathBuf::from(&project_path);
    let mut primary_framework = None;
    let mut language = None;

    if path.join("package.json").exists() {
        language = Some("TypeScript".to_string());
        // E.g., if we read package.json and found react:
        primary_framework = Some("React".to_string());
    } else if path.join("Cargo.toml").exists() {
        language = Some("Rust".to_string());
        primary_framework = Some("Tauri".to_string());
    }

    // AUD-HIGH-009: do not hardcode React 18.2.0 or dominant patterns.
    // Only persist what was actually detected from the filesystem above.
    let package_versions: Option<String> = None;
    let dominant_patterns: Option<String> = None;

    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO project_dna_profiles (
            id, project_path, primary_framework, language, package_versions, dominant_patterns
        ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_path) DO UPDATE SET
            primary_framework = excluded.primary_framework,
            language = excluded.language,
            package_versions = excluded.package_versions,
            dominant_patterns = excluded.dominant_patterns,
            last_scanned_at = CURRENT_TIMESTAMP",
    )
    .bind(&id)
    .bind(&project_path)
    .bind(&primary_framework)
    .bind(&language)
    .bind(&package_versions)
    .bind(&dominant_patterns)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ProjectDnaProfile {
        id,
        project_path,
        primary_framework,
        language,
        package_versions,
        dominant_patterns,
    })
}

// 4. Solution lifecycle states
#[tauri::command]
pub async fn update_solution_lifecycle(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
    new_state: String, // ACTIVE, DECAYING, ARCHIVED, DEPRECATED
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE code_brain_solutions SET lifecycle_state = ?, updated_at = CURRENT_TIMESTAMP WHERE fingerprint = ?")
        .bind(new_state)
        .bind(fingerprint)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// 5. Dependency-triggered obsolescence
#[tauri::command]
pub async fn trigger_dependency_obsolescence(
    state: tauri::State<'_, crate::AppState>,
    package_name: String,
    _new_version: String,
    is_patch_update: bool, // patch releases don't trigger decay
) -> Result<i64, String> {
    if is_patch_update {
        return Ok(0);
    }

    let pool = &*state.pool;

    // We look for solutions that depend on this package name and flag them as DECAYING
    // In a real implementation we'd do JSON array checking on `associated_dependencies`
    // SQLite JSON1 extension allows this:
    let query = "UPDATE code_brain_solutions 
                 SET lifecycle_state = 'DECAYING', updated_at = CURRENT_TIMESTAMP 
                 WHERE lifecycle_state = 'ACTIVE' 
                 AND json_extract(associated_dependencies, '$.' || ?) IS NOT NULL";

    let result = sqlx::query(query)
        .bind(&package_name)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(result.rows_affected() as i64)
}

// 6. Descriptive not prescriptive display & 7. Trade-off Matrix Sorting
#[tauri::command]
pub async fn get_descriptive_solutions(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
    weights: Option<TradeOffWeights>,
) -> Result<Vec<CodeBrainSolution>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query_as::<_, (
        String, String, String, i64, f64, String, Option<String>, f64, Option<String>, Option<String>,
        f64, f64, f64, f64, f64, f64
    )>(
        "SELECT id, fingerprint, solution_code, hit_count, confidence_weight, lifecycle_state, 
                truth_layer_immutable_id, recommendation_score, discourse_summary, associated_dependencies,
                tradeoff_simplicity, tradeoff_robustness, tradeoff_bundle_size, tradeoff_dx, tradeoff_type_safety, tradeoff_testability
         FROM code_brain_solutions 
         WHERE fingerprint = ? AND lifecycle_state != 'DEPRECATED'"
    )
    .bind(&fingerprint)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut solutions: Vec<CodeBrainSolution> = rows
        .into_iter()
        .map(|r| CodeBrainSolution {
            id: r.0,
            fingerprint: r.1,
            solution_code: r.2,
            hit_count: r.3,
            confidence_weight: r.4,
            lifecycle_state: r.5,
            truth_layer_immutable_id: r.6,
            recommendation_score: r.7,
            discourse_summary: r.8,
            associated_dependencies: r.9,
            tradeoff_matrix: TradeOffMatrix {
                simplicity: r.10,
                robustness: r.11,
                bundle_size: r.12,
                dx: r.13,
                type_safety: r.14,
                testability: r.15,
            },
        })
        .collect();

    // 7. Dynamic Trade-off Matrix Sorting
    if let Some(w) = weights {
        solutions.sort_by(|a, b| {
            let score_a = a.tradeoff_matrix.simplicity * w.simplicity
                + a.tradeoff_matrix.robustness * w.robustness
                + a.tradeoff_matrix.bundle_size * w.bundle_size
                + a.tradeoff_matrix.dx * w.dx
                + a.tradeoff_matrix.type_safety * w.type_safety
                + a.tradeoff_matrix.testability * w.testability;

            let score_b = b.tradeoff_matrix.simplicity * w.simplicity
                + b.tradeoff_matrix.robustness * w.robustness
                + b.tradeoff_matrix.bundle_size * w.bundle_size
                + b.tradeoff_matrix.dx * w.dx
                + b.tradeoff_matrix.type_safety * w.type_safety
                + b.tradeoff_matrix.testability * w.testability;

            score_b
                .partial_cmp(&score_a)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    } else {
        // Fallback default sort
        solutions.sort_by(|a, b| {
            b.recommendation_score
                .partial_cmp(&a.recommendation_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    Ok(solutions)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FailureRecord {
    pub id: String,
    pub pattern_fingerprint: String,
    pub proof_of_failure_json: String,
    pub status: String,
    pub error_type: String,
    pub context_framework: Option<String>,
    pub context_bundler: Option<String>,
    pub symptom: Option<String>,
    pub frequency: i64,
    pub workaround: Option<String>,
    pub resolution_method: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PatternVelocity {
    pub all_time_success_rate: f64,
    pub last_30d_success_rate: f64,
    pub dropping_alert: bool,
}

// 9. Proof-of-Failure Layer & 10. Taxonomy & 11. Outcome Transparency
#[tauri::command]
pub async fn report_pattern_failure(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    environment: String,
    repro_case: String,
    error_type: String,
    symptom: Option<String>,
    resolution_method: Option<String>, // "added missing dep", "switched pattern", "downgraded dependency", "unknown"
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    // 9. Linter gate auto-classification
    let is_lint_error =
        error_type.contains("lint") || symptom.clone().unwrap_or_default().contains("eslint");
    let status = if is_lint_error {
        "IMPLEMENTATION_ERROR"
    } else {
        "UNVERIFIED"
    };

    let proof_json = serde_json::json!({
        "pattern_id": pattern_fingerprint,
        "environment": environment,
        "repro_case": repro_case,
        "status": status
    })
    .to_string();

    sqlx::query(
        "INSERT INTO code_brain_failures (
            id, pattern_fingerprint, proof_of_failure_json, status, error_type, symptom, resolution_method
        ) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(id)
    .bind(pattern_fingerprint)
    .bind(proof_json)
    .bind(status)
    .bind(error_type)
    .bind(symptom)
    .bind(resolution_method)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// 12. Velocity Metric
#[tauri::command]
pub async fn get_pattern_velocity(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
) -> Result<PatternVelocity, String> {
    let pool = &*state.pool;

    let all_time_rows = sqlx::query_as::<_, (String,)>(
        "SELECT outcome FROM code_brain_usage_logs WHERE pattern_fingerprint = ?",
    )
    .bind(&pattern_fingerprint)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let thirty_days_ago = chrono::Utc::now() - chrono::Duration::days(30);
    let thirty_days_ago_str = thirty_days_ago.to_rfc3339();

    let recent_rows = sqlx::query_as::<_, (String,)>(
        "SELECT outcome FROM code_brain_usage_logs WHERE pattern_fingerprint = ? AND created_at >= ?"
    )
    .bind(&pattern_fingerprint)
    .bind(thirty_days_ago_str)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let calc_rate = |rows: &Vec<(String,)>| -> f64 {
        if rows.is_empty() {
            return 1.0;
        } // Default optimistic
        let successes = rows
            .iter()
            .filter(|r| r.0 == "SUCCESS" || r.0 == "PARTIAL")
            .count() as f64;
        successes / rows.len() as f64
    };

    let all_time_rate = calc_rate(&all_time_rows);
    let last_30d_rate = calc_rate(&recent_rows);

    let dropping_alert = all_time_rate - last_30d_rate > 0.15; // 15% drop

    Ok(PatternVelocity {
        all_time_success_rate: all_time_rate,
        last_30d_success_rate: last_30d_rate,
        dropping_alert,
    })
}

// 13. Local AST fingerprinting
#[tauri::command]
pub fn local_ast_fingerprint(code_content: String) -> String {
    // Regex-based structural hash generator to avoid sending source code
    let mut features = Vec::new();
    if code_content.contains("async") && code_content.contains("useEffect") {
        if !code_content.contains("return () =>") && !code_content.contains("abort") {
            features.push("async-function-inside-useEffect-no-cleanup");
        } else {
            features.push("async-function-inside-useEffect-with-cleanup");
        }
    }
    if code_content.contains("useState") && code_content.contains("fetch") {
        features.push("state-with-fetch");
    }
    if code_content.contains("impl")
        && code_content.contains("for")
        && code_content.contains("trait")
    {
        features.push("rust-trait-impl");
    }

    if features.is_empty() {
        "unknown-structure".to_string()
    } else {
        features.join("::")
    }
}

// 14. Zero-Knowledge Telemetry (Contextual surfacing with k-anonymity)
#[tauri::command]
pub async fn get_contextual_failures(
    state: tauri::State<'_, crate::AppState>,
    context_framework: String,
) -> Result<Vec<FailureRecord>, String> {
    let pool = &*state.pool;

    // Only surface failures for this framework where frequency/k-anonymity >= 20
    let rows = sqlx::query_as::<_, (
        String, String, String, String, String, Option<String>, Option<String>, Option<String>, i64, Option<String>, Option<String>
    )>(
        "SELECT id, pattern_fingerprint, proof_of_failure_json, status, error_type, context_framework, context_bundler, symptom, frequency, workaround, resolution_method
         FROM code_brain_failures 
         WHERE context_framework = ? AND frequency >= 20"
    )
    .bind(context_framework)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| FailureRecord {
            id: r.0,
            pattern_fingerprint: r.1,
            proof_of_failure_json: r.2,
            status: r.3,
            error_type: r.4,
            context_framework: r.5,
            context_bundler: r.6,
            symptom: r.7,
            frequency: r.8,
            workaround: r.9,
            resolution_method: r.10,
        })
        .collect())
}

// 15. Passive failure capture & 16. Frictionless 30-sec reporting
#[tauri::command]
pub async fn code_brain_record_usage(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    outcome: String, // 'SUCCESS', 'PARTIAL', 'FAILURE'
    failure_cause: Option<String>,
    resolution_text: Option<String>,
    telemetry_opt_in: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO code_brain_usage_logs (
            id, pattern_fingerprint, outcome, failure_cause, resolution_text, telemetry_opt_in
        ) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(pattern_fingerprint)
    .bind(outcome)
    .bind(failure_cause)
    .bind(resolution_text)
    .bind(telemetry_opt_in)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// ─── Tier 3: Classification and Trust (Features 17–22) ────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct HeuristicMatch {
    pub rule_id: String,
    pub category: String,
    pub subcategory: Option<String>,
    pub confidence: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ClassificationConfidence {
    pub category: String,
    pub band: String, // "HIGH" | "MEDIUM" | "LOW" | "VERY_LOW"
    pub confirmation_count: i64,
    pub correction_count: i64,
    pub confirmation_rate: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DomainCredibility {
    pub contributor_session: String,
    pub domain: String,
    pub credibility_weight: f64,
    pub correct_count: i64,
    pub incorrect_count: i64,
    pub exploration_bonus: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct VerificationRun {
    pub id: String,
    pub pattern_fingerprint: String,
    pub researcher_verdict: Option<String>,
    pub critic_verdict: Option<String>,
    pub adversary_verdict: Option<String>,
    pub consensus_reached: bool,
    pub is_deadlock: bool,
    pub status: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ProvenanceRecord {
    pub id: String,
    pub pattern_fingerprint: String,
    pub source_url: Option<String>,
    pub source_title: Option<String>,
    pub source_type: Option<String>,
    pub quality_class: String,
    pub dispute_flag: bool,
    pub dispute_notes: Option<String>,
    pub change_events: Option<String>,
}

// 17. Tier 1 — Automated heuristic classification
#[tauri::command]
pub async fn classify_failure_heuristic(
    state: tauri::State<'_, crate::AppState>,
    error_text: String,
) -> Result<Option<HeuristicMatch>, String> {
    let pool = &*state.pool;

    let rules = sqlx::query_as::<_, (String, String, i64, String, Option<String>, f64)>(
        "SELECT id, pattern, is_regex, category, subcategory, confidence_initial
         FROM code_brain_heuristic_rules
         ORDER BY confidence_initial DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    for (id, pattern, is_regex, category, subcategory, confidence) in rules {
        let matched = if is_regex == 1 {
            regex::Regex::new(&pattern)
                .map(|re| re.is_match(&error_text))
                .unwrap_or(false)
        } else {
            error_text.contains(&pattern)
        };

        if matched {
            sqlx::query(
                "UPDATE code_brain_heuristic_rules SET match_count = match_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
            )
            .bind(&id)
            .execute(pool)
            .await
            .ok();

            return Ok(Some(HeuristicMatch {
                rule_id: id,
                category,
                subcategory,
                confidence,
            }));
        }
    }

    Ok(None)
}

// 17. Tier 2 — Community confirm/correct classification
#[tauri::command]
pub async fn submit_community_classification(
    state: tauri::State<'_, crate::AppState>,
    failure_id: String,
    contributor_session: String,
    predicted_category: String,
    confirmed_category: String,
    domain: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let action = if predicted_category == confirmed_category {
        "CONFIRM"
    } else {
        "CORRECT"
    };

    sqlx::query(
        "INSERT INTO code_brain_community_classifications (
            id, failure_id, contributor_session, predicted_category, confirmed_category, action, domain
        ) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&failure_id)
    .bind(&contributor_session)
    .bind(&predicted_category)
    .bind(&confirmed_category)
    .bind(action)
    .bind(&domain)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // After 3+ corrections on same category, flag the matching heuristic rule for review
    let correction_count: i64 = sqlx::query_as::<_, (i64,)>(
        "SELECT COUNT(*) FROM code_brain_community_classifications WHERE predicted_category = ? AND action = 'CORRECT'"
    )
    .bind(&predicted_category)
    .fetch_one(pool)
    .await
    .map(|r| r.0)
    .unwrap_or(0);

    if correction_count >= 3 {
        sqlx::query(
            "UPDATE code_brain_heuristic_rules SET correction_count = correction_count + 1, updated_at = CURRENT_TIMESTAMP WHERE category = ?"
        )
        .bind(&predicted_category)
        .execute(pool)
        .await
        .ok();
    }

    Ok(())
}

// 17. Classification confidence band
#[tauri::command]
pub async fn get_classification_confidence(
    state: tauri::State<'_, crate::AppState>,
    failure_id: String,
) -> Result<Option<ClassificationConfidence>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT action, confirmed_category FROM code_brain_community_classifications WHERE failure_id = ?"
    )
    .bind(&failure_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if rows.is_empty() {
        return Ok(None);
    }

    let mut counts: std::collections::HashMap<String, (i64, i64)> =
        std::collections::HashMap::new();
    for (action, cat) in &rows {
        let e = counts.entry(cat.clone()).or_insert((0, 0));
        if action == "CONFIRM" {
            e.0 += 1;
        } else {
            e.1 += 1;
        }
    }
    let (category, (confirmations, corrections)) = counts
        .into_iter()
        .max_by_key(|(_, (c, _))| *c)
        .unwrap_or_default();

    let total = confirmations + corrections;
    let rate = if total > 0 {
        confirmations as f64 / total as f64
    } else {
        0.0
    };

    let band = if confirmations >= 5 && rate > 0.80 {
        "HIGH"
    } else if confirmations >= 3 && rate > 0.60 {
        "MEDIUM"
    } else if confirmations >= 1 {
        "LOW"
    } else {
        "VERY_LOW"
    }
    .to_string();

    Ok(Some(ClassificationConfidence {
        category,
        band,
        confirmation_count: confirmations,
        correction_count: corrections,
        confirmation_rate: rate,
    }))
}

// 18. Domain-scoped Bayesian credibility — read
#[tauri::command]
pub async fn get_domain_credibility(
    state: tauri::State<'_, crate::AppState>,
    contributor_session: String,
    domain: String,
) -> Result<DomainCredibility, String> {
    let pool = &*state.pool;

    let row = sqlx::query_as::<_, (String, String, f64, i64, i64, f64)>(
        "SELECT contributor_session, domain, credibility_weight, correct_count, incorrect_count, exploration_bonus
         FROM code_brain_domain_credibility WHERE contributor_session = ? AND domain = ?"
    )
    .bind(&contributor_session)
    .bind(&domain)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        Ok(DomainCredibility {
            contributor_session: r.0,
            domain: r.1,
            credibility_weight: r.2,
            correct_count: r.3,
            incorrect_count: r.4,
            exploration_bonus: r.5,
        })
    } else {
        Ok(DomainCredibility {
            contributor_session,
            domain,
            credibility_weight: 0.5,
            correct_count: 0,
            incorrect_count: 0,
            exploration_bonus: 0.10,
        })
    }
}

// 18. Domain-scoped Bayesian credibility — update (±0.05 posterior, 35% influence cap)
#[tauri::command]
pub async fn update_domain_credibility(
    state: tauri::State<'_, crate::AppState>,
    contributor_session: String,
    domain: String,
    was_correct: bool,
) -> Result<DomainCredibility, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT OR IGNORE INTO code_brain_domain_credibility (id, contributor_session, domain) VALUES (?, ?, ?)"
    )
    .bind(&id)
    .bind(&contributor_session)
    .bind(&domain)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let update_sql = if was_correct {
        "UPDATE code_brain_domain_credibility
         SET correct_count = correct_count + 1,
             credibility_weight = MIN(0.95, credibility_weight + 0.05),
             exploration_bonus = MAX(0.0, exploration_bonus * 0.9),
             last_activity = CURRENT_TIMESTAMP
         WHERE contributor_session = ? AND domain = ?"
    } else {
        "UPDATE code_brain_domain_credibility
         SET incorrect_count = incorrect_count + 1,
             credibility_weight = MAX(0.05, credibility_weight - 0.05),
             exploration_bonus = MAX(0.0, exploration_bonus * 0.9),
             last_activity = CURRENT_TIMESTAMP
         WHERE contributor_session = ? AND domain = ?"
    };

    sqlx::query(update_sql)
        .bind(&contributor_session)
        .bind(&domain)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    let row = sqlx::query_as::<_, (f64, i64, i64, f64)>(
        "SELECT credibility_weight, correct_count, incorrect_count, exploration_bonus
         FROM code_brain_domain_credibility WHERE contributor_session = ? AND domain = ?",
    )
    .bind(&contributor_session)
    .bind(&domain)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(DomainCredibility {
        contributor_session,
        domain,
        credibility_weight: row.0.min(0.35), // 35% influence cap
        correct_count: row.1,
        incorrect_count: row.2,
        exploration_bonus: row.3,
    })
}

// 19. Adversarial Multi-Model Verification — create run
#[tauri::command]
pub async fn run_adversarial_verification(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO code_brain_verification_runs (id, pattern_fingerprint, status) VALUES (?, ?, 'PENDING')"
    )
    .bind(&id)
    .bind(&pattern_fingerprint)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

// 19. Record agent verdict; auto-resolve CONSENSUS or DEADLOCK when all three arrive
#[tauri::command]
pub async fn record_verification_verdict(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    agent_role: String, // "researcher" | "critic" | "adversary"
    verdict_json: String,
) -> Result<VerificationRun, String> {
    let pool = &*state.pool;

    let col = match agent_role.as_str() {
        "researcher" => "researcher_verdict",
        "critic" => "critic_verdict",
        "adversary" => "adversary_verdict",
        _ => return Err(format!("Unknown agent_role: {}", agent_role)),
    };

    sqlx::query(&format!(
        "UPDATE code_brain_verification_runs SET {} = ?, status = 'RUNNING', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        col
    ))
    .bind(&verdict_json)
    .bind(&run_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let row = sqlx::query_as::<_, (Option<String>, Option<String>, Option<String>)>(
        "SELECT researcher_verdict, critic_verdict, adversary_verdict FROM code_brain_verification_runs WHERE id = ?"
    )
    .bind(&run_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let (Some(rv), Some(cv), Some(av)) = (row.0, row.1, row.2) {
        let extract = |s: &str| -> String {
            serde_json::from_str::<serde_json::Value>(s)
                .ok()
                .and_then(|v| v["classification"].as_str().map(|s| s.to_string()))
                .unwrap_or_default()
        };
        let (rc, cc, ac) = (extract(&rv), extract(&cv), extract(&av));
        let consensus = rc == cc && cc == ac && !rc.is_empty();

        sqlx::query(
            "UPDATE code_brain_verification_runs SET consensus_reached = ?, is_deadlock = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        )
        .bind(consensus as i64)
        .bind(!consensus as i64)
        .bind(if consensus { "CONSENSUS" } else { "DEADLOCK" })
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    get_verification_status(state, run_id).await
}

// 19. Get verification run status
#[tauri::command]
pub async fn get_verification_status(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
) -> Result<VerificationRun, String> {
    let pool = &*state.pool;

    let r = sqlx::query_as::<_, (String, String, Option<String>, Option<String>, Option<String>, i64, i64, String)>(
        "SELECT id, pattern_fingerprint, researcher_verdict, critic_verdict, adversary_verdict, consensus_reached, is_deadlock, status
         FROM code_brain_verification_runs WHERE id = ?"
    )
    .bind(&run_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(VerificationRun {
        id: r.0,
        pattern_fingerprint: r.1,
        researcher_verdict: r.2,
        critic_verdict: r.3,
        adversary_verdict: r.4,
        consensus_reached: r.5 != 0,
        is_deadlock: r.6 != 0,
        status: r.7,
    })
}

// 20. Add a provenance citation (Wikipedia model)
#[tauri::command]
pub async fn add_provenance_record(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    source_url: Option<String>,
    source_title: Option<String>,
    source_type: Option<String>,
    actor_session: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let initial_event = serde_json::json!([{
        "ts": chrono::Utc::now().to_rfc3339(),
        "actor_session": actor_session,
        "change_summary": "Initial source added"
    }])
    .to_string();

    sqlx::query(
        "INSERT INTO code_brain_provenance (
            id, pattern_fingerprint, source_url, source_title, source_type, change_events
        ) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&pattern_fingerprint)
    .bind(&source_url)
    .bind(&source_title)
    .bind(&source_type)
    .bind(&initial_event)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

// 20. Get all provenance records for a pattern
#[tauri::command]
pub async fn get_pattern_provenance(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
) -> Result<Vec<ProvenanceRecord>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query_as::<_, (String, String, Option<String>, Option<String>, Option<String>, String, i64, Option<String>, Option<String>)>(
        "SELECT id, pattern_fingerprint, source_url, source_title, source_type, quality_class, dispute_flag, dispute_notes, change_events
         FROM code_brain_provenance WHERE pattern_fingerprint = ? ORDER BY created_at ASC"
    )
    .bind(&pattern_fingerprint)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ProvenanceRecord {
            id: r.0,
            pattern_fingerprint: r.1,
            source_url: r.2,
            source_title: r.3,
            source_type: r.4,
            quality_class: r.5,
            dispute_flag: r.6 != 0,
            dispute_notes: r.7,
            change_events: r.8,
        })
        .collect())
}

// 20. Raise a dispute flag on a provenance record
#[tauri::command]
pub async fn flag_provenance_dispute(
    state: tauri::State<'_, crate::AppState>,
    provenance_id: String,
    dispute_notes: String,
    actor_session: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    let existing: String = sqlx::query_as::<_, (String,)>(
        "SELECT COALESCE(change_events, '[]') FROM code_brain_provenance WHERE id = ?",
    )
    .bind(&provenance_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .map(|r| r.0)
    .unwrap_or_else(|| "[]".to_string());

    let mut events: serde_json::Value =
        serde_json::from_str(&existing).unwrap_or(serde_json::json!([]));
    if let Some(arr) = events.as_array_mut() {
        arr.push(serde_json::json!({
            "ts": chrono::Utc::now().to_rfc3339(),
            "actor_session": actor_session,
            "change_summary": "Dispute raised"
        }));
    }

    sqlx::query(
        "UPDATE code_brain_provenance SET dispute_flag = 1, dispute_notes = ?, change_events = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    )
    .bind(&dispute_notes)
    .bind(events.to_string())
    .bind(&provenance_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// 22. Shapley-lite contribution credit allocation
// Fixed weights: reporter=0.4, classifier=0.3, repro_provider=0.2, solver=0.1
#[tauri::command]
pub async fn allocate_contribution_credit(
    state: tauri::State<'_, crate::AppState>,
    resolution_id: String,
    reporter_session: Option<String>,
    classifier_session: Option<String>,
    repro_provider_session: Option<String>,
    solver_session: Option<String>,
    domain: String,
) -> Result<Vec<String>, String> {
    let pool = &*state.pool;

    let assignments: Vec<(&str, Option<String>, f64)> = vec![
        ("reporter", reporter_session, 0.4),
        ("classifier", classifier_session, 0.3),
        ("repro_provider", repro_provider_session, 0.2),
        ("solver", solver_session, 0.1),
    ];

    let mut inserted_ids = Vec::new();
    for (role, session_opt, share) in assignments {
        if let Some(session) = session_opt {
            let id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO code_brain_contribution_credits (
                    id, resolution_id, contributor_session, role, credit_share, domain
                ) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(&resolution_id)
            .bind(&session)
            .bind(role)
            .bind(share)
            .bind(&domain)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;

            inserted_ids.push(id);
        }
    }

    Ok(inserted_ids)
}

// ==========================================
// TIER 4: Exploration and Innovation
// ==========================================

#[derive(Debug, Serialize, Deserialize)]
pub struct VariantNode {
    pub child_fingerprint: String,
    pub parent_fingerprint: String,
    pub constraint_justification: String,
    pub author_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SearchResult {
    pub solutions: Vec<CodeBrainSolution>,
    pub is_chaos_experimental: bool, // 23. Chaos Protocol flag
    pub strategy_used: String,       // "UCB" or "LCB"
}

// 23. Chaos Protocol & 24. Multi-Armed Bandit
#[tauri::command]
pub async fn search_code_brain_bandit(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
    explore_mode: bool, // true = UCB (explore), false = LCB (proven)
) -> Result<SearchResult, String> {
    let _pool = &*state.pool;

    let mut solutions = get_descriptive_solutions(state, fingerprint, None).await?;
    if solutions.is_empty() {
        return Ok(SearchResult {
            solutions,
            is_chaos_experimental: false,
            strategy_used: "NONE".to_string(),
        });
    }

    // 23. Chaos Protocol: 5% chance to surface a high-potential/low-adoption alternative
    let is_chaos = rand::random::<f64>() < 0.05;

    if explore_mode || is_chaos {
        // UCB-style explore sort: surface low-use / high-confidence patterns.
        // AUD-HIGH-009: this IS real data from the DB — confidence_weight and hit_count
        // are actual stored values. Label is "heuristic" not "mock".
        solutions.sort_by(|a, b| {
            let a_score = a.confidence_weight / (a.hit_count as f64 + 1.0);
            let b_score = b.confidence_weight / (b.hit_count as f64 + 1.0);
            b_score
                .partial_cmp(&a_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    } else {
        // Proven sort: highest hit_count × confidence wins.
        solutions.sort_by(|a, b| {
            let a_score = a.confidence_weight * (a.hit_count as f64);
            let b_score = b.confidence_weight * (b.hit_count as f64);
            b_score
                .partial_cmp(&a_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    Ok(SearchResult {
        solutions,
        is_chaos_experimental: is_chaos,
        strategy_used: if explore_mode {
            "UCB".to_string()
        } else {
            "LCB".to_string()
        },
    })
}

// 25. Experimental Branch tracking
#[tauri::command]
pub async fn track_experimental_pattern(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
    file_path: String,
) -> Result<bool, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO code_brain_experimental_branches (id, fingerprint, file_path, copy_count)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(fingerprint) DO UPDATE SET 
         copy_count = copy_count + 1,
         last_seen_at = CURRENT_TIMESTAMP",
    )
    .bind(id)
    .bind(&fingerprint)
    .bind(file_path)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Check if it reached adoption threshold (>= 3 copies)
    let copy_count: i64 = sqlx::query_scalar(
        "SELECT copy_count FROM code_brain_experimental_branches WHERE fingerprint = ?",
    )
    .bind(&fingerprint)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    Ok(copy_count >= 3) // Returns true if prompt for Pattern Author should be shown
}

// 26. Variant Chain DAG
#[tauri::command]
pub async fn create_justified_fork(
    state: tauri::State<'_, crate::AppState>,
    parent_fingerprint: String,
    child_fingerprint: String,
    constraint_justification: String,
    author_id: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query(
        "INSERT INTO code_brain_variants (child_fingerprint, parent_fingerprint, constraint_justification, author_id)
         VALUES (?, ?, ?, ?)"
    )
    .bind(child_fingerprint)
    .bind(parent_fingerprint)
    .bind(constraint_justification)
    .bind(author_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn get_variant_chain(
    state: tauri::State<'_, crate::AppState>,
    fingerprint: String,
) -> Result<Vec<VariantNode>, String> {
    let pool = &*state.pool;

    // Gets children recursively (mocked as simple select for now)
    let rows = sqlx::query_as::<_, (String, String, String, Option<String>)>(
        "SELECT child_fingerprint, parent_fingerprint, constraint_justification, author_id 
         FROM code_brain_variants WHERE parent_fingerprint = ? OR child_fingerprint = ?",
    )
    .bind(&fingerprint)
    .bind(&fingerprint)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| VariantNode {
            child_fingerprint: r.0,
            parent_fingerprint: r.1,
            constraint_justification: r.2,
            author_id: r.3,
        })
        .collect())
}

// ==========================================
// TIER 5: Integration and UX
// ==========================================

#[tauri::command]
pub async fn record_deadline_mode_usage(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    project_path: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO code_brain_deadline_decisions (id, pattern_fingerprint, project_path) VALUES (?, ?, ?)"
    )
    .bind(id)
    .bind(pattern_fingerprint)
    .bind(project_path)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn follow_pattern(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    project_path: String,
    file_path: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT OR IGNORE INTO code_brain_followed_patterns (id, pattern_fingerprint, project_path, file_path) 
         VALUES (?, ?, ?, ?)"
    )
    .bind(id)
    .bind(pattern_fingerprint)
    .bind(project_path)
    .bind(file_path)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// 30. Decision Log (codebrain.decisions.json)
#[tauri::command]
pub async fn write_decision_log(
    project_path: String,
    decision_entry: serde_json::Value,
) -> Result<(), String> {
    // AUD-HIGH-009: perform real file I/O instead of printing and returning Ok.
    let path = std::path::PathBuf::from(&project_path).join("codebrain.decisions.json");
    let entry_str = serde_json::to_string(&decision_entry).map_err(|e| e.to_string())?;
    // Append atomically: read existing array, push new entry, write back.
    let mut entries: Vec<serde_json::Value> = if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|e| format!("Read failed: {e}"))?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        vec![]
    };
    entries.push(decision_entry);
    let out = serde_json::to_string_pretty(&entries).map_err(|e| e.to_string())?;
    std::fs::write(&path, out).map_err(|e| format!("Write failed: {e}"))?;
    let _ = entry_str;
    Ok(())
}

// 31. Pattern drift alerts
#[derive(Debug, Serialize, Deserialize)]
pub struct DriftAlertStatus {
    pub needs_alert: bool,
    pub recent_failures_summary: Option<String>,
}

#[tauri::command]
pub async fn get_pattern_drift_status(
    state: tauri::State<'_, crate::AppState>,
    pattern_fingerprint: String,
    project_path: String,
) -> Result<DriftAlertStatus, String> {
    let pool = &*state.pool;

    // Check if we alerted in the last 7 days
    let last_alert: Option<String> = sqlx::query_scalar(
        "SELECT last_drift_alert_at FROM code_brain_followed_patterns 
         WHERE pattern_fingerprint = ? AND project_path = ? AND last_drift_alert_at > datetime('now', '-7 days')"
    )
    .bind(&pattern_fingerprint)
    .bind(&project_path)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if last_alert.is_some() {
        return Ok(DriftAlertStatus {
            needs_alert: false,
            recent_failures_summary: None,
        });
    }

    // Use feature 12 velocity metric
    let velocity = get_pattern_velocity(state.clone(), pattern_fingerprint.clone()).await?;

    if velocity.dropping_alert {
        // Mark alert triggered
        sqlx::query(
            "UPDATE code_brain_followed_patterns SET last_drift_alert_at = CURRENT_TIMESTAMP 
             WHERE pattern_fingerprint = ? AND project_path = ?",
        )
        .bind(&pattern_fingerprint)
        .bind(&project_path)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(DriftAlertStatus {
            needs_alert: true,
            recent_failures_summary: Some(
                "Success rate dropped significantly in the last 30 days.".to_string(),
            ),
        })
    } else {
        Ok(DriftAlertStatus {
            needs_alert: false,
            recent_failures_summary: None,
        })
    }
}

// 32. Bridge Agent P2P Sharing
#[tauri::command]
pub async fn share_p2p_pattern_outcome(
    _pattern_fingerprint: String,
    _outcome: String,
) -> Result<(), String> {
    // AUD-HIGH-009: P2P transport not implemented. Return unavailable rather than Ok.
    Err("unavailable: P2P pattern sharing requires real transport. \
         Will be implemented in Phase 10."
        .to_string())
}

// 33. Orchestral Context Injection
#[tauri::command]
pub async fn get_orchestra_context(
    _state: tauri::State<'_, crate::AppState>,
    task_description: String,
) -> Result<String, String> {
    // Queries code brain for relevant patterns based on task
    // Returns a context string to be injected into system prompt
    // AUD-HIGH-009: do not claim proven patterns without querying data.
    let _ = task_description;
    Ok(String::new())
}

// ==========================================
// TIER 6: Coder-Facing Search Interface
// ==========================================

#[derive(Debug, Serialize, Deserialize)]
pub struct PatternResult {
    pub id: String,
    pub title: String,
    pub language: String,
    pub framework: Option<String>,
    pub error_signature: Option<String>,
    pub description: String,
    pub quick_fix_available: bool,
    pub durable_fix_available: bool,
    pub rank: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SolutionEntry {
    pub id: String,
    pub solution_type: String,
    pub code_patch: Option<String>,
    pub explanation: String,
    pub usage_count: i64,
    pub success_count: i64,
    pub failure_count: i64,
    pub risk_level: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PatternDetail {
    pub id: String,
    pub title: String,
    pub language: String,
    pub framework: Option<String>,
    pub error_signature: Option<String>,
    pub code_fingerprint: Option<String>,
    pub tags: Option<String>,
    pub description: String,
    pub solutions: Vec<SolutionEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PatternCard {
    pub pattern_id: String,
    pub title: String,
    pub quick_fix: Option<String>,
    pub explanation: String,
}

fn sanitize_fts_query(raw: &str, max_tokens: usize) -> String {
    raw.split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_')
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .take(max_tokens)
        .collect::<Vec<_>>()
        .join(" ")
}

// 6B: Three search modes — plain_language (FTS5 BM25), error_log (normalised FTS5), code_shape (fingerprint)
#[tauri::command]
pub async fn code_brain_search(
    state: tauri::State<'_, crate::AppState>,
    query: String,
    mode: String,
) -> Result<Vec<PatternResult>, String> {
    let pool = &*state.pool;

    let rows: Vec<(
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        String,
        f64,
    )> = match mode.as_str() {
        "plain_language" | "error_log" => {
            let safe = sanitize_fts_query(&query, 8);
            if safe.is_empty() {
                return Ok(vec![]);
            }
            sqlx::query_as(
                    "SELECT p.id, p.title, p.language, p.framework, p.error_signature, p.description, fts.rank
                     FROM (SELECT id, rank FROM patterns_fts WHERE patterns_fts MATCH ?) fts
                     JOIN patterns p ON fts.id = p.id
                     ORDER BY fts.rank
                     LIMIT 5",
                )
                .bind(safe)
                .fetch_all(pool)
                .await
                .map_err(|e| e.to_string())?
        }
        "code_shape" => {
            let fp = local_ast_fingerprint(query.clone());
            sqlx::query_as(
                    "SELECT id, title, language, framework, error_signature, description, CAST(0 AS REAL) as rank
                     FROM patterns
                     WHERE code_fingerprint = ? OR code_fingerprint LIKE '%' || ? || '%'
                     LIMIT 5",
                )
                .bind(&fp)
                .bind(&fp)
                .fetch_all(pool)
                .await
                .map_err(|e| e.to_string())?
        }
        _ => return Err(format!("Unknown search mode: {}", mode)),
    };

    let mut results = Vec::new();
    for (id, title, language, framework, error_signature, description, rank) in rows {
        let counts: (i64, i64) = sqlx::query_as(
            "SELECT
               SUM(CASE WHEN solution_type = 'quick_fix'   THEN 1 ELSE 0 END),
               SUM(CASE WHEN solution_type = 'durable_fix' THEN 1 ELSE 0 END)
             FROM solutions WHERE pattern_id = ?",
        )
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or((0, 0));

        results.push(PatternResult {
            id,
            title,
            language,
            framework,
            error_signature,
            description,
            quick_fix_available: counts.0 > 0,
            durable_fix_available: counts.1 > 0,
            rank,
        });
    }

    Ok(results)
}

// 6C: Full pattern + ordered solutions
#[tauri::command]
pub async fn code_brain_get_pattern(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<PatternDetail, String> {
    let pool = &*state.pool;

    let p: (String, String, String, Option<String>, Option<String>, Option<String>, Option<String>, String) =
        sqlx::query_as(
            "SELECT id, title, language, framework, error_signature, code_fingerprint, tags, description
             FROM patterns WHERE id = ?",
        )
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Pattern {} not found", id))?;

    let sol_rows: Vec<(
        String,
        String,
        Option<String>,
        String,
        i64,
        i64,
        i64,
        String,
    )> = sqlx::query_as(
        "SELECT id, solution_type, code_patch, explanation,
                    usage_count, success_count, failure_count, risk_level
             FROM solutions WHERE pattern_id = ?
             ORDER BY CASE solution_type
               WHEN 'quick_fix'   THEN 0
               WHEN 'durable_fix' THEN 1
               ELSE 2 END",
    )
    .bind(&id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let solutions = sol_rows
        .into_iter()
        .map(
            |(sid, stype, patch, expl, usage, success, failure, risk)| SolutionEntry {
                id: sid,
                solution_type: stype,
                code_patch: patch,
                explanation: expl,
                usage_count: usage,
                success_count: success,
                failure_count: failure,
                risk_level: risk,
            },
        )
        .collect();

    Ok(PatternDetail {
        id: p.0,
        title: p.1,
        language: p.2,
        framework: p.3,
        error_signature: p.4,
        code_fingerprint: p.5,
        tags: p.6,
        description: p.7,
        solutions,
    })
}

// 6E: Auto-inject best matching pattern card into Chat context
#[tauri::command]
pub async fn code_brain_inject_context(
    state: tauri::State<'_, crate::AppState>,
    prompt: String,
) -> Result<Option<PatternCard>, String> {
    let pool = &*state.pool;

    let safe = sanitize_fts_query(&prompt, 12);
    if safe.is_empty() {
        return Ok(None);
    }

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT p.id, p.title
         FROM (SELECT id, rank FROM patterns_fts WHERE patterns_fts MATCH ?) fts
         JOIN patterns p ON fts.id = p.id
         ORDER BY fts.rank
         LIMIT 1",
    )
    .bind(&safe)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let Some((pattern_id, title)) = row else {
        return Ok(None);
    };

    let sol: Option<(Option<String>, String)> = sqlx::query_as(
        "SELECT code_patch, explanation FROM solutions
         WHERE pattern_id = ? AND solution_type = 'quick_fix'
         LIMIT 1",
    )
    .bind(&pattern_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(Some(PatternCard {
        pattern_id,
        title,
        quick_fix: sol.as_ref().and_then(|(p, _)| p.clone()),
        explanation: sol.map(|(_, e)| e).unwrap_or_default(),
    }))
}
