#[derive(Serialize)]
pub struct GovernanceFile {
    pub name: String,
    pub path: String,
    pub size: usize,
    pub content: Option<String>,
    pub is_valid: bool,
    pub error_message: Option<String>,
    pub modified_at: Option<String>,
}

#[derive(Serialize)]
pub struct GovernanceState {
    pub path: String,
    pub exists: bool,
    pub is_valid: bool,
    pub files: Vec<GovernanceFile>,
    pub total_size: usize,
    pub hash: Option<String>,
    pub error_message: Option<String>,
    pub total_scanned: usize,
    pub valid_count: usize,
    pub invalid_count: usize,
    pub last_success_timestamp: Option<String>,
    pub last_failure_timestamp: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct GovernanceHealth {
    last_success_timestamp: Option<String>,
    last_failure_timestamp: Option<String>,
}

#[tauri::command]
pub fn get_governance_state() -> Result<GovernanceState, String> {
    let governance_dir = dirs::home_dir()
        .ok_or_else(|| "Could not resolve home directory".to_string())?
        .join(".more_ai")
        .join("governance");

    let path_str = governance_dir.to_string_lossy().to_string();

    let health_path = dirs::home_dir()
        .unwrap()
        .join(".more_ai")
        .join("governance_health.json");

    let mut health = GovernanceHealth::default();
    if let Ok(content) = fs::read_to_string(&health_path) {
        if let Ok(parsed) = serde_json::from_str::<GovernanceHealth>(&content) {
            health = parsed;
        }
    }

    if !governance_dir.exists() || !governance_dir.is_dir() {
        return Ok(GovernanceState {
            path: path_str,
            exists: false,
            is_valid: false,
            files: vec![],
            total_size: 0,
            hash: None,
            error_message: Some("Governance folder missing or invalid. Execution blocked. Please create ~/.more_ai/governance".to_string()),
            total_scanned: 0,
            valid_count: 0,
            invalid_count: 0,
            last_success_timestamp: health.last_success_timestamp,
            last_failure_timestamp: health.last_failure_timestamp,
        });
    }

    let read_result = fs::read_dir(&governance_dir);
    if let Err(e) = read_result {
        return Ok(GovernanceState {
            path: path_str,
            exists: true,
            is_valid: false,
            files: vec![],
            total_size: 0,
            hash: None,
            error_message: Some(format!("Failed to read governance folder: {}", e)),
            total_scanned: 0,
            valid_count: 0,
            invalid_count: 0,
            last_success_timestamp: health.last_success_timestamp,
            last_failure_timestamp: health.last_failure_timestamp,
        });
    }

    let mut entries: Vec<PathBuf> = read_result.unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && p.extension().map_or(false, |ext| ext == "md"))
        .collect();

    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    let mut files = Vec::new();
    let mut total_size = 0;
    let mut hasher = Sha256::new();
    let mut valid_count = 0;
    let mut invalid_count = 0;

    for path in entries {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        
        let modified_at = fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: chrono::DateTime<chrono::Utc> = t.into();
                dt.to_rfc3339()
            });

        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                invalid_count += 1;
                files.push(GovernanceFile {
                    name,
                    path: path.to_string_lossy().to_string(),
                    size: 0,
                    content: None,
                    is_valid: false,
                    error_message: Some(format!("Unreadable file: {}", e)),
                    modified_at,
                });
                continue;
            }
        };

        if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
            invalid_count += 1;
            files.push(GovernanceFile {
                name,
                path: path.to_string_lossy().to_string(),
                size: bytes.len(),
                content: None,
                is_valid: false,
                error_message: Some("UTF-16 detected. Convert to UTF-8 without BOM.".to_string()),
                modified_at,
            });
            continue;
        }

        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            invalid_count += 1;
            files.push(GovernanceFile {
                name,
                path: path.to_string_lossy().to_string(),
                size: bytes.len(),
                content: None,
                is_valid: false,
                error_message: Some("UTF-8 BOM detected. Convert to UTF-8 without BOM.".to_string()),
                modified_at,
            });
            continue;
        }

        let content = match String::from_utf8(bytes.clone()) {
            Ok(c) => c,
            Err(_) => {
                invalid_count += 1;
                files.push(GovernanceFile {
                    name,
                    path: path.to_string_lossy().to_string(),
                    size: bytes.len(),
                    content: None,
                    is_valid: false,
                    error_message: Some("Invalid UTF-8. Convert to UTF-8 without BOM.".to_string()),
                    modified_at,
                });
                continue;
            }
        };

        valid_count += 1;
        total_size += content.len();
        
        hasher.update(name.as_bytes());
        hasher.update(content.as_bytes());

        files.push(GovernanceFile {
            name,
            path: path.to_string_lossy().to_string(),
            size: content.len(),
            content: Some(content),
            is_valid: true,
            error_message: None,
            modified_at,
        });
    }

    let is_valid = invalid_count == 0 && valid_count > 0;
    
    let now = chrono::Utc::now().to_rfc3339();
    if is_valid {
        health.last_success_timestamp = Some(now.clone());
    } else {
        health.last_failure_timestamp = Some(now.clone());
    }

    if let Ok(json) = serde_json::to_string(&health) {
        let _ = fs::write(&health_path, json);
    }

    let total_scanned = files.len();
    let final_hash = if is_valid { Some(format!("{:x}", hasher.finalize())) } else { None };

    Ok(GovernanceState {
        path: path_str,
        exists: true,
        is_valid,
        files,
        total_size,
        hash: final_hash,
        error_message: if !is_valid { Some("Governance validation failed. See file details.".to_string()) } else { None },
        total_scanned,
        valid_count,
        invalid_count,
        last_success_timestamp: health.last_success_timestamp,
        last_failure_timestamp: health.last_failure_timestamp,
    })
}
