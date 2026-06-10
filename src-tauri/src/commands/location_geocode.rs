//! Shared Open-Meteo geocoding helpers for saved profiles and live weather.

use serde_json::Value;

const US_STATES: &[(&str, &str)] = &[
    ("AL", "Alabama"),
    ("AK", "Alaska"),
    ("AZ", "Arizona"),
    ("AR", "Arkansas"),
    ("CA", "California"),
    ("CO", "Colorado"),
    ("CT", "Connecticut"),
    ("DE", "Delaware"),
    ("FL", "Florida"),
    ("GA", "Georgia"),
    ("HI", "Hawaii"),
    ("ID", "Idaho"),
    ("IL", "Illinois"),
    ("IN", "Indiana"),
    ("IA", "Iowa"),
    ("KS", "Kansas"),
    ("KY", "Kentucky"),
    ("LA", "Louisiana"),
    ("ME", "Maine"),
    ("MD", "Maryland"),
    ("MA", "Massachusetts"),
    ("MI", "Michigan"),
    ("MN", "Minnesota"),
    ("MS", "Mississippi"),
    ("MO", "Missouri"),
    ("MT", "Montana"),
    ("NE", "Nebraska"),
    ("NV", "Nevada"),
    ("NH", "New Hampshire"),
    ("NJ", "New Jersey"),
    ("NM", "New Mexico"),
    ("NY", "New York"),
    ("NC", "North Carolina"),
    ("ND", "North Dakota"),
    ("OH", "Ohio"),
    ("OK", "Oklahoma"),
    ("OR", "Oregon"),
    ("PA", "Pennsylvania"),
    ("RI", "Rhode Island"),
    ("SC", "South Carolina"),
    ("SD", "South Dakota"),
    ("TN", "Tennessee"),
    ("TX", "Texas"),
    ("UT", "Utah"),
    ("VT", "Vermont"),
    ("VA", "Virginia"),
    ("WA", "Washington"),
    ("WV", "West Virginia"),
    ("WI", "Wisconsin"),
    ("WY", "Wyoming"),
    ("DC", "District of Columbia"),
];

#[derive(Debug, Clone)]
pub struct GeocodeLookup {
    pub city: Option<String>,
    pub state: Option<String>,
    pub zip: Option<String>,
    pub country: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GeocodedLocation {
    pub latitude: f64,
    pub longitude: f64,
    pub label: String,
    pub timezone: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country_code: Option<String>,
    pub confidence: String,
}

pub fn clean_text(value: Option<&str>, max_len: usize) -> Option<String> {
    value
        .map(|v| v.split_whitespace().collect::<Vec<_>>().join(" "))
        .map(|v| v.trim().chars().take(max_len).collect::<String>())
        .filter(|v| !v.is_empty())
}

pub fn normalize_country_code(value: Option<&str>) -> Option<String> {
    let clean = clean_text(value, 40)?;
    let lower = clean.to_lowercase().replace('.', "");
    match lower.as_str() {
        "us" | "usa" | "u s" | "united states" | "united states of america" => {
            Some("US".to_string())
        }
        _ if clean.chars().count() == 2 => Some(clean.to_uppercase()),
        _ => None,
    }
}

pub fn country_profile_value(value: Option<&str>, has_location_fields: bool) -> String {
    let cleaned = clean_text(value, 40);
    normalize_country_code(value)
        .or_else(|| (cleaned.is_none() && has_location_fields).then(|| "US".to_string()))
        .unwrap_or_else(|| cleaned.unwrap_or_default())
}

pub fn state_profile_value(value: Option<&str>, country: &str) -> String {
    let Some(clean) = clean_text(value, 40) else {
        return String::new();
    };
    if country.eq_ignore_ascii_case("US") {
        if let Some(abbr) = us_state_abbr(&clean) {
            return abbr.to_string();
        }
        return clean.to_uppercase();
    }
    title_case(&clean)
}

pub fn us_state_full_name(value: &str) -> Option<&'static str> {
    let key = normalized_key(value);
    US_STATES
        .iter()
        .find(|(abbr, name)| normalized_key(abbr) == key || normalized_key(name) == key)
        .map(|(_, name)| *name)
}

