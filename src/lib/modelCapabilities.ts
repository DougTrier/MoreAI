// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * modelCapabilities.ts
 * =====================
 * Determines per-model and per-swarm media capabilities using the
 * `supports_vision` field already stored on ModelRecord (populated from
 * api_catalog seeds + Ollama model scanning in Rust).
 *
 * "Video" support is narrower: currently only Gemini 1.5 / 2.x models
 * support video via the Google File API.  All others are text/vision only.
 */

import type { ModelRecord } from '../types/models';

// ── Per-model capability ──────────────────────────────────────────────────────

/** Returns true when the model can process image attachments. */
export function modelSupportsVision(model: ModelRecord): boolean {
  // Trust the DB flag first — it's set from api_catalog seeds and Ollama scan
  if (model.supports_vision) return true;

  // Fallback pattern match for models added outside the catalog
  const name = model.model_name.toLowerCase();
  const pt   = model.provider_type;

  if (pt === 'anthropic') return true; // all Claude 3+ support vision
  if (pt === 'google')    return true; // all Gemini support vision

  if (pt === 'openai' || pt === 'azure_openai') {
    return (
      name.includes('gpt-4o') ||
      name.includes('gpt-4-turbo') ||
      name.includes('gpt-4-vision') ||
      name.startsWith('o1') ||
      name.startsWith('o3') ||
      name.startsWith('o4')
    );
  }

  if (pt === 'ollama') {
    return (
      name.includes('llava') ||
      name.includes('bakllava') ||
      name.includes('moondream') ||
      name.includes('minicpm-v') ||
      name.includes('llama3.2') ||
      name.includes('qwen-vl') ||
      name.includes('internvl') ||
      name.includes('cogvlm') ||
      name.includes('vision')
    );
  }

  if (pt === 'custom_openai') {
    // OpenRouter / custom — check slug prefix
    return (
      name.startsWith('anthropic/') ||
      name.startsWith('openai/gpt-4o') ||
      name.startsWith('openai/o1') ||
      name.startsWith('openai/o3') ||
      name.startsWith('openai/o4') ||
      name.startsWith('google/gemini') ||
      name.includes('/llava') ||
      name.includes('vision') ||
      name.includes('-vl')
    );
  }

  return false;
}

/** Returns true when the model can process short video clips (Google File API). */
export function modelSupportsVideo(model: ModelRecord): boolean {
  const name = model.model_name.toLowerCase();
  const pt   = model.provider_type;
  if (pt === 'google') {
    return name.includes('gemini-1.5') || name.includes('gemini-2');
  }
  if (pt === 'custom_openai') {
    return name.startsWith('google/gemini-1.5') || name.startsWith('google/gemini-2');
  }
  return false;
}

// ── Attachment media classification ──────────────────────────────────────────

export type AttachmentMediaClass =
  | 'text'       // plain text, markdown, code — all models
  | 'image'      // PNG/JPG/GIF/WEBP — needs vision
  | 'video'      // MP4/MOV — needs video-capable model (Gemini 1.5+)
  | 'audio'      // MP3/WAV — no in-chat processing yet
  | 'pdf'        // PDF — text-extractable → all models; scanned → needs vision
  | 'document';  // DOCX/XLSX etc. — text-extracted → all models

/** Returns the media class for a file based on name and MIME type. */
export function classifyAttachmentMedia(name: string, mimeType?: string): AttachmentMediaClass {
  const ext  = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = (mimeType ?? '').toLowerCase();

  if (mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','svg','bmp','heic','heif'].includes(ext))
    return 'image';
  if (mime.startsWith('video/') || ['mp4','mov','avi','mkv','webm','wmv','flv'].includes(ext))
    return 'video';
  if (mime.startsWith('audio/') || ['mp3','wav','ogg','flac','aac','m4a'].includes(ext))
    return 'audio';
  if (mime === 'application/pdf' || ext === 'pdf')
    return 'pdf';
  if (['docx','doc','xlsx','xls','pptx','ppt','odt','ods'].includes(ext))
    return 'document';
  return 'text';
}

// ── Swarm capability summary ──────────────────────────────────────────────────

export interface SwarmMediaCapabilities {
  visionModels:    ModelRecord[];
  videoModels:     ModelRecord[];
  textOnlyModels:  ModelRecord[];
  canHandleImages: boolean;
  canHandleVideo:  boolean;
  /** True when ALL active models can handle images directly */
  allVision:       boolean;
  /** True when SOME (but not all) models can handle images */
  mixedVision:     boolean;
  /** True when NO model can handle images */
  noVision:        boolean;
}

export function getSwarmMediaCapabilities(models: ModelRecord[]): SwarmMediaCapabilities {
  const visionModels   = models.filter(m => modelSupportsVision(m));
  const videoModels    = models.filter(m => modelSupportsVideo(m));
  const textOnlyModels = models.filter(m => !modelSupportsVision(m));

  const canHandleImages = visionModels.length > 0;
  const canHandleVideo  = videoModels.length > 0;

  const total      = models.length;
  const visionCnt  = visionModels.length;
  const allVision  = total > 0 && visionCnt === total;
  const noVision   = visionCnt === 0;
  const mixedVision = !allVision && !noVision;

  return { visionModels, videoModels, textOnlyModels, canHandleImages, canHandleVideo, allVision, mixedVision, noVision };
}
