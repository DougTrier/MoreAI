// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_skills.rs — DugBee Info & Online Skills
// ================================================
// Provides runtime-computed answers for DugBee queries:
//
//   • Location — ip-api.com (free, no key) → city/region/country cached per session
//   • Weather  — wttr.in (free, no API key) uses resolved city when no location given
//   • Forecast — wttr.in format=j1, up to 3 days (13-A-1)
//   • Yesterday— wttr.in historical via date param (13-A-2)
//   • Alerts   — NOAA api.weather.gov/alerts (US only) (13-A-3)
//   • News     — BBC RSS feeds (free, no API key) for top/tech/world/US/science/sports
//   • Distance — Nominatim geocoding (OSM, free) + haversine; uses IP city as "from here"
//   • Spelling — letter-by-letter spell-out (local)
//   • Math     — simple arithmetic expression evaluator (local)
//   • Alarms   — in-process alarm store with natural time parsing (13-B)
//
// All functions return a spoken-friendly result string.
// Async functions may hit the network; local ones are sync.

use serde::Deserialize;
use std::sync::{Mutex, OnceLock};

// ---------------------------------------------------------------------------
// IP Geolocation — ip-api.com (free, no key, cached per session)
// ---------------------------------------------------------------------------

/// The user's detected location, resolved once per app session from their
/// external IP address.  Cached in a global OnceLock so subsequent calls
/// are instant (no network hit).
#[derive(Clone, Debug)]
pub struct UserLocation {
    pub city: String,
    pub region: String,
    pub country: String,
    pub zip: Option<String>,
    pub lat: f64,
    pub lon: f64,
    pub timezone: String,
}

#[derive(Deserialize)]
struct IpApiResponse {
    status: String,
    city: Option<String>,
    #[serde(rename = "regionName")]
    region_name: Option<String>,
    country: Option<String>,
    zip: Option<String>,
    lat: Option<f64>,
    lon: Option<f64>,
    timezone: Option<String>,
}

/// Session cache — populated on first call, reused forever.
static USER_LOCATION: OnceLock<Mutex<Option<UserLocation>>> = OnceLock::new();

/// Return the user's current city/region inferred from their external IP.
/// First call hits the network; subsequent calls return the cached value instantly.
/// Returns `None` if the lookup fails (no internet, VPN blocking, etc.).
pub async fn get_user_location() -> Option<UserLocation> {
    let cache = USER_LOCATION.get_or_init(|| Mutex::new(None));

    // Fast path — already resolved
    {
        let g = cache.lock().unwrap();
        if let Some(ref loc) = *g {
            return Some(loc.clone());
        }
    }

    // Slow path — hit ip-api.com (free tier, HTTP only)
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .user_agent("DugBee/1.0 (More AI by Trier OS)")
        .build()
        .ok()?;

    let resp: IpApiResponse = client
        .get("http://ip-api.com/json?fields=status,city,regionName,country,zip,lat,lon,timezone")
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;

    if resp.status != "success" {
        return None;
    }

    let loc = UserLocation {
        city: resp.city.unwrap_or_default(),
        region: resp.region_name.unwrap_or_default(),
        country: resp.country.unwrap_or_default(),
        zip: resp.zip.filter(|zip| !zip.trim().is_empty()),
        lat: resp.lat.unwrap_or(0.0),
        lon: resp.lon.unwrap_or(0.0),
        timezone: resp.timezone.unwrap_or_default(),
    };

    // Store in cache
    *cache.lock().unwrap() = Some(loc.clone());
    Some(loc)
}

// ---------------------------------------------------------------------------
// News — BBC RSS feeds (free, no API key)
// ---------------------------------------------------------------------------