fn us_state_abbr(value: &str) -> Option<&'static str> {
    let key = normalized_key(value);
    US_STATES
        .iter()
        .find(|(abbr, name)| normalized_key(abbr) == key || normalized_key(name) == key)
        .map(|(abbr, _)| *abbr)
}

fn normalized_key(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

fn title_case(value: &str) -> String {
    value
        .split(' ')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str().to_lowercase()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

impl GeocodeLookup {
    pub fn new(
        city: Option<&str>,
        state: Option<&str>,
        zip: Option<&str>,
        country: Option<&str>,
        label: Option<&str>,
    ) -> Self {
        let city = clean_text(city, 80);
        let state = clean_text(state, 40);
        let zip = clean_text(zip, 20);
        let country = clean_text(country, 40);
        let label = clean_text(label, 120);
        Self {
            city,
            state,
            zip,
            country,
            label,
        }
    }

    pub fn has_geocodable_fields(&self) -> bool {
        self.city.is_some() || self.zip.is_some()
    }

    fn display_label(&self) -> String {
        [
            self.city.as_deref(),
            self.state.as_deref(),
            self.zip.as_deref(),
            self.country.as_deref(),
        ]
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
    }
}

fn default_country_code(lookup: &GeocodeLookup) -> Option<String> {
    normalize_country_code(lookup.country.as_deref()).or_else(|| {
        if lookup.state.is_some()
            || lookup
                .zip
                .as_deref()
                .is_some_and(|zip| zip.chars().all(|c| c.is_ascii_digit() || c == '-'))
        {
            Some("US".to_string())
        } else {
            None
        }
    })
}

fn country_label(country_code: Option<&str>) -> Option<&'static str> {
    match country_code {
        Some("US") => Some("United States"),
        _ => None,
    }
}

fn push_unique(values: &mut Vec<String>, value: String) {
    let clean = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim();
    if clean.is_empty()
        || values
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(clean))
    {
        return;
    }
    values.push(clean.to_string());
}

fn build_query_names(lookup: &GeocodeLookup, country_code: Option<&str>) -> Vec<String> {
    let mut names = Vec::new();
    let state_full = lookup
        .state
        .as_deref()
        .and_then(us_state_full_name)
        .or(lookup.state.as_deref());
    let country_name = country_label(country_code).or(lookup.country.as_deref());

    if let Some(zip) = lookup.zip.as_deref() {
        push_unique(&mut names, zip.to_string());
        if let Some(city) = lookup.city.as_deref() {
            push_unique(&mut names, format!("{zip} {city}"));
        }
        if let Some(state) = state_full {
            push_unique(&mut names, format!("{zip} {state}"));
        }
    }

    if let Some(city) = lookup.city.as_deref() {
        push_unique(&mut names, city.to_string());
        if let Some(state) = state_full {
            push_unique(&mut names, format!("{city} {state}"));
            if let Some(country) = country_name {
                push_unique(&mut names, format!("{city}, {state}, {country}"));
            }
        }
        if let Some(state) = lookup.state.as_deref() {
            push_unique(&mut names, format!("{city}, {state}"));
        }
    }

    names
}

fn result_string<'a>(result: &'a Value, key: &str) -> &'a str {
    result.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

fn result_postcode_matches(result: &Value, zip: &str) -> bool {
    result
        .get("postcodes")
        .and_then(|v| v.as_array())
        .is_some_and(|postcodes| {
            postcodes
                .iter()
                .filter_map(|value| value.as_str())
                .any(|postcode| postcode.eq_ignore_ascii_case(zip))
        })
}

fn state_matches(expected: &str, admin: &str) -> bool {
    if expected.trim().is_empty() || admin.trim().is_empty() {
        return true;
    }
    let admin_key = normalized_key(admin);
    normalized_key(expected) == admin_key
        || us_state_full_name(expected).is_some_and(|full| normalized_key(full) == admin_key)
        || us_state_abbr(expected).is_some_and(|abbr| normalized_key(abbr) == admin_key)
}

