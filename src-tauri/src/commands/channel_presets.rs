// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/channel_presets.rs — Phase 10 Channel Presets
//! ==========================================================
//! Manages predefined output presets for different social platforms.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct ChannelPreset {
    pub channel: String,
    pub video_format: String,
    pub duration_sec: u32,
    pub audio_format: String,
}

#[tauri::command]
pub fn get_channel_presets() -> Result<Vec<ChannelPreset>, String> {
    Ok(vec![
        ChannelPreset {
            channel: "TikTok".to_string(),
            video_format: "9:16".to_string(),
            duration_sec: 15,
            audio_format: "stereo".to_string(),
        },
        ChannelPreset {
            channel: "YouTube Shorts".to_string(),
            video_format: "9:16".to_string(),
            duration_sec: 60,
            audio_format: "stereo".to_string(),
        },
        ChannelPreset {
            channel: "YouTube Longform".to_string(),
            video_format: "16:9".to_string(),
            duration_sec: 300,
            audio_format: "stereo".to_string(),
        },
        ChannelPreset {
            channel: "Instagram Reel".to_string(),
            video_format: "9:16".to_string(),
            duration_sec: 30,
            audio_format: "stereo".to_string(),
        },
    ])
}
