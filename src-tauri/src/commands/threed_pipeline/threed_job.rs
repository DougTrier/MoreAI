/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum ThreeDMode {
    Quick,
    Expert,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum QualityLevel {
    Draft,
    Balanced,
    High,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum JobStatus {
    Queued,
    Running,
    Paused,
    Failed,
    Completed,
    Cancelled,
    AwaitingExpertApproval,
}

#[derive(Clone, Debug)]
pub enum ExpertApprovalResult {
    Approved,
    Cancelled,
    Retry(Vec<String>),
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreeDJobMetadata {
    pub total_steps: i32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Glb,
    Obj,
    Stl,
    Usdz,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreeDJob {
    pub id: String,
    pub mode: ThreeDMode,
    pub status: JobStatus,
    pub quality: QualityLevel,
    pub input_images: String,
    pub prompt: Option<String>,
    pub metadata: serde_json::Value,
    pub calibration_file: Option<String>,
    pub output_formats: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreeDJobStep {
    pub id: String,
    pub job_id: String,
    pub step_id: String,
    pub status: JobStatus,
    pub input_hash: Option<String>,
    pub model_id: Option<String>,
    pub model_version: Option<String>,
    pub settings_hash: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub cache_hit: i32,
    pub camera_poses_path: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CameraIntrinsics {
    pub fx: f32,
    pub fy: f32,
    pub cx: f32,
    pub cy: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CameraExtrinsics {
    pub position: [f32; 3],
    pub rotation_quaternion: [f32; 4],
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CameraPoseSet {
    pub intrinsics: Vec<CameraIntrinsics>,
    pub extrinsics: Vec<CameraExtrinsics>,
    pub sparse_point_cloud_path: Option<String>,
    pub confidence: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Point3D {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CameraIntrinsicsInfo {
    pub fx: f32,
    pub fy: f32,
    pub cx: f32,
    pub cy: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CameraFrustum {
    pub image_id: String,
    pub position: [f32; 3],
    pub rotation_quaternion: [f32; 4],
    pub intrinsics: CameraIntrinsicsInfo,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SparseReconstruction {
    pub points: Vec<Point3D>,
    pub cameras: Vec<CameraFrustum>,
    pub bounding_box_diagonal_meters: f32,
    pub confidence: f32,
}
