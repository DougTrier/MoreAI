// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// social_campaign.rs — D7: Governed Social Campaign Automation
// =============================================================
// "DugBee, post about More AI features every 4 hours on LinkedIn.
//  Keep it under 50 words. Start in Draft Only mode."
//
// Trust escalation model (user must manually graduate each level):
//   Draft Only  — AI drafts, user reviews and manually posts (no automation)
//   Assisted    — DugBee presents draft, user clicks Approve to post
//   Trusted     — Pre-approved campaign rules, posts auto-queue then execute
//   Autonomous  — Fully automatic within campaign constraints
//
// Campaign Memory — prevents topic/phrase repetition:
//   Before each draft, query the last 30 posts for this campaign.
//   Send the used topics to the AI planner as context: "avoid these angles."
//
// Pipeline per post:
//   1. PLAN    — pick a fresh angle from the topic seed, avoid past topics
//   2. DRAFT   — copywriter agent writes to constraints (max_words, platform tone)
//   3. COMPLY  — verify: char count, word count, no repetition, tone check
//   4. QUEUE   — store as 'pending_approval' (draft_only/assisted) or 'scheduled' (trusted+)
//   5. APPROVE — user clicks or DugBee auto-approves (trusted/autonomous)
//   6. REPORT  — push to briefing bus (drafts for review + post confirmations)
//
// Browser/posting: D7 queues posts and provides the text. Actual browser-posting
// is out of scope (handled by the user manually for draft_only/assisted, and by
// AI Web Agent / browser.rs in a future D7+ patch for trusted/autonomous).
//
// NOTE: Uses sqlx::query() (non-macro) throughout — migration 0291.
//
// Commands exposed to the frontend:
//   campaign_create       — create a new campaign
//   campaign_list         — list all campaigns (with post counts)
//   campaign_pause        — pause scheduling
//   campaign_resume       — resume scheduling
//   campaign_cancel       — cancel (marks completed, no more posts)
//   campaign_draft_next   — draft the next post for a campaign (manual trigger)
//   campaign_post_list    — list posts for a campaign
//   campaign_post_approve — user approves a draft post
//   campaign_post_reject  — user rejects a draft with optional reason

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::{command, State};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocialCampaign {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub topic_seed: String,
    pub target_audience: Option<String>,
    pub frequency_hours: i64,
    pub max_posts: i64,
    pub trust_level: String,
    pub max_words: i64,
    pub posts_drafted: i64,
    pub posts_published: i64,
    pub status: String,
    pub created_at: String,
    pub next_post_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CampaignPost {
    pub id: String,
    pub campaign_id: String,
    pub sequence_num: i64,
    pub platform: String,
    pub topic_used: String,
    pub post_text: String,
    pub word_count: Option<i64>,
    pub char_count: Option<i64>,
    pub compliance_ok: bool,
    pub compliance_notes: Option<String>,
    pub status: String,
    pub approved_by: Option<String>,
    pub approved_at: Option<String>,
    pub scheduled_for: Option<String>,
    pub posted_at: Option<String>,
    pub rejection_reason: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateCampaignInput {
    pub name: String,
    pub platform: String,
    pub topic_seed: String,
    pub target_audience: Option<String>,
    pub frequency_hours: Option<i64>,
    pub max_posts: Option<i64>,
    pub trust_level: Option<String>,
    pub max_words: Option<i64>,
}

fn row_to_campaign(row: &sqlx::sqlite::SqliteRow) -> SocialCampaign {
    SocialCampaign {
        id: row.get("id"),
        name: row.get("name"),
        platform: row.get("platform"),
        topic_seed: row.get("topic_seed"),
        target_audience: row.get("target_audience"),
        frequency_hours: row.get("frequency_hours"),
        max_posts: row.get("max_posts"),
        trust_level: row.get("trust_level"),
        max_words: row.get("max_words"),
        posts_drafted: row.get("posts_drafted"),
        posts_published: row.get("posts_published"),
        status: row.get("status"),
        created_at: row.get("created_at"),
        next_post_at: row.get("next_post_at"),
        completed_at: row.get("completed_at"),
    }
}

fn row_to_post(row: &sqlx::sqlite::SqliteRow) -> CampaignPost {
    let compliance_ok_i: i64 = row.get("compliance_ok");
    CampaignPost {
        id: row.get("id"),
        campaign_id: row.get("campaign_id"),
        sequence_num: row.get("sequence_num"),
        platform: row.get("platform"),
        topic_used: row.get("topic_used"),
        post_text: row.get("post_text"),
        word_count: row.get("word_count"),
        char_count: row.get("char_count"),
        compliance_ok: compliance_ok_i != 0,
        compliance_notes: row.get("compliance_notes"),
        status: row.get("status"),
        approved_by: row.get("approved_by"),
        approved_at: row.get("approved_at"),
        scheduled_for: row.get("scheduled_for"),
        posted_at: row.get("posted_at"),
        rejection_reason: row.get("rejection_reason"),
        created_at: row.get("created_at"),
    }
}

// ---------------------------------------------------------------------------
// Internal: campaign memory query
// ---------------------------------------------------------------------------

/// Returns the last N topics used in this campaign (for repetition avoidance).
async fn get_used_topics(campaign_id: &str, limit: i64, pool: &sqlx::SqlitePool) -> Vec<String> {
    let rows = sqlx::query(
        "SELECT topic_used FROM campaign_posts
         WHERE campaign_id=? ORDER BY sequence_num DESC LIMIT ?",
    )
    .bind(campaign_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows.iter()
        .map(|r| r.get::<String, _>("topic_used"))
        .collect()
}

// ---------------------------------------------------------------------------
// Internal: content planning
// ---------------------------------------------------------------------------

/// Use AI to pick a fresh content angle, avoiding previously-used topics.
async fn plan_post_angle(topic_seed: &str, platform: &str, used_topics: &[String]) -> String {
    let avoid_clause = if used_topics.is_empty() {
        String::new()
    } else {
        format!(
            "\n\nDo NOT use any of these topic angles that were already covered:\n{}",
            used_topics
                .iter()
                .enumerate()
                .map(|(i, t)| format!("{}. {t}", i + 1))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };

    let prompt = format!(
        "You are a content strategist for a professional AI software product.\n\
         Campaign topic: {topic_seed}\n\
         Platform: {platform}\n\
         \n\
         Suggest ONE specific angle or sub-topic for the next social media post. \
         Be concrete and specific — not generic like 'talk about features'. \
         Give only the angle in one sentence, no explanation.{avoid_clause}"
    );

    let brain = crate::commands::dugbee_brain::select_brain_for_input(&prompt);
    crate::commands::dugbee_brain::query_brain(&prompt, &brain)
        .await
        .unwrap_or_else(|_| topic_seed.to_string())
}

// ---------------------------------------------------------------------------
// Internal: copywriting
// ---------------------------------------------------------------------------

/// Platform-specific tone guidance.
fn platform_tone(platform: &str) -> &'static str {
    match platform {
        "linkedin" => "professional, specific, outcome-focused. No hashtag spam. 1–3 relevant hashtags at most.",
        "twitter"  => "punchy, direct, 280 chars max. One strong insight. Optional hashtag.",
        "reddit"   => "honest, specific, no marketing speak. Sound like a practitioner, not a marketer.",
        _          => "clear, professional, concise.",
    }
}

/// Draft a post using the AI brain.
async fn draft_post(
    topic_used: &str,
    platform: &str,
    max_words: i64,
    target_audience: Option<&str>,
) -> Result<String, String> {
    let audience_clause = match target_audience {
        Some(a) if !a.is_empty() => format!("\nTarget audience: {a}"),
        _ => String::new(),
    };
    let tone = platform_tone(platform);

    let prompt = format!(
        "Write a {platform} post about: {topic_used}\n\
         \n\
         Tone: {tone}\n\
         Word limit: {max_words} words maximum.{audience_clause}\n\
         \n\
         Rules:\n\
         - Start immediately with the most compelling point. No filler opening like 'I'm excited to share'.\n\
         - Every sentence must be specific. No vague claims.\n\
         - Do not reveal you are an AI.\n\
         - Output only the post text. No commentary."
    );

    let brain = crate::commands::dugbee_brain::select_brain_for_input(&prompt);
    crate::commands::dugbee_brain::query_brain(&prompt, &brain).await
}

// ---------------------------------------------------------------------------
// Internal: compliance verification
// ---------------------------------------------------------------------------

struct ComplianceResult {
    ok: bool,
    notes: String,
    word_count: i64,
    char_count: i64,
}

fn verify_compliance(post_text: &str, platform: &str, max_words: i64) -> ComplianceResult {
    let words: Vec<&str> = post_text.split_whitespace().collect();
    let word_count = words.len() as i64;
    let char_count = post_text.chars().count() as i64;

    let mut notes: Vec<String> = Vec::new();

    // Word count check
    if word_count > max_words {
        notes.push(format!("Too long: {word_count} words (max {max_words})"));
    }

    // Platform-specific char limits
    let char_limit = match platform {
        "twitter" => Some(280_i64),
        _ => None,
    };
    if let Some(limit) = char_limit {
        if char_count > limit {
            notes.push(format!("Character limit exceeded: {char_count}/{limit}"));
        }
    }

    // Basic tone checks — flag marketing language
    let lower = post_text.to_lowercase();
    let banned_phrases = [
        "excited to share",
        "thrilled to announce",
        "game-changer",
        "revolutionary",
        "i'm excited",
        "i am excited",
        "cutting-edge",
        "state-of-the-art",
    ];
    for phrase in &banned_phrases {
        if lower.contains(phrase) {
            notes.push(format!("Marketing language detected: '{phrase}'"));
        }
    }

    // Must have some content
    if post_text.trim().len() < 20 {
        notes.push("Post is too short — minimum 20 characters".to_string());
    }

    let ok = notes.is_empty();
    let notes_str = if ok {
        "All checks passed.".to_string()
    } else {
        notes.join("; ")
    };

    ComplianceResult {
        ok,
        notes: notes_str,
        word_count,
        char_count,
    }
}

// ---------------------------------------------------------------------------
// Internal: scheduling
// ---------------------------------------------------------------------------

/// Calculate next post time: now + frequency_hours.
fn next_post_time(frequency_hours: i64) -> String {
    let next = chrono::Utc::now() + chrono::Duration::hours(frequency_hours);
    next.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Create a new social media campaign.
#[command]
pub async fn campaign_create(
    input: CreateCampaignInput,
    state: State<'_, AppState>,
) -> Result<SocialCampaign, String> {
    let pool = &*state.pool;
    let id = format!(
        "camp_{}",
        &Uuid::new_v4().to_string().replace('-', "")[..12]
    );
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let freq = input.frequency_hours.unwrap_or(4);
    let max_p = input.max_posts.unwrap_or(10);
    let trust = input
        .trust_level
        .as_deref()
        .unwrap_or("draft_only")
        .to_string();
    let mwords = input.max_words.unwrap_or(50);
    let next_post = next_post_time(0); // first post can be drafted immediately

    // Validate platform
    let platform = match input.platform.to_lowercase().as_str() {
        "linkedin" | "twitter" | "reddit" => input.platform.to_lowercase(),
        other => {
            return Err(format!(
                "Unknown platform '{other}'. Use: linkedin, twitter, reddit"
            ))
        }
    };

    // Validate trust level
    match trust.as_str() {
        "draft_only" | "assisted" | "trusted" | "autonomous" => {}
        other => {
            return Err(format!(
                "Unknown trust level '{other}'. Use: draft_only, assisted, trusted, autonomous"
            ))
        }
    }

    sqlx::query(
        "INSERT INTO social_campaigns
         (id, name, platform, topic_seed, target_audience, frequency_hours, max_posts,
          trust_level, max_words, status, created_at, next_post_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
    )
    .bind(&id)
    .bind(&input.name)
    .bind(&platform)
    .bind(&input.topic_seed)
    .bind(&input.target_audience)
    .bind(freq)
    .bind(max_p)
    .bind(&trust)
    .bind(mwords)
    .bind(&now)
    .bind(&next_post)
    .execute(pool)
    .await
    .map_err(|e| format!("campaign_create insert: {e}"))?;

    // Push to briefing bus
    crate::commands::dugbee_briefing_bus::bus_push(
        "social_campaign",
        "Social Campaign",
        &format!(
            "Campaign '{}' created on {}. Trust level: {}. Posts every {}h.",
            input.name, platform, trust, freq
        ),
        None,
        "normal",
        false,
        vec!["Draft next post".to_string()],
    )
    .await;

    let row = sqlx::query(
        "SELECT id, name, platform, topic_seed, target_audience, frequency_hours, max_posts,
                trust_level, max_words, posts_drafted, posts_published, status,
                created_at, next_post_at, completed_at
         FROM social_campaigns WHERE id=?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("campaign_create fetch: {e}"))?;

    Ok(row_to_campaign(&row))
}

/// List all social media campaigns.
#[command]
pub async fn campaign_list(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<SocialCampaign>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, name, platform, topic_seed, target_audience, frequency_hours, max_posts,
                trust_level, max_words, posts_drafted, posts_published, status,
                created_at, next_post_at, completed_at
         FROM social_campaigns ORDER BY created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("campaign_list: {e}"))?;
    Ok(rows.iter().map(row_to_campaign).collect())
}

/// Pause a campaign (no more auto-scheduling until resumed).
#[command]
pub async fn campaign_pause(campaign_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE social_campaigns SET status='paused' WHERE id=?")
        .bind(&campaign_id)
        .execute(pool)
        .await
        .map_err(|e| format!("campaign_pause: {e}"))?;
    Ok(())
}

/// Resume a paused campaign.
#[command]
pub async fn campaign_resume(
    campaign_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let next = next_post_time(0); // allow immediate next draft
    sqlx::query("UPDATE social_campaigns SET status='active', next_post_at=? WHERE id=?")
        .bind(&next)
        .bind(&campaign_id)
        .execute(pool)
        .await
        .map_err(|e| format!("campaign_resume: {e}"))?;
    Ok(())
}

/// Cancel a campaign permanently.
#[command]
pub async fn campaign_cancel(
    campaign_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE social_campaigns SET status='cancelled', completed_at=? WHERE id=?")
        .bind(&now)
        .bind(&campaign_id)
        .execute(pool)
        .await
        .map_err(|e| format!("campaign_cancel: {e}"))?;
    Ok(())
}

/// Draft the next post for a campaign.
/// Runs the full plan→draft→comply pipeline and stores the result.
/// For draft_only/assisted: status = 'pending_approval'.
/// For trusted/autonomous: status = 'approved' + scheduled_for set.
#[command]
pub async fn campaign_draft_next(
    campaign_id: String,
    state: State<'_, AppState>,
) -> Result<CampaignPost, String> {
    let pool = &*state.pool;

    // Load campaign
    let camp_row = sqlx::query(
        "SELECT id, name, platform, topic_seed, target_audience, frequency_hours, max_posts,
                trust_level, max_words, posts_drafted, posts_published, status,
                created_at, next_post_at, completed_at
         FROM social_campaigns WHERE id=?",
    )
    .bind(&campaign_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("campaign_draft_next fetch: {e}"))?
    .ok_or_else(|| format!("Campaign '{campaign_id}' not found"))?;

    let campaign = row_to_campaign(&camp_row);

    if campaign.status == "cancelled" || campaign.status == "completed" {
        return Err(format!(
            "Campaign is '{}' — cannot draft more posts",
            campaign.status
        ));
    }

    // Check max posts
    if campaign.max_posts > 0 && campaign.posts_drafted >= campaign.max_posts {
        // Mark campaign complete
        let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
        sqlx::query("UPDATE social_campaigns SET status='completed', completed_at=? WHERE id=?")
            .bind(&now)
            .bind(&campaign_id)
            .execute(pool)
            .await
            .ok();
        return Err(format!(
            "Campaign has reached its max of {} posts and is now complete.",
            campaign.max_posts
        ));
    }

    // Get used topics (last 30)
    let used_topics = get_used_topics(&campaign_id, 30, pool).await;

    // Plan angle
    let angle = plan_post_angle(&campaign.topic_seed, &campaign.platform, &used_topics).await;

    // Draft post
    let post_text = draft_post(
        &angle,
        &campaign.platform,
        campaign.max_words,
        campaign.target_audience.as_deref(),
    )
    .await
    .map_err(|e| format!("Draft failed: {e}"))?;

    // Compliance check
    let compliance = verify_compliance(&post_text, &campaign.platform, campaign.max_words);

    let seq_num = campaign.posts_drafted + 1;
    let post_id = format!(
        "post_{}",
        &Uuid::new_v4().to_string().replace('-', "")[..12]
    );
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Determine initial status based on trust level
    let (post_status, approved_by, approved_at, scheduled_for) = match campaign.trust_level.as_str()
    {
        "trusted" | "autonomous" => {
            let sched = next_post_time(campaign.frequency_hours);
            (
                "approved".to_string(),
                Some("auto".to_string()),
                Some(now.clone()),
                Some(sched),
            )
        }
        _ => ("pending_approval".to_string(), None, None, None),
    };

    let compliance_ok_i = compliance.ok as i64;

    sqlx::query(
        "INSERT INTO campaign_posts
         (id, campaign_id, sequence_num, platform, topic_used, post_text,
          word_count, char_count, compliance_ok, compliance_notes, status,
          approved_by, approved_at, scheduled_for, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&post_id)
    .bind(&campaign_id)
    .bind(seq_num)
    .bind(&campaign.platform)
    .bind(&angle)
    .bind(&post_text)
    .bind(compliance.word_count)
    .bind(compliance.char_count)
    .bind(compliance_ok_i)
    .bind(&compliance.notes)
    .bind(&post_status)
    .bind(&approved_by)
    .bind(&approved_at)
    .bind(&scheduled_for)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("campaign_draft_next insert: {e}"))?;

    // Update campaign counters + next_post_at
    let next_at = next_post_time(campaign.frequency_hours);
    sqlx::query(
        "UPDATE social_campaigns SET posts_drafted=posts_drafted+1, next_post_at=? WHERE id=?",
    )
    .bind(&next_at)
    .bind(&campaign_id)
    .execute(pool)
    .await
    .ok();

    // Push to briefing bus
    let compliance_note = if !compliance.ok {
        format!(" ⚠️ Compliance issues: {}", compliance.notes)
    } else {
        String::new()
    };

    let action_needed = post_status == "pending_approval";
    let briefing_msg = match post_status.as_str() {
        "pending_approval" => format!(
            "Campaign '{}' post #{seq_num} ready for review — {} words.{compliance_note}",
            campaign.name, compliance.word_count
        ),
        _ => format!(
            "Campaign '{}' post #{seq_num} auto-approved and scheduled.{compliance_note}",
            campaign.name
        ),
    };

    crate::commands::dugbee_briefing_bus::bus_push(
        "social_campaign",
        "Social Campaign",
        &briefing_msg,
        Some(post_text.clone()),
        if action_needed { "high" } else { "normal" },
        action_needed,
        if action_needed {
            vec![
                "Approve".to_string(),
                "Reject".to_string(),
                "View".to_string(),
            ]
        } else {
            vec![]
        },
    )
    .await;

    // Return the new post
    let row = sqlx::query(
        "SELECT id, campaign_id, sequence_num, platform, topic_used, post_text,
                word_count, char_count, compliance_ok, compliance_notes, status,
                approved_by, approved_at, scheduled_for, posted_at, rejection_reason, created_at
         FROM campaign_posts WHERE id=?",
    )
    .bind(&post_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("campaign_draft_next fetch post: {e}"))?;

    Ok(row_to_post(&row))
}

/// List posts for a campaign.
#[command]
pub async fn campaign_post_list(
    campaign_id: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<CampaignPost>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, campaign_id, sequence_num, platform, topic_used, post_text,
                word_count, char_count, compliance_ok, compliance_notes, status,
                approved_by, approved_at, scheduled_for, posted_at, rejection_reason, created_at
         FROM campaign_posts WHERE campaign_id=? ORDER BY sequence_num DESC LIMIT ?",
    )
    .bind(&campaign_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("campaign_post_list: {e}"))?;
    Ok(rows.iter().map(row_to_post).collect())
}

/// Approve a pending post (user confirms it's ready to go).
/// For draft_only: just marks approved, user still posts manually.
/// For assisted+: marks approved + sets scheduled_for.
#[command]
pub async fn campaign_post_approve(
    post_id: String,
    state: State<'_, AppState>,
) -> Result<CampaignPost, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Fetch post + campaign to know frequency_hours
    let post_row = sqlx::query(
        "SELECT id, campaign_id, sequence_num, platform, topic_used, post_text,
                word_count, char_count, compliance_ok, compliance_notes, status,
                approved_by, approved_at, scheduled_for, posted_at, rejection_reason, created_at
         FROM campaign_posts WHERE id=?",
    )
    .bind(&post_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("campaign_post_approve fetch: {e}"))?
    .ok_or_else(|| format!("Post '{post_id}' not found"))?;

    let post = row_to_post(&post_row);
    if post.status != "pending_approval" {
        return Err(format!("Post is '{}' — not pending approval", post.status));
    }

    let camp_row =
        sqlx::query("SELECT trust_level, frequency_hours FROM social_campaigns WHERE id=?")
            .bind(&post.campaign_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("campaign_post_approve campaign fetch: {e}"))?
            .ok_or_else(|| "Campaign not found".to_string())?;

    let trust_level: String = camp_row.get("trust_level");
    let freq_hours: i64 = camp_row.get("frequency_hours");

    let scheduled_for = match trust_level.as_str() {
        "draft_only" => None,
        _ => Some(next_post_time(freq_hours)),
    };

    sqlx::query(
        "UPDATE campaign_posts
         SET status='approved', approved_by='user', approved_at=?, scheduled_for=? WHERE id=?",
    )
    .bind(&now)
    .bind(&scheduled_for)
    .bind(&post_id)
    .execute(pool)
    .await
    .map_err(|e| format!("campaign_post_approve update: {e}"))?;

    crate::commands::dugbee_briefing_bus::bus_push(
        "social_campaign",
        "Social Campaign",
        &format!(
            "Post #{} approved. {}",
            post.sequence_num,
            if trust_level == "draft_only" {
                "Copy the text and post manually."
            } else {
                "It has been scheduled."
            }
        ),
        None,
        "normal",
        false,
        vec![],
    )
    .await;

    let updated_row = sqlx::query(
        "SELECT id, campaign_id, sequence_num, platform, topic_used, post_text,
                word_count, char_count, compliance_ok, compliance_notes, status,
                approved_by, approved_at, scheduled_for, posted_at, rejection_reason, created_at
         FROM campaign_posts WHERE id=?",
    )
    .bind(&post_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("campaign_post_approve updated fetch: {e}"))?;

    Ok(row_to_post(&updated_row))
}

/// Reject a pending post with an optional reason.
#[command]
pub async fn campaign_post_reject(
    post_id: String,
    reason: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE campaign_posts SET status='rejected', rejection_reason=? WHERE id=?")
        .bind(&reason)
        .bind(&post_id)
        .execute(pool)
        .await
        .map_err(|e| format!("campaign_post_reject: {e}"))?;
    Ok(())
}
