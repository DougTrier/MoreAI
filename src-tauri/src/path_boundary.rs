use std::path::{Component, Path, PathBuf};

fn normalize_lexically(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn canonical_root(root: &Path) -> Result<PathBuf, String> {
    let canonical = root.canonicalize().map_err(|e| {
        format!(
            "Cannot resolve approved workspace root '{}': {e}",
            root.display()
        )
    })?;
    if !canonical.is_dir() {
        return Err(format!(
            "Approved workspace root '{}' is not a directory",
            canonical.display()
        ));
    }
    Ok(canonical)
}

fn candidate_within_root(root: &Path, requested: &Path) -> Result<(PathBuf, PathBuf), String> {
    let root = canonical_root(root)?;
    let requested_is_absolute = requested.is_absolute();
    let candidate = if requested_is_absolute {
        requested.to_path_buf()
    } else {
        root.join(requested)
    };
    let normalized = normalize_lexically(&candidate);
    // Windows canonical roots use the extended-path prefix (`\\?\`) while a
    // caller-provided absolute path may not. Absolute paths are proven against
    // the canonical root below after resolving the existing file or parent.
    if !requested_is_absolute && !normalized.starts_with(&root) {
        return Err(format!(
            "Path boundary violation: '{}' is outside the approved workspace",
            requested.display()
        ));
    }
    Ok((root, normalized))
}

pub fn resolve_existing_within_root(root: &Path, requested: &Path) -> Result<PathBuf, String> {
    let (root, candidate) = candidate_within_root(root, requested)?;
    let canonical = candidate
        .canonicalize()
        .map_err(|e| format!("Cannot resolve path '{}': {e}", candidate.display()))?;
    if !canonical.starts_with(&root) {
        return Err(format!(
            "Path boundary violation: '{}' escapes the approved workspace",
            requested.display()
        ));
    }
    Ok(canonical)
}

pub fn resolve_write_within_root(root: &Path, requested: &Path) -> Result<PathBuf, String> {
    let (root, candidate) = candidate_within_root(root, requested)?;
    let mut existing = candidate.as_path();
    while !existing.exists() {
        existing = existing.parent().ok_or_else(|| {
            format!(
                "Cannot find an existing parent for requested path '{}'",
                requested.display()
            )
        })?;
    }
    let canonical_existing = existing
        .canonicalize()
        .map_err(|e| format!("Cannot resolve parent '{}': {e}", existing.display()))?;
    if !canonical_existing.starts_with(&root) {
        return Err(format!(
            "Path boundary violation: '{}' escapes the approved workspace",
            requested.display()
        ));
    }
    let suffix = candidate
        .strip_prefix(existing)
        .map_err(|_| "Cannot resolve requested path suffix".to_string())?;
    Ok(canonical_existing.join(suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("more-ai-path-boundary-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn write_path_allows_new_file_inside_root() {
        let root = temp_root();
        let resolved = resolve_write_within_root(&root, Path::new("nested/new.txt")).unwrap();
        assert!(resolved.starts_with(root.canonicalize().unwrap()));
        assert!(resolved.ends_with(Path::new("nested/new.txt")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn write_path_allows_absolute_new_file_inside_root() {
        let root = temp_root();
        let resolved = resolve_write_within_root(&root, &root.join("absolute.txt")).unwrap();
        assert!(resolved.starts_with(root.canonicalize().unwrap()));
        assert!(resolved.ends_with("absolute.txt"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn write_path_rejects_parent_escape_for_new_file() {
        let root = temp_root();
        let result = resolve_write_within_root(&root, Path::new("../outside.txt"));
        assert!(result.is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn existing_path_rejects_parent_escape() {
        let root = temp_root();
        let outside = root
            .parent()
            .unwrap()
            .join(format!("outside-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&outside, "outside").unwrap();
        let result = resolve_existing_within_root(&root, &outside);
        assert!(result.is_err());
        std::fs::remove_file(outside).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
