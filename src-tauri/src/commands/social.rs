// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! social.rs — Phase 26: Social Context Hub
//! ==========================================
//! Read-only social account management, post ingestion, and style profile storage.
//! V1 supports Twitter/X (Bearer Token) and manual text import.
//! Bearer tokens are never stored in more_ai.db — only the token_key reference.
//! The token itself lives in keys.db via the existing key_store layer.

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::key_store;
use crate::AppState;

// ── Data Types ────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SocialAccount {
    pub id: String,
    pub platform: String,
    pub display_name: String,
    pub handle: Option<String>,
    pub last_synced_at: Option<String>,
    pub post_count: i64,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SocialPost {
    pub id: String,
    pub account_id: String,
    pub platform_post_id: Option<String>,
    pub content: String,
    pub posted_at: Option<String>,
    pub engagement_score: i64,
    pub imported_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StyleProfileRecord {
    pub id: String,
    pub name: String,
    pub account_ids: String,
    pub source_hash: String,
    pub version: i64,
    pub is_active: bool,
    pub profile_json: String,
    pub user_notes: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct SyncResult {
    pub imported: usize,
    pub skipped: usize,
    pub error: Option<String>,
}

// ── Account Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_social_accounts(state: State<'_, AppState>) -> Result<Vec<SocialAccount>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, platform, display_name, handle, last_synced_at, post_count, created_at
         FROM social_accounts ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let accounts = rows
        .iter()
        .map(|r| SocialAccount {
            id: r.get("id"),
            platform: r.get("platform"),
            display_name: r.get("display_name"),
            handle: r.get("handle"),
            last_synced_at: r.get("last_synced_at"),
            post_count: r.get("post_count"),
            created_at: r.get("created_at"),
        })
        .collect();

    Ok(accounts)
}

#[tauri::command]
pub async fn add_social_account(
    platform: String,
    display_name: String,
    handle: Option<String>,
    token: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let token_key = format!("social_{}", id);
    let pool = &*state.pool;

    // Store the bearer token in keys.db — never in more_ai.db
    key_store::store_key(&token_key, &token)
        .await
        .map_err(|e| format!("Failed to store token: {e}"))?;

    sqlx::query(
        "INSERT INTO social_accounts (id, platform, display_name, handle, token_key)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&platform)
    .bind(&display_name)
    .bind(&handle)
    .bind(&token_key)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn remove_social_account(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    // Get token_key first so we can clean up keys.db
    let row = sqlx::query("SELECT token_key FROM social_accounts WHERE id = ?")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        let token_key: String = r.get("token_key");
        let _ = key_store::delete_key(&token_key).await;
    }

    // ON DELETE CASCADE removes associated posts automatically
    sqlx::query("DELETE FROM social_accounts WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

// ── Post Ingestion ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn sync_social_posts(
    account_id: String,
    state: State<'_, AppState>,
) -> Result<SyncResult, String> {
    let pool = &*state.pool;
    let row = sqlx::query("SELECT platform, handle, token_key FROM social_accounts WHERE id = ?")
        .bind(&account_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Account not found".to_string())?;

    let platform: String = row.get("platform");
    let handle: Option<String> = row.get("handle");
    let token_key: String = row.get("token_key");

    let token = key_store::retrieve_key(&token_key)
        .await
        .map_err(|e| format!("Failed to retrieve token: {e}"))?;

    let result = match platform.as_str() {
        "twitter" => sync_twitter_posts(&account_id, &handle, &token, &state).await,
        "manual" => Ok(SyncResult {
            imported: 0,
            skipped: 0,
            error: None,
        }),
        _ => Err(format!("Unsupported platform: {platform}")),
    }?;

    // Update last_synced_at and post_count
    let _ = sqlx::query(
        "UPDATE social_accounts
         SET last_synced_at = datetime('now'),
             post_count = (SELECT COUNT(*) FROM social_posts WHERE account_id = ?)
         WHERE id = ?",
    )
    .bind(&account_id)
    .bind(&account_id)
    .execute(pool)
    .await;

    Ok(result)
}

async fn sync_twitter_posts(
    account_id: &str,
    handle: &Option<String>,
    bearer_token: &str,
    state: &State<'_, AppState>,
) -> Result<SyncResult, String> {
    let pool = &*state.pool;
    let handle = handle.as_deref().ok_or("Twitter handle is required")?;
    let handle = handle.trim_start_matches('@');

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    // Step 1: resolve user ID from handle
    let user_resp = client
        .get(format!(
            "https://api.twitter.com/2/users/by/username/{handle}"
        ))
        .bearer_auth(bearer_token)
        .send()
        .await
        .map_err(|e| format!("Twitter API unreachable: {e}"))?;

    if !user_resp.status().is_success() {
        let status = user_resp.status();
        let body = user_resp.text().await.unwrap_or_default();
        return Ok(SyncResult {
            imported: 0,
            skipped: 0,
            error: Some(format!("Twitter returned {status}: {body}")),
        });
    }

    let user_json: serde_json::Value = user_resp.json().await.map_err(|e| e.to_string())?;
    let user_id = user_json["data"]["id"]
        .as_str()
        .ok_or("Could not parse user ID from Twitter response")?
        .to_string();

    // Step 2: fetch up to 100 recent tweets
    let tweets_resp = client
        .get(format!(
            "https://api.twitter.com/2/users/{user_id}/tweets\
             ?max_results=100&tweet.fields=created_at,public_metrics&exclude=retweets,replies"
        ))
        .bearer_auth(bearer_token)
        .send()
        .await
        .map_err(|e| format!("Twitter API error: {e}"))?;

    if !tweets_resp.status().is_success() {
        let status = tweets_resp.status();
        return Ok(SyncResult {
            imported: 0,
            skipped: 0,
            error: Some(format!("Twitter returned {status} fetching tweets")),
        });
    }

    let tweets_json: serde_json::Value = tweets_resp.json().await.map_err(|e| e.to_string())?;
    let tweets = match tweets_json["data"].as_array() {
        Some(t) => t.clone(),
        None => {
            return Ok(SyncResult {
                imported: 0,
                skipped: 0,
                error: None,
            })
        }
    };

    let mut imported = 0usize;
    let mut skipped = 0usize;

    for tweet in &tweets {
        let platform_post_id = tweet["id"].as_str().unwrap_or("").to_string();
        let content = tweet["text"].as_str().unwrap_or("").to_string();
        let posted_at = tweet["created_at"].as_str().map(String::from);
        let metrics = &tweet["public_metrics"];
        let likes = metrics["like_count"].as_i64().unwrap_or(0);
        let retweets = metrics["retweet_count"].as_i64().unwrap_or(0);
        let engagement = likes + retweets;

        if content.is_empty() {
            skipped += 1;
            continue;
        }

        // Skip if already imported
        let exists: bool = sqlx::query_scalar(
            "SELECT COUNT(*) > 0 FROM social_posts
             WHERE account_id = ? AND platform_post_id = ?",
        )
        .bind(account_id)
        .bind(&platform_post_id)
        .fetch_one(pool)
        .await
        .unwrap_or(false);

        if exists {
            skipped += 1;
            continue;
        }

        let post_id = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT INTO social_posts (id, account_id, platform_post_id, content, posted_at, engagement_score)
             VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(&post_id)
        .bind(account_id)
        .bind(&platform_post_id)
        .bind(&content)
        .bind(&posted_at)
        .bind(engagement)
        .execute(pool)
        .await;

        imported += 1;
    }

    Ok(SyncResult {
        imported,
        skipped,
        error: None,
    })
}

#[tauri::command]
pub async fn import_manual_posts(
    account_id: String,
    text: String,
    state: State<'_, AppState>,
) -> Result<SyncResult, String> {
    let pool = &*state.pool;
    let posts: Vec<&str> = text
        .split('\n')
        .map(|l| l.trim())
        .filter(|l| l.len() > 20)
        .collect();

    let mut imported = 0usize;

    for content in posts {
        let post_id = Uuid::new_v4().to_string();
        let _ = sqlx::query("INSERT INTO social_posts (id, account_id, content) VALUES (?, ?, ?)")
            .bind(&post_id)
            .bind(&account_id)
            .bind(content)
            .execute(pool)
            .await;
        imported += 1;
    }

    let _ = sqlx::query(
        "UPDATE social_accounts
         SET last_synced_at = datetime('now'),
             post_count = (SELECT COUNT(*) FROM social_posts WHERE account_id = ?)
         WHERE id = ?",
    )
    .bind(&account_id)
    .bind(&account_id)
    .execute(pool)
    .await;

    Ok(SyncResult {
        imported,
        skipped: 0,
        error: None,
    })
}

#[tauri::command]
pub async fn get_social_posts(
    account_id: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<SocialPost>, String> {
    let pool = &*state.pool;
    let limit = limit.unwrap_or(200);
    let rows = sqlx::query(
        "SELECT id, account_id, platform_post_id, content, posted_at, engagement_score, imported_at
         FROM social_posts WHERE account_id = ?
         ORDER BY COALESCE(posted_at, imported_at) DESC LIMIT ?",
    )
    .bind(&account_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let posts = rows
        .iter()
        .map(|r| SocialPost {
            id: r.get("id"),
            account_id: r.get("account_id"),
            platform_post_id: r.get("platform_post_id"),
            content: r.get("content"),
            posted_at: r.get("posted_at"),
            engagement_score: r.get("engagement_score"),
            imported_at: r.get("imported_at"),
        })
        .collect();

    Ok(posts)
}

// ── Style Profile Commands ────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_style_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<StyleProfileRecord>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, account_ids, source_hash, version, is_active,
                profile_json, user_notes, created_at
         FROM style_profiles ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let profiles = rows
        .iter()
        .map(|r| StyleProfileRecord {
            id: r.get("id"),
            name: r.get("name"),
            account_ids: r.get("account_ids"),
            source_hash: r.get("source_hash"),
            version: r.get("version"),
            is_active: r.get::<i64, _>("is_active") != 0,
            profile_json: r.get("profile_json"),
            user_notes: r.get("user_notes"),
            created_at: r.get("created_at"),
        })
        .collect();

    Ok(profiles)
}

#[tauri::command]
pub async fn save_style_profile(
    name: String,
    account_ids: String,
    profile_json: String,
    source_hash: String,
    user_notes: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;

    let version: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(version), 0) + 1 FROM style_profiles WHERE name = ?",
    )
    .bind(&name)
    .fetch_one(pool)
    .await
    .unwrap_or(1);

    let id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO style_profiles (id, name, account_ids, source_hash, version, profile_json, user_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&name)
    .bind(&account_ids)
    .bind(&source_hash)
    .bind(version)
    .bind(&profile_json)
    .bind(&user_notes)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn set_active_style_profile(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE style_profiles SET is_active = 0")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    sqlx::query("UPDATE style_profiles SET is_active = 1 WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn get_active_style_profile(
    state: State<'_, AppState>,
) -> Result<Option<StyleProfileRecord>, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, account_ids, source_hash, version, is_active,
                profile_json, user_notes, created_at
         FROM style_profiles WHERE is_active = 1 LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(|r| StyleProfileRecord {
        id: r.get("id"),
        name: r.get("name"),
        account_ids: r.get("account_ids"),
        source_hash: r.get("source_hash"),
        version: r.get("version"),
        is_active: true,
        profile_json: r.get("profile_json"),
        user_notes: r.get("user_notes"),
        created_at: r.get("created_at"),
    }))
}

#[tauri::command]
pub async fn delete_style_profile(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM style_profiles WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