fn result_allowed(result: &Value, lookup: &GeocodeLookup, country_code: Option<&str>) -> bool {
    if let Some(expected_country) = country_code {
        let result_country = result_string(result, "country_code");
        if !result_country.is_empty() && !result_country.eq_ignore_ascii_case(expected_country) {
            return false;
        }
    }
    if let Some(state) = lookup.state.as_deref() {
        let admin = result_string(result, "admin1");
        if !admin.is_empty() && !state_matches(state, admin) {
            return false;
        }
    }
    true
}

fn result_score(result: &Value, lookup: &GeocodeLookup) -> i64 {
    let mut score = 0;
    if let Some(city) = lookup.city.as_deref() {
        let name = result_string(result, "name");
        if normalized_key(name) == normalized_key(city) {
            score += 90;
        } else if normalized_key(name).contains(&normalized_key(city)) {
            score += 35;
        }
    }
    if let Some(state) = lookup.state.as_deref() {
        if state_matches(state, result_string(result, "admin1")) {
            score += 70;
        }
    }
    if let Some(zip) = lookup.zip.as_deref() {
        if result_postcode_matches(result, zip) {
            score += 120;
        }
    }
    if let Some(population) = result.get("population").and_then(|v| v.as_i64()) {
        score += (population / 50_000).clamp(0, 20);
    }
    score
}

fn to_geocoded_location(
    result: &Value,
    lookup: &GeocodeLookup,
) -> Result<GeocodedLocation, String> {
    let latitude = result
        .get("latitude")
        .and_then(|v| v.as_f64())
        .ok_or_else(|| "geocoding result had no latitude".to_string())?;
    let longitude = result
        .get("longitude")
        .and_then(|v| v.as_f64())
        .ok_or_else(|| "geocoding result had no longitude".to_string())?;
    let name = result_string(result, "name");
    let admin = result_string(result, "admin1");
    let country_code = result_string(result, "country_code");
    let label = lookup.label.clone().unwrap_or_else(|| {
        [name, admin, country_code]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    });
    let confidence = if lookup
        .zip
        .as_deref()
        .is_some_and(|zip| result_postcode_matches(result, zip))
        || (lookup.city.is_some() && lookup.state.is_some())
    {
        "high"
    } else {
        "medium"
    };
    Ok(GeocodedLocation {
        latitude,
        longitude,
        label,
        timezone: clean_text(result.get("timezone").and_then(|v| v.as_str()), 80),
        city: clean_text(Some(name), 80),
        state: clean_text(Some(admin), 40),
        country_code: clean_text(Some(country_code), 2),
        confidence: confidence.to_string(),
    })
}

pub async fn geocode_location(
    client: &reqwest::Client,
    lookup: &GeocodeLookup,
) -> Result<Option<GeocodedLocation>, String> {
    if !lookup.has_geocodable_fields() {
        return Ok(None);
    }

    let country_code = default_country_code(lookup);
    let queries = build_query_names(lookup, country_code.as_deref());
    let display = lookup.display_label();
    for query in queries {
        let mut request = client
            .get("https://geocoding-api.open-meteo.com/v1/search")
            .query(&[
                ("name", query.as_str()),
                ("count", "10"),
                ("language", "en"),
                ("format", "json"),
            ]);
        if let Some(code) = country_code.as_deref() {
            request = request.query(&[("countryCode", code)]);
        }

        let geo: Value = request
            .send()
            .await
            .map_err(|e| format!("geocoding request failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("geocoding provider returned an error: {e}"))?
            .json()
            .await
            .map_err(|e| format!("geocoding response was not usable JSON: {e}"))?;

        let Some(results) = geo.get("results").and_then(|v| v.as_array()) else {
            continue;
        };
        let best = results
            .iter()
            .filter(|result| result_allowed(result, lookup, country_code.as_deref()))
            .max_by_key(|result| result_score(result, lookup));
        if let Some(result) = best {
            return to_geocoded_location(result, lookup).map(Some);
        }
    }

    Err(format!(
        "Open-Meteo could not resolve location \"{}\". Try city plus full state and country, or add a ZIP/postal code.",
        if display.is_empty() { "unknown location" } else { display.as_str() }
    ))
}
