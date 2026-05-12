// AOIL Subsystem 20: Workflow Pattern Extraction Engine
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum RuleType {
    SequenceRule,
    FrequencyRule,
    PreferenceRule,
    AvoidanceRule,
    TimingRule,
    GovernanceRule,
    CorrectionRule,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExtractionRule {
    pub rule_type: RuleType,
    pub name: String,
    pub enabled: bool,
    pub threshold: Option<u32>,
    pub time_window_sec: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExtractedPatternExplanation {
    pub rule_type: RuleType,
    pub matched_events: Vec<String>,
    pub time_window_sec: u32,
    pub frequency_count: u32,
    pub human_readable_reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExtractedPattern {
    pub pattern_key: String,
    pub pattern_value: String,
    pub confidence: f64,
    pub source_events: Vec<String>,
    pub explanation: ExtractedPatternExplanation,
    pub pollution_suspect: bool,
    pub contradicted_governance_rules: u32,
}

pub struct PatternExtractor;

impl PatternExtractor {
    pub fn bootstrap_confidence() -> f64 {
        // Subsystem 20: Confidence bootstrapping - New pattern starts at confidence = 0.30
        0.30
    }

    pub fn extract_candidates(events: &[String], rules: &[ExtractionRule]) -> Vec<ExtractedPattern> {
        let mut candidates = Vec::new();
        // Stub: In reality, we'd apply the 7 core extraction rule types to the clean event stream
        
        for rule in rules {
            if !rule.enabled { continue; }
            
            // Example stub extraction for demonstration
            if events.len() >= rule.threshold.unwrap_or(1) as usize {
                candidates.push(ExtractedPattern {
                    pattern_key: format!("detected_{}", rule.name),
                    pattern_value: "Extracted value based on rule".to_string(),
                    confidence: Self::bootstrap_confidence(),
                    source_events: events.to_vec(),
                    explanation: ExtractedPatternExplanation {
                        rule_type: rule.rule_type.clone(),
                        matched_events: events.to_vec(),
                        time_window_sec: rule.time_window_sec.unwrap_or(3600),
                        frequency_count: events.len() as u32,
                        human_readable_reason: format!(
                            "Pattern extracted via {:?} because {} events occurred within {} seconds.",
                            rule.rule_type, events.len(), rule.time_window_sec.unwrap_or(3600)
                        ),
                    },
                    // Risk 1 Mitigation: Pollution Detection Heuristics
                    // Flag burst > 20 in 60 seconds
                    pollution_suspect: events.len() > 20 && rule.time_window_sec.unwrap_or(3600) <= 60,
                    // Stub for checking governance rules, here we mock it as 0 unless testing
                    contradicted_governance_rules: 0,
                });
            }
        }
        candidates
    }
}
