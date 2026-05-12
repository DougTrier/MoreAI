use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use anyhow::{Result, anyhow};

#[derive(Serialize, Deserialize)]
pub struct HashRegistry {
    pub manifests: HashMap<String, String>,
}

pub struct GovernanceGate {
    registry: HashRegistry,
}

impl GovernanceGate {
    pub fn new(hash_path: &str) -> Result<Self> {
        let content = fs::read_to_string(hash_path)?;
        let registry: HashRegistry = serde_json::from_str(&content)?;
        Ok(GovernanceGate { registry })
    }

    pub fn verify_execution(&self, component_id: &str, current_hash: &str) -> Result<()> {
        match self.registry.manifests.get(component_id) {
            Some(expected_hash) if expected_hash == current_hash => Ok(()),
            _ => Err(anyhow!("Governance violation: Hash mismatch for {}", component_id)),
        }
    }
}