/// Fetch the top news headlines for the given category.
/// Categories: "top" | "tech" | "world" | "us" | "science" | "sports"
/// Returns a spoken string listing 5 headlines.
pub async fn get_news(category: &str) -> Result<String, String> {
    let (feed_url, label) = match category {
        "tech" | "technology" => ("https://feeds.bbci.co.uk/news/technology/rss.xml", "tech"),
        "world" => ("https://feeds.bbci.co.uk/news/world/rss.xml", "world"),
        "us" | "america" | "united states" => (
            "https://feeds.bbci.co.uk/news/us-and-canada/rss.xml",
            "U.S.",
        ),
        "science" | "health" => (
            "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",
            "science",
        ),
        "sports" | "sport" => ("https://feeds.bbci.co.uk/sport/rss.xml", "sports"),
        _ => ("https://feeds.bbci.co.uk/news/rss.xml", "top"),
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("DugBee/1.0 (More AI by Trier OS)")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let xml = client
        .get(feed_url)
        .send()
        .await
        .map_err(|e| format!("News fetch failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("News response error: {e}"))?;

    let titles = extract_item_titles(&xml, 5);
    if titles.is_empty() {
        return Err("I couldn't fetch the news right now. Try again in a moment.".to_string());
    }

    let items = titles
        .iter()
        .enumerate()
        .map(|(i, t)| format!("{}. {t}", i + 1))
        .collect::<Vec<_>>()
        .join(". ");

    Ok(format!(
        "Here are the {label} headlines from BBC News: {items}."
    ))
}

/// Extract up to `limit` `<title>` strings from `<item>` elements in an RSS feed.
/// Does simple text scanning — no XML parser dep required.
fn extract_item_titles(xml: &str, limit: usize) -> Vec<String> {
    let mut titles = Vec::with_capacity(limit);
    let mut pos = 0;

    while titles.len() < limit && pos < xml.len() {
        // Find next <item (handles both <item> and <item attr="...">)
        let Some(item_off) = xml[pos..].find("<item") else {
            break;
        };
        let item_start = pos + item_off;

        // Find matching </item>
        let Some(item_end_off) = xml[item_start..].find("</item>") else {
            break;
        };
        let item_end = item_start + item_end_off + 7;

        let item_xml = &xml[item_start..item_end];

        // Extract <title> inside this item
        if let Some(t_open) = item_xml.find("<title>") {
            let after_open = t_open + 7;
            if let Some(t_close) = item_xml[after_open..].find("</title>") {
                let raw = item_xml[after_open..after_open + t_close].trim();
                // Strip CDATA wrapper
                let stripped = raw
                    .trim_start_matches("<![CDATA[")
                    .trim_end_matches("]]>")
                    .trim();
                // Decode common HTML entities
                let decoded = stripped
                    .replace("&amp;", "&")
                    .replace("&quot;", "\"")
                    .replace("&apos;", "'")
                    .replace("&#39;", "'")
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&nbsp;", " ");
                let title = decoded.trim().to_string();
                if !title.is_empty() {
                    titles.push(title);
                }
            }
        }

        pos = item_end;
    }

    titles
}

// ---------------------------------------------------------------------------
// Weather — wttr.in (free, no API key)
// ---------------------------------------------------------------------------
//
// wttr.in handles its own geocoding — no Nominatim needed.
// Format string uses %25X because the HTTP server URL-decodes %25 → %,
// and wttr.in then interprets %X as its own format code.
//   %l = location name   %c = condition icon   %t = temperature
//   %f = feels like      %h = humidity         %w = wind speed+direction
//
// Example output: "dallas, texas: 🌤️ +72°F (feels like +76°F), 84% humidity, wind →5mph"

/// Convert raw wttr.in weather text into speech-friendly form.
///
/// wttr.in uses Unicode arrows for wind direction (↘ → "arrow" when spoken)
/// and abbreviations like "mph" → read as "M P H". This normalises both so
/// Edge TTS / Piper produce natural output.
///
/// Examples:
///   "↘8mph"  → "southeast at 8 miles per hour"
///   "+79°F"  → "79 degrees Fahrenheit"
///   "(feels like +78°F)" → "feels like 78 degrees Fahrenheit"
fn humanize_weather(raw: &str) -> String {
    let mut s = raw.to_string();

    // ── Wind direction: Unicode arrow immediately precedes speed value ──────
    // e.g. "↘8mph" → "southeast at 8mph" (then mph expansion below)
    s = s.replace('↖', "northwest at ");
    s = s.replace('↑', "north at ");
    s = s.replace('↗', "northeast at ");
    s = s.replace('→', "east at ");
    s = s.replace('↘', "southeast at ");
    s = s.replace('↓', "south at ");
    s = s.replace('↙', "southwest at ");
    s = s.replace('←', "west at ");

    // ── Speed units ─────────────────────────────────────────────────────────
    // Insert space before "miles / kilometers" so "8miles" reads cleanly
    s = s.replace("mph", " miles per hour");
    s = s.replace("km/h", " kilometers per hour");
    s = s.replace("kmh", " kilometers per hour");
    s = s.replace("kph", " kilometers per hour");

    // ── Temperature ─────────────────────────────────────────────────────────
    s = s.replace("°F", " degrees Fahrenheit");
    s = s.replace("°C", " degrees Celsius");

    // Leading "+" before temperatures is redundant in speech
    // ("plus 79 degrees Fahrenheit" → "79 degrees Fahrenheit")
    s = s.replace('+', "");

    // ── Strip parentheses — TTS reads them as pauses or literally ───────────
    s = s.replace('(', "").replace(')', "");

    // ── Tidy double spaces introduced by insertions ──────────────────────────
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Fetch current weather for `location` from wttr.in.
/// Pass an empty string to auto-detect the user's location from their IP.
/// Returns a spoken one-liner DugBee can read aloud.
pub async fn get_weather(location: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("curl/7.81.0")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // When no city is given, use the ip-api.com city (HTTP, cached per session)
    // for a labelled result. Fall back to "?" for auto-detect if ip-api is unavailable.
    let location_part = if location.is_empty() || location == "?" {
        match get_user_location().await {
            Some(ul) if !ul.city.is_empty() => {
                urlencoding_simple(&format!("{}, {}", ul.city, ul.region))
            }
            _ => "?".to_string(),
        }
    } else {
        urlencoding_simple(location)
    };

    // %25l, %25c, etc. → server URL-decodes %25→% → wttr.in sees %l, %c, etc.
    let url = format!(
        "https://wttr.in/{location_part}?format=%25l:+%25c+%25t+(feels+like+%25f),+%25h+humidity,+wind+%25w"
    );

    let text = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Weather request failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Weather response error: {e}"))?;

    let trimmed = text.trim().to_string();
    if trimmed.is_empty()
        || trimmed.to_lowercase().contains("unknown location")
        || trimmed.starts_with("<!")
    {
        return Err(format!("I couldn't find weather data for '{location}'."));
    }
    Ok(humanize_weather(&trimmed))
}

// ---------------------------------------------------------------------------
// Distance — Nominatim (OpenStreetMap) geocoding + haversine
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct NominatimResult {
    lat: String,
    lon: String,
    #[serde(rename = "display_name")]
    display_name: String,
}

/// Geocode `place` using Nominatim. Returns (lat, lon, display_name).
async fn geocode(client: &reqwest::Client, place: &str) -> Result<(f64, f64, String), String> {
    let encoded = urlencoding_simple(place);
    let url = format!(
        "https://nominatim.openstreetmap.org/search?q={encoded}&format=json&limit=1&accept-language=en"
    );
    let results: Vec<NominatimResult> = client
        .get(&url)
        .header("User-Agent", "DugBee/1.0 (More AI by Trier OS)")
        .send()
        .await
        .map_err(|e| format!("Geocoding request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Geocoding parse failed: {e}"))?;

    let r = results
        .into_iter()
        .next()
        .ok_or_else(|| format!("I couldn't find '{place}' on the map."))?;

    let lat: f64 = r.lat.parse().map_err(|_| "Invalid latitude".to_string())?;
    let lon: f64 = r.lon.parse().map_err(|_| "Invalid longitude".to_string())?;
    Ok((lat, lon, r.display_name))
}

/// Haversine distance in miles between two lat/lon points.
fn haversine_miles(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R_MILES: f64 = 3_958.8;
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let a = (dlat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().asin();
    R_MILES * c
}

/// Calculate the distance between `from` and `to`.
/// Returns a spoken string like "It's about 1,280 miles (2,060 km) from New York to Los Angeles."
pub async fn get_distance(from: &str, to: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let (lat1, lon1, name1) = geocode(&client, from).await?;
    // Nominatim rate limit: 1 req/sec
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let (lat2, lon2, name2) = geocode(&client, to).await?;

    let miles = haversine_miles(lat1, lon1, lat2, lon2);
    let km = miles * 1.60934;
    let miles_fmt = format_number(miles.round() as u64);
    let km_fmt = format_number(km.round() as u64);

    // Shorten display names to the first comma-separated segment (city/region level)
    let short1 = short_place(&name1);
    let short2 = short_place(&name2);

    Ok(format!(
        "It's about {miles_fmt} miles ({km_fmt} km) from {short1} to {short2} as the crow flies."
    ))
}

fn short_place(full: &str) -> &str {
    full.split(',').next().unwrap_or(full).trim()
}

fn format_number(n: u64) -> String {
    // Insert comma every 3 digits from the right
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + (s.len() / 3));
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

// ---------------------------------------------------------------------------
// Spelling — letter-by-letter spell-out (local)
// ---------------------------------------------------------------------------

/// Spell a word out letter by letter.
/// "necessary" → "N-E-C-E-S-S-A-R-Y"
/// Returns a spoken string like "Necessary is spelled N-E-C-E-S-S-A-R-Y."
pub fn spell_word(word: &str) -> String {
    let clean: String = word
        .trim()
        .chars()
        .filter(|c| c.is_alphabetic() || *c == '-' || *c == '\'')
        .collect();

    if clean.is_empty() {
        return "I need a word to spell — say 'spell' followed by the word.".to_string();
    }

    let spelled: String = clean
        .to_uppercase()
        .chars()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join("-");

    // Capitalise first letter of the original for display
    let display = {
        let mut chars = clean.chars();
        match chars.next() {
            None => String::new(),
            Some(c) => c.to_uppercase().to_string() + chars.as_str(),
        }
    };

    format!("{display} is spelled {spelled}.")
}

// ---------------------------------------------------------------------------
// Math — simple arithmetic evaluator (local)
// ---------------------------------------------------------------------------

/// Evaluate a simple arithmetic expression like "12 + 7" or "100 divided by 4".
/// Returns a spoken result string or an error.
///
/// Supported: +, -, ×, *, ÷, /, ^, % with integer and decimal numbers.
/// Does NOT handle parentheses or complex expressions (those fall through to templates).
pub fn evaluate_math(expr: &str) -> Option<String> {
    let text = expr
        .to_lowercase()
        .replace("divided by", "/")
        .replace("times", "*")
        .replace("multiplied by", "*")
        .replace("plus", "+")
        .replace("minus", "-")
        .replace("x", "*") // handle "5 x 3"
        .replace("÷", "/")
        .replace("×", "*")
        .replace("²", "^2")
        .replace("³", "^3")
        .replace("squared", "^2")
        .replace("cubed", "^3");

    // Find pattern: <number> <op> <number>
    let re_pattern = extract_binary_op(&text)?;
    let (a, op, b) = re_pattern;

    let result = match op {
        '+' => a + b,
        '-' => a - b,
        '*' => a * b,
        '/' => {
            if b == 0.0 {
                return Some("Division by zero — that's undefined! 🤔".to_string());
            }
            a / b
        }
        '^' => a.powf(b),
        '%' => a % b,
        _ => return None,
    };

    // Format: drop decimal if result is a whole number
    let result_str = if result.fract() == 0.0 && result.abs() < 1e15 {
        format_number(result.abs() as u64).pipe_if(result < 0.0, |s| format!("-{s}"))
    } else {
        format!("{result:.4}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    };

    Some(format!("That's {result_str}."))
}

/// Parse a simple "number op number" expression from text.
/// Returns (lhs, op_char, rhs) or None if pattern not found.
fn extract_binary_op(text: &str) -> Option<(f64, char, f64)> {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    // Slide a window of 3 tokens looking for: <number> <op> <number>
    for window in tokens.windows(3) {
        let Ok(a) = window[0].parse::<f64>() else {
            continue;
        };
        let op_str = window[1];
        let Ok(b) = window[2].parse::<f64>() else {
            continue;
        };
        let op = match op_str {
            "+" => '+',
            "-" => '-',
            "*" => '*',
            "/" => '/',
            "^" => '^',
            "%" => '%',
            _ => continue,
        };
        return Some((a, op, b));
    }
    None
}

// ---------------------------------------------------------------------------
// URL encoding helper (no extra dep needed)
// ---------------------------------------------------------------------------

fn urlencoding_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' | '~' => out.push(c),
            ' ' => out.push('+'),
            c => {
                for byte in c.to_string().as_bytes() {
                    out.push_str(&format!("%{byte:02X}"));
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Trait helper for pipe chaining
// ---------------------------------------------------------------------------

trait PipeIf: Sized {
    fn pipe_if(self, cond: bool, f: impl FnOnce(Self) -> Self) -> Self {
        if cond {
            f(self)
        } else {
            self
        }
    }
}

impl PipeIf for String {}

// ---------------------------------------------------------------------------
// 13-A-1 — Weather Forecast (wttr.in format=j1, up to 3 days)
// ---------------------------------------------------------------------------

fn describe_day(day: &serde_json::Value, label: &str) -> String {
    let hi = day["maxtempF"].as_str().unwrap_or("?");
    let lo = day["mintempF"].as_str().unwrap_or("?");
    // Pick the midday (index 4 of 8 3-hourly slots) description; fall back to first
    let desc = day["hourly"]
        .as_array()
        .and_then(|h| h.get(4).or_else(|| h.first()))
        .and_then(|h| h["weatherDesc"].as_array())
        .and_then(|d| d.first())
        .and_then(|v| v["value"].as_str())
        .unwrap_or("variable conditions");
    format!("{label}: high {hi}°F, low {lo}°F, {desc}.")
}

/// 3-day forecast from wttr.in.  `days` clamped to 1–3.
pub async fn get_weather_forecast(location: &str, days: u8) -> Result<String, String> {
    let days = days.clamp(1, 3) as usize;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("curl/7.81.0")
        .build()
        .map_err(|e| e.to_string())?;

    let loc = if location.is_empty() {
        match get_user_location().await {
            Some(ul) if !ul.city.is_empty() => format!("{}, {}", ul.city, ul.region),
            _ => "?".to_string(),
        }
    } else {
        location.to_string()
    };

    let url = format!("https://wttr.in/{}?format=j1", urlencoding_simple(&loc));
    let json: serde_json::Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Forecast request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Forecast parse failed: {e}"))?;

    let weather = json["weather"]
        .as_array()
        .ok_or("Unexpected forecast response format")?;

    let day_labels = ["Today", "Tomorrow", "Day after tomorrow"];
    let mut parts: Vec<String> = Vec::new();
    for (i, day) in weather.iter().enumerate().take(days) {
        parts.push(describe_day(day, day_labels[i]));
    }

    if parts.is_empty() {
        return Err("No forecast data available.".into());
    }

    let nearest = json["nearest_area"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|a| a["areaName"].as_array())
        .and_then(|a| a.first())
        .and_then(|v| v["value"].as_str())
        .unwrap_or(&loc);

    Ok(format!("Forecast for {nearest}: {}", parts.join(" ")))
}

// ---------------------------------------------------------------------------
// 13-A-2 — Yesterday's weather (wttr.in historical)
// ---------------------------------------------------------------------------

pub async fn get_weather_yesterday(location: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("curl/7.81.0")
        .build()
        .map_err(|e| e.to_string())?;

    let loc = if location.is_empty() {
        match get_user_location().await {
            Some(ul) if !ul.city.is_empty() => format!("{}, {}", ul.city, ul.region),
            _ => "?".to_string(),
        }
    } else {
        location.to_string()
    };

    let yesterday = (chrono::Local::now() - chrono::Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();

    let url = format!(
        "https://wttr.in/{}?date={}&format=j1",
        urlencoding_simple(&loc),
        yesterday
    );

    let json: serde_json::Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Historical request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Historical parse failed: {e}"))?;

    let weather = json["weather"]
        .as_array()
        .and_then(|a| a.first())
        .ok_or("No historical data available")?;

    let nearest = json["nearest_area"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|a| a["areaName"].as_array())
        .and_then(|a| a.first())
        .and_then(|v| v["value"].as_str())
        .unwrap_or(&loc);

    Ok(format!(
        "Yesterday in {nearest}: {}",
        describe_day(weather, "yesterday")
    ))
}

// ---------------------------------------------------------------------------
// 13-A-3 — NOAA weather alerts (US only)
// ---------------------------------------------------------------------------

pub async fn get_weather_alerts(lat: f64, lon: f64) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("DugBee/1.0 (More AI by Trier OS; contact@trierdesign.com)")
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!("https://api.weather.gov/alerts/active?point={lat},{lon}");
    let json: serde_json::Value = client
        .get(&url)
        .header("Accept", "application/geo+json")
        .send()
        .await
        .map_err(|e| format!("Alerts request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Alerts parse failed: {e}"))?;

    let features = match json["features"].as_array() {
        Some(f) if !f.is_empty() => f,
        _ => return Ok("No active weather alerts for your area.".to_string()),
    };

    let mut lines: Vec<String> = Vec::new();
    for feat in features.iter().take(3) {
        let props = &feat["properties"];
        let event = props["event"].as_str().unwrap_or("Weather Alert");
        let headline = props["headline"].as_str().unwrap_or(event);
        let severity = props["severity"].as_str().unwrap_or("");
        let prefix = match severity {
            "Extreme" => "⚠️⚠️ EXTREME — ",
            "Severe" => "⚠️ Severe — ",
            "Moderate" => "⚡ Moderate — ",
            _ => "",
        };
        lines.push(format!("{prefix}{headline}"));
    }

    let count = features.len();
    let header = if count == 1 {
        "1 active weather alert:".to_string()
    } else {
        format!("{count} active weather alerts:")
    };
    Ok(format!("{header} {}", lines.join(" | ")))
}

// ---------------------------------------------------------------------------
// 13-B — AI Alarm Clock
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Alarm {
    pub id: String,
    pub fire_at: chrono::DateTime<chrono::Local>,
    pub label: Option<String>,
    pub fired: bool,
}

static ALARM_STORE: OnceLock<Mutex<Vec<Alarm>>> = OnceLock::new();

fn alarm_store() -> &'static Mutex<Vec<Alarm>> {
    ALARM_STORE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Parse natural-language time strings into a `DateTime<Local>`.
///
/// Handles:
/// - "7:30 AM" / "7:30am" / "07:30"
/// - "7 AM" / "7am" / "7 PM"
/// - "in 2 hours" / "in 30 minutes" / "in 45 mins" / "in 1 hour"
fn parse_alarm_time(s: &str) -> Option<chrono::DateTime<chrono::Local>> {
    use chrono::{Duration, Local, NaiveTime, TimeZone};

    let s = s.trim().to_lowercase();

    // "in N hours / minutes"
    if let Some(rest) = s.strip_prefix("in ") {
        let parts: Vec<&str> = rest.split_whitespace().collect();
        if parts.len() >= 2 {
            if let Ok(n) = parts[0].parse::<i64>() {
                let unit = parts[1];
                if unit.starts_with("hour") {
                    return Some(Local::now() + Duration::hours(n));
                } else if unit.starts_with("min") {
                    return Some(Local::now() + Duration::minutes(n));
                } else if unit.starts_with("sec") {
                    return Some(Local::now() + Duration::seconds(n));
                }
            }
        }
    }

    // "7:30 AM" / "7:30am" / "07:30" / "7 AM" / "7am" / "7 PM" / "19:30"
    let (time_str, is_pm_hint) = if s.ends_with("pm") || s.contains(" pm") {
        let cleaned = s.replace(" pm", "").replace("pm", "").trim().to_string();
        (cleaned, Some(true))
    } else if s.ends_with("am") || s.contains(" am") {
        let cleaned = s.replace(" am", "").replace("am", "").trim().to_string();
        (cleaned, Some(false))
    } else {
        (s.clone(), None)
    };

    // Parse H:MM or just H
    let (hour, min) = if time_str.contains(':') {
        let mut p = time_str.splitn(2, ':');
        let h: u32 = p.next()?.trim().parse().ok()?;
        let m: u32 = p.next()?.trim().parse().ok()?;
        (h, m)
    } else {
        let h: u32 = time_str.trim().parse().ok()?;
        (h, 0)
    };

    // Apply AM/PM
    let hour_24 = match is_pm_hint {
        Some(true) if hour < 12 => hour + 12,
        Some(false) if hour == 12 => 0,
        _ => hour,
    };

    if hour_24 > 23 || min > 59 {
        return None;
    }

    let today = Local::now().date_naive();
    let naive = NaiveTime::from_hms_opt(hour_24, min, 0)?;
    let mut dt = Local.from_local_datetime(&today.and_time(naive)).single()?;

    // If the time has already passed today, schedule for tomorrow
    if dt <= Local::now() {
        dt = dt + Duration::days(1);
    }

    Some(dt)
}

/// Set an alarm from a natural-language time string.
/// Returns a spoken confirmation or an error message.
pub fn set_alarm(time_str: &str) -> Result<String, String> {
    let fire_at = parse_alarm_time(time_str)
        .ok_or_else(|| format!("I couldn't understand the time \"{time_str}\". Try \"7:30 AM\", \"6 PM\", or \"in 2 hours\"."))?;

    let id = uuid::Uuid::new_v4().to_string();
    let human_time = fire_at.format("%-I:%M %p").to_string();

    alarm_store()
        .lock()
        .map_err(|_| "Alarm store lock error".to_string())?
        .push(Alarm {
            id,
            fire_at,
            label: None,
            fired: false,
        });

    Ok(format!("Alarm set for {human_time}."))
}

/// Cancel all pending (unfired) alarms.
pub fn cancel_alarms() -> String {
    let mut store = match alarm_store().lock() {
        Ok(g) => g,
        Err(_) => return "Could not access alarm store.".to_string(),
    };
    let pending = store.iter().filter(|a| !a.fired).count();
    store.retain(|a| a.fired); // keep fired ones, drop pending
    if pending == 0 {
        "No active alarms to cancel.".to_string()
    } else {
        format!(
            "Cancelled {pending} alarm{}.",
            if pending == 1 { "" } else { "s" }
        )
    }
}

/// Background ticker — call once at startup.  Checks every 30 s and emits
/// `bee:alarm_fired` for any alarm whose `fire_at <= now`.
pub fn start_alarm_ticker(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = crate::shutdown_token().cancelled() => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => {}
            }

            let to_fire: Vec<(String, chrono::DateTime<chrono::Local>)> = {
                let mut store = match alarm_store().lock() {
                    Ok(g) => g,
                    Err(_) => continue,
                };
                let now = chrono::Local::now();
                store
                    .iter_mut()
                    .filter(|a| !a.fired && a.fire_at <= now)
                    .map(|a| {
                        a.fired = true;
                        (a.id.clone(), a.fire_at)
                    })
                    .collect()
            };

            for (_, fire_at) in to_fire {
                let human = fire_at.format("%-I:%M %p").to_string();
                let hour = fire_at.hour();
                let greeting = if hour < 12 {
                    format!("Good morning! It's {human}.")
                } else if hour < 17 {
                    format!("Good afternoon! It's {human}.")
                } else {
                    format!("Good evening! It's {human}.")
                };
                use tauri::Emitter;
                let _ = app.emit(
                    "bee:alarm_fired",
                    serde_json::json!({ "message": greeting }),
                );
            }
        }
    });
}

// need chrono::Timelike for .hour()
use chrono::Timelike as _;
