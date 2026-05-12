// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/brand_memory.rs — Phase 10 Brand Memory
//! ==========================================================
//! Manages persistent brand profiles (colors, tone, logo) used
//! across campaign executions.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct BrandProfile {
    pub brand_id: String,
    pub name: String,
    pub tone: String,
    pub colors: Vec<String>,
    pub logo_path: Option<String>,
}

#[tauri::command]
pub fn get_brand_profile(brand_id: String) -> Result<BrandProfile, String> {
    Ok(BrandProfile {
        brand_id: brand_id.clone(),
        name: "Prairie Farms".to_string(),
        tone: "upbeat".to_string(),
        colors: vec!["#0055A4".to_string(), "#FFFFFF".to_string()],
        logo_path: Some("/assets/prairie_logo.png".to_string()),
    })
}
