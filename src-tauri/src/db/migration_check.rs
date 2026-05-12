use std::fs;
use std::path::Path;
use anyhow::{Result, anyhow};

pub fn verify_migration_sequence(migrations_dir: &str) -> Result<()> {
    let mut entries: Vec<u32> = fs::read_dir(migrations_dir)?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            name.split('_').next()?.parse::<u32>().ok()
        })
        .collect();

    entries.sort();
    
    // Check for gaps
    for window in entries.windows(2) {
        if window[1] != window[0] + 1 {
            return Err(anyhow!(
                "Migration sequence gap detected between {} and {}",
                window[0], window[1]
            ));
        }
    }
    
    Ok(())
}