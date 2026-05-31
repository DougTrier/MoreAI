// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! writing_studio.rs — Phase 14: AI Writing & Production Studio
//!
//! 14A — Screenplay: premise → formatted screenplay (INT./EXT. scenes, dialogue, action)
//! 14B — Presentation: brief → structured slide deck with speaker notes + image prompts
//! 14C — Transcription: audio file → SRT/VTT/TXT via OpenAI Whisper API
//! 14D — Long-Form Writing: persistent context → AI continues from any point

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;

use crate::key_store;

// ─────────────────────────────────────────────
// Shared LLM helper (same pattern as growth.rs)
// ─────────────────────────────────────────────

async fn llm_call(
    system: &str,
    user: &str,
    model_id: &str,
    state: &crate::AppState,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT endpoint_url, model_name, api_key_ref FROM models WHERE id = ?1 LIMIT 1",
    )
    .bind(model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Model '{}' not found", model_id))?;

    let endpoint: String = row.try_get("endpoint_url").unwrap_or_default();
    let model_name: String = row.try_get("model_name").unwrap_or_default();
    let api_key_ref: String = row.try_get("api_key_ref").unwrap_or_default();

    let api_key = if !api_key_ref.is_empty() {
        key_store::retrieve_key(&api_key_ref)
            .await
            .unwrap_or_default()
    } else {
        String::new()
    };

    let client = reqwest::Client::new();

    if endpoint.contains("anthropic.com") {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 8192,
            "system": system,
            "messages": [{"role": "user", "content": user}]
        });
        let resp = client
            .post(format!("{}/messages", endpoint.trim_end_matches('/')))
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["content"][0]["text"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected Anthropic response: {}", json))
    } else {
        let body = serde_json::json!({
            "model": model_name,
            "max_tokens": 8192,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user}
            ]
        });
        let resp = client
            .post(format!(
                "{}/chat/completions",
                endpoint.trim_end_matches('/')
            ))
            .header("Authorization", format!("Bearer {}", api_key))
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        json["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("Unexpected OpenAI response: {}", json))
    }
}

// ─────────────────────────────────────────────
// 14A — Screenplay Generator
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct ScreenplayRequest {
    pub premise: String,
    pub genre: String,
    pub characters: Vec<String>, // optional character names/descriptions
    pub tone: Option<String>,
    pub act_count: Option<u32>, // 1, 2, or 3 — default 3
    pub model_id: String,
}

#[tauri::command]
pub async fn generate_screenplay(
    request: ScreenplayRequest,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let acts = request.act_count.unwrap_or(3).max(1).min(3);
    let char_list = if request.characters.is_empty() {
        String::from("(create appropriate characters)")
    } else {
        request.characters.join(", ")
    };
    let tone_note = request.tone.as_deref().unwrap_or("dramatic");

    let system = "You are a professional Hollywood screenwriter. Write in proper screenplay format: scene headings (INT./EXT. LOCATION - DAY/NIGHT), action lines, character names centered above dialogue, dialogue blocks, parentheticals sparingly. Output pure screenplay text — no explanations, no markdown headers.";

    let user = format!(
        r#"Write a {act}-act screenplay.

Premise: {premise}
Genre: {genre}
Tone: {tone}
Characters: {chars}

Format requirements:
- Scene headings: INT./EXT. LOCATION - DAY/NIGHT
- Character names: ALL CAPS, centered (use spaces for indentation)
- Dialogue: indented under character name
- Action lines: full width, present tense
- Include at least 8 scenes with proper scene transitions
- End each act with a strong turning point
- Final scene ends with FADE OUT."#,
        act = acts,
        premise = request.premise,
        genre = request.genre,
        tone = tone_note,
        chars = char_list,
    );

    llm_call(&system, &user, &request.model_id, &state).await
}

#[tauri::command]
pub async fn expand_screenplay_scene(
    existing_script: String,
    scene_heading: String,
    scene_notes: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let system = "You are a professional screenwriter. Expand the given scene notes into a fully written screenplay scene in proper format. Output only the new scene content — no preamble.";
    let user = format!(
        "Existing script context (last 500 chars):\n{}\n\nNew scene to write:\nHeading: {}\nNotes: {}\n\nWrite the full scene in proper screenplay format.",
        &existing_script[existing_script.len().saturating_sub(500)..],
        scene_heading,
        scene_notes
    );
    llm_call(&system, &user, &model_id, &state).await
}

