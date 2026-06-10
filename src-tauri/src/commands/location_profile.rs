//! location_profile.rs - Per-user location profile storage
//!
//! This stores user-entered home ZIP/city/state/timezone in the OS user app-data
//! directory, never in the project repository or install directory.

use super::location_geocode::{
    clean_text, country_profile_value, geocode_location, state_profile_value, GeocodeLookup,
};
use std::path::PathBuf;
use std::time::Duration;
use tauri::Manager;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationProfile {
    pub home_zip: String,
    pub city: String,
    pub state: String,
    #[serde(default)]
    pub country: String,
    pub timezone: String,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    pub allow_precise_storage: bool,
    pub saved_at: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationProfileInput {
    pub home_zip: String,
    pub city: String,
    pub state: String,
    #[serde(default)]
    pub country: String,
    pub timezone: String,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    pub allow_precise_storage: bool,
}

fn location_profile_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?
        .join("location_profile.json"))
}

fn clean_field(value: &str, max_len: usize) -> String {
    clean_text(Some(value), max_len).unwrap_or_default()
}

fn normalize_zip(value: &str) -> Result<String, String> {
    let clean = value.trim();
    if clean.is_empty() {
        return Ok(String::new());
    }
    let valid = regex::Regex::new(r"^\d{5}(?:-\d{4})?$")
        .map_err(|e| e.to_string())?
        .is_match(clean);
    if !valid {
        return Err("Home ZIP must be five digits, optionally followed by -####.".to_string());
    }
    Ok(clean.to_string())
}

fn normalize_coordinates(
    latitude: Option<f64>,
    longitude: Option<f64>,
) -> Result<(Option<f64>, Option<f64>), String> {
    match (latitude, longitude) {
        (Some(lat), Some(lon)) => {
            if !lat.is_finite() || !lon.is_finite() {
                return Err("Latitude and longitude must be finite numbers.".to_string());
            }
            if !(-90.0..=90.0).contains(&lat) {
                return Err("Latitude must be between -90 and 90.".to_string());
            }
            if !(-180.0..=180.0).contains(&lon) {
                return Err("Longitude must be between -180 and 180.".to_string());
            }
            Ok((Some(lat), Some(lon)))
        }
        (None, None) => Ok((None, None)),
        _ => Err("Latitude and longitude must be saved together.".to_string()),
    }
}

fn normalize_profile(input: LocationProfileInput) -> Result<LocationProfile, String> {
    let home_zip = normalize_zip(&input.home_zip)?;
    let city = clean_field(&input.city, 80);
    let has_location_fields =
        !home_zip.is_empty() || !city.is_empty() || !clean_field(&input.state, 40).is_empty();
    let country = country_profile_value(Some(&input.country), has_location_fields);
    let state = state_profile_value(Some(&input.state), &country);
    let (latitude, longitude) = normalize_coordinates(input.latitude, input.longitude)?;
    let profile = LocationProfile {
        home_zip,
        city,
        state,
        country,
        timezone: clean_field(&input.timezone, 80),
        latitude,
        longitude,
        allow_precise_storage: input.allow_precise_storage,
        saved_at: chrono::Utc::now().to_rfc3339(),
    };

    if profile.home_zip.is_empty()
        && profile.city.is_empty()
        && profile.state.is_empty()
        && profile.country.is_empty()
        && profile.timezone.is_empty()
    {
        return Err("Add at least one location field before saving.".to_string());
    }
    Ok(profile)
}

async fn validate_profile_coordinates(
    mut profile: LocationProfile,
) -> Result<LocationProfile, String> {
    if profile.latitude.is_some() && profile.longitude.is_some() {
        return Ok(profile);
    }

    let lookup = GeocodeLookup::new(
        Some(&profile.city),
        Some(&profile.state),
        Some(&profile.home_zip),
        Some(&profile.country),
        None,
    );
    if !lookup.has_geocodable_fields() {
        return Ok(profile);
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("More AI by Trier OS location-profile geocoder")
        .build()
        .map_err(|e| format!("location validation client could not start: {e}"))?;
    let Some(resolved) = geocode_location(&client, &lookup).await? else {
        return Ok(profile);
    };

    profile.latitude = Some(resolved.latitude);
    profile.longitude = Some(resolved.longitude);
    if let Some(timezone) = resolved.timezone {
        profile.timezone = timezone;
    }
    if profile.city.is_empty() {
        if let Some(city) = resolved.city {
            profile.city = city;
        }
    }
    if profile.state.is_empty() {
        if let Some(state) = resolved.state {
            profile.state = state;
        }
    }
    if profile.country.is_empty() {
        if let Some(country) = resolved.country_code {
            profile.country = country;
        }
    }
    Ok(profile)
}

#[tauri::command]
pub fn get_location_profile(app: tauri::AppHandle) -> Result<Option<LocationProfile>, String> {
    let path = location_profile_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let data = std::fs::read_to_string(&path)
        .map_err(|e| format!("Could not read location profile: {e}"))?;
    let profile = serde_json::from_str::<LocationProfile>(&data)
        .map_err(|e| format!("Could not parse location profile: {e}"))?;
    Ok(Some(profile))
}

#[tauri::command]
pub async fn save_location_profile(
    app: tauri::AppHandle,
    profile: LocationProfileInput,
) -> Result<LocationProfile, String> {
    let path = location_profile_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create app data dir: {e}"))?;
    }
    let normalized = validate_profile_coordinates(normalize_profile(profile)?).await?;
    let json = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("Could not save location profile: {e}"))?;
    Ok(normalized)
}

#[tauri::command]
pub fn clear_location_profile(app: tauri::AppHandle) -> Result<(), String> {
    let path = location_profile_path(&app)?;
    if path.exists() {
        std::fs::remove_file(&path)
            .map_err(|e| format!("Could not clear location profile: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_location_profile_storage_path(app: tauri::AppHandle) -> Result<String, String> {
    let path = location_profile_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create app data dir: {e}"))?;
    }
    Ok(path.to_string_lossy().into_owned())
}
