use crate::governance::gatekeeper::GovernanceGate;
use crate::db::migration_check::verify_migration_sequence;
use anyhow::Result;

pub async fn run_bootstrap_checks() -> Result<()> {
    // 1. Verify Database Integrity
    verify_migration_sequence("migrations/")?;
    
    // 2. Initialize Governance
    let _gate = GovernanceGate::new("governance/HASHES.json")?;
    
    // 3. Log Status
    println!("System bootstrap checks passed. Integrity verified.");
    
    Ok(())
}