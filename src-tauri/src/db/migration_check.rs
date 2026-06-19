use anyhow::{anyhow, Result};
use std::collections::BTreeMap;
use std::fs;

pub fn verify_migration_sequence(migrations_dir: &str) -> Result<()> {
    let mut versions: BTreeMap<u32, String> = BTreeMap::new();

    for entry in fs::read_dir(migrations_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".sql") {
            continue;
        }

        let Some(prefix) = name.split('_').next() else {
            return Err(anyhow!("Migration file '{name}' is missing a numeric prefix"));
        };
        let version = prefix
            .parse::<u32>()
            .map_err(|_| anyhow!("Migration file '{name}' has a non-numeric prefix"))?;

        if let Some(existing) = versions.insert(version, name.clone()) {
            return Err(anyhow!(
                "Duplicate migration version {version:04}: '{existing}' and '{name}'"
            ));
        }
    }

    // SQLx tracks migrations by version and checksum, so historical gaps are
    // safe and documented in migrations/MIGRATION_GAPS.md. Duplicates are not.
    Ok(())
}
