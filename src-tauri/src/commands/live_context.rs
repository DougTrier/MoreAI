//! Live context tools for COE / DugBee.
//!
//! Weather uses Open-Meteo because it is free and does not require an API key.
//! News uses Google News RSS because it is a low-friction live source for
//! headlines and topic searches without storing another user credential.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

use super::location_geocode::{clean_text, geocode_location, GeocodeLookup};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherLookupInput {
    pub tool: String,
    pub query_text: String,
    pub day_offset: u8,
    pub forecast_days: u8,
    pub location_label: Option<String>,
    pub location_confidence: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
    pub zip: Option<String>,
    pub timezone: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCurrent {
    pub temperature_f: Option<f64>,
    pub feels_like_f: Option<f64>,
    pub humidity_percent: Option<f64>,
    pub wind_mph: Option<f64>,
    pub wind_direction_degrees: Option<f64>,
    pub weather_code: Option<i64>,
    pub observed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherDaily {
    pub date: String,
    pub high_f: Option<f64>,
    pub low_f: Option<f64>,
    pub weather_code: Option<i64>,
    pub precipitation_probability_max: Option<f64>,
    pub precipitation_inches: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherHourly {
    pub time: String,
    pub precipitation_probability: Option<f64>,
    pub precipitation_inches: Option<f64>,
    pub weather_code: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherToolResult {
    pub tool: String,
    pub status: String,
    pub provider: String,
    pub source_url: String,
    pub generated_at: String,
    pub observed_at: Option<String>,
    pub location_label: String,
    pub location_confidence: String,
    pub stale: bool,
    pub cache_ttl_ms: u64,
    pub current: Option<WeatherCurrent>,
    pub daily: Vec<WeatherDaily>,
    pub hourly: Vec<WeatherHourly>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAlertsLookupInput {
    pub tool: String,
    pub query_text: String,
    pub location_label: Option<String>,
    pub location_confidence: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
    pub zip: Option<String>,
    pub timezone: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAlertSummary {
    pub id: String,
    pub event: String,
    pub headline: String,
    pub severity: String,
    pub urgency: String,
    pub certainty: String,
    pub area_desc: String,
    pub effective: Option<String>,
    pub expires: Option<String>,
    pub sent: Option<String>,
    pub description: Option<String>,
    pub instruction: Option<String>,
    pub web: Option<String>,
    pub sender_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAlertsToolResult {
    pub tool: String,
    pub status: String,
    pub provider: String,
    pub source_url: String,
    pub generated_at: String,
    pub location_label: String,
    pub location_confidence: String,
    pub cache_ttl_ms: u64,
    pub alerts: Vec<WeatherAlertSummary>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsLookupInput {
    pub tool: String,
    pub query_text: String,
    pub location_label: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsItemSummary {
    pub title: String,
    pub publisher: Option<String>,
    pub published_at: Option<String>,
    pub link: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsToolResult {
    pub tool: String,
    pub status: String,
    pub provider: String,
    pub source_url: String,
    pub generated_at: String,
    pub stale: bool,
    pub cache_ttl_ms: u64,
    pub query_label: String,
    pub items: Vec<NewsItemSummary>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct ResolvedLocation {
    lat: f64,
    lon: f64,
    label: String,
    timezone: Option<String>,
    confidence: String,
}

fn clean(value: Option<&String>, max_len: usize) -> Option<String> {
    clean_text(value.map(String::as_str), max_len)
}

fn cache_ttl_ms(tool: &str) -> u64 {
    match tool {
        "weather.current" | "weather.jacket_judgment" | "weather.alerts" => 5 * 60 * 1000,
        "weather.precipitation_risk" => 10 * 60 * 1000,
        "weather.forecast" => 30 * 60 * 1000,
        "news.local_events" => 10 * 60 * 1000,
        "news.topics_today" | "news.location_search" => 5 * 60 * 1000,
        _ => 5 * 60 * 1000,
    }
}

fn empty_result(
    input: &WeatherLookupInput,
    status: &str,
    error: Option<String>,
) -> WeatherToolResult {
    WeatherToolResult {
        tool: input.tool.clone(),
        status: status.to_string(),
        provider: "Open-Meteo".to_string(),
        source_url: "https://open-meteo.com/".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        observed_at: None,
        location_label: clean(input.location_label.as_ref(), 120)
            .unwrap_or_else(|| "unknown location".to_string()),
        location_confidence: clean(input.location_confidence.as_ref(), 40)
            .unwrap_or_else(|| "unknown".to_string()),
        stale: false,
        cache_ttl_ms: cache_ttl_ms(&input.tool),
        current: None,
        daily: Vec::new(),
        hourly: Vec::new(),
        error,
    }
}

fn empty_alerts_result(
    input: &WeatherAlertsLookupInput,
    status: &str,
    error: Option<String>,
) -> WeatherAlertsToolResult {
    WeatherAlertsToolResult {
        tool: input.tool.clone(),
        status: status.to_string(),
        provider: "National Weather Service".to_string(),
        source_url: "https://api.weather.gov/alerts/active".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        location_label: clean(input.location_label.as_ref(), 120)
            .unwrap_or_else(|| "unknown location".to_string()),
        location_confidence: clean(input.location_confidence.as_ref(), 40)
            .unwrap_or_else(|| "unknown".to_string()),
        cache_ttl_ms: cache_ttl_ms("weather.alerts"),
        alerts: Vec::new(),
        error,
    }
}

fn encode_news_query(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect::<String>()
}

fn news_location_label(input: &NewsLookupInput) -> Option<String> {
    clean(input.location_label.as_ref(), 120).or_else(|| {
        let parts = [
            clean(input.city.as_ref(), 80),
            clean(input.state.as_ref(), 40),
            clean(input.country.as_ref(), 40),
        ];
        let label = parts
            .into_iter()
            .flatten()
            .filter(|part| !part.trim().is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        if label.is_empty() {
            None
        } else {
            Some(label)
        }
    })
}

fn normalize_news_query(value: &str) -> String {
    value
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_generic_top_news_query(query: &str) -> bool {
    let normalized = normalize_news_query(query);
    matches!(
        normalized.as_str(),
        "" | "news"
            | "the news"
            | "headlines"
            | "top stories"
            | "top news"
            | "today s news"
            | "todays news"
            | "today s headlines"
            | "todays headlines"
            | "what is the news"
            | "whats the news"
            | "what s the news"
            | "what happened today"
            | "what is happening today"
            | "what s happening today"
            | "tell me the news"
            | "give me the news"
            | "show me the news"
    )
}

fn append_news_recency(search: String, hours: i64) -> String {
    if search.to_ascii_lowercase().contains("when:") {
        return search;
    }
    let days = ((hours + 23) / 24).max(1);
    format!("{search} when:{days}d")
}

fn build_news_query(input: &NewsLookupInput) -> (String, String) {
    let query = clean_text(Some(input.query_text.as_str()), 180).unwrap_or_default();
    let location = news_location_label(input);
    if input.tool == "news.topics_today" && is_generic_top_news_query(&query) {
        return ("today's top stories".to_string(), String::new());
    }
    let mut search = query;
    let mut label = search.clone();
    if input.tool == "news.local_events" {
        search = if let Some(location) = location {
            format!("events near {location}")
        } else if search.is_empty() {
            "local events".to_string()
        } else {
            search
        };
        label = search.clone();
        search = append_news_recency(search, fresh_news_window_hours(&input.tool));
    } else if input.tool == "news.location_search" {
        if let Some(location) = location {
            let normalized = normalize_news_query(&search);
            let generic_location_news =
                normalized.contains("news") && !normalized.contains("about");
            if generic_location_news {
                label = format!("fresh local headlines for {location}");
                search = format!("{location} local news");
            } else if !search.to_lowercase().contains(&location.to_lowercase()) {
                search = format!("{search} {location}");
                label = search.clone();
            } else {
                label = search.clone();
            }
        }
        search = append_news_recency(search, fresh_news_window_hours(&input.tool));
    } else if search.is_empty() {
        search = "top news today".to_string();
        label = "top news today".to_string();
    } else {
        label = search.clone();
        search = append_news_recency(search, fresh_news_window_hours(&input.tool));
    }
    (label, search)
}

fn fresh_news_window_hours(tool: &str) -> i64 {
    match tool {
        "news.local_events" => 14 * 24,
        _ => 48,
    }
}

fn parse_news_published_at(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc2822(value)
        .map(|dt| dt.with_timezone(&chrono::Utc))
        .or_else(|_| {
            chrono::DateTime::parse_from_rfc3339(value).map(|dt| dt.with_timezone(&chrono::Utc))
        })
        .ok()
}

fn split_google_news_title(title: String, publisher: Option<String>) -> (String, Option<String>) {
    if publisher.is_some() {
        return (title, publisher);
    }
    if let Some((headline, source)) = title.rsplit_once(" - ") {
        let headline = headline.trim();
        let source = source.trim();
        if !headline.is_empty() && !source.is_empty() {
            return (headline.to_string(), Some(source.to_string()));
        }
    }
    (title, publisher)
}

fn parse_google_news_rss(xml: &str, limit: usize) -> Vec<NewsItemSummary> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut in_item = false;
    let mut current_tag = String::new();
    let mut title = String::new();
    let mut link = String::new();
    let mut publisher: Option<String> = None;
    let mut published_at: Option<String> = None;
    let mut items = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let name = String::from_utf8_lossy(event.name().as_ref()).to_string();
                if name == "item" {
                    in_item = true;
                    current_tag.clear();
                    title.clear();
                    link.clear();
                    publisher = None;
                    published_at = None;
                } else if in_item {
                    current_tag = name;
                }
            }
            Ok(Event::Text(event)) => {
                if in_item {
                    let text = event.unescape().map(|v| v.into_owned()).unwrap_or_default();
                    match current_tag.as_str() {
                        "title" => title.push_str(&text),
                        "link" => link.push_str(&text),
                        "source" => publisher = Some(text),
                        "pubDate" => published_at = Some(text),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(event)) => {
                let name = String::from_utf8_lossy(event.name().as_ref()).to_string();
                if name == "item" {
                    let title = clean_text(Some(title.as_str()), 240).unwrap_or_default();
                    let link = clean_text(Some(link.as_str()), 500).unwrap_or_default();
                    if !title.is_empty() && !link.is_empty() {
                        let (title, publisher) = split_google_news_title(title, publisher.clone());
                        let published_at = published_at.as_ref().and_then(|s| {
                            parse_news_published_at(s)
                                .map(|dt| dt.to_rfc3339())
                                .or_else(|| clean_text(Some(s.as_str()), 120))
                        });
                        items.push(NewsItemSummary {
                            title,
                            publisher: publisher.and_then(|s| clean_text(Some(s.as_str()), 120)),
                            published_at,
                            link,
                        });
                    }
                    in_item = false;
                    current_tag.clear();
                    if items.len() >= limit {
                        break;
                    }
                } else if in_item && name == current_tag {
                    current_tag.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    items
}

#[tauri::command]
pub async fn lookup_news_live_context(input: NewsLookupInput) -> Result<NewsToolResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("More AI by Trier OS live-context news")
        .build()
        .map_err(|e| format!("news client could not start: {e}"))?;

    let (query_label, search_query) = build_news_query(&input);
    let source_url = if search_query.trim().is_empty() {
        "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en".to_string()
    } else {
        format!(
            "https://news.google.com/rss/search?q={}&hl=en-US&gl=US&ceid=US:en",
            encode_news_query(&search_query)
        )
    };

    let response = client
        .get(&source_url)
        .send()
        .await
        .map_err(|e| format!("news provider request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("news provider returned an error: {e}"))?;
    let body = response
        .text()
        .await
        .map_err(|e| format!("news provider response was not readable: {e}"))?;
    let freshness_hours = fresh_news_window_hours(&input.tool);
    let cutoff = chrono::Utc::now() - chrono::Duration::hours(freshness_hours);
    let mut items = parse_google_news_rss(&body, 8);
    items.retain(|item| {
        item.published_at
            .as_deref()
            .and_then(parse_news_published_at)
            .map(|published| published >= cutoff)
            .unwrap_or(false)
    });
    items.truncate(5);
    if items.is_empty() {
        return Ok(NewsToolResult {
            tool: input.tool.clone(),
            status: "no_results".to_string(),
            provider: "Google News RSS".to_string(),
            source_url,
            generated_at: chrono::Utc::now().to_rfc3339(),
            stale: true,
            cache_ttl_ms: cache_ttl_ms(&input.tool),
            query_label,
            items: Vec::new(),
            error: Some(format!(
                "No fresh Google News RSS items from the last {freshness_hours} hours."
            )),
        });
    }

    Ok(NewsToolResult {
        tool: input.tool.clone(),
        status: "ok".to_string(),
        provider: "Google News RSS".to_string(),
        source_url,
        generated_at: chrono::Utc::now().to_rfc3339(),
        stale: false,
        cache_ttl_ms: cache_ttl_ms(&input.tool),
        query_label,
        items,
        error: None,
    })
}

fn value_f64(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(|v| v.as_f64())
}

fn value_i64(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(|v| v.as_i64())
}

fn array_string(value: &Value, key: &str, index: usize) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.get(index))
        .and_then(|v| v.as_str())
        .map(|v| v.to_string())
}

fn array_f64(value: &Value, key: &str, index: usize) -> Option<f64> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.get(index))
        .and_then(|v| v.as_f64())
}

fn array_i64(value: &Value, key: &str, index: usize) -> Option<i64> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.get(index))
        .and_then(|v| v.as_i64())
}

fn value_string(value: &Value, key: &str, max_len: usize) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .and_then(|v| clean_text(Some(v), max_len))
}

fn feature_id(feature: &Value, props: &Value) -> String {
    feature
        .get("id")
        .and_then(|v| v.as_str())
        .or_else(|| props.get("id").and_then(|v| v.as_str()))
        .or_else(|| feature.get("@id").and_then(|v| v.as_str()))
        .and_then(|v| clean_text(Some(v), 240))
        .unwrap_or_else(|| "nws-weather-alert".to_string())
}

fn alert_priority(alert: &WeatherAlertSummary) -> i32 {
    let event = alert.event.to_ascii_lowercase();
    if event.contains("tornado warning") {
        return 0;
    }
    if event.contains("severe thunderstorm warning") || event.contains("flash flood warning") {
        return 1;
    }
    match alert.severity.as_str() {
        "Extreme" => 0,
        "Severe" => 1,
        "Moderate" => 2,
        "Minor" => 3,
        _ => 4,
    }
}

fn parse_weather_alerts(json: &Value) -> Vec<WeatherAlertSummary> {
    let mut alerts: Vec<WeatherAlertSummary> = json
        .get("features")
        .and_then(|v| v.as_array())
        .map(|features| {
            features
                .iter()
                .filter_map(|feature| {
                    let props = feature.get("properties")?;
                    let event = value_string(props, "event", 120)
                        .unwrap_or_else(|| "Weather Alert".to_string());
                    let headline =
                        value_string(props, "headline", 300).unwrap_or_else(|| event.clone());
                    Some(WeatherAlertSummary {
                        id: feature_id(feature, props),
                        event,
                        headline,
                        severity: value_string(props, "severity", 40).unwrap_or_default(),
                        urgency: value_string(props, "urgency", 40).unwrap_or_default(),
                        certainty: value_string(props, "certainty", 40).unwrap_or_default(),
                        area_desc: value_string(props, "areaDesc", 400).unwrap_or_default(),
                        effective: value_string(props, "effective", 80),
                        expires: value_string(props, "expires", 80),
                        sent: value_string(props, "sent", 80),
                        description: value_string(props, "description", 1800),
                        instruction: value_string(props, "instruction", 1400),
                        web: value_string(props, "web", 260),
                        sender_name: value_string(props, "senderName", 160),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    alerts.sort_by_key(alert_priority);
    alerts.truncate(6);
    alerts
}

fn weather_alerts_to_weather_input(input: &WeatherAlertsLookupInput) -> WeatherLookupInput {
    WeatherLookupInput {
        tool: input.tool.clone(),
        query_text: input.query_text.clone(),
        day_offset: 0,
        forecast_days: 1,
        location_label: input.location_label.clone(),
        location_confidence: input.location_confidence.clone(),
        city: input.city.clone(),
        state: input.state.clone(),
        country: input.country.clone(),
        zip: input.zip.clone(),
        timezone: input.timezone.clone(),
        lat: input.lat,
        lon: input.lon,
    }
}

async fn resolve_location(
    client: &reqwest::Client,
    input: &WeatherLookupInput,
) -> Result<Option<ResolvedLocation>, String> {
    if let (Some(lat), Some(lon)) = (input.lat, input.lon) {
        if lat.is_finite() && lon.is_finite() {
            return Ok(Some(ResolvedLocation {
                lat,
                lon,
                label: clean(input.location_label.as_ref(), 120)
                    .unwrap_or_else(|| "permissioned current location".to_string()),
                timezone: clean(input.timezone.as_ref(), 80),
                confidence: clean(input.location_confidence.as_ref(), 40)
                    .unwrap_or_else(|| "high".to_string()),
            }));
        }
    }

    let city = clean(input.city.as_ref(), 80);
    let state = clean(input.state.as_ref(), 40);
    let country = clean(input.country.as_ref(), 40);
    let zip = clean(input.zip.as_ref(), 20);
    let lookup = GeocodeLookup::new(
        city.as_deref(),
        state.as_deref(),
        zip.as_deref(),
        country.as_deref(),
        input.location_label.as_deref(),
    );
    let Some(resolved) = geocode_location(client, &lookup).await? else {
        return Ok(None);
    };

    Ok(Some(ResolvedLocation {
        lat: resolved.latitude,
        lon: resolved.longitude,
        label: resolved.label,
        timezone: resolved
            .timezone
            .or_else(|| clean(input.timezone.as_ref(), 80)),
        confidence: clean(input.location_confidence.as_ref(), 40).unwrap_or(resolved.confidence),
    }))
}

fn parse_current(json: &Value) -> Option<WeatherCurrent> {
    let current = json.get("current")?;
    Some(WeatherCurrent {
        temperature_f: value_f64(current, "temperature_2m"),
        feels_like_f: value_f64(current, "apparent_temperature"),
        humidity_percent: value_f64(current, "relative_humidity_2m"),
        wind_mph: value_f64(current, "wind_speed_10m"),
        wind_direction_degrees: value_f64(current, "wind_direction_10m"),
        weather_code: value_i64(current, "weather_code"),
        observed_at: current
            .get("time")
            .and_then(|v| v.as_str())
            .map(|v| v.to_string()),
    })
}

fn parse_daily(json: &Value) -> Vec<WeatherDaily> {
    let Some(daily) = json.get("daily") else {
        return Vec::new();
    };
    let len = daily
        .get("time")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len())
        .unwrap_or(0)
        .min(10);
    (0..len)
        .filter_map(|idx| {
            let date = array_string(daily, "time", idx)?;
            Some(WeatherDaily {
                date,
                high_f: array_f64(daily, "temperature_2m_max", idx),
                low_f: array_f64(daily, "temperature_2m_min", idx),
                weather_code: array_i64(daily, "weather_code", idx),
                precipitation_probability_max: array_f64(
                    daily,
                    "precipitation_probability_max",
                    idx,
                ),
                precipitation_inches: array_f64(daily, "precipitation_sum", idx),
            })
        })
        .collect()
}

fn parse_hourly(json: &Value) -> Vec<WeatherHourly> {
    let Some(hourly) = json.get("hourly") else {
        return Vec::new();
    };
    let len = hourly
        .get("time")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len())
        .unwrap_or(0)
        .min(72);
    (0..len)
        .filter_map(|idx| {
            let time = array_string(hourly, "time", idx)?;
            Some(WeatherHourly {
                time,
                precipitation_probability: array_f64(hourly, "precipitation_probability", idx),
                precipitation_inches: array_f64(hourly, "precipitation", idx),
                weather_code: array_i64(hourly, "weather_code", idx),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn lookup_weather_live_context(
    input: WeatherLookupInput,
) -> Result<WeatherToolResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("More AI by Trier OS live-context weather")
        .build()
        .map_err(|e| format!("weather client could not start: {e}"))?;

    let location = match resolve_location(&client, &input).await {
        Ok(Some(location)) => location,
        Ok(None) => return Ok(empty_result(&input, "needs_location", None)),
        Err(e) => return Ok(empty_result(&input, "error", Some(e))),
    };

    let forecast_days = input.forecast_days.clamp(1, 10).to_string();
    let latitude = location.lat.to_string();
    let longitude = location.lon.to_string();
    let timezone = location.timezone.as_deref().unwrap_or("auto");
    let json: Value = client
        .get("https://api.open-meteo.com/v1/forecast")
        .query(&[
            ("latitude", latitude.as_str()),
            ("longitude", longitude.as_str()),
            (
                "current",
                "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m",
            ),
            (
                "daily",
                "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum",
            ),
            (
                "hourly",
                "precipitation_probability,precipitation,weather_code",
            ),
            ("temperature_unit", "fahrenheit"),
            ("wind_speed_unit", "mph"),
            ("precipitation_unit", "inch"),
            ("timezone", timezone),
            ("forecast_days", forecast_days.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("weather request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("weather provider returned an error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("weather response was not usable JSON: {e}"))?;

    let current = parse_current(&json);
    let observed_at = current.as_ref().and_then(|c| c.observed_at.clone());
    let tool = input.tool.clone();
    Ok(WeatherToolResult {
        tool: input.tool,
        status: "ok".to_string(),
        provider: "Open-Meteo".to_string(),
        source_url: "https://open-meteo.com/".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        observed_at,
        location_label: location.label,
        location_confidence: location.confidence,
        stale: false,
        cache_ttl_ms: cache_ttl_ms(&tool),
        current,
        daily: parse_daily(&json),
        hourly: parse_hourly(&json),
        error: None,
    })
}

#[tauri::command]
pub async fn lookup_weather_alerts_live_context(
    input: WeatherAlertsLookupInput,
) -> Result<WeatherAlertsToolResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("More AI by Trier OS weather-alerts (contact@trierdesign.com)")
        .build()
        .map_err(|e| format!("weather alerts client could not start: {e}"))?;

    let weather_input = weather_alerts_to_weather_input(&input);
    let location = match resolve_location(&client, &weather_input).await {
        Ok(Some(location)) => location,
        Ok(None) => return Ok(empty_alerts_result(&input, "needs_location", None)),
        Err(e) => return Ok(empty_alerts_result(&input, "error", Some(e))),
    };

    let lat = location.lat.to_string();
    let lon = location.lon.to_string();
    let source_url = format!("https://api.weather.gov/alerts/active?point={lat},{lon}");
    let json: Value = client
        .get(&source_url)
        .header("Accept", "application/geo+json")
        .send()
        .await
        .map_err(|e| format!("weather alerts request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("weather alerts provider returned an error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("weather alerts response was not usable JSON: {e}"))?;

    let alerts = parse_weather_alerts(&json);
    let status = if alerts.is_empty() { "no_alerts" } else { "ok" };

    Ok(WeatherAlertsToolResult {
        tool: input.tool,
        status: status.to_string(),
        provider: "National Weather Service".to_string(),
        source_url,
        generated_at: chrono::Utc::now().to_rfc3339(),
        location_label: location.label,
        location_confidence: location.confidence,
        cache_ttl_ms: cache_ttl_ms("weather.alerts"),
        alerts,
        error: None,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SportsLookupInput {
    pub tool: String,
    pub query_text: String,
    pub league: Option<String>,
    pub team: Option<String>,
    pub day_offset: i8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SportsTeamScore {
    pub display_name: String,
    pub short_display_name: String,
    pub abbreviation: String,
    pub home_away: String,
    pub score: String,
    pub winner: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SportsEventSummary {
    pub id: String,
    pub league: String,
    pub league_name: String,
    pub name: String,
    pub short_name: String,
    pub start_time: Option<String>,
    pub status_state: String,
    pub status_description: String,
    pub status_detail: String,
    pub period: Option<i64>,
    pub display_clock: Option<String>,
    pub venue: Option<String>,
    pub competitors: Vec<SportsTeamScore>,
    pub source_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SportsToolResult {
    pub tool: String,
    pub status: String,
    pub provider: String,
    pub source_url: String,
    pub generated_at: String,
    pub stale: bool,
    pub cache_ttl_ms: u64,
    pub query_team: Option<String>,
    pub league: Option<String>,
    pub events: Vec<SportsEventSummary>,
    pub error: Option<String>,
}

const SPORTS_ENDPOINTS: &[(&str, &str, &str)] = &[
    (
        "nfl",
        "NFL",
        "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard",
    ),
    (
        "nba",
        "NBA",
        "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard",
    ),
    (
        "mlb",
        "MLB",
        "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard",
    ),
    (
        "nhl",
        "NHL",
        "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard",
    ),
    (
        "wnba",
        "WNBA",
        "https://site.api.espn.com/apis/site/v2/sports/basketball/wnba/scoreboard",
    ),
    (
        "college-football",
        "College Football",
        "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard",
    ),
    (
        "mens-college-basketball",
        "Men's College Basketball",
        "https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard",
    ),
    (
        "womens-college-basketball",
        "Women's College Basketball",
        "https://site.api.espn.com/apis/site/v2/sports/basketball/womens-college-basketball/scoreboard",
    ),
];

fn normalize_sports_text(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn sports_str(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

fn sports_optional_str(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(|v| v.to_string())
}

fn sports_first_link(value: &Value) -> Option<String> {
    value
        .get("links")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|link| link.get("href"))
        .and_then(|v| v.as_str())
        .map(|v| v.to_string())
}

fn requested_sports_endpoints(
    league: Option<&String>,
) -> Vec<(&'static str, &'static str, &'static str)> {
    let Some(league) = league else {
        return SPORTS_ENDPOINTS.to_vec();
    };
    let normalized = normalize_sports_text(league);
    SPORTS_ENDPOINTS
        .iter()
        .copied()
        .filter(|(key, name, _)| {
            normalize_sports_text(key) == normalized || normalize_sports_text(name) == normalized
        })
        .collect()
}

fn parse_sports_event(
    league: &str,
    league_name: &str,
    event: &Value,
) -> Option<SportsEventSummary> {
    let competition = event
        .get("competitions")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())?;
    let status = competition.get("status").or_else(|| event.get("status"));
    let status_type = status.and_then(|v| v.get("type"));
    let competitors = competition
        .get("competitors")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|competitor| {
                    let team = competitor.get("team")?;
                    Some(SportsTeamScore {
                        display_name: sports_str(team, "displayName"),
                        short_display_name: sports_str(team, "shortDisplayName"),
                        abbreviation: sports_str(team, "abbreviation"),
                        home_away: sports_str(competitor, "homeAway"),
                        score: sports_str(competitor, "score"),
                        winner: competitor.get("winner").and_then(|v| v.as_bool()),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Some(SportsEventSummary {
        id: sports_str(event, "id"),
        league: league.to_string(),
        league_name: league_name.to_string(),
        name: sports_str(event, "name"),
        short_name: sports_str(event, "shortName"),
        start_time: sports_optional_str(event, "date"),
        status_state: status_type
            .and_then(|v| v.get("state"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        status_description: status_type
            .and_then(|v| v.get("description"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        status_detail: status
            .and_then(|v| v.get("type"))
            .and_then(|v| v.get("detail"))
            .and_then(|v| v.as_str())
            .or_else(|| {
                status
                    .and_then(|v| v.get("detail"))
                    .and_then(|v| v.as_str())
            })
            .unwrap_or("")
            .to_string(),
        period: status
            .and_then(|v| v.get("period"))
            .and_then(|v| v.as_i64()),
        display_clock: status
            .and_then(|v| v.get("displayClock"))
            .and_then(|v| v.as_str())
            .map(|v| v.to_string()),
        venue: competition
            .get("venue")
            .and_then(|v| v.get("fullName"))
            .and_then(|v| v.as_str())
            .map(|v| v.to_string()),
        competitors,
        source_url: sports_first_link(event).unwrap_or_else(|| "https://www.espn.com/".to_string()),
    })
}

fn sports_team_terms(team: &SportsTeamScore) -> Vec<String> {
    [
        team.display_name.as_str(),
        team.short_display_name.as_str(),
        team.abbreviation.as_str(),
    ]
    .iter()
    .map(|term| normalize_sports_text(term))
    .filter(|term| !term.is_empty())
    .collect()
}

fn sports_team_matches(query: &str, team_hint: Option<&String>, team: &SportsTeamScore) -> bool {
    let target = normalize_sports_text(team_hint.map(String::as_str).unwrap_or(query));
    if target.is_empty() {
        return false;
    }
    sports_team_terms(team)
        .into_iter()
        .any(|term| !term.is_empty() && (target.contains(&term) || term.contains(&target)))
}

fn sports_matching_team_name(
    query: &str,
    team_hint: Option<&String>,
    event: &SportsEventSummary,
) -> Option<String> {
    event
        .competitors
        .iter()
        .find(|team| sports_team_matches(query, team_hint, team))
        .map(|team| {
            if team.display_name.is_empty() {
                team.short_display_name.clone()
            } else {
                team.display_name.clone()
            }
        })
}

fn sports_event_matches(
    query: &str,
    team_hint: Option<&String>,
    event: &SportsEventSummary,
) -> bool {
    event
        .competitors
        .iter()
        .any(|team| sports_team_matches(query, team_hint, team))
}

fn sports_cache_ttl_ms(events: &[SportsEventSummary]) -> u64 {
    let state = events
        .first()
        .map(|event| event.status_state.as_str())
        .unwrap_or("none");
    match state {
        "in" => 15 * 1000,
        "post" => 5 * 60 * 1000,
        "pre" => 60 * 1000,
        _ => 60 * 1000,
    }
}

fn sports_empty_result(
    input: &SportsLookupInput,
    status: &str,
    error: Option<String>,
) -> SportsToolResult {
    SportsToolResult {
        tool: input.tool.clone(),
        status: status.to_string(),
        provider: "ESPN".to_string(),
        source_url: "https://site.api.espn.com/apis/site/v2/sports/".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        stale: false,
        cache_ttl_ms: 60 * 1000,
        query_team: clean(input.team.as_ref(), 100),
        league: clean(input.league.as_ref(), 60),
        events: Vec::new(),
        error,
    }
}

#[tauri::command]
pub async fn lookup_sports_live_context(
    input: SportsLookupInput,
) -> Result<SportsToolResult, String> {
    let query = clean_text(Some(input.query_text.as_str()), 200).unwrap_or_default();
    let query_normalized = normalize_sports_text(&query);
    if query_normalized.is_empty() {
        return Ok(sports_empty_result(&input, "needs_team", None));
    }

    let endpoints = requested_sports_endpoints(input.league.as_ref());
    if endpoints.is_empty() {
        return Ok(sports_empty_result(
            &input,
            "error",
            Some("I do not have that league wired to a live scoreboard yet.".to_string()),
        ));
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("More AI by Trier OS live-context sports")
        .build()
        .map_err(|e| format!("sports client could not start: {e}"))?;

    let mut matched_events: Vec<SportsEventSummary> = Vec::new();
    let mut query_team = clean(input.team.as_ref(), 100);
    let mut first_error: Option<String> = None;
    let mut successful_requests = 0usize;
    let use_date = input.day_offset != 0
        || query_normalized.contains("today")
        || query_normalized.contains("tonight")
        || query_normalized.contains("yesterday")
        || query_normalized.contains("tomorrow");
    let date = (chrono::Local::now().date_naive()
        + chrono::Duration::days(input.day_offset as i64))
    .format("%Y%m%d")
    .to_string();

    for (league, league_name, endpoint) in endpoints {
        let mut request = client.get(endpoint).query(&[("limit", "1000")]);
        if use_date {
            request = request.query(&[("dates", date.as_str())]);
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(e) => {
                first_error.get_or_insert_with(|| format!("{league_name} request failed: {e}"));
                continue;
            }
        };
        let json: Value = match response.error_for_status() {
            Ok(response) => match response.json().await {
                Ok(json) => json,
                Err(e) => {
                    first_error.get_or_insert_with(|| {
                        format!("{league_name} response was not usable JSON: {e}")
                    });
                    continue;
                }
            },
            Err(e) => {
                first_error.get_or_insert_with(|| {
                    format!("{league_name} provider returned an error: {e}")
                });
                continue;
            }
        };
        successful_requests += 1;
        let events = json
            .get("events")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for event_value in events {
            let Some(event) = parse_sports_event(league, league_name, &event_value) else {
                continue;
            };
            let include_event = if input
                .team
                .as_ref()
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
            {
                sports_event_matches(&query_normalized, input.team.as_ref(), &event)
            } else if input
                .league
                .as_ref()
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
            {
                true
            } else {
                sports_event_matches(&query_normalized, None, &event)
            };
            if include_event {
                if query_team.is_none() {
                    query_team =
                        sports_matching_team_name(&query_normalized, input.team.as_ref(), &event);
                }
                matched_events.push(event);
            }
        }
    }

    if matched_events.is_empty() {
        if successful_requests == 0 {
            return Ok(sports_empty_result(
                &input,
                "error",
                first_error
                    .or_else(|| Some("No sports provider returned usable data.".to_string())),
            ));
        }
        return Ok(sports_empty_result(&input, "not_playing", None));
    }

    matched_events.sort_by(|a, b| {
        let live_a = if a.status_state == "in" { 0 } else { 1 };
        let live_b = if b.status_state == "in" { 0 } else { 1 };
        live_a
            .cmp(&live_b)
            .then_with(|| a.start_time.cmp(&b.start_time))
    });

    let cache_ttl_ms = sports_cache_ttl_ms(&matched_events);
    let source_url = matched_events
        .first()
        .map(|event| event.source_url.clone())
        .unwrap_or_else(|| "https://www.espn.com/".to_string());
    Ok(SportsToolResult {
        tool: input.tool,
        status: "ok".to_string(),
        provider: "ESPN".to_string(),
        source_url,
        generated_at: chrono::Utc::now().to_rfc3339(),
        stale: false,
        cache_ttl_ms,
        query_team,
        league: clean(input.league.as_ref(), 60),
        events: matched_events,
        error: None,
    })
}
