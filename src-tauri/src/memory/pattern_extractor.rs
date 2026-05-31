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

    pub fn extract_candidates(
        _events: &[String],
        _rules: &[ExtractionRule],
    ) -> Vec<ExtractedPattern> {
        // AUD-MED-004 Phase 3: extraction deferred to Phase 10.
        // Previous implementation generated demonstration values regardless of event content.
        // Returning empty until real rule-specific extraction is implemented.
        vec![]
    }
}