// ─────────────────────────────────────────────
// 14B — Presentation Builder
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct PresentationSlide {
    pub slide_number: u32,
    pub title: String,
    pub content: Vec<String>, // bullet points
    pub speaker_notes: String,
    pub image_prompt: String, // for AI image generation
    pub slide_type: String,   // title | content | section | closing
}

#[derive(Serialize, Deserialize)]
pub struct PresentationRequest {
    pub title: String,
    pub points: Vec<String>,
    pub audience: Option<String>,
    pub tone: Option<String>,     // "professional" | "casual" | "academic"
    pub slide_count: Option<u32>, // target slide count (default: auto)
    pub model_id: String,
}

#[tauri::command]
pub async fn generate_presentation(
    request: PresentationRequest,
    state: State<'_, crate::AppState>,
) -> Result<Vec<PresentationSlide>, String> {
    let audience = request
        .audience
        .as_deref()
        .unwrap_or("general professional audience");
    let tone = request.tone.as_deref().unwrap_or("professional");
    let slide_hint = request.slide_count.unwrap_or(0);
    let points_text = request
        .points
        .iter()
        .enumerate()
        .map(|(i, p)| format!("{}. {}", i + 1, p))
        .collect::<Vec<_>>()
        .join("\n");

    let system = "You are an expert presentation designer. Generate a structured slide deck as JSON. Respond ONLY with valid JSON — no markdown, no explanation.";
    let user = format!(
        r#"Create a presentation deck.

Title: {}
Key points:
{}
Audience: {}
Tone: {}
{}

Return a JSON array of slide objects:
[
  {{
    "slide_number": 1,
    "title": "slide title",
    "content": ["bullet 1", "bullet 2", "bullet 3"],
    "speaker_notes": "what the presenter should say for this slide",
    "image_prompt": "specific visual description for AI image generation",
    "slide_type": "title|content|section|closing"
  }}
]

Rules:
- First slide: type="title", full presentation title + one-line subtitle
- Last slide: type="closing", key takeaways + call to action
- Section breaks: type="section" for each major topic area
- Content slides: max 4 bullet points each, concise and scannable
- Speaker notes: 2-4 sentences per slide, natural speaking tone
- Image prompts: specific, professional, relevant to slide content
{}
Respond with JSON array only."#,
        request.title,
        points_text,
        audience,
        tone,
        if slide_hint > 0 {
            format!("Target: approximately {} slides.", slide_hint)
        } else {
            String::new()
        },
        if slide_hint > 0 {
            format!("Generate exactly {} slides.", slide_hint)
        } else {
            String::new()
        },
    );

    let raw = llm_call(&system, &user, &request.model_id, &state).await?;
    let json_str = {
        let s = raw.trim();
        let s = if s.starts_with("```json") {
            &s[7..]
        } else if s.starts_with("```") {
            &s[3..]
        } else {
            s
        };
        let s = if s.ends_with("```") {
            &s[..s.len() - 3]
        } else {
            s
        };
        s.trim().to_string()
    };

    serde_json::from_str::<Vec<PresentationSlide>>(&json_str)
        .map_err(|e| format!("Parse error: {e}\nRaw: {json_str}"))
}

// ─────────────────────────────────────────────
// 14C — Audio Transcription (Whisper API)
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct TranscriptionResult {
    pub text: String,
    pub srt: String,
    pub format: String,
}

