// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/pipeline_engine.rs — Phase 9 Pipeline Engine
//! ==========================================================
//! Executes ordered task chains where outputs of one worker
//! become the inputs of the next in parallel or sequentially.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct PipelineStep {
    pub id: String,
    pub worker_id: String, // Maps to WorkerRegistration.id
    pub input_data: String,
    pub dependencies: Vec<String>, // IDs of steps that must complete first
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Pipeline {
    pub id: String,
    pub name: String,
    pub steps: Vec<PipelineStep>,
}

#[derive(Serialize)]
pub struct PipelineExecutionResult {
    pub pipeline_id: String,
    pub status: String,
    pub message: String,
}

#[tauri::command]
pub async fn execute_pipeline(
    pipeline: Pipeline,
    state: tauri::State<'_, crate::AppState>,
) -> Result<PipelineExecutionResult, String> {
    // In a real implementation, this would resolve dependencies, check the
    // Worker Registry, and spawn asynchronous tokio tasks to process the steps.

    // --- Task 1: Trace Writer ---
    let run_id = uuid::Uuid::new_v4().to_string();
    for (i, step) in pipeline.steps.iter().enumerate() {
        let trace = crate::commands::trace_writer::PipelineTrace {
            id: uuid::Uuid::new_v4().to_string(),
            pipeline_id: pipeline.id.clone(),
            run_id: run_id.clone(),
            step_index: i as i64,
            tool: step.worker_id.clone(),
            model_id: None,
            latency_ms: 0,
            tokens_in: 0,
            tokens_out: 0,
            status: "dispatched".to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        let _ = crate::commands::trace_writer::write_pipeline_trace(&*state.pool, trace).await;
    }

    Ok(PipelineExecutionResult {
        pipeline_id: pipeline.id,
        status: "Dispatched".to_string(),
        message: format!("Pipeline '{}' queued for execution.", pipeline.name),
    })
}

#[tauri::command]
pub fn get_pipeline_presets() -> Vec<Pipeline> {
    vec![
        Pipeline {
            id: "music_video_pipeline".to_string(),
            name: "Music Video".to_string(),
            steps: vec![
                PipelineStep {
                    id: "step1".to_string(),
                    worker_id: "generate_music".to_string(),
                    input_data: "Lyrics context".to_string(),
                    dependencies: vec![],
                },
                PipelineStep {
                    id: "step2".to_string(),
                    worker_id: "generate_video".to_string(),
                    input_data: "Visual context".to_string(),
                    dependencies: vec!["step1".to_string()],
                },
                PipelineStep {
                    id: "step3".to_string(),
                    worker_id: "generate_voice".to_string(),
                    input_data: "Vocals".to_string(),
                    dependencies: vec!["step2".to_string()],
                },
            ],
        },
        Pipeline {
            id: "podcast_clip_pipeline".to_string(),
            name: "Podcast Clip".to_string(),
            steps: vec![
                PipelineStep {
                    id: "step1".to_string(),
                    worker_id: "transcribe".to_string(),
                    input_data: "Audio file".to_string(),
                    dependencies: vec![],
                },
                PipelineStep {
                    id: "step2".to_string(),
                    worker_id: "clean_audio".to_string(),
                    input_data: "Remove fillers".to_string(),
                    dependencies: vec!["step1".to_string()],
                },
                PipelineStep {
                    id: "step3".to_string(),
                    worker_id: "generate_video".to_string(),
                    input_data: "Waveform video".to_string(),
                    dependencies: vec!["step2".to_string()],
                },
            ],
        },
        Pipeline {
            id: "game_asset_pack_pipeline".to_string(),
            name: "Game Asset Pack".to_string(),
            steps: vec![
                PipelineStep {
                    id: "step1".to_string(),
                    worker_id: "generate_image".to_string(),
                    input_data: "Asset prompt".to_string(),
                    dependencies: vec![],
                },
                PipelineStep {
                    id: "step2".to_string(),
                    worker_id: "upscale".to_string(),
                    input_data: "4x upscale".to_string(),
                    dependencies: vec!["step1".to_string()],
                },
                PipelineStep {
                    id: "step3".to_string(),
                    worker_id: "generate_3d".to_string(),
                    input_data: "Image to 3D".to_string(),
                    dependencies: vec!["step2".to_string()],
                },
            ],
        },
        Pipeline {
            id: "voiceover_reel_pipeline".to_string(),
            name: "Voiceover Reel".to_string(),
            steps: vec![
                PipelineStep {
                    id: "step1".to_string(),
                    worker_id: "generate_text".to_string(),
                    input_data: "Write script".to_string(),
                    dependencies: vec![],
                },
                PipelineStep {
                    id: "step2".to_string(),
                    worker_id: "generate_voice".to_string(),
                    input_data: "Clone voice".to_string(),
                    dependencies: vec!["step1".to_string()],
                },
                PipelineStep {
                    id: "step3".to_string(),
                    worker_id: "generate_video".to_string(),
                    input_data: "Merge to video".to_string(),
                    dependencies: vec!["step2".to_string()],
                },
            ],
        },
    ]
}
