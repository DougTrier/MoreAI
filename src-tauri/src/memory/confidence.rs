// AOIL Subsystem 17: Confidence Scoring System
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct ConfidenceWeights {
    pub freq: f64,
    pub recency: f64,
    pub success: f64,
    pub gov_alignment: f64,
}

impl Default for ConfidenceWeights {
    fn default() -> Self {
        Self {
            freq: 0.25,
            recency: 0.30,
            success: 0.30,
            gov_alignment: 0.15,
        }
    }
}

pub enum ConfidenceBand {
    High,       // >= 0.85
    Medium,     // 0.60 - 0.84
    Low,        // 0.30 - 0.59
    VeryLow,    // 0.10 - 0.29
    Archive,    // < 0.10
}

impl ConfidenceBand {
    pub fn from_score(score: f64) -> Self {
        if score >= 0.85 {
            ConfidenceBand::High
        } else if score >= 0.60 {
            ConfidenceBand::Medium
        } else if score >= 0.30 {
            ConfidenceBand::Low
        } else if score >= 0.10 {
            ConfidenceBand::VeryLow
        } else {
            ConfidenceBand::Archive
        }
    }

    pub fn to_label(&self) -> &'static str {
        match self {
            ConfidenceBand::High => "HIGH",
            ConfidenceBand::Medium => "MEDIUM",
            ConfidenceBand::Low => "LOW",
            ConfidenceBand::VeryLow => "VERY LOW",
            ConfidenceBand::Archive => "ARCHIVE",
        }
    }

    pub fn to_display_color(&self) -> &'static str {
        match self {
            ConfidenceBand::High => "Green",
            ConfidenceBand::Medium => "Yellow",
            ConfidenceBand::Low => "Orange",
            ConfidenceBand::VeryLow => "Red",
            ConfidenceBand::Archive => "Grey",
        }
    }
}

pub struct ConfidenceEngine;

impl ConfidenceEngine {
    pub fn compute_confidence(
        weights: &ConfidenceWeights,
        frequency_normalized: f64,
        recency_factor: f64,
        success_count: u64,
        total_uses: u64,
        governance_alignment: f64,
    ) -> f64 {
        let max_total_uses = if total_uses == 0 { 1 } else { total_uses };
        let success_ratio = (success_count as f64) / (max_total_uses as f64);
        
        let score = (weights.freq * frequency_normalized) +
                    (weights.recency * recency_factor) +
                    (weights.success * success_ratio) +
                    (weights.gov_alignment * governance_alignment);
        
        score.clamp(0.0, 1.0)
    }

    pub fn decay_step(current_confidence: f64, elapsed_days: f64, lambda: Option<f64>) -> f64 {
        let l = lambda.unwrap_or(0.023); // default 50% decay in 30 days
        let new_confidence = current_confidence * std::f64::consts::E.powf(-l * elapsed_days);
        new_confidence.clamp(0.0, 1.0)
    }

    pub fn apply_ceiling(score: f64, layer: &str) -> f64 {
        // Risk 2: Adaptive Stagnation mitigation
        match layer {
            "PersonalWorkflow" => score.min(0.95),
            "ProjectMemory" => score.min(0.90),
            _ => score.min(0.99), // Never 1.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_confidence_formula_deterministic() {
        let weights = ConfidenceWeights::default();
        let score1 = ConfidenceEngine::compute_confidence(&weights, 1.0, 1.0, 10, 10, 1.0);
        let score2 = ConfidenceEngine::compute_confidence(&weights, 1.0, 1.0, 10, 10, 1.0);
        assert_eq!(score1, score2, "Formula must be deterministic");
        assert_eq!(score1, 1.0);
    }

    #[test]
    fn test_confidence_bands() {
        assert_eq!(ConfidenceBand::from_score(0.9).to_label(), "HIGH");
        assert_eq!(ConfidenceBand::from_score(0.7).to_label(), "MEDIUM");
        assert_eq!(ConfidenceBand::from_score(0.4).to_label(), "LOW");
        assert_eq!(ConfidenceBand::from_score(0.2).to_label(), "VERY LOW");
        assert_eq!(ConfidenceBand::from_score(0.05).to_label(), "ARCHIVE");
    }

    #[test]
    fn test_decay_math() {
        let initial = 1.0;
        let elapsed_days = 30.0;
        let new_conf = ConfidenceEngine::decay_step(initial, elapsed_days, None);
        // Approx 0.5015
        assert!((new_conf - 0.5015).abs() < 0.01);
    }
}
