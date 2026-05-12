/*
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */

use serde::{Deserialize, Serialize};

pub trait PipelineNodeTrait {
    fn node_type(&self) -> &str;
    fn estimate_duration_secs(&self) -> u64;
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PoseEstimationMode {
    Auto,
    Colmap,
    UserSupplied,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PoseEstimationNode {
    pub mode: PoseEstimationMode,
}

impl PipelineNodeTrait for PoseEstimationNode {
    fn node_type(&self) -> &str { "pose_estimation" }
    fn estimate_duration_secs(&self) -> u64 {
        match self.mode {
            PoseEstimationMode::Auto => 30,
            PoseEstimationMode::Colmap => 300,
            PoseEstimationMode::UserSupplied => 5,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SegmentationModel {
    SamLocal,
    Rmbg,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SegmentationNode {
    pub model: SegmentationModel,
}

impl PipelineNodeTrait for SegmentationNode {
    fn node_type(&self) -> &str { "segmentation" }
    fn estimate_duration_secs(&self) -> u64 {
        match self.model {
            SegmentationModel::SamLocal => 15,
            SegmentationModel::Rmbg => 10,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GenerationMode {
    Multiview,
    SingleImage,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreeDGenerationNode {
    pub mode: GenerationMode,
    pub quality: crate::commands::threed_pipeline::threed_job::QualityLevel,
}

impl PipelineNodeTrait for ThreeDGenerationNode {
    fn node_type(&self) -> &str { "generation" }
    fn estimate_duration_secs(&self) -> u64 {
        match self.quality {
            crate::commands::threed_pipeline::threed_job::QualityLevel::Draft => 15,
            crate::commands::threed_pipeline::threed_job::QualityLevel::Balanced => 60,
            crate::commands::threed_pipeline::threed_job::QualityLevel::High => 300,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RefinementOperation {
    Repair,
    Decimate,
    SmoothNormals,
    GeneratePreview,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MeshRefinementNode {
    pub operations: Vec<RefinementOperation>,
}

impl PipelineNodeTrait for MeshRefinementNode {
    fn node_type(&self) -> &str { "refinement" }
    fn estimate_duration_secs(&self) -> u64 {
        (self.operations.len() as u64) * 10
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AssetExportNode {
    pub formats: Vec<crate::commands::threed_pipeline::threed_job::ExportFormat>,
}

impl PipelineNodeTrait for AssetExportNode {
    fn node_type(&self) -> &str { "export" }
    fn estimate_duration_secs(&self) -> u64 {
        (self.formats.len() as u64) * 2
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "type")]
pub enum PipelineNode {
    #[serde(rename = "pose_estimation")]
    PoseEstimation(PoseEstimationNode),
    #[serde(rename = "segmentation")]
    Segmentation(SegmentationNode),
    #[serde(rename = "generation")]
    Generation(ThreeDGenerationNode),
    #[serde(rename = "refinement")]
    Refinement(MeshRefinementNode),
    #[serde(rename = "export")]
    Export(AssetExportNode),
}

impl PipelineNodeTrait for PipelineNode {
    fn node_type(&self) -> &str {
        match self {
            PipelineNode::PoseEstimation(n) => n.node_type(),
            PipelineNode::Segmentation(n) => n.node_type(),
            PipelineNode::Generation(n) => n.node_type(),
            PipelineNode::Refinement(n) => n.node_type(),
            PipelineNode::Export(n) => n.node_type(),
        }
    }
    fn estimate_duration_secs(&self) -> u64 {
        match self {
            PipelineNode::PoseEstimation(n) => n.estimate_duration_secs(),
            PipelineNode::Segmentation(n) => n.estimate_duration_secs(),
            PipelineNode::Generation(n) => n.estimate_duration_secs(),
            PipelineNode::Refinement(n) => n.estimate_duration_secs(),
            PipelineNode::Export(n) => n.estimate_duration_secs(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PipelineGovernance {
    pub local_only: bool,
    pub max_runtime_minutes: u32,
    pub confidence_threshold: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreeDPipelineConfig {
    pub name: String,
    pub governance: PipelineGovernance,
    pub steps: Vec<PipelineNode>,
}

impl ThreeDPipelineConfig {
    pub fn parse_yaml(yaml_content: &str) -> Result<Self, String> {
        let config: Self = serde_yaml::from_str(yaml_content).map_err(|e| format!("YAML parsing error: {}", e))?;
        
        if !config.governance.local_only {
            return Err("Governance violation: local_only must be true for all 3D pipelines".to_string());
        }
        
        if config.governance.max_runtime_minutes == 0 || config.governance.max_runtime_minutes > 1440 {
            return Err("Governance violation: max_runtime_minutes must be between 1 and 1440".to_string());
        }
        
        if config.governance.confidence_threshold < 0.0 || config.governance.confidence_threshold > 1.0 {
            return Err("Governance violation: confidence_threshold must be between 0.0 and 1.0".to_string());
        }
        
        Ok(config)
    }
}
