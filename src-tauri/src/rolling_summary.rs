use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
pub struct RollingSummary {
    #[serde(default)]
    pub durable_facts: Vec<String>,
    #[serde(default)]
    pub decisions: Vec<String>,
    #[serde(default)]
    pub constraints: Vec<String>,
    #[serde(default)]
    pub goals: Vec<String>,
    #[serde(default)]
    pub named_systems: Vec<String>,
    #[serde(default)]
    pub accepted_architecture: Vec<String>,
    #[serde(default)]
    pub rejected_options: Vec<String>,
    #[serde(default)]
    pub open_questions: Vec<String>,
}

impl RollingSummary {
    pub fn extract_from_turn(&mut self, text: &str) {
        let sentences: Vec<&str> = text.split(|c| c == '.' || c == '\n').collect();
        for sentence in sentences {
            let s = sentence.trim().to_lowercase();
            if s.is_empty() {
                continue;
            }
            let original = sentence.trim().to_string();

            if s.contains("we decided")
                || s.contains("agreed")
                || s.contains("the decision is")
                || s.contains("we will use")
            {
                self.decisions.push(original.clone());
            }
            if s.contains("the goal is")
                || s.contains("we want to")
                || s.contains("we need to")
                || s.contains("the objective")
            {
                self.goals.push(original.clone());
            }
            if s.contains("must")
                || s.contains("cannot")
                || s.contains("required")
                || s.contains("constraint")
                || s.contains("limitation")
            {
                self.constraints.push(original.clone());
            }
            if s.contains("not using")
                || s.contains("rejected")
                || s.contains("we won't")
                || s.contains("decided against")
            {
                self.rejected_options.push(original.clone());
            }
            // Add named systems proxy via capitalization heuristic
            if original.contains(".rs")
                || original.contains(".ts")
                || original.contains(".tsx")
                || original.contains(".py")
            {
                let words: Vec<&str> = original.split_whitespace().collect();
                for w in words {
                    if w.contains('.') && w.len() > 3 {
                        let clean = w
                            .trim_matches(|c: char| {
                                !c.is_alphanumeric() && c != '.' && c != '_' && c != '-'
                            })
                            .to_string();
                        if !clean.is_empty() && !self.named_systems.contains(&clean) {
                            self.named_systems.push(clean);
                        }
                    }
                }
            }
        }

        let cap = |vec: &mut Vec<String>| {
            if vec.len() > 20 {
                vec.drain(0..vec.len() - 20);
            }
        };
        cap(&mut self.decisions);
        cap(&mut self.goals);
        cap(&mut self.constraints);
        cap(&mut self.rejected_options);
        cap(&mut self.named_systems);
    }

    pub fn to_context_string(&self) -> String {
        let mut out = String::new();
        out.push_str("=== ROLLING SUMMARY ===\n");
        if !self.goals.is_empty() {
            out.push_str("Goals:\n");
            for g in &self.goals {
                out.push_str(&format!("- {}\n", g));
            }
        }
        if !self.decisions.is_empty() {
            out.push_str("Decisions:\n");
            for d in &self.decisions {
                out.push_str(&format!("- {}\n", d));
            }
        }
        if !self.constraints.is_empty() {
            out.push_str("Constraints:\n");
            for c in &self.constraints {
                out.push_str(&format!("- {}\n", c));
            }
        }
        if !self.rejected_options.is_empty() {
            out.push_str("Rejected Options:\n");
            for r in &self.rejected_options {
                out.push_str(&format!("- {}\n", r));
            }
        }
        if !self.named_systems.is_empty() {
            out.push_str("Named Systems:\n");
            for n in &self.named_systems {
                out.push_str(&format!("- {}\n", n));
            }
        }
        out.push_str("=======================\n");
        out
    }
}