#[tauri::command]
pub async fn transcribe_audio(
    file_path: String,
    output_format: String, // "srt" | "vtt" | "txt"
    api_key_ref: String,   // key reference in keys.db
    _state: State<'_, crate::AppState>,
) -> Result<TranscriptionResult, String> {
    let api_key = key_store::retrieve_key(&api_key_ref)
        .await
        .map_err(|e| e.to_string())?;

    let canonical =
        std::fs::canonicalize(&file_path).map_err(|e| format!("Invalid file path: {e}"))?;
    let file_bytes = std::fs::read(&canonical).map_err(|e| format!("Cannot read file: {e}"))?;

    let file_name = std::path::Path::new(&file_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("audio.mp3")
        .to_string();

    let fmt = match output_format.as_str() {
        "vtt" => "vtt",
        "srt" | _ => "srt",
    };

    let client = reqwest::Client::new();
    let form = reqwest::multipart::Form::new()
        .text("model", "whisper-1")
        .text("response_format", fmt.to_string())
        .part(
            "file",
            reqwest::multipart::Part::bytes(file_bytes).file_name(file_name),
        );

    let resp = client
        .post("https://api.openai.com/v1/audio/transcriptions")
        .header("Authorization", format!("Bearer {}", api_key))
        .multipart(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Whisper API error {}: {}", status, body));
    }

    let text = resp.text().await.map_err(|e| e.to_string())?;
    let plain = strip_srt_to_plain(&text);

    Ok(TranscriptionResult {
        text: plain,
        srt: text,
        format: fmt.to_string(),
    })
}

fn strip_srt_to_plain(srt: &str) -> String {
    let mut lines = Vec::new();
    for line in srt.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed
                .chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
        {
            continue;
        }
        if trimmed.contains("-->") {
            continue;
        }
        lines.push(trimmed);
    }
    lines.join(" ")
}

#[tauri::command]
pub async fn save_transcript(content: String, file_name: String) -> Result<String, String> {
    let docs = dirs::document_dir()
        .or_else(dirs::home_dir)
        .ok_or("Cannot resolve documents directory")?;
    let out_dir = docs.join("MoreAI").join("Transcripts");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let out_path = out_dir.join(&file_name);
    std::fs::write(&out_path, &content).map_err(|e| e.to_string())?;
    Ok(out_path.to_string_lossy().to_string())
}

// ─────────────────────────────────────────────
// 14D — Long-Form Writing Assistant
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct WritingContext {
    pub characters: Vec<String>,
    pub world_notes: String,
    pub style_notes: String,
    pub genre: String,
}

#[tauri::command]
pub async fn continue_writing(
    existing_text: String,
    context: WritingContext,
    instruction: String,
    word_count: u32,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let target_words = word_count.max(50).min(1000);
    let last_chunk = if existing_text.len() > 2000 {
        format!(
            "...[earlier text omitted]...\n\n{}",
            &existing_text[existing_text.len() - 2000..]
        )
    } else {
        existing_text.clone()
    };

    let char_list = context.characters.join(", ");
    let system = format!(
        "You are a skilled author writing in the established style and voice. \
        Genre: {}. Characters: {}. \
        World notes: {}. \
        Style: {}. \
        Continue the text seamlessly — match the existing voice, pacing, and tone exactly. \
        Do NOT add author notes, chapter headings, or meta-commentary. Output continuation text only.",
        context.genre,
        if char_list.is_empty() { "(none defined)".to_string() } else { char_list },
        if context.world_notes.is_empty() { "(none)".to_string() } else { context.world_notes.clone() },
        if context.style_notes.is_empty() { "(match existing text style)".to_string() } else { context.style_notes.clone() },
    );

    let user = format!(
        "Existing text:\n---\n{}\n---\n\nInstruction: {}\n\nContinue for approximately {} words.",
        last_chunk,
        if instruction.is_empty() {
            "Continue the story naturally".to_string()
        } else {
            instruction
        },
        target_words,
    );

    llm_call(&system, &user, &model_id, &state).await
}

#[tauri::command]
pub async fn rewrite_passage(
    passage: String,
    instruction: String,
    model_id: String,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let system = "You are a skilled editor. Rewrite the given passage according to the instruction. Output only the rewritten passage — no preamble, no explanation.";
    let user = format!(
        "Passage:\n---\n{}\n---\n\nInstruction: {}",
        passage, instruction
    );
    llm_call(&system, &user, &model_id, &state).await
}

#[tauri::command]
pub async fn save_writing_document(
    content: String,
    title: String,
    format: String, // "md" | "txt"
) -> Result<String, String> {
    let docs = dirs::document_dir()
        .or_else(dirs::home_dir)
        .ok_or("Cannot resolve documents directory")?;
    let out_dir = docs.join("MoreAI").join("Writing");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let safe_title = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim()
        .replace(' ', "_");
    let ext = if format == "txt" { "txt" } else { "md" };
    let timestamp = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let file_name = format!("{}_{}.{}", safe_title, timestamp, ext);
    let out_path = out_dir.join(&file_name);
    std::fs::write(&out_path, &content).map_err(|e| e.to_string())?;
    Ok(out_path.to_string_lossy().to_string())
}
